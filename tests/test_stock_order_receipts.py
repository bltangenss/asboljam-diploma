"""Order allocation is explicit. Amounts and paid prices always come from posted lot lines."""
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
import unittest

from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from apps.api.data_policy import execution_context
from apps.api.db import Audit, Organization, OrganizationSource, Plan, Record, StockLedger, StockMovement, StockReceiptPrice
from apps.api.importing import insert_rows
from apps.api.stock_order_model import StockReceiptOrder
import test_receipt_prices as fixture


class StockOrderReceiptTests(unittest.TestCase):
    client = fixture.ReceiptPriceApiTests.client
    open = fixture.ReceiptPriceApiTests.open
    movement = fixture.ReceiptPriceApiTests.movement
    receipt = fixture.ReceiptPriceApiTests.receipt
    preview = fixture.ReceiptPriceApiTests.preview
    post_preview = fixture.ReceiptPriceApiTests.post_preview
    day = '2026-01-01'
    link = dict(plan_id='proc-001', plan_version=2, supplier_id='s01')

    def setUp(self):
        fixture.ReceiptPriceApiTests.setUp(self)
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'ingredients', [dict(ingredient_id='milk-01', ingredient_name='Молоко', unit='L',
                reference_cost_kzt='20', shelf_life_days=5, yield_factor='1', storage_capacity='100', data_origin='SYNTHETIC')])

    def plan(self, identifier='proc-001', org='A', branch='001', status='approved', supplier_ids=('s01',), **changes):
        with self.factory.begin() as db:
            context = execution_context(db, org, '001', '2025-12-31')
            lines = [dict(ingredient_id='0007', unit='kg', packs=2, pack_qty='2.5', purchased_qty='5', supplier_id=s,
                          supplier_name='Vendor '+s, unit_cost_kzt='100', line_cost_kzt='500') for s in supplier_ids]
            document = dict(branch_id=branch, target_date=self.day, execution_context=context, data_origin=context['data_origin'],
                constraints_valid=True, lines=lines, requirements=[dict(ingredient_id='0007',ingredient_name='Рис')]) | changes
            db.add(Plan(id=identifier, organization_id=org, branch_id=branch, version=2, status=status,
                        forecast_id='model', result=document))

    def real(self):
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='fixtures',mapping_version='v1',branch_id='001',
                authorization_reference='private-attestation',purpose='test_fixture',actor_id='Amanager'))
            for r in db.scalars(select(Record).where(Record.organization_id=='A')):
                r.data = dict(r.data, data_origin='REAL')

    def linked(self, reference='invoice-1', version=1, qty='2', price='40', day=None):
        return self.receipt(reference, version, day or self.day, price=price, quantity=qty) | {
            'receipt_basis':'external_invoice', 'purchase_order':self.link.copy()}

    def summary(self, actor='Amanager', **changes):
        return self.client(actor).get('/api/v1/stock/order-reconciliation',
            params=dict(branch_id='001',as_of=self.day,**self.link) | changes)

    def choices(self, actor='Awarehouse', **changes):
        return self.client(actor).get('/api/v1/stock/receivable-orders',
            params=dict(branch_id='001',business_date=self.day) | changes)

    def test_explicit_partial_multiple_and_extra_item_without_guessing_cost_or_packs(self):
        self.plan(supplier_ids=('s01','s02'))
        self.open()
        self.post_preview('/stock/movements', self.receipt('legacy',1,self.day,'100','Vendor s01','5'),'old-key')
        before=self.summary().json()
        self.assertEqual((before['rows'][0]['received_qty'],before['rows'][0]['short_qty'],before['receipts']), ('0','5',[]))
        self.assertEqual((before['price_comparison']['status'],before['price_comparison']['difference_kzt']),('no_receipts',None))
        first=self.linked(version=2, price='40.00')
        first['lines'].append(dict(ingredient_id='milk-01', lot_id='m-2', unit='L', quantity='0.5', expiry_date='2026-01-03'))
        preview=self.preview(first, 'Awarehouse')
        self.assertEqual(preview.status_code,200,preview.text)
        self.assertEqual((preview.json()['price_comparison']['status'],preview.json()['price_comparison']['difference_kzt']),('partial','-120'))
        self.assertEqual(preview.json()['order_warnings'],[dict(code='ORDER_EXTRA_ITEM',ingredient_id='milk-01',unit='L')])
        saved=self.post_preview('/stock/movements', first, 'stock-order-first', 'Awarehouse')
        self.assertEqual(saved['purchase_order']['supplier_name'],'Vendor s01')
        partial=self.summary('Aanalyst').json()
        self.assertEqual(partial['totals'],dict(known_cost_kzt='80',actual_cost_kzt=None,unpriced_line_count=1))
        rice, milk = partial['rows']
        self.assertEqual([rice[k] for k in ('ordered_qty','received_qty','short_qty','excess_qty','actual_cost_kzt')], ['5','2','3','0','80'])
        self.assertEqual([milk[k] for k in ('extra_item','ordered_qty','received_qty','excess_qty','unit','unpriced_qty')], [True,'0','0.5','0.5','L','0.5'])
        self.assertEqual(partial['receipts'][0]['source_reference'],'invoice-1')
        difference=partial['price_comparison']
        self.assertEqual((difference['status'],difference['approved_cost_kzt'],difference['invoice_cost_kzt'],difference['difference_kzt']),('partial','200','80','-120'))
        self.assertEqual([(r['status'],r['compared_qty'],r['uncovered_qty']) for r in difference['rows']],
                         [('comparable','2','0'),('outside_order','0','0.5')])
        second=self.linked('invoice-2',3,'3.25','0')
        self.post_preview('/stock/movements',second,'stock-order-second')
        updated=self.summary().json()
        self.assertEqual(updated['rows'][0]['excess_qty'],'0.25')
        self.assertEqual(updated['price_comparison']['difference_kzt'],'-445')  # actual zero on a real, priced lot
        self.assertEqual(self.summary(supplier_id='s02').json()['receipts'],[])
        self.assertEqual(self.client('Awarehouse').get('/api/v1/plans/proc-001').status_code,403)
        audit = self.client().get('/api/v1/stock/movements',params={'branch_id':'001'}).json()['items']
        self.assertEqual(audit[0]['purchase_order']['supplier_id'],'s01')
        self.assertNotIn('purchase_order', audit[-1])
        with self.factory() as db:
            self.assertEqual(db.get(Plan,'proc-001').result['lines'][0]['unit_cost_kzt'],'100')
            self.assertEqual(db.scalar(select(func.count()).select_from(StockReceiptOrder)),2)

    def test_real_as_of_storno_preserves_earlier_day_and_voided_lines_are_excluded(self):
        self.real()
        self.plan()
        self.open()
        saved=self.post_preview('/stock/movements',self.linked(qty='5',price='11.20'),'real-stock-link')
        undo = self.movement(kind='reversal', expected_version=2, business_date='2026-01-02', lines=None,
                             reverses_id=saved['movement_id'],source_reference='return-001')
        reversal=self.post_preview('/stock/movements',undo,'real-undo-link')
        earlier=self.summary().json()
        self.assertEqual((earlier['rows'][0]['short_qty'],earlier['receipts'][0]['reversal_id'],earlier['totals']['actual_cost_kzt']),('0',None,'56'))
        self.assertEqual(earlier['price_comparison']['difference_kzt'],'-444')
        later=self.summary(as_of='2026-01-02').json()
        self.assertEqual((later['rows'][0]['short_qty'],later['totals']['actual_cost_kzt']),('5','0'))
        self.assertEqual(later['price_comparison']['status'],'no_receipts')
        receipt=later['receipts'][0]
        self.assertEqual((receipt['reversal_id'],receipt['reversal_date'],receipt['reversal_reference'],receipt['status']),
                         (reversal['movement_id'],'2026-01-02','return-001','reversed'))
        inventory=self.client().get('/api/v1/stock/movements',params={'branch_id':'001'}).json()['items']
        self.assertEqual(inventory[0]['original_purchase_order'],saved['purchase_order'])
        self.assertNotIn('private-attestation',str(later))

    def test_partial_invoice_prices_and_sub_tenge_difference_keep_comparison_at_equal_quantities(self):
        self.plan()
        self.open()
        preview=self.preview(self.linked(qty='2',price='110.20')).json()
        self.assertEqual((preview['price_comparison']['approved_cost_kzt'],preview['price_comparison']['invoice_cost_kzt'],
                          preview['price_comparison']['difference_kzt']),('200','220.4','20.4'))
        self.assertEqual(self.summary().json()['price_comparison']['status'],'no_receipts')
        self.post_preview('/stock/movements',self.linked(qty='0.000000001',price='100.01'),'variance-nano')
        self.post_preview('/stock/movements',self.linked('invoice-2',2,'4',None),'variance-no-price')
        report=self.summary().json()['price_comparison']
        self.assertEqual((report['status'],report['difference_kzt']),('partial','0.00000000001'))
        row=report['rows'][0]
        self.assertEqual((row['compared_qty'],row['uncovered_qty'],row['approved_cost_kzt'],row['invoice_cost_kzt']),
                         ('0.000000001','4','0.0000001','0.00000010001'))

    def test_disagreeing_or_missing_approved_prices_preserve_physical_receipt_without_guessing_a_rate(self):
        base=dict(ingredient_id='0007',unit='kg',packs=1,pack_qty='1',purchased_qty='1',supplier_id='s01',supplier_name='Vendor s01')
        self.plan(lines=[base|dict(unit_cost_kzt='1',line_cost_kzt='1'),base|dict(unit_cost_kzt='2',line_cost_kzt='2')])
        self.open()
        self.post_preview('/stock/movements',self.linked(qty='1',price='1.50'),'variable-order-prices')
        report=self.summary().json()
        self.assertEqual((report['rows'][0]['received_qty'],report['rows'][0]['short_qty']),('1','1'))
        self.assertEqual(report['price_comparison']['status'],'unavailable')
        self.assertEqual(report['price_comparison']['rows'][0]['status'],'order_price_unknown')
        from apps.api.order_price_variance import order_price_variance
        for broken in (base,base|dict(unit_cost_kzt='0.99',line_cost_kzt='2'),base|dict(unit_cost_kzt='NaN',line_cost_kzt='NaN')):
            summary=order_price_variance([broken], 's01',report['rows'])
            self.assertIsNone(summary['difference_kzt'])

    def test_different_pack_rates_compare_exact_full_quantity_and_storno_restores_unknown(self):
        base = dict(ingredient_id='0007', unit='kg', supplier_id='s01', supplier_name='Vendor s01')
        self.plan(lines=[
            base | dict(packs=2, pack_qty='1', purchased_qty='2', unit_cost_kzt='11', line_cost_kzt='22'),
            base | dict(packs=1, pack_qty='3', purchased_qty='3', unit_cost_kzt='17', line_cost_kzt='51'),
        ])
        self.open()
        first = self.linked('invoice-A', 1, '2', '12')
        self.post_preview('/stock/movements', first, 'mixed-first')
        partial = self.summary().json()
        self.assertEqual(partial['rows'][0]['short_qty'], '3')
        self.assertIsNone(partial['price_comparison']['difference_kzt'])
        # A single invoice for five more kg would exceed the original order.
        # Only the posted total can establish exact coverage for mixed rates.
        ambiguous = self.preview(self.linked('invoice-extra', 2, '5', '20')).json()
        self.assertIsNone(ambiguous['price_comparison']['difference_kzt'])
        second = self.post_preview('/stock/movements', self.linked('invoice-B', 2, '3', '20'), 'mixed-last')
        full = self.summary().json()
        self.assertEqual(full['rows'][0]['short_qty'], '0')
        comparison = full['price_comparison']
        self.assertEqual(comparison['status'], 'complete')
        self.assertEqual((comparison['approved_cost_kzt'], comparison['invoice_cost_kzt'], comparison['difference_kzt']),
                         ('73', '84', '11'))
        line, = comparison['rows']
        self.assertIsNone(line['approved_unit_cost_kzt'])
        self.assertEqual(line['approved_price_breakdown'], [
            dict(qty='2', unit_cost_kzt='11'), dict(qty='3', unit_cost_kzt='17')])
        undo = self.movement(kind='reversal', expected_version=3, business_date=self.day, lines=None,
                             reverses_id=second['movement_id'], source_reference='cancel-mixed')
        self.post_preview('/stock/movements', undo, 'mixed-undo')
        revised = self.summary().json()
        self.assertEqual(revised['rows'][0]['short_qty'], '3')
        self.assertIsNone(revised['price_comparison']['difference_kzt'])

    def test_branch_org_version_status_source_dates_and_invalid_goods(self):
        self.open()
        for ident, attrs in [('foreign', {'org':'B'}),('elsewhere',{'branch':'002'}),('draft',{'status':'ready'}),
                             ('wrong-origin',{'data_origin':'REAL'}),('no-supplier',{'supplier_ids':('other',)})]:
            self.plan(ident, **attrs)
        self.plan()
        receipt=self.linked()
        for change, expected in [({'plan_id':'foreign'},404),({'plan_id':'elsewhere'},404),({'plan_id':'draft'},409),
                                 ({'plan_version':1},409),({'plan_id':'wrong-origin'},409),({'supplier_id':'other'},404)]:
            self.assertEqual(self.preview(receipt | {'purchase_order':self.link | change}).status_code,expected)
        for change, code in [({'receipt_basis':'internal_market_record'},'STOCK_ORDER_BASIS'),
                ({'receipt_basis':None},'STOCK_ORDER_BASIS'),({'supplier_name':'different'},'STOCK_ORDER_SUPPLIER'),
                ({'business_date':'2026-01-02'},'STOCK_ORDER_DATE'),
                ({'lines':[dict(receipt['lines'][0],ingredient_id='milk-01',lot_id='new',unit='L')]},'STOCK_ORDER_NO_MATCH')]:
            response=self.preview(receipt | change)
            self.assertEqual(response.json()['detail']['code'], code, response.text)
        self.assertEqual(self.preview(receipt, 'Aanalyst').status_code,403)
        self.assertEqual(self.summary('Bmanager').status_code,404)
        self.assertEqual(self.choices('Bmanager').json()['items'][0]['plan_id'],'foreign')
        self.assertEqual(self.choices(branch_id='002').status_code,403)
        self.assertEqual(self.summary(as_of='2025-12-31').status_code,422)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockReceiptOrder)),0)
            self.assertEqual(db.scalar(select(StockLedger.version)),1)

    def test_preview_digest_replay_and_abort_all_writes(self):
        self.open()
        self.plan()
        c=self.client()
        body=self.linked()
        preview=self.preview(body).json()
        request=body | {'expected_fingerprint':preview['preview_fingerprint']}
        def post(b=request):
            return c.post('/api/v1/stock/movements',json=b,headers={'Idempotency-Key':'bound-key'})
        with self.factory.begin() as db:
            plan=db.get(Plan,'proc-001')
            old=deepcopy(plan.result)
            plan.result=old | {'lines':[old['lines'][0] | {'purchased_qty':'7.5','packs':3}]}
        self.assertEqual(post().json()['detail']['code'],'STOCK_PREVIEW_STALE')
        with self.factory.begin() as db:
            db.get(Plan,'proc-001').result=old
        is_pg=self.app.state.engine.dialect.name=='postgresql'
        with self.factory.begin() as db:
            if is_pg:
                db.execute(text("""CREATE FUNCTION order_link_abort() RETURNS trigger LANGUAGE plpgsql AS
                    $$ BEGIN RAISE EXCEPTION 'fixture failure' USING ERRCODE='23514'; END $$"""))
                db.execute(text('CREATE TRIGGER order_link_failure BEFORE INSERT ON stock_receipt_orders FOR EACH ROW EXECUTE FUNCTION order_link_abort()'))
            else:
                db.execute(text("""CREATE TRIGGER order_link_failure BEFORE INSERT ON stock_receipt_orders
                             BEGIN SELECT RAISE(ABORT,'fixture failure'); END"""))
        self.assertEqual(post().status_code,409)
        with self.factory.begin() as db:
            for model in (StockMovement,StockReceiptOrder,StockReceiptPrice):
                self.assertEqual(db.scalar(select(func.count()).select_from(model)),0)
            self.assertEqual(db.scalar(select(StockLedger.version)),1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='stock.movement_posted')),0)
            db.execute(text('DROP TRIGGER order_link_failure ON stock_receipt_orders' if is_pg else 'DROP TRIGGER order_link_failure'))
        saved = post()
        self.assertEqual(saved.status_code,200,saved.text)
        self.assertEqual(post().json(),saved.json())
        self.assertEqual(post(request | {'purchase_order':None}).status_code,409)

    def test_two_parallel_receipts_cannot_both_use_a_stale_stock_version(self):
        self.open()
        self.plan()
        client = self.client('Awarehouse')
        commands = []
        for i in range(2):
            body = self.linked(f'invoice-{i}')
            preview = self.preview(body, 'Awarehouse')
            self.assertEqual(preview.status_code, 200, preview.text)
            commands.append(body | {'expected_fingerprint':preview.json()['preview_fingerprint']})
        def commit(i):
            with TestClient(self.app) as parallel:
                parallel.cookies.update(client.cookies)
                parallel.headers.update(client.headers)
                return parallel.post('/api/v1/stock/movements', json=commands[i], headers={'Idempotency-Key':f'warehouse-race-{i}'})
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(commit, range(2)))
        self.assertEqual(sorted(r.status_code for r in outcomes),[200,409])
        self.assertEqual(self.summary().json()['rows'][0]['received_qty'],'2')

    def test_future_delivery_mismatched_unit_and_changed_tenant_source_cannot_be_bound(self):
        self.real()
        self.open()
        self.plan()
        with self.factory.begin() as db:
            plan = db.get(Plan,'proc-001')
            saved = deepcopy(plan.result)
            context = execution_context(db,'A','001','2026-01-01')
            plan.result = saved | {'target_date':'2026-01-02','execution_context':context}
        self.assertEqual(self.preview(self.linked()).json()['detail']['code'],'STOCK_ORDER_DATE')
        self.assertEqual(self.choices().json()['items'],[])
        with self.factory.begin() as db:
            db.get(Plan,'proc-001').result = saved | {'lines':[saved['lines'][0] | {'unit':'L'}]}
        self.assertEqual(self.preview(self.linked()).json()['detail']['code'],'STOCK_ORDER_UNIT')
        with self.factory.begin() as db:
            db.get(Plan,'proc-001').result = saved
            db.get(OrganizationSource,'A').source_id='different-import-source'
        self.assertEqual(self.summary().json()['detail']['code'],'STOCK_ORDER_SOURCE_MISMATCH')

    def test_keyset_supplier_and_plan_pagination_excludes_unapproved_and_other_scope(self):
        self.plan('A1',supplier_ids=('01','02','99'))
        self.plan('A2',supplier_ids=('01','02'))
        self.plan('wrong',status='ready')
        self.plan('other',org='B')
        self.plan('incomplete',constraints_valid=False)
        self.plan('foreign-source',data_origin='REAL')
        pages, seen, cursor = 0, [], '0'
        while cursor is not None:
            page=self.choices(limit=1,cursor=cursor)
            self.assertEqual(page.status_code,200,page.text)
            for row in page.json()['items']:
                self.assertEqual(set(row),set(self.link) | {'supplier_name','target_date'})
                seen.append((row['plan_id'],row['supplier_id']))
            cursor=page.json()['next_cursor']
            pages+=1
            self.assertLess(pages,10)
        self.assertEqual(seen,[('A2','01'),('A2','02'),('A1','01'),('A1','02'),('A1','99')])
        self.assertEqual(self.choices(cursor='arbitrary').status_code,422)
