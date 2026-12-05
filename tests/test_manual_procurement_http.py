"""First-day purchases through actual HTTP, queue, approval and receiving; artificial data."""
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import csv
import io
import unittest
import uuid
from unittest.mock import patch

from sqlalchemy import func, select

from apps.api.db import Audit, Forecast, Job, Plan, ProductionPlan, Record, StockLedger, StockMovement
from apps.api.importing import insert_rows
from apps.worker import main as worker
import test_first_shift_recipe_requirements as first
import test_stock_api as stock


class ManualProcurementHttpTests(unittest.TestCase):
    client = stock.StockApiTests.client
    activation = stock.StockApiTests.activation
    post_preview = stock.StockApiTests.post_preview
    movement = stock.StockApiTests.movement

    def setUp(self):
        first.FirstShiftRequirementsTests.setUp(self)
        with self.factory.begin() as db:
            insert_rows(db,'A','inventory_lots',[dict(branch_id='001',snapshot_date=self.today,
                ingredient_id='0007',lot_id='counted-zero',on_hand_qty='0',unit='kg',
                expiry_date=(self.day+timedelta(days=5)).isoformat(),data_origin='REAL')])
            insert_rows(db,'A','suppliers',[dict(supplier_id=s,supplier_name='Supplier '+s,
                lead_time_days=lead,data_origin='REAL') for s,lead in [('now',0),('early',2)]])
            insert_rows(db,'A','supplier_offers',[dict(supplier_id=s,ingredient_id='0007',pack_qty='0.5',
                unit_cost_kzt='100',min_packs=1,max_packs=10,lead_time_days=lead,data_origin='REAL')
                for s,lead in [('now',0),('early',2)]])
        self.post_preview('/stock/recipes',self.activation(effective_date=(self.day-timedelta(days=1)).isoformat(),
            rows=[dict(ingredient_id='0007',net_qty_per_portion='0.125')]),'active-recipe')

    def save_basis(self, **changes):
        body=dict(branch_id='001',target_date=self.today,name='First lunch',reason='Manager counted planned guests',
                  portions=[dict(meal_id='01',portions=4)]) | changes
        client=self.client()
        preview=client.post('/api/v1/procurement/manual-bases/preview',json=body)
        self.assertEqual(preview.status_code,200,preview.text)
        saved=client.post('/api/v1/procurement/manual-bases',json=body|{'expected_fingerprint':preview.json()['preview_fingerprint']},
            headers={'Idempotency-Key':uuid.uuid4().hex})
        self.assertEqual(saved.status_code,201,saved.text)
        return saved.json()['id']

    def enqueue(self,basis,*,key='queue-purchase',actor='Amanager',**changes):
        return self.client(actor).post('/api/v1/procurement',json=dict(branch_id='001',manual_basis_id=basis,
            budget='100',strategy='point')|changes,headers={'Idempotency-Key':key})

    def calculate(self,basis,**changes):
        queued=self.enqueue(basis,**changes)
        self.assertEqual(queued.status_code,202,queued.text)
        self.assertTrue(worker.run_once(self.factory,calculator=worker.inline_calculation))
        identifier=queued.json()['run_id']
        run=self.client().get('/api/v1/runs/'+identifier).json()
        self.assertEqual(run['status'],'succeeded',run)
        response=self.client().get('/api/v1/plans/'+identifier)
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def decision(self,plan,action='approve',key='approve-purchase',**changes):
        return self.client().post('/api/v1/plans/'+plan['id']+'/'+action,json=dict(expected_version=1,
            reason='Manager checked portions and counted stock',acknowledge_shortage=False)|changes,
            headers={'Idempotency-Key':key})

    def assert_no_forecast_or_kitchen_plan(self):
        with self.factory() as db:
            for model in (Forecast,ProductionPlan):
                self.assertEqual(db.scalar(select(func.count()).select_from(model).where(model.organization_id=='A')),0)
            self.assertEqual(db.scalar(select(func.count(Record.id)).where(Record.organization_id=='A',Record.kind=='daily_sales')),0)

    def test_zero_sales_to_packs_explicit_approval_order_and_partial_receipt(self):
        basis=self.save_basis();plan=self.calculate(basis)
        self.assert_no_forecast_or_kitchen_plan()
        self.assertIsNone(plan['forecast_id'])
        self.assertEqual((plan['manual_basis_id'],plan['demand_basis'],plan['status'],plan['total_cost']),
                         (basis,'manual_portions','ready','100'))
        self.assertNotIn('private-test-reference',str(plan))
        self.assertNotIn('execution_context',plan['manual_basis_evidence'])
        self.assertEqual(plan['requirements'][0]['gross_required'],'1')
        self.assertEqual(plan['lines'][0]['packs'],2)
        self.assertEqual(plan['lines'][0]['purchased_qty'],'1')
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockLedger)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)),0)
        order='/api/v1/plans/'+plan['id']+'/supplier-order'
        self.assertEqual(self.client().get(order,params={'supplier_id':'now','version':1}).status_code,409)
        approved=self.decision(plan);self.assertEqual(approved.status_code,200,approved.text)
        self.assertEqual((approved.json()['status'],approved.json()['version']),('approved',2))
        self.assertEqual(self.decision(plan).json(),approved.json())
        document=self.client().get(order,params={'supplier_id':'now','version':2})
        self.assertEqual(document.status_code,200,document.text)
        before=document.content
        exported=self.client().get('/api/v1/plans/'+plan['id']+'/export')
        self.assertEqual(exported.status_code,200,exported.text)
        rows=list(csv.DictReader(io.StringIO(exported.text.lstrip('\ufeff'))))
        self.assertTrue(any(row['row_type']=='manual_portion' and row['meal_id']=='01' and row['portions']=='4' for row in rows))
        self.assertNotIn('private-test-reference',exported.text)
        self.post_preview('/stock/open',dict(branch_id='001',baseline_date=self.today,
            reason='Actual counted opening for first receipt'),'open-receiving')
        body=self.movement(business_date=self.today,source_reference='first-delivery',
            receipt_basis='external_invoice',purchase_order=dict(plan_id=plan['id'],plan_version=2,supplier_id='now'),
            supplier_name='Supplier now',lines=[dict(ingredient_id='0007',lot_id='received-one',unit='kg',quantity='0.5',
                unit_cost_kzt='100',expiry_date=(self.day+timedelta(days=5)).isoformat())])
        self.post_preview('/stock/movements',body,'first-receipt','Awarehouse')
        report=self.client('Awarehouse').get('/api/v1/stock/order-reconciliation',params=dict(branch_id='001',as_of=self.today,
            plan_id=plan['id'],plan_version=2,supplier_id='now'))
        self.assertEqual(report.status_code,200,report.text)
        self.assertEqual((report.json()['rows'][0]['received_qty'],report.json()['rows'][0]['short_qty']),('0.5','0.5'))
        self.assertEqual(self.client().get(order,params={'supplier_id':'now','version':2}).content,before)
        self.assert_no_forecast_or_kitchen_plan()
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count(Audit.id)).where(Audit.action=='plan.approved')),1)

    def test_shortage_needs_human_ack_and_lead_time_explanation_uses_manual_demand(self):
        basis=self.save_basis();plan=self.calculate(basis,budget='0')
        self.assertEqual(plan['shortage_count'],1)
        refused=self.decision(plan)
        self.assertEqual(refused.status_code,422,refused.text)
        self.assertEqual(refused.json()['detail']['code'],'SHORTAGE_ACK_REQUIRED')
        lead=self.client().get('/api/v1/plans/'+plan['id']+'/lead-time-options')
        self.assertEqual(lead.status_code,200,lead.text)
        self.assertEqual(lead.json()['status'],'ready',lead.json())
        self.assertIsNone(lead.json()['forecast_id'])
        self.assertEqual([(r['supplier_id'],r['shortage_qty'],r['order_by_date']) for r in lead.json()['items']],
                         [('early','1',(self.day-timedelta(days=2)).isoformat())])
        capacity=self.client().get('/api/v1/plans/'+plan['id']+'/kitchen-capacity',params={'branch_id':'001'})
        self.assertEqual(capacity.status_code,200,capacity.text)
        self.assertEqual(capacity.json()['reason'],'manual_basis_without_reservations')
        approved=self.decision(plan,acknowledge_shortage=True)
        self.assertEqual(approved.status_code,200,approved.text)

    def test_queued_replay_survives_changed_inputs_but_new_calculation_and_approval_refuse(self):
        basis=self.save_basis();plan=self.calculate(basis)
        self.post_preview('/stock/recipes',self.activation(effective_date=self.today,expected_version=1,
            recipe_version='new-size',rows=[dict(ingredient_id='0007',net_qty_per_portion='0.25')]),'changed-recipe')
        replay=self.enqueue(basis)
        self.assertEqual(replay.status_code,202,replay.text)
        self.assertEqual(replay.json()['run_id'],plan['id'])
        self.assertEqual(self.enqueue(basis,key='new-queue').status_code,409)
        self.assertEqual(self.decision(plan).status_code,409)
        rejected=self.decision(plan,action='reject',key='reject-old')
        self.assertEqual(rejected.status_code,200,rejected.text)
        self.assertEqual(rejected.json()['status'],'rejected')
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count(Job.id)).where(Job.organization_id=='A')),1)

    def test_scope_roles_csrf_exact_command_and_native_refusals(self):
        basis=self.save_basis()
        for actor in ('Aanalyst','Awarehouse','Bmanager'):
            response=self.enqueue(basis,actor=actor,key='foreign-'+actor)
            self.assertIn(response.status_code,(403,404),response.text)
        self.assertEqual(self.enqueue(basis,branch_id='002').status_code,403)
        for changes in ({'forecast_id':'foreign'},{'production_plan_id':'foreign'},{'strategy':'p90_stress'}):
            self.assertEqual(self.enqueue(basis,**changes).status_code,422)
        body=dict(branch_id='001',manual_basis_id=basis,budget='100',strategy='point')
        self.assertEqual(self.client().post('/api/v1/procurement',json=body).status_code,422)
        bad=self.client().post('/api/v1/procurement',json=body,headers={'X-CSRF-Token':'wrong','Idempotency-Key':'bad'})
        self.assertEqual(bad.status_code,403)
        token=self.client().post('/api/v1/auth/token',json=dict(email='Amanager@fixture.invalid',password=stock.PASSWORD)).json()['access_token']
        native=self.client().post('/api/v1/procurement',json=body,headers={'Authorization':'Bearer '+token,'Idempotency-Key':'native'})
        self.assertEqual(native.status_code,403,native.text)
        first=self.enqueue(basis)
        self.assertEqual(first.status_code,202,first.text)
        self.assertEqual(self.enqueue(basis).json(),first.json())
        conflict=self.enqueue(basis,budget='101')
        self.assertEqual(conflict.status_code,409,conflict.text)
        self.assertEqual(conflict.json()['detail']['code'],'IDEMPOTENCY_CONFLICT')

    def test_midnight_blocks_new_decision_but_recovers_already_saved_decision_and_queue(self):
        from apps.api.data_policy import business_clock, policy_context
        basis=self.save_basis();plan=self.calculate(basis)
        with self.factory() as db:
            instant,day=business_clock(policy_context(db,'A'))
        tomorrow=(instant+timedelta(days=1),day+timedelta(days=1))
        with patch('apps.api.manual_procurement.business_clock',return_value=tomorrow):
            refusal=self.decision(plan)
            self.assertEqual(refusal.status_code,409,refusal.text)
            self.assertEqual(refusal.json()['detail']['code'],'MANUAL_PROCUREMENT_DAY')
            self.assertEqual(self.enqueue(basis).json()['run_id'],plan['id'])
            self.assertEqual(self.enqueue(basis,key='after-midnight').status_code,409)
        approved=self.decision(plan)
        self.assertEqual(approved.status_code,200,approved.text)
        with patch('apps.api.manual_procurement.business_clock',return_value=tomorrow):
            self.assertEqual(self.decision(plan).json(),approved.json())
            self.assertEqual(self.client().get('/api/v1/plans/'+plan['id']).status_code,200)

    def test_invalid_stored_manual_context_refuses_approval_without_internal_error(self):
        basis=self.save_basis();plan=self.calculate(basis)
        with self.factory.begin() as db:
            stored=db.get(Plan,plan['id']);result=deepcopy(stored.result)
            result['execution_context']['target_date']='not-a-date';stored.result=result
        response=self.decision(plan)
        self.assertEqual(response.status_code,409,response.text)
        with self.factory() as db:
            self.assertEqual(db.get(Plan,plan['id']).status,'ready')

    def test_same_queue_key_in_two_tabs_creates_one_job(self):
        basis=self.save_basis()
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses=list(pool.map(lambda _:self.enqueue(basis),range(2)))
        self.assertEqual([r.status_code for r in responses],[202,202],[r.text for r in responses])
        self.assertEqual(responses[0].json(),responses[1].json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count(Job.id)).where(Job.organization_id=='A')),1)

    def test_changed_zero_portion_recipe_is_visible_in_plan_freshness(self):
        self.post_preview('/stock/recipes',self.activation(meal_id='02',effective_date=(self.day-timedelta(days=1)).isoformat(),
            rows=[dict(ingredient_id='0008',net_qty_per_portion='0.125')]),'zero-recipe')
        basis=self.save_basis(portions=[dict(meal_id='01',portions=4),dict(meal_id='02',portions=0)])
        plan=self.calculate(basis)
        self.assertEqual(plan['input_freshness'],'unchanged')
        self.post_preview('/stock/recipes',self.activation(meal_id='02',effective_date=self.today,expected_version=1,
            recipe_version='changed-zero',rows=[dict(ingredient_id='0008',net_qty_per_portion='0.25')]),'zero-changed')
        latest=self.client().get('/api/v1/plans/'+plan['id'])
        self.assertEqual(latest.status_code,200,latest.text)
        self.assertEqual(latest.json()['input_freshness'],'changed')
        self.assertEqual(latest.json()['manual_basis_evidence'],plan['manual_basis_evidence'])
        self.assertEqual(self.decision(plan).status_code,409)

    def test_mismatched_saved_menu_is_hidden_and_not_exported(self):
        basis=self.save_basis();plan=self.calculate(basis)
        with self.factory.begin() as db:
            stored=db.get(Plan,plan['id']);result=deepcopy(stored.result)
            result['manual_basis_evidence']['name']='Wrong stored label';stored.result=result
        response=self.client().get('/api/v1/plans/'+plan['id'])
        self.assertEqual(response.status_code,200,response.text)
        self.assertIsNone(response.json()['manual_basis_evidence'])
        self.assertEqual(response.json()['input_freshness'],'unknown')
        self.assertEqual(self.client().get('/api/v1/plans/'+plan['id']+'/export').status_code,409)

    def test_missing_or_mixed_manual_evidence_is_unknown_without_leaking_a_second_basis(self):
        basis=self.save_basis();plan=self.calculate(basis)
        with self.factory() as db:
            original=deepcopy(db.get(Plan,plan['id']).result)
        for kind in ('missing','mixed','wrong-context','wrong-branch'):
            with self.subTest(kind=kind):
                altered=deepcopy(original)
                if kind=='missing':del altered['manual_basis_evidence']
                elif kind=='mixed':altered['production_plan_evidence']={'reason':'UNRELATED_PRIVATE_NOTE'}
                elif kind=='wrong-branch':altered['branch_id']='other-branch'
                else:altered['execution_context']['target_date']=(self.day-timedelta(days=1)).isoformat()
                with self.factory.begin() as db:db.get(Plan,plan['id']).result=altered
                response=self.client().get('/api/v1/plans/'+plan['id'])
                self.assertEqual(response.status_code,200,response.text)
                self.assertEqual(response.json()['input_freshness'],'unknown')
                self.assertIsNone(response.json()['manual_basis_evidence'])
                self.assertIsNone(response.json()['production_plan_evidence'])
                self.assertNotIn('UNRELATED_PRIVATE_NOTE',response.text)
                self.assertEqual(self.client().get('/api/v1/plans/'+plan['id']+'/export').status_code,409)
                self.assertEqual(self.decision(plan).status_code,409)
