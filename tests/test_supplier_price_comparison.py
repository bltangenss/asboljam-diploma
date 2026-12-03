"""Supplier price comparisons from posted documents, including receipts with missing prices."""

from copy import deepcopy
from decimal import Decimal, ROUND_HALF_UP
import unittest
from unittest.mock import patch

from sqlalchemy import func, insert, select

from apps.api import supplier_price_comparison as prices
from apps.api.db import Audit, OrganizationSource, Record, StockLedger, StockMovement, StockReceiptPrice
import test_stock_order_receipts as fixture


class SupplierPriceComparisonTests(unittest.TestCase):
    base = fixture.StockOrderReceiptTests
    setUp = base.setUp
    real = base.real
    open = base.open
    client = base.client
    movement = base.movement
    receipt = base.receipt
    post_preview = base.post_preview
    day = base.day

    def get(self, actor='Awarehouse', **kwargs):
        return self.client(actor).get(
            '/api/v1/stock/supplier-price-comparison',
            params={'branch_id': '001', 'ingredient_id': '0007', 'as_of': '2026-01-07', 'days': 7, **kwargs},
        )

    def report(self, **kwargs):
        response = self.get(**kwargs)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def post(self, reference, version, day, price=None, supplier=None, qty='1', basis=None, extra=()):
        data = self.receipt(reference, version, day, price, supplier, qty)
        if basis:
            data['receipt_basis'] = basis
        data['lines'].extend(extra)
        if basis == 'internal_market_record':
            client = self.client('Amanager')
            preview = client.post('/api/v1/stock/movements/preview', json=data)
            self.assertEqual(preview.status_code, 200, preview.text)
            result = client.post(
                '/api/v1/stock/movements',
                json={
                    **data,
                    'expected_fingerprint': preview.json()['preview_fingerprint'],
                    'confirm_internal_receipt': True,
                },
                headers={'Idempotency-Key': 'post-' + reference},
            )
            self.assertEqual(result.status_code, 200, result.text)
            return result.json()
        return self.post_preview('/stock/movements', data, 'post-' + reference)

    def test_weighted_volume_unknown_and_zero_prices_distinct_docs_and_units(self):
        self.open()
        additions = [
            dict(
                ingredient_id='0007',
                lot_id='second',
                unit='kg',
                quantity='1',
                unit_cost_kzt='150',
                expiry_date='2026-01-18',
            ),
            dict(ingredient_id='0007', lot_id='no-price', unit='kg', quantity='0.125', expiry_date='2026-01-18'),
            dict(
                ingredient_id='milk-01',
                lot_id='milk',
                unit='L',
                quantity='7',
                unit_cost_kzt='999',
                expiry_date='2026-01-18',
            ),
        ]
        self.post('a', 1, '2026-01-01', '100', 'Vendor', '2', 'external_invoice', additions)
        self.post('b', 2, '2026-01-02', '0', 'Vendor', '1.000000001', 'internal_market_record')
        self.post('c', 3, '2026-01-03', None, 'vendor', '4')
        self.post('d', 4, '2026-01-04', None, None, '5', 'external_invoice')
        data = self.report()
        self.assertEqual(
            (data['coverage']['status'], data['coverage']['covered_from'], data['total_groups']),
            ('complete', '2026-01-01', 3),
        )
        self.assertEqual([r['supplier_name'] for r in data['items']], ['Vendor', 'vendor', None])
        row = data['items'][0]
        self.assertEqual(
            row['basis_document_counts'], dict(external_invoice=1, internal_market_record=1, legacy=0)
        )
        self.assertEqual(
            (row['document_count'], row['priced_quantity'], row['unpriced_quantity'], row['priced_value_kzt']),
            (2, '4.000000001', '0.125', '350'),
        )
        self.assertEqual(
            (row['last_date'], row['min_unit_cost_kzt'], row['max_unit_cost_kzt']), ('2026-01-02', '0', '150')
        )
        expect = (Decimal(350) / Decimal('4.000000001')).quantize(Decimal('0.000000001'), rounding=ROUND_HALF_UP)
        self.assertEqual(Decimal(row['weighted_unit_cost_kzt']), expect)
        self.assertEqual(
            (data['totals']['quantity'], data['totals']['unpriced_quantity'], data['totals']['document_count']),
            ('13.125000001', '9.125', 4),
        )
        for group in data['items'][1:]:
            self.assertEqual(group['priced_quantity'], '0')
            self.assertIsNone(group['weighted_unit_cost_kzt'])
            self.assertIsNone(group['priced_value_kzt'])
        zero = self.report(receipt_basis='internal_market_record')['totals']
        self.assertEqual(
            (zero['weighted_unit_cost_kzt'], zero['min_unit_cost_kzt'], zero['priced_value_kzt']), ('0', '0', '0')
        )
        old = self.report(receipt_basis='unspecified')
        self.assertEqual(old, self.report(receipt_basis='legacy'))
        self.assertEqual(
            (old['receipt_basis'], old['totals']['quantity'], old['total_groups']), ('legacy', '4', 1)
        )
        milk = self.report(ingredient_id='milk-01')
        self.assertEqual(
            (milk['unit'], milk['totals']['quantity'], milk['totals']['weighted_unit_cost_kzt']), ('L', '7', '999')
        )

    def test_window_opening_missing_and_local_asof_reversal_and_source_scope(self):
        self.real()
        unconfigured = self.report()
        self.assertEqual(
            (unconfigured['coverage']['reason'], unconfigured['totals'], unconfigured['total_groups']),
            ('ledger_missing', None, None),
        )
        self.open()
        past = self.report(as_of='2025-12-31')
        self.assertEqual(
            (past['coverage']['reason'], past['coverage']['covered_from'], past['items']),
            ('before_opening', None, []),
        )
        posted = self.post('invoice-1', 1, '2026-01-01', '10', 'Vendor', qty='3')
        self.post('invoice-2', 2, '2026-01-02', '11', 'Vendor', qty='2')
        earlier = self.report(as_of='2026-01-01')
        self.assertEqual(
            (
                earlier['coverage']['status'],
                earlier['date_from'],
                earlier['coverage']['covered_from'],
                earlier['coverage']['covered_through'],
                earlier['totals']['quantity'],
            ),
            ('partial', '2025-12-26', '2026-01-01', '2026-01-01', '3'),
        )
        reversed_doc = self.movement(
            kind='reversal',
            expected_version=3,
            business_date='2026-01-04',
            lines=None,
            reverses_id=posted['movement_id'],
            source_reference='reverse-invoice',
        )
        self.post_preview('/stock/movements', reversed_doc, 'reverse')
        self.assertEqual(self.report(as_of='2026-01-03')['totals']['quantity'], '5')
        self.assertEqual(self.report(as_of='2026-01-04')['totals']['quantity'], '2')
        self.assertEqual(self.report(as_of='2026-01-08')['totals']['quantity'], '2')
        empty = self.report(as_of='2026-01-09')
        self.assertEqual(
            (empty['coverage']['status'], empty['total_groups'], empty['totals']['quantity']), ('complete', 0, '0')
        )
        self.assertIsNone(empty['totals']['last_date'])
        self.assertNotIn('private-attestation', str(empty))
        self.assertEqual(self.get(as_of='9998-01-01').status_code, 422)
        self.assertEqual(self.get(branch_id='999').status_code, 403)
        self.assertEqual(self.get(days=8).status_code, 422)
        self.assertEqual(self.get(ingredient_id='other').status_code, 404)
        self.assertEqual(self.report(actor='Bmanager')['coverage']['reason'], 'ledger_missing')
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'A').mapping_version = 'now-v2'
        mismatch = self.get()
        self.assertEqual((mismatch.status_code, mismatch.json()['detail']['code']), (409, 'STOCK_CONTEXT_CHANGED'))
        with self.factory.begin() as db:
            for row in db.scalars(select(Record).where(Record.organization_id == 'A', Record.kind == 'ingredients')):
                row.data = dict(row.data, data_origin='SYNTHETIC')
        wrong_origin = self.get(actor='Aanalyst')
        self.assertEqual((wrong_origin.status_code, wrong_origin.json()['detail']['code']), (409, 'DATA_ORIGIN_MISMATCH'))

    def test_pages_share_filtered_totals_and_do_not_cap_suppliers_at_first_page(self):
        self.open()
        with self.factory.begin() as db:
            ledger = db.scalar(select(StockLedger))
            docs = []
            for seq in range(1, 34):
                docs.append(
                    dict(
                        id=f'd{seq}',
                        ledger_id=ledger.id,
                        organization_id='A',
                        branch_id='001',
                        sequence=seq,
                        kind='receipt',
                        business_date=self.day,
                        reason='fixture',
                        source_reference=f'ledger-{seq}',
                        actor_id='Amanager',
                        entries=[
                            dict(
                                ingredient_id='0007',
                                lot_id=f'lot-{seq}',
                                unit='kg',
                                expiry_date='2026-03-01',
                                quantity_delta='1',
                            )
                        ],
                    )
                )
            db.execute(insert(StockMovement), docs)
            ledger.version = 34
            for seq in range(1, 34):
                db.add(
                    StockReceiptPrice(
                        movement_id=f'd{seq}',
                        supplier_name=f'Supplier {34 - seq:02d}',
                        receipt_basis=None,
                        priced_lines=[dict(ingredient_id='0007', lot_id=f'lot-{seq}', unit_cost_kzt=str(seq))],
                    )
                )
        self.client('Awarehouse')
        with self.factory() as db:
            audit = db.scalar(select(func.count()).select_from(Audit))
        first = self.report()
        next_page = self.report(cursor=first['next_cursor'])
        all_names = [r['supplier_name'] for r in first['items'] + next_page['items']]
        self.assertEqual(all_names, [f'Supplier {i:02d}' for i in range(1, 34)])
        self.assertEqual(first['totals'], next_page['totals'])
        self.assertEqual(
            (first['total_groups'], first['totals']['weighted_unit_cost_kzt'], next_page['next_cursor']),
            (33, '17', None),
        )
        self.assertEqual(self.report(cursor=100)['items'], [])
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit)), audit)

    def test_incomplete_or_over_budget_input_is_not_a_partial_weighted_price(self):
        self.open()
        posted = self.post('invoice', 1, self.day, '2', 'Vendor')
        with patch.object(prices, 'MAX_DOCUMENTS', 0):
            limit = self.report()
            unrelated = self.report(ingredient_id='milk-01')
        self.assertEqual(
            (limit['coverage']['reason'], limit['coverage']['unverified_documents'], limit['totals']),
            ('scan_limit', None, None),
        )
        self.assertTrue(limit['coverage']['limit_reached'])
        self.assertEqual(unrelated['totals']['quantity'], '0')
        with self.factory.begin() as db:
            row = db.get(StockMovement, posted['movement_id'])
            row.entries = [dict(row.entries[0], unit='L')]
        invalid = self.report()
        self.assertEqual(
            (invalid['coverage']['reason'], invalid['coverage']['unverified_documents'], invalid['items']),
            ('unverified_data', 1, []),
        )
        self.assertIsNone(invalid['totals'])
        with self.factory.begin() as db:
            row = db.get(StockMovement, posted['movement_id'])
            row.entries = [dict(row.entries[0], unit='kg')]
            p = db.get(StockReceiptPrice, posted['movement_id'])
            p.priced_lines = [*p.priced_lines, *deepcopy(p.priced_lines)]
        self.assertEqual(self.report()['coverage']['reason'], 'unverified_data')
        with self.factory.begin() as db:
            p = db.get(StockReceiptPrice, posted['movement_id'])
            p.priced_lines = [dict(p.priced_lines[0], unit_cost_kzt='9.999')]
        self.assertEqual(self.report()['coverage']['reason'], 'unverified_data')
        with self.factory.begin() as db:
            movement = db.get(StockMovement, posted['movement_id'])
            movement.entries = [dict(movement.entries[0], ingredient_id=None)]
        unknown = self.report(ingredient_id='milk-01')
        self.assertEqual((unknown['coverage']['reason'], unknown['total_groups']), ('unverified_data', None))

    def test_concurrent_reversal_does_not_mix_preflight_with_a_new_state(self):
        self.open()
        posted = self.post('receipt', 1, self.day, '100', 'v')
        rev = self.movement(
            kind='reversal',
            expected_version=2,
            business_date='2026-01-03',
            lines=None,
            reverses_id=posted['movement_id'],
            source_reference='reversal',
        )
        real_check = prices.within_budget

        def between(db, stmt):
            authorized = real_check(db, stmt)
            self.post_preview('/stock/movements', rev, 'concurrent-reversal')
            return authorized

        with patch.object(prices, 'within_budget', side_effect=between):
            stable = self.report()
        self.assertEqual(stable['totals']['quantity'], '1')
        self.assertEqual(self.report()['totals']['quantity'], '0')
