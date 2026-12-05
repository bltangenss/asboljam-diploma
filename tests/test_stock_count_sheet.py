"""Printed worksheets contain complete lot identities, never book quantities."""
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from threading import Event
from unittest.mock import patch
import csv
import unittest

from sqlalchemy import delete, func, select

from apps.api import stock_count_sheet as sheet
from apps.api.db import Audit, ImportEvidence, Organization, OrganizationSource, Record, RecordRevision, StockMovement
from apps.api.importing import SCHEMAS, insert_rows, rows_for
import test_stock_api as fixture


class CountSheetTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client

    def read(self, actor='Amanager', branch='001', day='2026-01-01', expected=200):
        response = self.client(actor).get('/api/v1/stock/count-sheet', params=dict(branch_id=branch, snapshot_date=day))
        self.assertEqual(response.status_code, expected, response.text)
        return response.json()

    def add(self, rows):
        with self.factory.begin() as db:
            base = rows_for(db, 'A', 'inventory_lots')[0]
            insert_rows(db, 'A', 'inventory_lots', [base | r for r in rows])

    def test_all_scoped_lots_across_several_catalogue_pages_including_expired_zero(self):
        self.add([dict(lot_id=f'{i:04}', on_hand_qty='0' if i % 2 else '98765.432198765',
                       expiry_date='2025-12-31' if i % 2 else '2026-01-01') for i in range(205)]
                 + [dict(lot_id='wrong-date', snapshot_date='2025-12-30'), dict(lot_id='wrong-branch', branch_id='002')])
        with self.factory.begin() as db:
            rice = rows_for(db, 'A', 'ingredients')[0]
            insert_rows(db, 'A', 'ingredients', [dict(rice, ingredient_id='0008', ingredient_name='Тұздық', unit='L')])
            lot = rows_for(db, 'A', 'inventory_lots')[0]
            insert_rows(db, 'A', 'inventory_lots', [dict(lot, ingredient_id='0008', lot_id='0001', unit='L')])
        self.client()
        def totals():
            with self.factory() as db:
                return [db.scalar(select(func.count()).select_from(t)) for t in (Audit, Record, RecordRevision, StockMovement)]
        before = totals()
        report = self.read()
        self.assertEqual(report['total'], 207)
        self.assertEqual(report['public_context'], dict(organization_id='A', branch_id='001', data_origin='SYNTHETIC', usage_mode='DEMO', source=None))
        self.assertEqual(report['items'][0], dict(ingredient_id='0007', ingredient_name='Fixture rice', lot_id='0001', expiry_date='2025-12-31', unit='kg'))
        self.assertEqual(report['items'][-1]['unit'], 'L')
        for r in report['items']:
            self.assertEqual(set(r), {'ingredient_id', 'ingredient_name', 'lot_id', 'expiry_date', 'unit'})
        self.assertNotIn('98765', str(report)); self.assertNotIn('wrong-', str(report))
        self.assertEqual(before, totals())

    def test_empty_wrong_day_roles_tenant_api_scope_and_cap(self):
        self.add([dict(lot_id='only-A')])
        for role in ('Aadmin', 'Amanager', 'Awarehouse', 'Aanalyst'):
            self.assertEqual(self.read(role)['total'], 2)
        self.assertEqual(self.read('Bwarehouse')['total'], 1)
        self.assertEqual(self.read(branch='002', expected=403)['detail']['code'], 'BRANCH_FORBIDDEN')
        self.assertEqual(self.read(day='2026-02-30', expected=422)['detail']['code'], 'STOCK_DATE_INVALID')
        self.assertEqual(self.read(day='2025-12-30')['items'], [])
        self.add([dict(lot_id=f'CAP-{i}') for i in range(998)])
        self.assertEqual(self.read()['total'], 1000)
        self.add([dict(lot_id='over-limit')])
        self.assertEqual(self.read(expected=422)['detail']['code'], 'STOCK_COUNT_SHEET_TOO_LARGE')
        self.assertEqual(self.client().post('/api/v1/stock/count-sheet', json={}).status_code, 405)

    def test_inconsistent_unit_reference_or_origin_fails_without_partial_rows(self):
        with self.factory.begin() as db:
            row = db.scalar(select(Record).filter_by(organization_id='A', kind='ingredients'))
            row.data = dict(row.data, unit='L')
        self.assertEqual(self.read(expected=409)['detail']['code'], 'STOCK_COUNT_SHEET_UNVERIFIED')
        with self.factory.begin() as db:
            row = db.scalar(select(Record).filter_by(organization_id='A', kind='ingredients'))
            row.data = dict(row.data, unit='kg', data_origin='REAL')
        self.assertEqual(self.read(expected=409)['detail']['code'], 'STOCK_COUNT_SHEET_UNVERIFIED')

    def real(self):
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='counter', branch_id='001', mapping_version='v1',
                   authorization_reference='private-test-permission', purpose='test_fixture', actor_id='Aadmin'))
            material, lot = (rows_for(db, 'A', k)[0] for k in ('ingredients', 'inventory_lots'))
            db.execute(delete(Record).where(Record.organization_id == 'A', Record.kind.in_(['ingredients', 'inventory_lots'])))
            for rec in db.scalars(select(Record).filter_by(organization_id='A')):
                rec.data = dict(rec.data, data_origin='REAL')
        return dict(material, data_origin='REAL'), dict(lot, data_origin='REAL')

    def publish(self, kind, row):
        stream = StringIO(newline='')
        writer = csv.DictWriter(stream, fieldnames=SCHEMAS[kind].split())
        writer.writeheader(); writer.writerow(row)
        c = self.client('Aadmin')
        preview = c.post('/api/v1/imports/preview', json=dict(kind=kind, csv_text=stream.getvalue(),
            source=dict(source_id='counter', mapping_version='v1')))
        self.assertEqual(preview.status_code, 200, preview.text)
        batch = preview.json()
        self.assertTrue(batch['can_commit'], batch)
        self.assertEqual(c.post('/api/v1/imports/' + batch['id'] + '/commit').status_code, 200)
        return batch['id']

    def test_real_imports_are_attested_per_ingredient_and_per_lot_and_private_fields_do_not_leave_api(self):
        material, lot = self.real()
        batch_ids = [self.publish('ingredients', material), self.publish('inventory_lots', lot)]
        ready = self.read()
        self.assertEqual(ready['public_context']['usage_mode'], 'TEST')
        self.assertNotIn('private-test-permission', str(ready))
        self.assertEqual(ready['items'][0]['ingredient_id'], '0007')
        for batch_id in batch_ids:
            with self.factory.begin() as db:
                evidence = db.get(ImportEvidence, batch_id)
                original = evidence.source
                evidence.source = dict(original, source_contract=dict(original['source_contract'], authorization_reference='other'))
            denied = self.read(expected=409)
            self.assertEqual(denied['detail']['code'], 'STOCK_COUNT_SHEET_UNVERIFIED')
            self.assertNotIn('Fixture rice', str(denied))
            with self.factory.begin() as db:
                db.get(ImportEvidence, batch_id).source = original
        with self.factory.begin() as db:
            rec = db.scalar(select(Record).filter_by(organization_id='A', kind='ingredients'))
            rec.data = dict(rec.data, ingredient_name='Changed without evidence')
        self.assertEqual(self.read(expected=409)['detail']['code'], 'STOCK_COUNT_SHEET_UNVERIFIED')

    def test_legacy_real_lot_cannot_be_labelled_with_the_current_source(self):
        material, lot = self.real()
        self.publish('ingredients', material)
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'inventory_lots', [lot])
        self.assertEqual(self.read(expected=409)['detail']['code'], 'STOCK_COUNT_SHEET_UNVERIFIED')

    def test_sheet_sees_one_snapshot_while_a_real_source_registration_changes(self):
        material, lot = self.real()
        self.publish('ingredients', material)
        self.publish('inventory_lots', lot)
        self.client('Aanalyst')
        entered, resume = Event(), Event()
        verify = sheet._verify_real_records
        def paused(*args):
            entered.set()
            if not resume.wait(15):
                raise RuntimeError('source replacement timed out')
            return verify(*args)
        with patch.object(sheet, '_verify_real_records', side_effect=paused), ThreadPoolExecutor() as pool:
            old_read = pool.submit(self.read, 'Aanalyst')
            try:
                self.assertTrue(entered.wait(15))
                with self.factory.begin() as db:
                    db.get(OrganizationSource, 'A').mapping_version = 'replaced'
            finally:
                resume.set()
            self.assertEqual(old_read.result()['public_context']['source']['mapping_version'], 'v1')
        self.assertEqual(self.read(expected=409)['detail']['code'], 'STOCK_COUNT_SHEET_UNVERIFIED')
