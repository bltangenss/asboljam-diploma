"""Warehouse register through the current web API and actual posted lot documents."""
import unittest
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import event, func, select

from apps.api import stock_order_register as register
from apps.api.db import Audit, Organization, OrganizationSource, Plan, StockMovement
from apps.api.stock_order_model import StockReceiptOrder
import test_stock_order_receipts as fixtures


def line(ingredient='0007', unit='kg', qty='5', supplier='s01'):
    return dict(ingredient_id=ingredient, unit=unit, packs=1, pack_qty=qty, purchased_qty=qty,
                supplier_id=supplier, supplier_name='Vendor '+supplier, unit_cost_kzt='10', line_cost_kzt='50')


class ReceiptRegisterTests(unittest.TestCase):
    base = fixtures.StockOrderReceiptTests
    setUp = base.setUp
    client = base.client
    open = base.open
    plan = base.plan
    real = base.real
    receipt = base.receipt
    summary = base.summary
    movement = base.movement
    linked = base.linked
    post_preview = base.post_preview
    day = base.day
    link = base.link

    def get(self, actor='Awarehouse', **params):
        return self.client(actor).get('/api/v1/stock/order-receipt-register', params={
            'branch_id':'001', 'as_of':self.day, 'days':7, **params})

    def report(self, **params):
        response = self.get(**params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def approve_evidence(self, plan='proc-001', at='2025-12-31T12:00:00+00:00', version=2):
        with self.factory.begin() as db:
            db.add(Audit(id=uuid4().hex, organization_id='A', branch_id='001', actor_id='Amanager',
                         action='plan.approved', entity_id=plan, details={'version':version}, created_at=at))

    def test_branch_users_and_read_only_complete_empty_vs_unsupported_date(self):
        self.plan('ready', status='ready')
        self.plan('other', org='B')
        self.plan('ours')
        self.plan('ours-other-branch', branch='099')
        roles = ('Amanager', 'Aanalyst', 'Awarehouse', 'Aadmin')
        for actor in roles:
            self.client(actor)
        with self.factory() as db:
            audit_count=db.scalar(select(func.count()).select_from(Audit))
        for actor in roles:
            data=self.report(actor=actor)
            self.assertEqual((data['branch_id'],data['as_of'],data['date_from'],data['days']),('001',self.day,'2025-12-26',7))
            self.assertEqual(data['coverage'],dict(complete=True,limit_reached=False,unverified_plans=0,unverified_orders=0))
            self.assertEqual([r['plan_id'] for r in data['items']],['ours'])
            self.assertEqual(data['items'][0]['remaining'],{'kg':'5','L':'0'})
        self.assertEqual(self.get(branch_id='099').status_code,403)
        self.assertEqual(self.get(as_of='2026-01-02').status_code,422)
        self.assertEqual(self.get(days=29).status_code,422)
        self.assertEqual(self.get(days=0).status_code,422)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit)),audit_count)
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)),0)

    def test_surplus_cannot_cover_a_different_ingredient_or_unit_and_only_linked_receipts_apply(self):
        self.plan(lines=[line(qty='2.000000001'),line('salt',qty='0.5'),line('milk-01','L',qty='3'),line(supplier='s02')])
        self.open()
        self.post_preview('/stock/movements',self.receipt('same-vendor',1,self.day,'10','Vendor s01','20'),'unbound')
        before=self.report()['items']
        self.assertEqual(before[0]['status'],'no_linked_receipts')
        self.assertEqual(before[0]['remaining'],{'kg':'2.500000001','L':'3'})
        body=self.linked(version=2,qty='2.1')
        body['lines'].append(dict(ingredient_id='milk-01',unit='L',lot_id='lot-m',expiry_date='2026-01-03',quantity='4.25'))
        self.post_preview('/stock/movements',body,'explicit-order')
        after=self.report()['items']
        self.assertEqual((after[0]['status'],after[0]['remaining'],after[0]['ordered_line_count'],after[0]['open_line_count']),
                         ('partial',{'kg':'0.5','L':'0'},3,1))
        self.assertEqual((after[1]['status'],after[1]['remaining']),('no_linked_receipts',{'kg':'5','L':'0'}))
        detail=self.summary().json()
        self.assertEqual(sum(row['short_qty']!='0' for row in detail['rows']),after[0]['open_line_count'])

    def test_real_approval_midnight_asof_receipt_and_later_reversal(self):
        self.real()
        self.plan()
        self.plan('future-approval')
        self.plan('no-evidence')
        self.approve_evidence(at='2026-01-01T18:59:59.999999+00:00')
        self.approve_evidence('future-approval',at='2026-01-01T19:00:00+00:00')
        self.approve_evidence('no-evidence',version=1)
        self.open()
        body=self.linked(qty='5')
        body['lines'].append(dict(ingredient_id='milk-01',unit='L',lot_id='outside',expiry_date='2026-01-05',quantity='1'))
        receipt=self.post_preview('/stock/movements',body,'bound-invoice')
        reverse=self.movement(kind='reversal',expected_version=2,business_date='2026-01-02',lines=None,
                              reverses_id=receipt['movement_id'],source_reference='cancel-invoice')
        self.post_preview('/stock/movements',reverse,'storno')
        earlier=self.report()
        self.assertEqual((earlier['coverage']['unverified_plans'],earlier['coverage']['complete']),(1,False))
        self.assertEqual(len(earlier['items']),1)
        item=earlier['items'][0]
        self.assertEqual((item['status'],item['active_receipt_count'],item['extra_line_count'],item['reversed_receipt_count']),
                         ('covered',1,1,0))
        later=self.report(as_of='2026-01-02')
        by_id={r['plan_id']:r for r in later['items']}
        self.assertEqual(set(by_id),{'proc-001','future-approval'})
        self.assertEqual((by_id['proc-001']['status'],by_id['proc-001']['remaining'],by_id['proc-001']['reversed_receipt_count']),
                         ('no_linked_receipts',{'kg':'5','L':'0'},1))
        self.assertEqual(self.report(as_of='2026-01-02',days=1)['items'],[])
        self.assertNotIn('private-attestation',str(later))
        self.assertEqual(self.get(as_of='9998-01-01').status_code,422)

    def test_changed_source_excludes_old_orders_unverifiable_plan_is_never_a_zero(self):
        self.real()
        self.plan('former-source')
        self.approve_evidence('former-source')
        with self.factory.begin() as db:
            source=db.get(OrganizationSource,'A')
            source.mapping_version='re-import-v2'
        self.plan('current')
        self.approve_evidence('current')
        self.plan('invalid',constraints_valid=False)
        self.approve_evidence('invalid')
        self.plan('broken',lines=[{'supplier_id':'s01','unit':'kg'}])
        self.approve_evidence('broken')
        self.plan('undated', target_date='missing', execution_context=None)
        report=self.report()
        self.assertEqual([r['plan_id'] for r in report['items']],['current'])
        self.assertEqual(report['coverage'],dict(complete=False,limit_reached=False,unverified_plans=2,unverified_orders=1))
        self.assertEqual(report['public_context']['source']['mapping_version'],'re-import-v2')

    def test_receipt_group_fingerprint_and_read_budget_fail_closed_for_only_that_order(self):
        self.plan(supplier_ids=('s01','s02'))
        self.open()
        receipt=self.post_preview('/stock/movements',self.linked(),'signed-receipt')
        with patch.object(register,'MAX_RECEIPTS',0):
            limited=self.report()
        self.assertEqual(limited['coverage'],dict(complete=False,limit_reached=True,unverified_plans=0,unverified_orders=1))
        self.assertEqual([r['supplier_id'] for r in limited['items']],['s02'])
        with self.factory.begin() as db:
            db.get(StockReceiptOrder,receipt['movement_id']).order_fingerprint='bad'
        corrupt=self.report()
        self.assertEqual(corrupt['coverage'],dict(complete=False,limit_reached=False,unverified_plans=0,unverified_orders=1))
        self.assertEqual([r['supplier_id'] for r in corrupt['items']],['s02'])
        with patch.object(register,'MAX_PLANS',0):
            self.assertTrue(self.report()['coverage']['limit_reached'])

    def test_group_query_count_is_independent_of_number_of_suppliers(self):
        self.plan()
        self.open()
        self.post_preview('/stock/movements',self.linked(),'signed-receipt')
        self.client('Awarehouse')
        def measured():
            statements=[]
            engine=self.factory.kw['bind']
            record=lambda conn,cursor,stmt,params,ctx,many: statements.append(stmt) if stmt.lstrip().upper().startswith('SELECT') else None
            event.listen(engine,'before_cursor_execute',record)
            try:
                value=self.report()
            finally:
                event.remove(engine,'before_cursor_execute',record)
            return value,len(statements)
        prior,n=measured()
        self.plan('many',supplier_ids=tuple('s'+str(index) for index in range(50)))
        after,m=measured()
        self.assertEqual((len(prior['items']),len(after['items'])),(1,51))
        self.assertEqual(n,m)

    def test_older_demo_without_timezone_and_malformed_unit_do_not_hide_other_orders(self):
        with self.factory.begin() as db:
            db.get(Organization, 'A').timezone = None
        self.plan('legacy-demo')
        self.plan('damaged', lines=[line(unit=[])])
        view = self.report()
        self.assertIsNone(view['public_context']['timezone'])
        self.assertEqual(view['coverage']['unverified_orders'], 1)
        self.assertEqual([item['plan_id'] for item in view['items']], ['legacy-demo'])

    def test_concurrent_reversal_waits_until_next_snapshot(self):
        self.plan()
        self.open()
        receipt=self.post_preview('/stock/movements',self.linked(qty='5'),'signed-receipt')
        body=self.movement(kind='reversal',expected_version=2,business_date=self.day,lines=None,
                           reverses_id=receipt['movement_id'],source_reference='storno')
        original=register.apply_linked_receipts
        def between(*args):
            self.post_preview('/stock/movements',body,'parallel-reversal')
            return original(*args)
        with patch.object(register,'apply_linked_receipts',side_effect=between):
            first=self.report()['items'][0]
        second=self.report()['items'][0]
        self.assertEqual((first['status'],first['remaining']['kg'],first['reversed_receipt_count']),('covered','0',0))
        self.assertEqual((second['status'],second['remaining']['kg'],second['reversed_receipt_count']),('no_linked_receipts','5',1))
