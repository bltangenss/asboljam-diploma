"""Staff observations on unmet requests are scoped to one closed REAL/TEST shift."""
import hashlib
import json
import unittest
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import select

from apps.api import day_close
from apps.api.db import DayClosure, DayFinalization, Idempotency
from apps.api.importing import rows_for
import test_day_close_transfer as transfers
import test_day_finalization as fixture


class UnservedPortionTests(unittest.TestCase):
    setUpClass = classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    setUp = fixture.DayFinalizationTests.setUp
    login = fixture.DayFinalizationTests.login
    command = fixture.DayFinalizationTests.command
    close = fixture.DayFinalizationTests.close

    def line(self, **fields):
        return dict(dict(meal_id='test-meal', state='sold', units_sold=2, available_portions=2,
                         stockout_flag=1, stockout_time='12:10', replenished_time='13:15',
                         promo=0, price_kzt='1500'), **fields)

    def put(self, line, *, version=0, day=fixture.DAY, is_open=1, key=None, client=None):
        return self.command('', dict(branch_id=fixture.BRANCH, business_date=day, expected_version=version,
                                     is_open=is_open, lines=[line]), method='PUT', key=key, client=client)

    def view(self, day=fixture.DAY, *, client=None):
        response = (client or self.client).get('/api/v1/day-close',
            params={'branch_id': fixture.BRANCH, 'business_date': day})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_real_test_archive_and_reopen_do_not_change_observed_sales(self):
        line = self.line(unserved_portions=7)
        key = uuid4().hex
        saved = self.put(line, key=key)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.put(line, key=key).json(), saved.json())
        self.assertEqual(self.put(dict(line, unserved_portions=0), key=key).status_code, 409)
        key = uuid4().hex
        response = self.close(key=key)
        self.assertEqual(response.status_code, 200, response.text)
        closed = response.json()
        self.assertEqual(self.close(key=key).json(), closed)
        archive = self.view(client=self.login('analyst@service.test'))
        self.assertEqual((archive['data_origin'], archive['finalization']['source_context']['usage_mode'],
                          archive['status'], archive['meals'][0]['entry']['unserved_portions']),
                         ('REAL', 'TEST', 'closed', 7))
        with self.factory() as db:
            old = db.get(DayFinalization, closed['finalization']['id'])
            self.assertEqual(old.sealed_closure['lines'][0]['unserved_portions'], 7)
            sales = rows_for(db, 'fixture', 'daily_sales', fixture.BRANCH)
            self.assertEqual(len(sales), 1)
            self.assertEqual((sales[0]['units_sold'], sales[0]['stockout_flag']), (2, 1))
            self.assertNotIn('unserved_portions', sales[0])
            self.assertEqual(old.sealed_sales, sales)
        self.instant += timedelta(days=1)
        next_day = self.view('2026-06-04')['meals'][0]
        self.assertIsNone(next_day['entry'])
        self.assertEqual(next_day['reference']['previous_day_units_sold'], 2)
        self.assertNotIn('unserved_portions', next_day['reference'])
        reopened = self.command('/reopen', dict(branch_id=fixture.BRANCH, business_date=fixture.DAY,
                                                expected_version=2, reason='Observer corrected the count'))
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(self.put(self.line(unserved_portions=0), version=3).status_code, 200)
        reclosed = self.close(version=4, declaration=None)
        self.assertEqual(reclosed.status_code, 200, reclosed.text)
        revised = reclosed.json()
        self.assertEqual(revised['meals'][0]['entry']['unserved_portions'], 0)
        self.assertEqual(revised['recorded_counts'], {'inserted': 0, 'updated': 0, 'unchanged': 1})
        self.assertEqual(revised['finalization']['sales_sha256'], closed['finalization']['sales_sha256'])
        with self.factory() as db:
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', fixture.BRANCH), sales)
            self.assertEqual(db.get(DayFinalization, closed['finalization']['id']).sealed_closure['lines'][0]['unserved_portions'], 7)
        self.assertEqual(self.view()['meals'][0]['entry']['unserved_portions'], 0)

    def test_omitted_field_preserves_a_measured_stockout_explicit_null_clears_it(self):
        self.assertEqual(self.put(self.line(unserved_portions=0)).status_code, 200)
        key = uuid4().hex
        preserved = self.put(self.line(), version=1, key=key)
        self.assertEqual(preserved.json()['meals'][0]['entry']['unserved_portions'], 0)
        clash = self.put(self.line(unserved_portions=None), version=1, key=key)
        self.assertEqual((clash.status_code, clash.json()['detail']['code']), (409, 'IDEMPOTENCY_CONFLICT'))
        self.assertEqual(self.put(self.line(unserved_portions=6), version=1).status_code, 409)
        cleared = self.put(self.line(unserved_portions=None), version=2)
        self.assertNotIn('unserved_portions', cleared.json()['meals'][0]['entry'])
        self.assertTrue(cleared.json()['completeness']['complete'])
        legacy_line = self.line(stockout_flag=0, stockout_time=None, replenished_time=None)
        self.assertEqual(self.put(legacy_line, version=3).status_code, 200)
        self.assertNotIn('unserved_portions', self.view()['meals'][0]['entry'])

    def test_optional_requires_confirmed_open_offered_stockout_strict_integer_and_editor(self):
        for is_open, state, flag in [(None,'sold',1),(0,'sold',1),(1,'not_offered',1),
                                     (1,None,1),(1,'sold',None),(1,'sold',0)]:
            with self.subTest(is_open=is_open,state=state,flag=flag):
                result = self.put(dict(meal_id='test-meal', state=state, stockout_flag=flag,
                                       unserved_portions=0), is_open=is_open)
                self.assertEqual(result.status_code, 422, result.text)
                self.assertIn('UNSERVED_REQUIRES_STOCKOUT', [issue['code'] for issue in result.json()['detail']['details']])
        for bad in [-1, 1.5, True, '3', 1_000_000_001]:
            with self.subTest(bad=bad):
                self.assertEqual(self.put(self.line(unserved_portions=bad)).status_code, 422)
        analyst = self.login('analyst@service.test')
        self.assertEqual(self.put(self.line(unserved_portions=5), client=analyst).status_code, 403)
        self.assertEqual(self.view()['version'], 0)
        self.assertEqual(self.put(self.line(unserved_portions=1_000_000_000, units_sold=0)).status_code, 200)

    def test_legacy_request_and_pos_draft_hash_shapes_and_fill_only(self):
        # This exact JSON structure is what an old client / POS preview hashed before the new field existed.
        body = dict(branch_id=fixture.BRANCH, business_date=fixture.DAY, expected_version=0,
                    is_open=1, lines=[self.line()])
        command = day_close.DraftInput.model_validate(body)
        self.assertEqual(command.model_dump(mode='json'), {**body, 'lines':[dict(self.line(), kitchen=None)]})
        self.assertEqual(day_close._draft_payload(command, request=True), body)
        payload_hash = hashlib.sha256(json.dumps(dict(action='draft', **body), sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        key = uuid4().hex
        with self.factory.begin() as db:
            db.add(Idempotency(id=uuid4().hex, organization_id='fixture', actor_id='manager', key=key,
                               payload_hash=payload_hash, response={'legacy': 'exact'}))
        self.assertEqual(self.put(self.line(), key=key).json(), {'legacy': 'exact'})
        self.assertEqual(self.put(self.line(units_sold=None, unserved_portions=8)).status_code, 200)
        transfer = transfers.DayCloseTransferTests
        body = transfer.payload(self, 'Code,Qty\ntest-meal,2\n', version=1)
        preview = transfer.preview(self, body).json()
        self.assertTrue(preview['can_apply'])
        result = transfer.apply(self, body, preview)
        self.assertEqual(result.status_code, 200, result.text)
        entry = result.json()['meals'][0]['entry']
        self.assertEqual((entry['units_sold'], entry['unserved_portions']), (2, 8))
        with self.factory() as db:
            self.assertEqual(db.scalar(select(DayClosure)).version, 2)
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', fixture.BRANCH), [])


if __name__ == '__main__':
    unittest.main()
