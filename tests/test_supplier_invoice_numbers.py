"""Supplier invoice numbering through the preview, posting and accounting workflows."""
from concurrent.futures import ThreadPoolExecutor
import unittest

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from apps.api.db import Audit, StockLedger, StockMovement, StockReceiptPrice
import test_menu_channel as channel_fixture
import test_stock_anchor_api as count_fixture
import test_stock_api as stock_fixture
import test_stock_order_receipts as fixture


class SupplierInvoiceNumberTests(unittest.TestCase):
    setUp = fixture.StockOrderReceiptTests.setUp
    client = fixture.StockOrderReceiptTests.client
    open = fixture.StockOrderReceiptTests.open
    movement = fixture.StockOrderReceiptTests.movement
    receipt = fixture.StockOrderReceiptTests.receipt
    preview = fixture.StockOrderReceiptTests.preview
    post_preview = fixture.StockOrderReceiptTests.post_preview
    plan = fixture.StockOrderReceiptTests.plan
    summary = fixture.StockOrderReceiptTests.summary
    link = fixture.StockOrderReceiptTests.link
    day = fixture.StockOrderReceiptTests.day
    url = '/api/v1/stock/movements'

    def invoice(self, supplier='Vendor s01', number='00042', version=1):
        body = self.receipt('placeholder', version, self.day, '14.75', supplier)
        del body['source_reference']
        return dict(body, supplier_invoice_number=number, receipt_basis='external_invoice')

    def test_same_printed_number_for_two_vendors_and_original_evidence_in_reads(self):
        self.plan()
        self.open()
        first = self.invoice(supplier=None) | {'purchase_order': self.link}
        signed = self.preview(first)
        self.assertEqual(signed.status_code, 200, signed.text)
        self.assertEqual(signed.json()['supplier_invoice_number'], '00042')
        request = first | {'expected_fingerprint': signed.json()['preview_fingerprint']}
        headers = {'Idempotency-Key': 'linked-00042'}
        altered = self.client().post(self.url, json=request | {'supplier_invoice_number': '42'}, headers=headers)
        self.assertEqual(altered.status_code, 409)
        posted = self.client().post(self.url, json=request, headers=headers)
        self.assertEqual(posted.status_code, 200, posted.text)
        document = posted.json()
        self.assertEqual(document['source_reference'], signed.json()['source_reference'])
        self.assertEqual(document['supplier_invoice_number'], '00042')
        other = self.post_preview('/stock/movements', self.invoice('Other vendor', version=2), 'other-00042')
        self.assertNotEqual(other['source_reference'], document['source_reference'])
        self.assertEqual(other['supplier_invoice_number'], document['supplier_invoice_number'])
        self.assertEqual(self.client().post(self.url, json=request, headers=headers).json(), document)
        self.assertEqual(self.client().post(self.url, json=request | {'supplier_invoice_number': '42'}, headers=headers).status_code, 409)
        duplicate = self.preview(self.invoice(' Vendor s01 ', version=3))
        self.assertEqual((duplicate.status_code, duplicate.json()['detail']['code']), (409, 'STOCK_INVOICE_DUPLICATE'))

        history = self.client().get(self.url, params={'branch_id': '001'}).json()['items']
        prices = self.client().get('/api/v1/stock/purchase-prices', params={'branch_id':'001','as_of':self.day}).json()['items']
        order = self.summary().json()['receipts']
        impact = self.client().get('/api/v1/stock/receipt-impact', params={'branch_id':'001','movement_id':other['movement_id']})
        for rows in (history, prices, order, [impact.json()]):
            self.assertTrue(rows)
            self.assertTrue(all(row['supplier_invoice_number'] == '00042' for row in rows))
        self.assertEqual(order[0]['source_reference'], document['source_reference'])
        position = self.client().get('/api/v1/stock/ledger',params={'branch_id':'001','opening_date':'2026-01-02'})
        self.assertEqual(position.json()['opening']['rows'][0]['on_hand_qty'], '14')
        with self.factory() as db:
            audit = db.scalar(select(Audit).where(Audit.entity_id == document['movement_id']))
            self.assertEqual(audit.details['supplier_invoice_number'], '00042')
            self.assertEqual(audit.details['source_reference'], document['source_reference'])
        foreign = self.client('Bmanager').get(self.url, params={'branch_id':'001'})
        self.assertEqual(foreign.json()['items'], [])
        self.post_preview('/stock/open', dict(branch_id='001',baseline_date=self.day,reason='Independent branch opening'),
                          'open-ledger', actor='Bmanager')
        independent = self.post_preview('/stock/movements', self.invoice(), 'linked-00042', actor='Bmanager')
        self.assertEqual(independent['supplier_invoice_number'], '00042')
        self.assertNotEqual(independent['ledger_id'], document['ledger_id'])
        self.assertNotEqual(independent['source_reference'], document['source_reference'])

    def test_purchase_evidence_keeps_original_numbers_through_price_rises_costs_and_physical_count(self):
        self.post_preview('/stock/recipes', stock_fixture.StockApiTests.activation(self), 'activate-recipe')
        self.open()
        self.post_preview('/stock/movements', self.invoice(number='00042/Б'), 'price-before')
        latest = self.invoice(number='00043/Б', version=2)
        latest['lines'][0]['unit_cost_kzt'] = '19.25'
        signed = self.post_preview('/stock/movements', latest, 'price-after')
        client = self.client()
        rises = client.get('/api/v1/workday/purchase-price-rises', params={'branch_id':'001'}).json()['items']
        self.assertEqual((rises[0]['previous_supplier_invoice_number'],rises[0]['supplier_invoice_number']),
                         ('00042/Б','00043/Б'))
        self.assertEqual(rises[0]['source_reference'], signed['source_reference'])
        impact = client.get('/api/v1/stock/receipt-impact', params={'branch_id':'001','movement_id':signed['movement_id']}).json()
        self.assertEqual(impact['items'][0]['component_changes'][0]['prior_supplier_invoice_number'], '00042/Б')
        costs = client.get('/api/v1/cost-insights', params={'branch_id':'001','recipe_date':self.day,'price_basis':'last_receipt'})
        self.assertEqual(costs.json()['meals'][0]['ingredients'][0]['receipt']['supplier_invoice_number'], '00043/Б')
        channel = channel_fixture.ChannelApiTests.request(self)
        self.assertEqual(channel.json()['ingredients'][0]['supplier_invoice_number'], '00043/Б')
        count_fixture.StockAnchorApiTests.count(self, amount='14')
        count = count_fixture.StockAnchorApiTests.options(self, expected_version=3)
        check = client.post('/api/v1/stock/count-anchors/preview', json=count)
        self.assertEqual(check.status_code, 200, check.text)
        accept = count | dict(expected_fingerprint=check.json()['preview_fingerprint'], acknowledge_differences=True)
        anchor = client.post('/api/v1/stock/count-anchors', json=accept, headers={'Idempotency-Key':'count-physical'})
        self.assertEqual(anchor.status_code, 200, anchor.text)
        ledger = client.get('/api/v1/stock/count-bridge', params={'branch_id':'001'}).json()['items']
        self.assertEqual([op['supplier_invoice_number'] for op in ledger[0]['movements']], ['00042/Б','00043/Б'])

    def test_old_named_records_duplicate_barrier_and_reversal_without_guessing_unknown_sources(self):
        self.open()
        legacy = self.receipt('07/Б', 1, self.day, '8.00', 'Vendor s01')
        self.post_preview('/stock/movements', legacy, 'unclassified')
        blocked = self.preview(self.invoice(number='07/Б', version=2))
        self.assertEqual(blocked.json()['detail']['code'], 'STOCK_INVOICE_DUPLICATE')
        named = self.invoice('Different', '07/Б', 2)
        saved = self.post_preview('/stock/movements', named, 'named-receipt')
        reversal = self.movement(kind='reversal', expected_version=3, lines=None, source_reference='storno-1',
                                 reverses_id=saved['movement_id'])
        undone = self.post_preview('/stock/movements', reversal, 'undo')
        self.assertEqual(undone['original_supplier_invoice_number'], '07/Б')
        duplicate = self.preview(named | {'expected_version': 4})
        self.assertEqual(duplicate.json()['detail']['code'], 'STOCK_INVOICE_DUPLICATE')
        old_style = self.receipt('07/Б', 4, self.day, None, 'Different')
        self.assertEqual(self.preview(old_style).json()['detail']['code'], 'STOCK_SOURCE_DUPLICATE')
        rows = self.client().get(self.url, params={'branch_id':'001'}).json()['items']
        self.assertEqual(rows[0]['original_supplier_invoice_number'], '07/Б')
        self.assertEqual(rows[-1]['receipt_basis'], 'unspecified')
        self.assertNotIn('supplier_invoice_number', rows[-1])
        # A named older caller still posts exactly its supplied globally unique journal reference.
        recorded = self.receipt('00009', 4, self.day, None, 'Legacy') | {'receipt_basis': 'external_invoice'}
        legacy_doc = self.post_preview('/stock/movements', recorded, 'old-client')
        self.assertEqual(legacy_doc['source_reference'], '00009')
        self.assertEqual(self.preview(self.invoice('Legacy', '00009', 5)).json()['detail']['code'], 'STOCK_INVOICE_DUPLICATE')

    def test_conflicting_concurrent_requests_post_once_and_retry_preserves_identity(self):
        self.open()
        body = self.invoice()
        first = self.preview(body)
        self.assertEqual(first.status_code, 200, first.text)
        request = body | {'expected_fingerprint': first.json()['preview_fingerprint']}
        client = self.client()
        def post(key):
            with TestClient(self.app) as parallel:
                parallel.cookies.update(client.cookies)
                parallel.headers.update(client.headers)
                return parallel.post(self.url, json=request, headers={'Idempotency-Key':key})
        keys = ['invoice-post-1','invoice-post-2']
        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = list(pool.map(post, keys))
        self.assertEqual(sorted(r.status_code for r in replies), [200,409])
        winner = next((key, r) for key, r in zip(keys, replies) if r.status_code == 200)
        self.assertEqual(post(winner[0]).json(), winner[1].json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)), 1)
            self.assertEqual(db.scalar(select(func.count()).select_from(StockReceiptPrice)), 1)
            self.assertEqual(db.scalar(select(StockLedger.version)), 2)

    def test_number_requires_exact_printable_external_invoice_and_identified_supplier(self):
        self.open()
        base = self.invoice()
        for changes in ({'supplier_name':None}, {'receipt_basis':None}, {'receipt_basis':'internal_market_record'},
                        {'kind':'waste'}, {'supplier_invoice_number':'00042 '}, {'supplier_invoice_number':'A\u200b42'},
                        {'supplier_invoice_number':''}, {'supplier_invoice_number':42}, {'supplier_invoice_number':None}):
            with self.subTest(changes=changes):
                self.assertEqual(self.preview(base | changes).status_code, 422)
        self.assertEqual(self.preview(base, 'Aanalyst').status_code, 403)
        stored = self.post_preview('/stock/movements', base | {'source_reference':'operator-journal-ref'}, 'custom-ref')
        self.assertEqual(stored['source_reference'], 'operator-journal-ref')
        self.assertEqual(stored['supplier_invoice_number'], '00042')
        self.assertEqual(self.preview(self.invoice('Another', '00042', 2) | {'source_reference':'operator-journal-ref'}).json()
                         ['detail']['code'], 'STOCK_SOURCE_DUPLICATE')

    def test_old_free_form_journal_number_cannot_block_a_different_supplier_invoice(self):
        self.open()
        body = self.invoice()
        suggested = self.preview(body).json()['source_reference']
        self.post_preview('/stock/movements', self.movement(source_reference=suggested), 'earlier-doc')
        saved = self.post_preview('/stock/movements', body | {'expected_version':2}, 'later-doc')
        self.assertNotEqual(saved['source_reference'], suggested)
        self.assertEqual(saved['supplier_invoice_number'], '00042')
