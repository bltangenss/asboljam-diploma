"""Supplier terms stay tenant-scoped and atomic through the standard append import."""
import csv
from decimal import Decimal
from io import StringIO
import unittest

from sqlalchemy import event, select

from apps.api.db import Organization, OrganizationSource, Record
from apps.api.importing import SCHEMAS, insert_rows
import test_stock_api as fixture


class SupplierCatalogEntryTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    source = dict(source_id='fixture-local', mapping_version='entry-v1')

    def preview(self, kind, records, *, actor='Aadmin', source=None):
        stream = StringIO(newline='')
        writer = csv.writer(stream)
        writer.writerow(SCHEMAS[kind].split())
        writer.writerows(records)
        body = {'kind': kind, 'mode': 'append', 'csv_text': stream.getvalue(), 'source': source or self.source}
        return self.client(actor).post('/api/v1/imports/preview', json=body)

    def commit(self, batch, key, actor='Aadmin'):
        return self.client(actor).post('/api/v1/imports/' + batch['id'] + '/commit', headers={'Idempotency-Key': key})

    def real(self):
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', **self.source, branch_id='001',
                                      authorization_reference='private-test-only', purpose='test_fixture', actor_id='test'))
            for row in db.scalars(select(Record).filter_by(organization_id='A')):
                row.data = dict(row.data, data_origin='REAL')

    def catalog(self, kind, actor='Aadmin', **params):
        return self.client(actor).get('/api/v1/' + kind, params={'branch_id': '001', **params})

    def test_source_role_commit_replay_min_max_lead_and_existing_key_conflict(self):
        self.real()
        supplier = ['00081', 'Сынақ, "Поставка"', 2, 'REAL']
        offer = ['00081', '0007', '2.500', '125.50', 2, 8, 0, 'REAL']
        for role in ('Amanager', 'Aanalyst', 'Awarehouse'):
            for kind, data in (('suppliers', supplier), ('supplier_offers', offer)):
                self.assertEqual(self.preview(kind, [data], actor=role).status_code, 403)
        denied = self.preview('suppliers', [supplier], source=dict(self.source, mapping_version='other'))
        self.assertEqual(denied.json()['detail']['code'], 'SOURCE_PROFILE_MISMATCH')
        preview = self.preview('suppliers', [supplier]).json()
        self.assertTrue(preview['can_commit'])
        self.assertEqual(self.catalog('suppliers').json()['total'], 0)
        self.assertEqual(self.commit(preview, 'other-org', 'Badmin').status_code, 404)
        receipt = self.commit(preview, 'supplier-add')
        self.assertEqual(receipt.status_code, 200, receipt.text)
        self.assertEqual(self.commit(preview, 'supplier-add').json(), receipt.json())
        self.assertEqual(self.catalog('suppliers', 'Badmin').json()['total'], 0)
        self.assertEqual(self.catalog('suppliers', branch_id='002').status_code, 403)
        invalid = self.preview('supplier_offers', [offer, ['00081', 'missing', '2.5', '125.50', 9, 8, 0, 'REAL']]).json()
        self.assertFalse(invalid['can_commit'])
        self.assertIn('MOQ_EXCEEDS_MAX', [item['code'] for item in invalid['errors']])
        self.assertEqual(self.commit(invalid, 'invalid-mixed').status_code, 422)
        self.assertEqual(self.catalog('supplier_offers').json()['total'], 0)
        unknown_item = self.preview('supplier_offers', [['00081', '0009', '1', '1', 1, 2, 0, 'REAL']]).json()
        self.assertIn('UNKNOWN_REFERENCE', [item['code'] for item in unknown_item['errors']])
        correct = self.preview('supplier_offers', [offer]).json()
        repriced = list(offer)
        repriced[3] = '400'
        concurrent = self.preview('supplier_offers', [repriced]).json()
        self.assertTrue(concurrent['can_commit'])
        made = self.commit(correct, 'exact-offer')
        self.assertEqual(made.status_code, 200, made.text)
        self.assertEqual(self.commit(correct, 'exact-offer').json(), made.json())
        conflicting = self.commit(concurrent, 'concurrent-reprice')
        self.assertEqual((conflicting.status_code, conflicting.json()['detail']['code']), (409, 'DUPLICATE_CONFLICT'))
        conflict_preview = self.preview('supplier_offers', [repriced]).json()
        self.assertFalse(conflict_preview['can_commit'])
        self.assertEqual(conflict_preview['counts']['conflicting'], 1)
        self.assertIn('Анықтамалықтағы', conflict_preview['errors'][0]['message'])
        saved, = self.catalog('supplier_offers').json()['items']
        self.assertEqual((saved['supplier_id'], saved['ingredient_id'], saved['pack_qty'], saved['unit_cost_kzt'],
                          saved['unit'], saved['min_packs'], saved['max_packs'], saved['lead_time_days']),
                         ('00081', '0007', '2.500', '125.50', 'kg', 2, 8, 0))
        self.assertEqual(Decimal(saved['pack_qty']) * Decimal(saved['unit_cost_kzt']), Decimal('313.75'))
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'A').mapping_version = 'entry-v2'
        self.assertEqual(self.commit(correct, 'exact-offer').json()['detail']['code'], 'SOURCE_CONTEXT_CHANGED')

    def test_paged_catalogue_covers_all_ids_without_a_supplier_offers_query_per_row(self):
        with self.factory.begin() as db:
            suppliers = [dict(supplier_id=f'{i:04}', supplier_name=f'Fixture {i}', lead_time_days=0,
                              data_origin='SYNTHETIC') for i in reversed(range(205))]
            insert_rows(db, 'A', 'suppliers', suppliers)
            insert_rows(db, 'A', 'supplier_offers', [dict(supplier_id=row['supplier_id'], ingredient_id='0007',
                pack_qty='0.5', unit_cost_kzt='1.25', min_packs=0, max_packs=2, lead_time_days=0,
                data_origin='SYNTHETIC') for row in suppliers])
            ingredient = db.scalar(select(Record.data).filter_by(organization_id='A', kind='ingredients'))
            insert_rows(db, 'A', 'ingredients', [dict(ingredient, ingredient_id=f'I{i:04}') for i in reversed(range(201))])
        self.client('Aadmin')
        statements = []
        def count(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith('SELECT'):
                statements.append(statement)
        engine = self.app.state.engine
        event.listen(engine, 'before_cursor_execute', count)
        self.addCleanup(event.remove, engine, 'before_cursor_execute', count)
        self.assertEqual(self.catalog('suppliers', limit=1).status_code, 200)
        one_supplier_queries = len(statements)
        statements.clear()
        first = self.catalog('suppliers', limit=200, cursor=0).json()
        self.assertEqual(len(statements), one_supplier_queries)
        self.assertEqual((first['total'], first['next_cursor']), (205, '200'))
        other = self.catalog('suppliers', limit=200, cursor=int(first['next_cursor'])).json()
        self.assertIsNone(other['next_cursor'])
        rows = first['items'] + other['items']
        self.assertEqual([r['supplier_id'] for r in rows], [f'{i:04}' for i in range(205)])
        self.assertTrue(all(len(r['offers']) == 1 and r['offers'][0]['supplier_id'] == r['supplier_id'] for r in rows))
        first = self.catalog('ingredients', limit=200).json()
        tail = self.catalog('ingredients', limit=200, cursor=int(first['next_cursor'])).json()
        self.assertEqual(first['total'], 202)
        self.assertIsNone(tail['next_cursor'])
        self.assertEqual([r['ingredient_id'] for r in first['items'] + tail['items']], ['0007', *[f'I{i:04}' for i in range(201)]])

    def test_supplier_listing_rejects_nested_terms_from_a_different_origin(self):
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'suppliers', [dict(supplier_id='0001', supplier_name='Test',
                lead_time_days=0, data_origin='SYNTHETIC')])
            insert_rows(db, 'A', 'supplier_offers', [dict(supplier_id='0001', ingredient_id='0007', pack_qty='1',
                unit_cost_kzt='200', min_packs=0, max_packs=3, lead_time_days=0, data_origin='REAL')])
        invalid = self.catalog('suppliers')
        self.assertEqual(invalid.status_code, 409)
        self.assertEqual(invalid.json()['detail']['code'], 'DATA_ORIGIN_MISMATCH')
