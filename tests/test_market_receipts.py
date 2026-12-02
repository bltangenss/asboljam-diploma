"""A manually confirmed market purchase shares the stock ledger and its reversal controls."""
from copy import deepcopy
import unittest

from sqlalchemy import func, select

from apps.api.db import Audit, Plan, StockMovement, StockReceiptPrice
import test_receipt_prices as prices


class InternalMarketReceiptTests(unittest.TestCase):
    setUp = prices.ReceiptPriceApiTests.setUp
    client = prices.ReceiptPriceApiTests.client
    open = prices.ReceiptPriceApiTests.open
    post_preview = prices.ReceiptPriceApiTests.post_preview
    movement = prices.ReceiptPriceApiTests.movement
    receipt = prices.ReceiptPriceApiTests.receipt
    preview = prices.ReceiptPriceApiTests.preview
    history = prices.ReceiptPriceApiTests.history
    history_response = prices.ReceiptPriceApiTests.history_response
    assert_no_movements = prices.ReceiptPriceApiTests.assert_no_movements
    path = '/api/v1/stock/movements'

    def internal(self, ref='INT-001', version=1, day='2026-01-01', price='111.75'):
        return self.receipt(ref, version, day, price, 'Mart A', '1.250') | {
            'receipt_basis': 'internal_market_record', 'reason': 'Торговая точка не выдала накладную'}

    def post(self, body, key='internal-1', actor='Amanager'):
        return self.client(actor).post(self.path, json=body, headers={'Idempotency-Key': key})

    def listed(self, actor='Amanager', **params):
        result = self.client(actor).get(self.path, params=dict(branch_id='001') | params)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def confirmed(self, body, key):
        response = self.preview(body)
        self.assertEqual(response.status_code, 200, response.text)
        command = body | {'expected_fingerprint': response.json()['preview_fingerprint'], 'confirm_internal_receipt': True}
        result = self.post(command, key)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def test_review_confirmation_scope_and_idempotent_atomic_evidence(self):
        self.open()
        body = self.internal()
        response = self.preview(body)
        self.assertEqual(response.status_code, 200, response.text)
        preview = response.json()
        self.assertEqual((preview['internal_number'], preview['receipt_basis']), ('INT-001', 'internal_market_record'))
        self.assert_no_movements()
        command = dict(body, expected_fingerprint=preview['preview_fingerprint'])
        for field in ({}, {'confirm_internal_receipt': False}, {'confirm_internal_receipt': 1}):
            self.assertEqual(self.post(command | field).status_code, 422)
        command['confirm_internal_receipt'] = True
        self.assertEqual(self.post(command, actor='Aanalyst').status_code, 403)
        self.assertEqual(self.post(command | {'branch_id':'002'}).status_code, 403)
        changed = dict(command, receipt_basis='external_invoice')
        del changed['confirm_internal_receipt']
        self.assertEqual(self.post(changed).status_code, 409)
        self.assert_no_movements()
        posted = self.post(command)
        self.assertEqual(posted.status_code, 200, posted.text)
        self.assertEqual(self.post(command).json(), posted.json())
        self.assertEqual(self.post(command | {'reason':'Updated reason'}).status_code, 409)
        self.assertEqual(self.post(command | {'expected_version': 2}, key='new-key').status_code, 409)
        self.assertEqual(posted.json()['entries'][0]['unit_cost_kzt'], '111.75')
        self.assertTrue(posted.json()['confirm_internal_receipt'])
        with self.factory() as db:
            audit = db.scalar(select(Audit).where(Audit.action == 'stock.movement_posted'))
            self.assertEqual(audit.actor_id, 'Amanager')
            self.assertEqual(audit.details['internal_number'], 'INT-001')
            self.assertEqual(audit.details['reason'], body['reason'])
            self.assertTrue(audit.details['confirm_internal_receipt'])
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)), 1)
            self.assertEqual(db.scalar(select(func.count()).select_from(StockReceiptPrice)), 1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Plan)), 0)
        self.assertEqual(self.listed('Bmanager', receipt_basis='internal_market_record')['total'], 0)
        self.assertEqual(self.history(actor='Bmanager', receipt_basis='internal_market_record')['total'], 0)
        self.assertEqual(self.listed('Aanalyst')['items'][0]['supplier_name'], 'Mart A')

    def test_header_basis_supplier_and_every_quantity_and_price_required(self):
        self.open()
        base = self.internal()
        second = base['lines'][0] | {'lot_id': 'lot02'}
        bad_second = deepcopy(second)
        del bad_second['unit_cost_kzt']
        for change in ({'supplier_name':None}, {'supplier_name':' '}, {'reason':'  '}, {'source_reference':' '},
                       {'kind':'waste'}, {'receipt_basis':'unspecified'}, {'confirm_internal_receipt':True},
                       {'lines':[base['lines'][0], bad_second]}, {'lines':[second | {'quantity':'0'}]},
                       {'card_number':'forbidden'}, {'bank_account':'forbidden'}):
            with self.subTest(change=change):
                self.assertEqual(self.preview(base | change).status_code, 422)
        self.assert_no_movements()

    def test_source_filters_keep_cross_document_comparison_and_original_after_reversal(self):
        self.open()
        ordinary = self.receipt('invoice-1', 1, '2026-01-01', '100.00', 'Mart A') | {'receipt_basis':'external_invoice'}
        self.post_preview('/stock/movements', ordinary, 'external-1')
        internal = self.confirmed(self.internal(version=2, day='2026-01-02', price='125.55'), 'internal-2')
        self.post_preview('/stock/movements', self.movement(expected_version=3, source_reference='legacy-1',
            business_date='2026-01-02'), 'legacy-1')
        changes = self.history(receipt_basis='internal_market_record')
        self.assertEqual(changes['total'], 1)
        row = changes['items'][0]
        self.assertEqual((row['source_reference'], row['internal_number'], row['previous_unit_cost_kzt'], row['change_pct']),
                         ('INT-001', 'INT-001', '100.00', '25.55'))
        self.assertIsNone(self.history(receipt_basis='external_invoice')['items'][0]['internal_number'])
        self.assertEqual(self.history(receipt_basis='unspecified')['items'][0]['source_reference'], 'legacy-1')
        self.assertEqual(self.listed(receipt_basis='external_invoice')['items'][0]['source_reference'], 'invoice-1')
        self.assertEqual(self.listed(receipt_basis='unspecified')['items'][0]['source_reference'], 'legacy-1')
        reverse = dict(branch_id='001', kind='reversal', expected_version=4, business_date='2026-01-03',
                       reverses_id=internal['movement_id'], source_reference='undo-int-1', reason='Returned goods')
        cancelled = self.post_preview('/stock/movements', reverse, 'undo-int-1')
        self.assertEqual(cancelled['original_receipt_basis'], 'internal_market_record')
        self.assertEqual(cancelled['original_internal_number'], 'INT-001')
        self.assertEqual(self.history('2026-01-02',receipt_basis='internal_market_record')['total'], 1)
        self.assertEqual(self.history('2026-01-03',receipt_basis='internal_market_record')['total'], 0)
        page = self.listed(receipt_basis='internal_market_record')
        self.assertEqual(page['total'], 1)
        self.assertEqual(page['items'][0]['reversed_by_id'], cancelled['movement_id'])
        self.assertEqual(self.listed(limit=1)['items'][0]['original_internal_number'], 'INT-001')
        impact = self.client().get('/api/v1/stock/receipt-impact', params={'branch_id':'001', 'movement_id':internal['movement_id']})
        self.assertEqual(impact.status_code, 200, impact.text)
        self.assertEqual((impact.json()['receipt_basis'],impact.json()['internal_number'],impact.json()['status']),
                         ('internal_market_record','INT-001','reversed'))

    def test_explicit_invoice_without_paid_prices_has_unknown_cost_and_named_source(self):
        self.open()
        body = self.movement(receipt_basis='external_invoice')
        self.post_preview('/stock/movements', body, 'normal-1')
        row = self.history(receipt_basis='external_invoice')['items'][0]
        self.assertIsNone(row['unit_cost_kzt'])
        self.assertIsNone(row['supplier_name'])
        self.assertEqual(self.history(receipt_basis='unspecified')['total'], 0)
