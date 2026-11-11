"""Measured kitchen flow stays separate from sales, stock, and synthetic savings claims."""
import copy
from datetime import timedelta
import hashlib
import json
import unittest
from unittest.mock import patch
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from apps.api import day_close
from apps.api.db import (Audit, DayClosure, DayFinalization, Idempotency, OrganizationSource,
                         Record, RecordRevision, StockMovement, User)
from apps.api.import_service import commit_import, preview_import
from apps.api.importing import insert_rows, rows_for
import test_day_close as fixtures
import test_day_finalization as real_fixtures


DAY = fixtures.DAY


def kitchen(**changes):
    return {**dict(opening_portions=0, prepared_portions=20, leftover_portions=3,
                   waste_portions=2, staff_portions=4, other_out_portions=1,
                   waste_reason='overproduction', waste_note=None, other_out_reason='Бөлек тапсырыс'), **changes}


class KitchenLossTests(unittest.TestCase):
    setUp = fixtures.DayCloseTests.setUp
    client = fixtures.DayCloseTests.client
    send = fixtures.DayCloseTests.send
    full_lines = fixtures.DayCloseTests.full_lines
    sales = fixtures.DayCloseTests.sales
    draft = fixtures.DayCloseTests.draft

    def measured_lines(self, values=None):
        lines = self.full_lines()
        lines[0]['kitchen'] = kitchen() if values is None else values
        return lines

    def close(self, client, version=1, key=None):
        return self.send(client, 'POST', '/api/v1/day-close/close',
                         {'branch_id': '1', 'business_date': DAY, 'expected_version': version}, key)

    def report(self, client, **params):
        return client.get('/api/v1/kitchen-losses', params={'branch_id': '1', 'date_from': DAY, 'date_to': DAY, **params})

    def test_partial_kitchen_is_saved_but_closing_is_atomic_until_all_values_are_measured(self):
        manager = self.client()
        saved = self.draft(manager, self.measured_lines({'prepared_portions': 20}))
        self.assertEqual(saved.status_code, 200, saved.text)
        entry = saved.json()['meals'][0]['entry']['kitchen']
        self.assertEqual(entry['prepared_portions'], 20)
        self.assertIsNone(entry['waste_portions'])
        fields = saved.json()['completeness']['missing'][0]['fields']
        self.assertIn('kitchen.waste_portions', fields)
        self.assertNotIn('kitchen.prepared_portions', fields)
        failed = self.close(manager)
        self.assertEqual((failed.status_code, failed.json()['detail']['code']), (422, 'DAY_INCOMPLETE'))
        self.assertEqual(self.sales(), {})
        with self.app.state.sessions() as db:
            self.assertEqual(db.get(DayClosure, ('demo', '1', DAY)).status, 'draft')
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action == 'day_close.closed')), 0)
        report = self.report(manager).json()
        self.assertEqual((report['totals'], report['coverage']['draft_days']), (None, 1))
        self.assertEqual(self.draft(manager, self.measured_lines(), version=1).status_code, 200)
        self.assertEqual(self.close(manager, 2).status_code, 200)

    def test_balance_and_reason_failures_remain_visible_in_drafts(self):
        manager = self.client()
        cases = [({'prepared_portions': 19}, 'invalid', 'KITCHEN_BALANCE_MISMATCH'),
                 ({'waste_reason': None}, 'missing', 'kitchen.waste_reason'),
                 ({'waste_reason': 'other', 'waste_note': '  '}, 'missing', 'kitchen.waste_note'),
                 ({'other_out_reason': ' '}, 'missing', 'kitchen.other_out_reason'),
                 ({'waste_portions': 0, 'leftover_portions': 5}, 'invalid', 'KITCHEN_REASON_WITHOUT_WASTE'),
                 ({'other_out_portions': 0, 'leftover_portions': 4}, 'invalid', 'KITCHEN_REASON_WITHOUT_OTHER_OUT')]
        version = 0
        for change, area, code in cases:
            with self.subTest(change=change):
                values = {**kitchen(), **change}
                saved = self.draft(manager, self.measured_lines(values), version=version)
                self.assertEqual(saved.status_code, 200, saved.text)
                version = saved.json()['version']
                state = saved.json()['completeness']
                self.assertFalse(state['complete'])
                if area == 'invalid':
                    self.assertIn(code, [item['code'] for item in state[area]])
                else:
                    self.assertIn(code, state[area][0]['fields'])
                self.assertEqual(self.close(manager, version).status_code, 422)
        self.assertEqual(self.sales(), {})

    def test_schema_and_dormant_kitchen_values_are_rejected_before_storage(self):
        manager = self.client()
        for value in [-1, 1.5, '2', True, 1_000_000_001]:
            with self.subTest(value=value):
                response = self.draft(manager, self.measured_lines({**kitchen(), 'prepared_portions': value}))
                self.assertEqual(response.status_code, 422)
        response = self.draft(manager, self.measured_lines({**kitchen(), 'waste_reason': 'unknown'}))
        self.assertEqual(response.status_code, 422)
        for opened, state in [(0, 'sold'), (None, 'sold'), (1, 'not_offered'), (1, None)]:
            line = {'meal_id': '1', 'state': state, 'kitchen': {'prepared_portions': 2}}
            response = self.draft(manager, [line], is_open=opened)
            self.assertEqual(response.status_code, 422, response.text)
            self.assertIn('KITCHEN_REQUIRES_OFFERED_DAY', [item['code'] for item in response.json()['detail']['details']])
        with self.app.state.sessions() as db:
            self.assertIsNone(db.get(DayClosure, ('demo', '1', DAY)))

    def test_closed_measurements_report_only_actual_waste_and_never_post_stock_or_extra_sales_fields(self):
        manager = self.client()
        self.draft(manager, self.measured_lines())
        key = uuid.uuid4().hex
        closed = self.close(manager, key=key)
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertEqual(self.close(manager, key=key).json(), closed.json())
        report = self.report(manager)
        self.assertEqual(report.status_code, 200, report.text)
        result = report.json()
        self.assertEqual(result['totals'], dict(opening_portions=0, prepared_portions=20, sold_portions=10,
            leftover_portions=3, waste_portions=2, staff_portions=4, other_out_portions=1))
        self.assertEqual(result['waste_per_100_sold'], 20)
        self.assertEqual(result['reasons'], [{'code': 'overproduction', 'portions': 2, 'meal_days': 1}])
        self.assertEqual((result['coverage']['offered_meal_days'], result['coverage']['measured_meal_days'],
                          result['coverage']['unmeasured_meal_days']), (11, 1, 10))
        self.assertFalse(result['stock_posted'])
        self.assertEqual((result['data_origin'], result['usage_mode']), ('SYNTHETIC', 'DEMO'))
        self.assertNotIn('kitchen', self.sales()['1'])
        self.assertNotIn('waste_portions', self.sales()['1'])
        with self.app.state.sessions() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)), 0)
            audits = db.scalars(select(Audit).where(Audit.action == 'day_close.closed')).all()
            self.assertEqual(len(audits), 1)
            self.assertEqual(audits[0].details['kitchen'][0]['waste_portions'], 2)
            self.assertEqual(audits[0].details['kitchen'][0]['meal_name'], self.menu[0]['meal_name'])

    def test_unmeasured_is_null_and_explicit_zero_stays_zero_with_no_rate_denominator(self):
        manager = self.client()
        empty = self.report(manager).json()
        self.assertIsNone(empty['totals'])
        self.assertEqual(empty['coverage']['missing_days'], 1)
        lines = self.full_lines(units=lambda index: 0)
        lines[0]['kitchen'] = {key: 0 for key in day_close.KITCHEN_COUNTS}
        self.assertEqual(self.draft(manager, lines).status_code, 200)
        self.assertEqual(self.close(manager).status_code, 200)
        result = self.report(manager).json()
        self.assertIsNotNone(result['totals'])
        self.assertTrue(all(value == 0 for value in result['totals'].values()))
        self.assertIsNone(result['waste_per_100_sold'])
        self.assertEqual(result['reasons'], [])
        self.assertIsNone(next(row for row in result['meals'] if row['meal_id'] == '2')['totals'])

    def test_kitchen_only_reopen_correction_replaces_report_without_revising_sales_and_retains_audit(self):
        manager = self.client()
        self.draft(manager, self.measured_lines());self.close(manager)
        before_sales = self.sales()
        reopened = self.send(manager, 'POST', '/api/v1/day-close/reopen', {'branch_id': '1', 'business_date': DAY,
            'expected_version': 2, 'reason': 'Қалдықты қайта санадық'})
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual((self.report(manager).json()['totals'], self.report(manager).json()['coverage']['draft_days']), (None, 1))
        revised = {**kitchen(), 'waste_portions': 1, 'leftover_portions': 4}
        self.assertEqual(self.draft(manager, self.measured_lines(revised), version=3).status_code, 200)
        closed = self.close(manager, 4)
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertEqual(closed.json()['recorded_counts'], {'inserted': 0, 'updated': 0, 'unchanged': 11})
        self.assertEqual(self.report(manager).json()['totals']['waste_portions'], 1)
        self.assertEqual(self.sales(), before_sales)
        with self.app.state.sessions() as db:
            audits = db.scalars(select(Audit).where(Audit.action == 'day_close.closed').order_by(Audit.created_at)).all()
            self.assertEqual([row.details['kitchen'][0]['waste_portions'] for row in audits], [2, 1])
            self.assertEqual(db.scalar(select(func.count()).select_from(RecordRevision).where(RecordRevision.kind == 'daily_sales')), 11)

    def test_external_sales_correction_excludes_stale_kitchen_balance_and_report_reads_do_not_write(self):
        manager = self.client()
        self.draft(manager, self.measured_lines());self.close(manager)
        with self.app.state.sessions() as db:
            row = db.scalar(select(Record).where(Record.organization_id == 'demo', Record.kind == 'daily_sales',
                Record.natural_key == '["2026-01-01","1","1"]'))
            row.data = {**row.data, 'units_sold': 9}
            db.commit()
            before = {table.__tablename__: db.scalar(select(func.count()).select_from(table)) for table in (Audit, Idempotency, RecordRevision)}
        first, second = self.report(manager).json(), self.report(manager).json()
        self.assertEqual(first, second)
        self.assertIsNone(first['totals'])
        self.assertEqual(first['coverage']['excluded_meal_days'], 1)
        self.assertEqual(first['issues'], [{'business_date': DAY, 'meal_id': '1', 'code': 'KITCHEN_SALES_CHANGED'}])
        with self.app.state.sessions() as db:
            after = {table.__tablename__: db.scalar(select(func.count()).select_from(table)) for table in (Audit, Idempotency, RecordRevision)}
        self.assertEqual(before, after)

    def test_failure_during_close_rolls_back_kitchen_audit_and_stock_remains_unchanged(self):
        manager = self.client()
        self.draft(manager, self.measured_lines())
        with patch('apps.api.forecast_review.capture_day_snapshot', side_effect=RuntimeError('controlled snapshot failure')):
            with self.assertRaises(RuntimeError):
                self.close(manager)
        self.assertEqual(self.sales(), {})
        with self.app.state.sessions() as db:
            self.assertEqual(db.get(DayClosure, ('demo', '1', DAY)).status, 'draft')
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action == 'day_close.closed')), 0)
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)), 0)

    def test_roles_tenants_branches_and_bounded_report_dates(self):
        manager = self.client()
        self.draft(manager, self.measured_lines());self.close(manager)
        self.assertEqual(self.report(self.client('analyst@day.test')).status_code, 200)
        self.assertEqual(self.report(self.client('store@day.test')).status_code, 403)
        self.assertEqual(self.report(manager, branch_id='2').status_code, 403)
        for params in [{'date_from': '2026-01-02'}, {'date_from': '2025-09-30'}, {'date_to': '2026-01-02'}]:
            self.assertEqual(self.report(manager, **params).status_code, 422)
        self.assertEqual(self.report(manager, date_from='2025-10-01').status_code, 200)  # inclusive 93 days
        defaults = manager.get('/api/v1/kitchen-losses', params={'branch_id': '1'}).json()
        self.assertEqual((defaults['date_from'], defaults['date_to'], defaults['coverage']['calendar_days']), ('2025-12-26', DAY, 7))
        minimum = manager.get('/api/v1/kitchen-losses', params={'branch_id': '1', 'date_to': '0001-01-01'})
        self.assertEqual((minimum.status_code, minimum.json()['detail']['code']), (422, 'KITCHEN_REPORT_RANGE'))
        explicit_minimum = self.report(manager, date_from='0001-01-01', date_to='0001-01-01')
        self.assertEqual(explicit_minimum.status_code, 200)
        self.assertEqual(explicit_minimum.json()['coverage']['calendar_days'], 1)
        stranger = TestClient(self.app);self.addCleanup(stranger.close)
        registered = stranger.post('/api/v1/register', headers=fixtures.ORIGIN, json={'establishment_name': 'Бөтен кафе',
            'establishment_type': 'cafe', 'city_code': 'almaty', 'email': 'kitchen@other.test',
            'password': fixtures.PASSWORD, 'accept_test_mode': True})
        stranger.headers.update({**fixtures.ORIGIN, 'X-CSRF-Token': registered.json()['csrf_token']})
        hidden = self.report(stranger).json()
        self.assertEqual((hidden['totals'], hidden['meals'], hidden['coverage']['closed_days']), (None, [], 0))

    def test_old_style_draft_retry_keeps_its_legacy_hash_after_optional_field_added(self):
        manager = self.client()
        key = uuid.uuid4().hex
        payload = {'branch_id': '1', 'business_date': DAY, 'expected_version': 0, 'is_open': 1, 'lines': self.full_lines()}
        # A persisted response and hash written before kitchen existed.
        normalized = day_close.DraftInput.model_validate(payload).model_dump(mode='json')
        for line in normalized['lines']:
            del line['kitchen']
        digest = hashlib.sha256(json.dumps({'action': 'draft', **normalized}, sort_keys=True, default=str, ensure_ascii=False).encode()).hexdigest()
        response = {'legacy_receipt': True}
        with self.app.state.sessions() as db:
            db.add(Idempotency(id=uuid.uuid4().hex, organization_id='demo', actor_id='manager@day.test', key=key,
                payload_hash=digest, response=response));db.commit()
        retried = self.send(manager, 'PUT', '/api/v1/day-close', payload, key)
        self.assertEqual((retried.status_code, retried.json()), (200, response))
        explicit_null = copy.deepcopy(payload)
        for line in explicit_null['lines']:
            line['kitchen'] = None
        self.assertEqual(self.send(manager, 'PUT', '/api/v1/day-close', explicit_null, key).json(), response)


