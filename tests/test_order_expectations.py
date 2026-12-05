"""Supplier follow-up never settles a physical shortfall or changes the approved order."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from unittest import TestCase
from unittest.mock import patch
import uuid

from sqlalchemy import event, func, select, update
from sqlalchemy.exc import IntegrityError

from apps.api.db import Audit, Idempotency, Plan, StockMovement, User
from apps.api.order_expectations import OrderExpectation
import test_stock_order_register as fixture


class OrderExpectationTests(TestCase):
    base = fixture.ReceiptRegisterTests
    setUp = base.setUp
    client = base.client
    plan = base.plan
    real = base.real
    open = base.open
    receipt = base.receipt
    linked = base.linked
    link = base.link
    day = base.day
    post_preview = base.post_preview
    movement = base.movement
    summary = base.summary
    get = base.get
    report = base.report
    approve_evidence = base.approve_evidence

    def command(self, actor='Amanager', **scope):
        detail = self.summary(actor, **scope)
        self.assertEqual(detail.status_code, 200, detail.text)
        report = detail.json()
        return dict(branch_id='001', as_of=report['as_of'], **{k:report['order'][k] for k in self.link},
                    expected_version=report['expectation']['version'], expected_basis=report['expectation_action']['basis'],
                    state='resumed' if report['expectation']['state']=='stopped' else 'stopped',
                    reason='Supplier confirmed the delivery schedule')

    def post(self, body, actor='Amanager', key=None, **headers):
        return self.client(actor).post('/api/v1/stock/order-expectation', json=body,
                headers={'Idempotency-Key':key or uuid.uuid4().hex, **headers})

    def code(self, response, code, status=409):
        self.assertEqual(response.status_code,status,response.text)
        self.assertEqual(response.json()['detail']['code'],code)

    def test_supplier_specific_stop_resume_and_late_delivery_keep_physical_balance(self):
        self.plan(supplier_ids=('s01','s02'))
        initial=self.summary().json()
        body=self.command()
        self.assertEqual(len(body['expected_basis']),64)
        first=self.post(body,key='stop-first')
        self.assertEqual(first.status_code,201,first.text)
        saved=first.json()
        self.assertEqual((saved['expectation']['state'],saved['expectation']['version'],
                          saved['expectation']['actor_id'],saved['expectation']['business_date']),('stopped',1,'Amanager',self.day))
        self.assertIn('T',saved['expectation']['recorded_at'])
        after=self.summary().json()
        for field in ('order','rows','receipts','totals','price_comparison'):
            self.assertEqual(after[field],initial[field])
        orders={item['supplier_id']:item for item in self.report()['items']}
        self.assertEqual(orders['s01']['remaining'],{'kg':'5','L':'0'})
        self.assertEqual(orders['s01']['expectation'],saved['expectation'])
        self.assertEqual(orders['s02']['expectation']['state'],'unmarked')
        with self.factory() as db:
            self.assertEqual(db.get(Plan,'proc-001').version,2)
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)),0)
        self.open()
        delivered=self.post_preview('/stock/movements',self.linked(qty='2'),'late-receipt')
        summary=self.summary().json()
        self.assertEqual(summary['rows'][0]['short_qty'],'3')
        self.assertEqual(summary['expectation']['state'],'stopped')
        resumed=self.post(self.command(),actor='Aadmin',key='resume-later')
        self.assertEqual(resumed.status_code,201,resumed.text)
        self.assertEqual(resumed.json()['expectation']['actor_id'],'Aadmin')
        self.assertEqual(self.post(body,key='stop-first').json(),saved)
        self.code(self.post(body|{'reason':'Changed reason'},key='stop-first'),'IDEMPOTENCY_CONFLICT')
        undo=self.movement(kind='reversal',expected_version=2,business_date=self.day,lines=None,
                           reverses_id=delivered['movement_id'],source_reference='late-storno')
        self.post_preview('/stock/movements',undo,'late-undo')
        latest=self.report()['items'][0]
        self.assertEqual((latest['expectation']['state'],latest['remaining']['kg']),('resumed','5'))
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).filter_by(action='stock.order_expectation')),2)

    def test_changed_received_quantity_and_fully_covered_block_stale_decisions(self):
        self.plan()
        self.open()
        before=self.command()
        self.post_preview('/stock/movements',self.linked(qty='2'),'receipt-a')
        self.code(self.post(before),'STOCK_EXPECTATION_BASIS_CHANGED')
        partial=self.command()
        self.post_preview('/stock/movements',self.linked('invoice-b',2,'3'),'receipt-b')
        self.code(self.post(partial),'STOCK_EXPECTATION_COVERED')
        self.assertEqual(self.summary().json()['expectation_action'],{'can_change':False,'basis':None})
        self.assertEqual(self.report()['items'][0]['status'],'covered')

    def test_storno_restores_equal_quantity_but_old_review_no_longer_identifies_the_documents(self):
        self.plan()
        self.open()
        before=self.command()
        entry=self.post_preview('/stock/movements',self.linked(qty='2'),'first-receipt')
        reversal=self.movement(kind='reversal',expected_version=2,business_date=self.day,lines=None,
            reverses_id=entry['movement_id'],source_reference='void-first')
        self.post_preview('/stock/movements',reversal,'reverse-first')
        after=self.command()
        self.assertNotEqual(before['expected_basis'],after['expected_basis'])
        self.assertEqual(self.summary().json()['rows'][0]['short_qty'],'5')
        self.code(self.post(before),'STOCK_EXPECTATION_BASIS_CHANGED')
        self.assertEqual(self.post(after).status_code,201)

    def test_approval_role_and_scope_are_rechecked_for_replay(self):
        self.plan()
        body=self.command()
        self.code(self.post(body|{'state':'resumed'}),'STOCK_EXPECTATION_TRANSITION',422)
        self.assertEqual(self.post(body|{'reason':'  '}).status_code,422)
        self.assertEqual(self.post(body|{'expected_version':True}).status_code,422)
        self.assertEqual(self.post(body,**{'X-CSRF-Token':'wrong'}).status_code,403)
        self.assertEqual(self.post(body,**{'Origin':'https://wrong.invalid'}).status_code,403)
        for role in ('Awarehouse','Aanalyst'):
            self.assertFalse(self.summary(role).json()['expectation_action']['can_change'])
            self.assertEqual(self.post(body,role).status_code,403)
        self.assertEqual(self.post(body,'Bmanager').status_code,404)
        self.assertEqual(self.post(body|{'branch_id':'other'}).status_code,403)
        self.assertEqual(self.post(body,key='same-scope').status_code,201)
        self.code(self.post(body|{'plan_version':3},key='same-scope'),'STOCK_ORDER_VERSION')
        self.code(self.post(body|{'supplier_id':'other'},key='same-scope'),'STOCK_ORDER_SUPPLIER',404)
        with self.factory.begin() as db:
            db.get(User,'Amanager').role='analyst'
        self.assertEqual(self.post(body,key='same-scope').status_code,403)

    def test_damaged_decision_does_not_hide_verified_warehouse_shortfall(self):
        self.plan()
        body=self.command()
        self.assertEqual(self.post(body).status_code,201)
        with self.factory.begin() as db:
            db.execute(update(OrderExpectation).values(order_fingerprint='0'*64))
        current=self.summary().json()
        self.assertIsNone(current['expectation'])
        self.assertEqual(current['expectation_action'],dict(can_change=False,basis=None))
        self.assertEqual(current['rows'][0]['short_qty'],'5')
        row=self.report()['items'][0]
        self.assertIsNone(row['expectation'])
        self.assertEqual(row['remaining']['kg'],'5')
        self.code(self.post(body),'STOCK_EXPECTATION_SOURCE_CHANGED')

    def test_two_managers_conflict_and_atomic_failure_leaves_no_partial_decision(self):
        self.plan()
        body=self.command()
        with self.factory.begin() as db:
            db.get(User,'Aadmin').role='manager'
        self.client('Aadmin')
        def fail_insert(mapper,connection,row):
            raise IntegrityError('simulated failure',None,None)
        event.listen(OrderExpectation,'before_insert',fail_insert)
        try:
            self.assertEqual(self.post(body,key='rollback-and-retry').status_code,409)
        finally:
            event.remove(OrderExpectation,'before_insert',fail_insert)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(OrderExpectation)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).filter_by(action='stock.order_expectation')),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Idempotency).filter_by(key='rollback-and-retry')),0)
        with ThreadPoolExecutor(max_workers=2) as pool:
            pair=list(pool.map(lambda actor:self.post(body,actor,key='rollback-and-retry'),('Amanager','Aadmin')))
        self.assertCountEqual([r.status_code for r in pair],[201,409])
        self.code(next(r for r in pair if r.status_code==409),'STOCK_EXPECTATION_VERSION')
        resume=self.command()
        with ThreadPoolExecutor(max_workers=2) as pool:
            pair=list(pool.map(lambda _:self.post(resume,key='same-resume-command'),range(2)))
        self.assertEqual([r.status_code for r in pair],[201,201])
        self.assertEqual(pair[0].json(),pair[1].json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(OrderExpectation)),2)

    def test_historical_cutoff_includes_only_decisions_known_on_that_day(self):
        self.real()
        self.plan()
        def clock(day):
            stamp=datetime.fromisoformat(day+'T09:00:00+00:00')
            return patch('apps.api.order_expectations.business_clock',return_value=(stamp,date.fromisoformat(day)))
        with clock('2026-01-02'):
            self.assertFalse(self.summary(as_of='2026-01-02').json()['expectation_action']['can_change'])
            self.approve_evidence()
            stopped=self.post(self.command(as_of='2026-01-02'))
            self.assertEqual(stopped.status_code,201,stopped.text)
        with clock('2026-01-03'):
            self.assertFalse(self.summary(as_of='2026-01-02').json()['expectation_action']['can_change'])
            cmd=self.command(as_of='2026-01-03')
            self.code(self.post(cmd|{'as_of':'2026-01-02'}),'STOCK_EXPECTATION_DAY_LOCKED')
            resumed=self.post(cmd)
            self.assertEqual(resumed.status_code,201,resumed.text)
            for day,state in [('2026-01-01','unmarked'),('2026-01-02','stopped'),('2026-01-03','resumed')]:
                self.assertEqual(self.report(as_of=day)['items'][0]['expectation']['state'],state)
                self.assertEqual(self.summary(as_of=day).json()['expectation']['state'],state)
