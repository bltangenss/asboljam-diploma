"""An expanding pilot menu must not change a signed service day."""
from datetime import timedelta
import unittest
from unittest.mock import patch

from sqlalchemy import delete, select, update

from apps.api import day_close
from apps.api.db import DayClosure, DayFinalization, Idempotency, Organization, Record
from apps.api.importing import insert_rows
import test_day_finalization as real


class ArchiveMenuTests(unittest.TestCase):
    setUpClass = classmethod(real.DayFinalizationTests.setUpClass.__func__)
    setUp = real.DayFinalizationTests.setUp
    login = real.DayFinalizationTests.login
    command = real.DayFinalizationTests.command
    close = real.DayFinalizationTests.close

    def add_meal(self, meal_id):
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'meals', [{**self.rows['meals'][0], 'meal_id': meal_id,
                                                  'meal_name': 'Fixture ' + meal_id}])

    def view(self, day=real.DAY):
        response = self.client.get('/api/v1/day-close', params={'branch_id': real.BRANCH, 'business_date': day})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def losses(self):
        response = self.client.get('/api/v1/kitchen-losses', params={'branch_id': real.BRANCH,
                                   'date_from': real.DAY, 'date_to': real.DAY})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def close_lines(self, is_open, lines, *, day=real.DAY, declaration=real.DECLARATION):
        draft = self.command('', dict(branch_id=real.BRANCH, business_date=day, expected_version=0,
                                     is_open=is_open, lines=lines), method='PUT')
        self.assertEqual(draft.status_code, 200, draft.text)
        closed = self.close(day=day, declaration=declaration)
        self.assertEqual(closed.status_code, 200, closed.text)
        return self.view(day)

    def test_sold_and_not_offered_membership_survives_new_dish_and_reopen_allows_it(self):
        self.add_meal('skipped')
        sold = dict(meal_id='test-meal', state='sold', units_sold=2, available_portions=3,
                    stockout_flag=0, promo=0, price_kzt='1500', kitchen=dict(opening_portions=0,
                    prepared_portions=3, leftover_portions=0, staff_portions=0, waste_portions=1,
                    other_out_portions=0, waste_reason='overproduction'))
        before = self.close_lines(1, [sold, dict(meal_id='skipped', state='not_offered')])
        report = self.losses()
        self.assertEqual(report['totals']['waste_portions'], 1)
        self.add_meal('added-later')
        self.instant += timedelta(days=1)
        archive = self.view()
        self.assertEqual(self.losses(), report)
        self.assertEqual(archive['finalization'], before['finalization'])
        self.assertEqual(archive['completeness'], before['completeness'])
        self.assertEqual(archive['meals'], before['meals'])
        self.assertEqual(archive['menu_basis'], 'closure_lines')
        next_day = self.view('2026-06-04')
        self.assertEqual(next_day['menu_basis'], 'current_catalog')
        self.assertEqual(next_day['completeness']['unmarked'], ['added-later', 'skipped', 'test-meal'])
        reopened = self.command('/reopen', dict(branch_id=real.BRANCH, business_date=real.DAY,
                                                expected_version=2, reason='Explicit archive correction'))
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(reopened.json()['menu_basis'], 'current_catalog')
        self.assertEqual(reopened.json()['completeness']['unmarked'], ['added-later'])
        lines = [row['entry'] for row in before['meals']] + [dict(meal_id='added-later', state='not_offered')]
        draft = self.command('', dict(branch_id=real.BRANCH, business_date=real.DAY, expected_version=3,
                                      is_open=1, lines=lines), method='PUT')
        self.assertEqual(draft.status_code, 200, draft.text)
        reclosed = self.close(version=4, declaration=None)
        self.assertEqual(reclosed.status_code, 200, reclosed.text)
        self.assertEqual(reclosed.json()['completeness']['counts']['not_offered'], 2)
        self.assertNotEqual(reclosed.json()['finalization']['closure_sha256'], before['finalization']['closure_sha256'])

    def test_no_service_archive_keeps_only_recorded_zero_sales(self):
        self.add_meal('skipped')
        before = self.close_lines(0, [])
        self.assertEqual(len(before['meals']), 2)
        self.assertTrue(all(row['recorded']['is_open'] == 0 for row in before['meals']))
        self.add_meal('added-later')
        archive = self.view()
        self.assertEqual(archive['menu_basis'], 'closure_zero_sales')
        self.assertEqual(archive['completeness'], before['completeness'])
        self.assertEqual(archive['meals'], before['meals'])

    def test_unchanged_legacy_zero_from_close_receipt_ignores_later_sales_and_catalog(self):
        # This fixture reproduces a pre-seal store: the close receipt survived and all its rows
        # were unchanged, so no new import batch or revisions can be used to rebuild the menu.
        stored = {'date': real.DAY, 'branch_id': real.BRANCH, 'is_open': 0, 'units_sold': 0,
                  'available_portions': 0, 'stockout_flag': 0, 'promo': 0, 'price_kzt': '1500', 'data_origin': 'REAL'}
        zero = {**stored, 'meal_id': 'test-meal'}
        with self.factory.begin() as db:
            db.add(DayClosure(organization_id='fixture', branch_id=real.BRANCH, business_date=real.DAY,
                data_origin='REAL', version=2, status='closed', is_open=0, lines=[], created_by='manager',
                updated_by='manager', closed_by='manager', batch_ids=[]))
            receipt = dict(branch_id=real.BRANCH, business_date=real.DAY, version=2, status='closed',
                           is_open=0, data_origin='REAL', meals=[dict(meal_id='test-meal', recorded=zero)],
                           recorded_counts=dict(inserted=0, updated=0, unchanged=1))
            db.add(Idempotency(id='legacy-close', organization_id='fixture', actor_id='manager', key='close',
                               payload_hash='fixture-hash', response=receipt))
            insert_rows(db, 'fixture', 'daily_sales', [zero])
        self.add_meal('added-later')
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'daily_sales', [{**stored, 'meal_id': 'added-later'}])
        archive = self.view()
        self.assertEqual(archive['menu_basis'], 'closure_zero_sales')
        self.assertEqual([row['meal_id'] for row in archive['meals']], ['test-meal'])
        self.assertEqual(archive['meals'][0]['recorded'], zero)
        # A missing/foreign receipt never falls back to present-day sales, even if all are zero.
        with self.factory.begin() as db:
            db.execute(update(Idempotency).where(Idempotency.id == 'legacy-close').values(organization_id='other'))
        unknown = self.view()
        self.assertEqual((unknown['status'], unknown['menu_basis'], unknown['meals']), ('closed', 'unavailable', []))
        self.assertIsNone(unknown['completeness']['counts']['meals'])
        self.assertFalse(unknown['completeness']['complete'])

    def test_synthetic_fixed_scenario_zero_menu_is_recovered_from_real_close_response(self):
        day = '2026-01-01'
        with self.factory.begin() as db:
            db.get(Organization, 'fixture').data_policy = 'synthetic_only'
            for item in db.scalars(select(Record).where(Record.organization_id == 'fixture')):
                item.data = {**item.data, 'data_origin': 'SYNTHETIC'}
        archive = self.close_lines(0, [], day=day, declaration=None)
        self.assertIsNone(archive['finalization'])
        self.assertEqual(archive['menu_basis'], 'closure_zero_sales')
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'meals', [{**self.rows['meals'][0], 'meal_id': 'added-later',
                                                  'data_origin': 'SYNTHETIC'}])
        self.assertEqual(self.view(day), archive)

    def test_corrupt_seal_never_falls_back_and_removed_catalog_entry_retains_historical_id(self):
        self.close_lines(0, [])
        with self.factory.begin() as db:
            db.execute(delete(Record).where(Record.organization_id == 'fixture', Record.kind == 'meals'))
        archive = self.view()
        self.assertEqual(archive['menu_basis'], 'closure_zero_sales')
        self.assertEqual((archive['meals'][0]['meal_id'], archive['meals'][0]['meal_name']), ('test-meal', None))
        self.assertEqual(archive['meals'][0]['recorded']['units_sold'], 0)
        with self.factory.begin() as db:
            db.execute(update(DayFinalization).where(DayFinalization.id == archive['finalization']['id']).values(sealed_sales=[]))
        damaged = self.view()
        self.assertEqual((damaged['menu_basis'], damaged['meals']), ('unavailable', []))
        self.assertIsNone(damaged['completeness']['counts']['meals'])

    def test_reopen_during_archive_read_sees_one_closure_version(self):
        before = self.close_lines(0, [])
        menu = day_close._menu
        reopened = []

        def reopen_once(db, organization_id):
            if not reopened:
                reopened.append(True)
                result = self.command('/reopen', dict(branch_id=real.BRANCH, business_date=real.DAY,
                                                      expected_version=2, reason='Explicit concurrent correction'))
                self.assertEqual(result.status_code, 200, result.text)
            return menu(db, organization_id)

        with patch.object(day_close, '_menu', side_effect=reopen_once):
            archive = self.view()
        self.assertEqual(reopened, [True])
        self.assertEqual(archive, before)
        self.assertEqual(self.view()['status'], 'draft')