class RealKitchenEvidenceTests(unittest.TestCase):
    """Generated REAL-mode TEST facts exercise monotonic service-day revocation."""
    setUpClass = classmethod(real_fixtures.DayFinalizationTests.setUpClass.__func__)
    setUp = real_fixtures.DayFinalizationTests.setUp
    login = real_fixtures.DayFinalizationTests.login
    command = real_fixtures.DayFinalizationTests.command
    draft = real_fixtures.DayFinalizationTests.draft
    close = real_fixtures.DayFinalizationTests.close

    def measured_close(self):
        self.draft(kitchen=kitchen(staff_portions=2))  # 20 = 12 sold + 3 + 2 + 2 + 1.
        result = self.close()
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def report(self, *, defaults=False):
        params = {'branch_id': real_fixtures.BRANCH}
        if not defaults:
            params.update(date_from=real_fixtures.DAY, date_to=real_fixtures.DAY)
        result = self.client.get('/api/v1/kitchen-losses', params=params)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def storage_counts(self):
        with self.factory() as db:
            return {table.__tablename__: db.scalar(select(func.count()).select_from(table))
                    for table in (Audit, DayFinalization, DayClosure, Idempotency, Record, RecordRevision, StockMovement)}

    def assert_excluded(self, code):
        before = self.storage_counts()
        first, second = self.report(), self.report()
        self.assertEqual(first, second)
        self.assertIsNone(first['totals'])
        self.assertEqual(first['coverage']['measured_meal_days'], 0)
        self.assertEqual(first['coverage']['excluded_meal_days'], 1)
        self.assertEqual(first['issues'], [{'business_date': real_fixtures.DAY,
            'meal_id': 'test-meal', 'code': code}])
        self.assertEqual(self.storage_counts(), before)

    def test_real_correction_aba_keeps_kitchen_excluded_until_explicit_reclose(self):
        first = self.measured_close()
        self.assertEqual(self.report()['totals']['waste_portions'], 2)
        self.instant += timedelta(days=1)
        with self.factory() as db:
            user = db.get(User, 'manager')
            original = rows_for(db, 'fixture', 'daily_sales', real_fixtures.BRANCH)
            noop = preview_import(db, user, kind='daily_sales',
                csv_text=real_fixtures.csv_text('daily_sales', original), source=real_fixtures.SOURCE)
            commit_import(db, user, noop['id']); db.commit()
            self.assertEqual(self.report()['coverage']['measured_meal_days'], 1)
            for amount in (13, 12):
                preview = preview_import(db, user, kind='daily_sales',
                    csv_text=real_fixtures.csv_text('daily_sales', [dict(original[0], units_sold=amount)]),
                    mode='correction', reason='Generated kitchen correction', source=real_fixtures.SOURCE)
                commit_import(db, user, preview['id']); db.commit()
                self.assert_excluded('KITCHEN_FINALIZATION_INVALID')
        opened = self.command('/reopen', dict(branch_id=real_fixtures.BRANCH,
            business_date=real_fixtures.DAY, expected_version=2, reason='Recheck restored kitchen facts'))
        self.assertEqual(opened.status_code, 200, opened.text)
        closed = self.close(version=3, declaration=None)
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertNotEqual(closed.json()['finalization']['id'], first['finalization']['id'])
        self.assertEqual(self.report()['totals']['waste_portions'], 2)
        self.assertEqual(self.storage_counts()['stock_movements'], 0)

    def test_real_source_and_sealed_kitchen_context_changes_are_excluded(self):
        self.measured_close()
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'fixture').mapping_version = 'changed-test-mapping'
        self.assert_excluded('KITCHEN_FINALIZATION_INVALID')
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'fixture').mapping_version = real_fixtures.SOURCE['mapping_version']
            closure = db.get(DayClosure, ('fixture', real_fixtures.BRANCH, real_fixtures.DAY))
            lines = copy.deepcopy(closure.lines)
            lines[0]['kitchen'].update(waste_portions=1, leftover_portions=4)
            closure.lines = lines
        self.assert_excluded('KITCHEN_FINALIZATION_INVALID')

    def test_legacy_without_evidence_still_requires_matching_recorded_origin(self):
        self.draft(kitchen=kitchen(staff_portions=2))
        with self.factory.begin() as db:
            # Materialize a pre-migration closure, which never had a seal.
            closure = db.get(DayClosure, ('fixture', real_fixtures.BRANCH, real_fixtures.DAY))
            closure.status = 'closed'; closure.version = 2
            insert_rows(db, 'fixture', 'daily_sales', day_close.sales_rows(closure, self.rows['meals'], 'REAL'))
        self.assertEqual(self.report()['coverage']['measured_meal_days'], 1)
        with self.factory.begin() as db:
            record = db.scalar(select(Record).where(Record.organization_id == 'fixture', Record.kind == 'daily_sales'))
            record.data = dict(record.data, data_origin='SYNTHETIC')
        self.assert_excluded('DATA_ORIGIN_MISMATCH')

    def test_default_range_includes_today_after_close_and_reopen_without_shifting_demo(self):
        self.assertEqual(self.report(defaults=True)['date_to'], '2026-06-02')
        self.measured_close()
        closed = self.report(defaults=True)
        self.assertEqual((closed['date_from'], closed['date_to']), ('2026-05-28', real_fixtures.DAY))
        self.assertEqual(closed['totals']['waste_portions'], 2)
        opened = self.command('/reopen', dict(branch_id=real_fixtures.BRANCH,
            business_date=real_fixtures.DAY, expected_version=2, reason='Generated kitchen recheck'))
        self.assertEqual(opened.status_code, 200, opened.text)
        draft = self.report(defaults=True)
        self.assertEqual(draft['date_to'], real_fixtures.DAY)
        self.assertEqual(draft['coverage']['draft_days'], 1)
        self.assertIsNone(draft['totals'])


if __name__ == '__main__':
    unittest.main()
