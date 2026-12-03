"""Receipt, price evidence, and as-of comparisons through the stock HTTP workflow."""
from copy import deepcopy
from decimal import Decimal
import unittest

from sqlalchemy import func, select, text

from apps.api.db import Audit, Organization, OrganizationSource, Record, StockCommandReceipt, StockLedger, StockMovement
from apps.api.importing import insert_rows
from apps.api.stock import fingerprint
import test_stock_api as fixture


class ReceiptPriceApiTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    open = fixture.StockApiTests.open
    post_preview = fixture.StockApiTests.post_preview
    movement = fixture.StockApiTests.movement

    def receipt(self, document, version, day, price=None, supplier=None, quantity='2'):
        body = self.movement(expected_version=version, source_reference=document, business_date=day)
        line = body['lines'][0]
        line['quantity'] = quantity
        if price is not None:
            line['unit_cost_kzt'] = price
        if supplier is not None:
            body['supplier_name'] = supplier
        return body

    def preview(self, body, actor='Amanager'):
        return self.client(actor).post('/api/v1/stock/movements/preview', json=body)

    def committed(self, body, key):
        return self.post_preview('/stock/movements', body, key)

    def history_response(self, day='2026-01-04', actor='Amanager', branch='001', **filters):
        return self.client(actor).get('/api/v1/stock/purchase-prices',
            params={'branch_id': branch, 'as_of': day, **filters})

    def history(self, *args, **kwargs):
        response = self.history_response(*args, **kwargs)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def assert_no_movements(self):
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)), 0)
            self.assertEqual(db.scalar(select(StockLedger.version)), 1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(
                Audit.action == 'stock.movement_posted')), 0)

    def test_preview_binds_price_and_idempotent_retry_has_one_observation(self):
        self.open()
        body = self.receipt('invoice-1', 1, '2026-01-01', '125.75', 'market-01', '2.5')
        preview = self.preview(body)
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assert_no_movements()
        request = dict(body, expected_fingerprint=preview.json()['preview_fingerprint'])
        headers = {'Idempotency-Key': 'paid-receipt-1'}
        path = '/api/v1/stock/movements'
        modified = deepcopy(request)
        modified['lines'][0]['unit_cost_kzt'] = '126.00'
        self.assertEqual(self.client().post(path, headers=headers, json=modified).status_code, 409)
        self.assert_no_movements()
        posted = self.client().post(path, headers=headers, json=request)
        self.assertEqual(posted.status_code, 200, posted.text)
        replayed = self.client().post(path, headers=headers, json=request)
        self.assertEqual(replayed.status_code, 200, replayed.text)
        self.assertEqual(replayed.json(), posted.json())
        self.assertEqual(self.client().post(path, headers=headers, json=modified).status_code, 409)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)), 1)
            self.assertEqual(db.scalar(select(StockLedger.version)), 2)
        observations = self.history()['items']
        self.assertEqual(len(observations), 1)
        self.assertEqual(observations[0]['movement_id'], posted.json()['movement_id'])
        self.assertIsInstance(observations[0]['unit_cost_kzt'], str)
        self.assertEqual(Decimal(observations[0]['unit_cost_kzt']), Decimal('125.75'))
        self.assertEqual(observations[0]['supplier_name'], 'market-01')

    def test_pre_upgrade_unpriced_receipt_can_recover_its_original_response(self):
        self.open()
        body = self.movement()
        old_fingerprint = '7' * 64
        old_command = dict(operation='movement', **body, reverses_id=None, recipe_usage=None,
                           expected_fingerprint=old_fingerprint)
        old_response = {'movement_id': 'legacy-movement', 'version': 2, 'status': 'posted'}
        with self.factory.begin() as db:
            ledger_id = db.scalar(select(StockLedger.id))
            db.add(StockCommandReceipt(id='legacy-receipt', ledger_id=ledger_id, actor_id='Amanager',
                organization_id='A', key='legacy-retry', payload_hash=fingerprint(old_command), response=old_response))
        replay = self.client().post('/api/v1/stock/movements', headers={'Idempotency-Key':'legacy-retry'},
            json=dict(body, expected_fingerprint=old_fingerprint))
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(replay.json(), old_response)
        self.assert_no_movements()

    def test_invalid_price_on_later_line_cannot_book_any_part_of_receipt(self):
        self.open()
        original = self.receipt('mixed-invalid', 1, '2026-01-01', '10.30', 'supplier-01')
        for invalid in ('-20', 'NaN', 'Infinity', 12.45, '1000000000000', '1.005', '1e1'):
            with self.subTest(price=invalid):
                body = deepcopy(original)
                body['lines'].append(dict(body['lines'][0], lot_id='second-lot', unit_cost_kzt=invalid))
                self.assertEqual(self.preview(body).status_code, 422)
                self.assert_no_movements()

    def test_supplier_or_paid_price_cannot_be_recorded_as_waste_or_adjustment(self):
        self.open()
        for kind in ('waste', 'adjustment'):
            for price, supplier in (('25.10', None), (None, 'local-market')):
                with self.subTest(kind=kind, price=price, supplier=supplier):
                    body = self.receipt('not-a-purchase', 1, '2026-01-01', price, supplier) | {'kind': kind}
                    self.assertEqual(self.preview(body).status_code, 422)
        self.assert_no_movements()

    def test_read_write_roles_tenant_and_branch_isolation(self):
        self.open()
        body = self.receipt('private-invoice-A', 1, '2026-01-01', '425.50', 'supplier-A')
        self.assertEqual(self.preview(body, 'Aanalyst').status_code, 403)
        self.post_preview('/stock/movements', body, 'warehouse-1', actor='Awarehouse')
        visible = self.history_response(actor='Aanalyst')
        self.assertEqual(visible.status_code, 200, visible.text)
        self.assertIn('private-invoice-A', visible.text)
        foreign = self.history_response(actor='Bmanager')
        self.assertEqual(foreign.status_code, 200, foreign.text)
        for private in ('private-invoice-A', 'supplier-A', '425.5'):
            self.assertNotIn(private, foreign.text)
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'branches', [dict(branch_id='002', branch_name='Second scope', data_origin='SYNTHETIC')])
        self.assertEqual(self.history_response(branch='002').status_code, 403)
        self.assertEqual(self.history_response(day='2026-02-30').status_code, 422)
        path = '/api/v1/stock/movements/preview'
        self.assertEqual(self.client().post(path, headers={'X-CSRF-Token':'incorrect'}, json=body).status_code, 403)

    def test_real_test_source_survives_in_history_and_attestation_stays_private(self):
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='receipt-test', mapping_version='v1',
                branch_id='001', authorization_reference='private-source-attestation', purpose='test_fixture', actor_id='Amanager'))
            for record in db.scalars(select(Record).where(Record.organization_id == 'A')):
                record.data = dict(record.data, data_origin='REAL')
        self.open()
        self.committed(self.receipt('test-invoice', 1, '2026-01-01', '1.25', '01'), 'real-test-key')
        result = self.history_response()
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIn('"REAL"', result.text)
        self.assertIn('"TEST"', result.text)
        self.assertNotIn('private-source-attestation', result.text)

    def test_history_compares_same_supplier_and_preserves_effective_date_after_reversal(self):
        self.open()
        self.committed(self.receipt('opening-invoice', 1, '2026-01-01', '100.25', 'supplier-A'), 'price-1')
        self.committed(self.receipt('other-market', 2, '2026-01-02', '150.00', 'supplier-B'), 'price-2')
        third = self.committed(self.receipt('higher-price', 3, '2026-01-03', '120.30', 'supplier-A'), 'price-3')
        expected_day3 = self.history('2026-01-03', ingredient_id='0007')
        rows = {r['source_reference']:r for r in expected_day3['items']}
        self.assertEqual(set(rows), {'opening-invoice','other-market','higher-price'})
        for name in ('opening-invoice','other-market'):
            self.assertIsNone(rows[name]['previous_unit_cost_kzt'])
            self.assertIsNone(rows[name]['change_pct'])
        higher = rows['higher-price']
        self.assertEqual(Decimal(higher['previous_unit_cost_kzt']), Decimal('100.25'))
        self.assertEqual(Decimal(str(higher['change_pct'])), Decimal('20'))
        self.assertEqual((higher['ingredient_id'], higher['unit'], higher['lot_id']), ('0007','kg','lot01'))
        self.assertEqual(self.history('2025-12-31')['items'], [])
        self.assertEqual({r['source_reference'] for r in self.history('2026-01-02')['items']},
                         {'opening-invoice','other-market'})
        self.committed(self.movement(kind='reversal', lines=None, reverses_id=third['movement_id'],
            source_reference='cancel-higher-price', business_date='2026-01-04', expected_version=4), 'cancel-price')
        self.assertEqual(self.history('2026-01-03', ingredient_id='0007')['items'], expected_day3['items'])
        self.assertEqual({r['source_reference'] for r in self.history('2026-01-04')['items']},
                         {'opening-invoice','other-market'})
        self.assertEqual([r['source_reference'] for r in self.history('2026-01-04',supplier_name='supplier-A')['items']],
                         ['opening-invoice'])

    def test_unknown_supplier_and_unpriced_receipts_stay_unknown_and_zero_is_distinct(self):
        self.open()
        fixtures = [('legacy', None, None), ('anonymous', '40', None), ('anonymous-too', '42', None),
                    ('free', '0', 'known'), ('ordinary', '21', 'known')]
        for index, (name, price, supplier) in enumerate(fixtures, 1):
            self.committed(self.receipt(name, index, '2026-01-01', price, supplier), 'key-'+name)
        rows = {r['source_reference']:r for r in self.history()['items']}
        self.assertEqual(set(rows), {name for name, _, _ in fixtures})
        self.assertIsNone(rows['legacy']['unit_cost_kzt'])
        self.assertIsNone(rows['anonymous-too']['supplier_name'])
        self.assertIsNone(rows['anonymous-too']['previous_unit_cost_kzt'])
        self.assertEqual(Decimal(rows['free']['unit_cost_kzt']), Decimal(0))
        self.assertEqual(Decimal(rows['ordinary']['previous_unit_cost_kzt']), Decimal(0))
        self.assertIsNone(rows['ordinary']['change_pct'])

    def test_pagination_preserves_history_and_baseline_from_previous_page(self):
        self.open()
        for index, price in enumerate(('85.21','85.22','85.23'), 1):
            self.committed(self.receipt(f'page-{index}', index, f'2026-01-0{index}', price, '001'), f'page-key-{index}')
        full = self.history()
        paged, cursor = [], None
        for _ in range(3):
            options = {'cursor':cursor} if cursor is not None else {}
            page = self.history(limit=1,**options)
            self.assertEqual(page['total'],3)
            self.assertEqual(len(page['items']),1)
            paged += page['items']
            cursor = page['next_cursor']
        self.assertIsNone(cursor)
        self.assertEqual(paged, full['items'])

    def test_multiple_lot_prices_on_one_invoice_are_never_an_ordered_time_series(self):
        self.open()
        self.committed(self.receipt('uniform',1,'2026-01-01','20','supplier'), 'uniform-key')
        mixed = self.receipt('split-price',2,'2026-01-02','23','supplier')
        mixed['lines'].append(dict(mixed['lines'][0],lot_id='lot02',unit_cost_kzt='27'))
        self.committed(mixed,'split-key')
        self.committed(self.receipt('after-split',3,'2026-01-03','24','supplier'), 'after-key')
        rows = self.history()['items']
        split = [r for r in rows if r['source_reference']=='split-price']
        self.assertEqual([r['lot_id'] for r in split],['lot01','lot02'])
        self.assertEqual([Decimal(r['previous_unit_cost_kzt']) for r in split],[Decimal('20')]*2)
        after = next(r for r in rows if r['source_reference']=='after-split')
        self.assertIsNone(after['previous_unit_cost_kzt'])
        self.assertIsNone(after['change_pct'])

    def test_manager_can_trace_recipe_cost_back_to_a_posted_receipt(self):
        self.open()
        query = '/api/v1/cost-insights?branch_id=001&recipe_date=2026-01-01&price_basis=last_receipt'
        target = query + '&ingredient_cost_target_pct=2.52'
        before = self.client().get(query)
        self.assertEqual(before.status_code,200,before.text)
        self.assertIsNone(before.json()['meals'][0]['estimated_ingredient_cost_kzt'])
        self.assertEqual(self.client().get(target).json()['meals'][0]['ingredient_cost_target']['status'], 'unknown')
        receipt = self.committed(self.receipt('invoice-recipe-01',1,'2026-01-01','125.75','bazaar'), 'recipe-paid')
        meal = self.client().get(query).json()['meals'][0]
        # 0.1 kg net / 0.5 yield * 125.75 KZT/kg = 25.15 KZT per serving.
        self.assertEqual(meal['estimated_ingredient_cost_kzt'],'25.15')
        self.assertEqual(meal['ingredients'][0]['receipt']['movement_id'],receipt['movement_id'])
        self.assertIsNone(meal['ingredients'][0]['offer'])
        targeted = self.client().get(target).json()['meals'][0]
        self.assertEqual(targeted['ingredients'][0]['receipt']['movement_id'], receipt['movement_id'])
        self.assertEqual(targeted['ingredient_cost_target'], dict(status='within', allowed_ingredient_cost_kzt='25.20',
                         remaining_ingredient_budget_kzt='0.05', minimum_menu_price_kzt='998.02'))
        reversal = self.movement(kind='reversal',expected_version=2,lines=None,reverses_id=receipt['movement_id'],
                                 source_reference='cancel-invoice-recipe')
        self.committed(reversal,'cancel-recipe-paid')
        self.assertIsNone(self.client().get(query).json()['meals'][0]['estimated_ingredient_cost_kzt'])
        self.assertEqual(self.client().get(target).json()['meals'][0]['ingredient_cost_target'], dict(status='unknown',
                         allowed_ingredient_cost_kzt='25.20', remaining_ingredient_budget_kzt=None, minimum_menu_price_kzt=None))

    def test_price_record_failure_rolls_back_receipt_before_retry(self):
        if self.app.state.engine.dialect.name != 'sqlite':
            self.skipTest('Controlled SQLite trigger failure')
        self.open()
        body = self.receipt('atomic-invoice',1,'2026-01-01','25.25','supplier')
        reviewed = self.preview(body)
        self.assertEqual(reviewed.status_code,200,reviewed.text)
        request = dict(body,expected_fingerprint=reviewed.json()['preview_fingerprint'])
        with self.factory.begin() as db:
            db.execute(text("CREATE TRIGGER injected_price_failure BEFORE INSERT ON stock_receipt_prices "
                            "BEGIN SELECT RAISE(ABORT, 'controlled failure'); END"))
        path, headers = '/api/v1/stock/movements', {'Idempotency-Key':'atomic-invoice-key'}
        self.assertEqual(self.client().post(path, json=request, headers=headers).status_code,409)
        self.assert_no_movements()
        self.assertEqual(self.history()['items'],[])
        with self.factory.begin() as db:
            db.execute(text('DROP TRIGGER injected_price_failure'))
        retry = self.client().post(path, json=request, headers=headers)
        self.assertEqual(retry.status_code,200,retry.text)
        self.assertEqual(self.history()['items'][0]['movement_id'],retry.json()['movement_id'])
