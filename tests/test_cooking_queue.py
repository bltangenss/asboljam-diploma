"""Operational status is shared across people but scoped to one explicit working selection."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Event
from unittest.mock import patch
import unittest
import uuid

from sqlalchemy import func, select

from apps.api import cooking_queue
from apps.api.cooking_queue import KitchenTaskEvent
from apps.api.data_policy import execution_context
from apps.api.db import Audit, DayClosure, DayFinalization, Forecast, Organization, OrganizationSource, Plan, Record, StockMovement, User, now
from apps.api.importing import insert_rows, rows_for
from apps.api.lineage import capture_lineage
import test_stock_api as fixture


class CookingQueueTests(unittest.TestCase):
    setUp=fixture.StockApiTests.setUp
    client=fixture.StockApiTests.client
    forecast=fixture.StockApiTests.forecast
    day='2026-01-01'
    branch='001'
    path='/api/v1/cooking-queue'

    def read(self,actor='Amanager',**params):
        return self.client(actor).get(self.path,params=dict(branch_id=self.branch,target_date=self.day)|params)

    def variant(self,portions):
        body=dict(branch_id=self.branch,forecast_id='forecast',name='Lunch',reason='Reviewed portions for lunch',
                  portions=[dict(meal_id='01',portions=portions)])
        r=self.client().post('/api/v1/production-plans',json=body,headers={'Idempotency-Key':uuid.uuid4().hex})
        self.assertEqual(r.status_code,201,r.text)
        return r.json()['id']

    def choose(self,plan,version=0):
        r=self.client().post('/api/v1/working-plan',json=dict(branch_id=self.branch,production_plan_id=plan,
             expected_version=version,reason_code='kitchen_capacity',reason='Work from this version'),
             headers={'Idempotency-Key':uuid.uuid4().hex})
        self.assertEqual(r.status_code,201,r.text)
        return r.json()['selection']

    def setup_plan(self):
        self.forecast()
        return self.choose(self.variant(12))

    def post(self,selection,revision=0,state='in_progress',actor='Amanager',key=None,headers=None,**extra):
        body=dict(branch_id=self.branch,target_date=self.day,selection_id=selection['id'],
                  expected_working_version=selection['version'],meal_id='01',expected_revision=revision,state=state)|extra
        return self.client(actor).post(self.path+'/transitions',json=body,
            headers={'Idempotency-Key':key or uuid.uuid4().hex}|(headers or {}))

    def code(self,response,expected,status=409):
        self.assertEqual(response.status_code,status,response.text)
        self.assertEqual(response.json()['detail']['code'],expected)

    def test_shared_state_replay_corrections_do_not_post_measured_portions_or_stock(self):
        empty=self.read().json()
        self.assertEqual((empty['blocked_reason'],empty['plan_freshness']),('no_working_plan','unknown'))
        selected=self.setup_plan()
        initial=self.read().json()
        self.assertTrue(initial['write_allowed'])
        self.assertEqual(initial['plan_freshness'],'unchanged')
        self.assertEqual(initial['rows'],[dict(meal_id='01',meal_name='01',planned_portions=12,state='waiting',
                                               revision=0,actor_id=None,recorded_at=None)])
        self.code(self.post(selected,state='ready'),'COOKING_STATE_INVALID',422)
        self.code(self.post(selected,acknowledge_previous=True),'COOKING_ACK_UNEXPECTED',422)
        start=self.post(selected,key='shared-start')
        self.assertEqual(start.status_code,201,start.text)
        receipt=start.json()
        self.assertEqual((receipt['actor_id'],receipt['state'],receipt['revision']),('Amanager','in_progress',1))
        self.assertTrue(receipt['recorded_at'])
        admin_view=self.read('Aadmin').json()['rows'][0]
        self.assertEqual(admin_view['recorded_at'],receipt['recorded_at'])
        self.code(self.post(selected,1,'waiting'),'COOKING_REASON_REQUIRED',422)
        correction=self.post(selected,1,'waiting',actor='Aadmin',reason='Ошибочно начал')
        self.assertEqual(correction.status_code,201)
        self.assertEqual(self.post(selected,2).status_code,201)
        finish=self.post(selected,3,'ready',actor='Aadmin')
        self.assertEqual(finish.status_code,201,finish.text)
        self.assertEqual(self.read().json()['rows'][0]['actor_id'],'Aadmin')
        self.code(self.post(selected,4),'COOKING_REASON_REQUIRED',422)
        self.assertEqual(self.post(selected,4,reason='Блюдо ещё на плите').status_code,201)
        self.assertEqual(self.post(selected,key='shared-start').json(),receipt)
        self.code(self.post(selected,1,key='shared-start'),'IDEMPOTENCY_CONFLICT')
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(KitchenTaskEvent)),5)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='cooking_queue.transition')),5)
            self.assertTrue(all(db.scalar(select(func.count()).select_from(model))==0 for model in (StockMovement,Plan,DayClosure)))

    def test_switch_and_reselect_requires_acknowledging_previously_started_dish(self):
        a=self.setup_plan()
        first=self.post(a,key='start-on-plan-A')
        b=self.choose(self.variant(0),1)
        report=self.read().json()
        self.assertEqual(report['rows'],[])
        previous,=report['previous_rows']
        self.assertEqual((previous['meal_id'],previous['selection_id'],previous['planned_portions']),('01',a['id'],12))
        self.code(self.post(b),'COOKING_MEAL_NOT_PLANNED',422)
        self.code(self.post(a,1,'ready'),'COOKING_SELECTION_CHANGED')
        again=self.choose(a['production_plan_id'],2)
        report=self.read().json()
        self.assertEqual(report['rows'][0]['revision'],0)
        self.assertEqual(report['previous_rows'],[previous])
        self.code(self.post(again),'COOKING_PREVIOUS_ACK_REQUIRED',422)
        self.code(self.post(again,acknowledge_previous=True),'COOKING_REASON_REQUIRED',422)
        approved=self.post(again,acknowledge_previous=True,reason='Проверена предыдущая партия')
        self.assertEqual(approved.status_code,201,approved.text)
        self.assertTrue(approved.json()['acknowledge_previous'])
        self.assertEqual(self.post(a,key='start-on-plan-A').json(),first.json())

    def test_explicitly_corrected_start_is_not_a_remaining_duplicate_risk(self):
        chosen=self.setup_plan()
        self.assertEqual(self.post(chosen).status_code,201)
        self.assertEqual(self.post(chosen,1,'waiting',reason='Wrong item marked').status_code,201)
        next_choice=self.choose(self.variant(9),1)
        self.assertEqual(self.read().json()['previous_rows'],[])
        self.assertEqual(self.post(next_choice).status_code,201)
        with self.factory.begin() as db:
            events=list(db.scalars(select(KitchenTaskEvent).filter_by(selection_id=chosen['id'])
                                   .order_by(KitchenTaskEvent.revision)))
            self.assertEqual([event.state for event in events],['in_progress','waiting'])
            self.assertEqual(events[-1].reason,'Wrong item marked')

    def test_one_read_does_not_mix_concurrent_selection_and_kitchen_marks(self):
        chosen=self.setup_plan()
        self.assertEqual(self.post(chosen).status_code,201)
        next_plan=self.variant(5)
        self.client('Aanalyst')
        entered,release=Event(),Event()
        real_latest=cooking_queue.latest_events
        def pause_reader(*args):
            if not entered.is_set():
                entered.set()
                if not release.wait(15):
                    raise RuntimeError('Timed out waiting for a concurrent commit')
            return real_latest(*args)
        with patch.object(cooking_queue,'latest_events',side_effect=pause_reader), ThreadPoolExecutor() as pool:
            reading=pool.submit(self.read,'Aanalyst')
            try:
                self.assertTrue(entered.wait(15))
                next_choice=self.choose(next_plan,1)
                self.assertEqual(self.post(next_choice,acknowledge_previous=True,reason='Previous batch checked').status_code,201)
            finally:
                release.set()
            report=reading.result().json()
        self.assertEqual(report['selection']['id'],chosen['id'])
        self.assertEqual(report['previous_rows'],[])
        self.assertEqual(report['rows'][0]['planned_portions'],12)
        latest=self.read().json()
        self.assertEqual(latest['rows'][0]['planned_portions'],5)
        self.assertEqual(latest['previous_rows'][0]['selection_id'],chosen['id'])

    def test_closed_finalized_or_stale_selection_is_readable_and_cannot_advance(self):
        chosen=self.setup_plan()
        saved=self.post(chosen,key='before-closing').json()
        with self.factory.begin() as db:
            db.add(DayClosure(organization_id='A',branch_id=self.branch,business_date=self.day,status='closed',version=2,
                is_open=1,lines=[],data_origin='SYNTHETIC',batch_ids=[],created_by='Aadmin',updated_by='Aadmin'))
        closed=self.read().json()
        self.assertEqual(closed['rows'][0]['state'],'in_progress')
        self.assertEqual((closed['blocked_reason'],closed['plan_freshness']),('day_closed','unchanged'))
        with self.factory.begin() as db:
            previous_sale=db.scalar(select(Record).filter_by(organization_id='A',kind='daily_sales'))
            previous_sale.data=dict(previous_sale.data,units_sold=8,available_portions=8)
        closed=self.read().json()
        self.assertEqual((closed['blocked_reason'],closed['plan_freshness'],closed['write_allowed']),
                         ('day_closed','changed',False))
        self.assertEqual(closed['rows'][0]['state'],'in_progress')
        self.code(self.post(chosen,1,'ready'),'COOKING_DAY_LOCKED')
        self.assertEqual(self.post(chosen,key='before-closing').json(),saved)
        with self.factory.begin() as db:
            db.delete(db.get(DayClosure,('A',self.branch,self.day)))
            db.add(DayFinalization(id='lock-test',organization_id='A',branch_id=self.branch,business_date=self.day,
                closure_version=2,mode='calendar_elapsed',declared_by='Amanager',declared_at_utc=self.day,
                timezone='Asia/Qyzylorda',source_context={},sealed_sales=[],sealed_closure={},sales_sha256='0'*64,
                closure_sha256='0'*64))
        self.code(self.post(chosen,1,'ready'),'COOKING_DAY_LOCKED')
        with self.factory.begin() as db:
            finalization=db.get(DayFinalization,'lock-test')
            finalization.revoked_at=now()
            finalization.revoked_by='Aadmin'
            finalization.revoked_reason='Reopened in the test'
            f=db.get(Forecast,'forecast')
            f.result=dict(f.result,target_date='2026-01-02')
        invalid=self.read().json()
        self.assertEqual((invalid['blocked_reason'],invalid['plan_freshness']),('plan_changed','unknown'))
        self.code(self.post(chosen,1,'ready'),'COOKING_PLAN_CHANGED')

    def test_gate_roles_branch_source_and_calendar(self):
        chosen=self.setup_plan()
        self.assertEqual(self.read('Bmanager').json()['rows'],[])
        self.assertEqual(self.read(branch_id='002').status_code,403)
        self.code(self.post(chosen,actor='Bmanager'),'COOKING_SELECTION_CHANGED')
        for role in ('Awarehouse','Aanalyst'):
            self.assertEqual(self.read(role).json()['blocked_reason'],'read_only')
            self.assertEqual(self.post(chosen,actor=role).status_code,403)
        self.assertEqual(self.post(chosen,headers={'X-CSRF-Token':'incorrect'}).status_code,403)
        self.assertEqual(self.post(chosen,headers={'Origin':'https://wrong.example'}).status_code,403)
        client=self.client()
        credentials=client.post('/api/v1/auth/token',json={'email':'Amanager@fixture.invalid','password':fixture.PASSWORD}).json()
        bearer={'Authorization':'Bearer '+credentials['access_token']}
        self.assertEqual(client.get(self.path,params={'branch_id':self.branch,'target_date':self.day},headers=bearer).status_code,403)
        self.assertEqual(self.post(chosen,headers=bearer).status_code,403)
        self.assertEqual(self.post(chosen,expected_revision=True).status_code,422)
        self.assertEqual(self.post(chosen,key='still-private').status_code,201)
        with self.factory.begin() as db:
            db.get(Organization,'A').timezone='UTC'
        self.code(self.read(),'COOKING_SOURCE_CHANGED')
        self.code(self.post(chosen,key='still-private'),'IDEMPOTENCY_CONFLICT')

    def test_parallel_users_compete_on_one_meal_and_repeatable_keys_store_one_event(self):
        chosen=self.setup_plan()
        with self.factory.begin() as db:
            db.get(User,'Aadmin').role='manager'
        # Both ids now belong to different managers with independent sessions.
        self.client('Aadmin')
        with ThreadPoolExecutor(max_workers=2) as pool:
            competing=list(pool.map(lambda who:self.post(chosen,actor=who),('Aadmin','Amanager')))
        self.assertCountEqual([r.status_code for r in competing],[201,409])
        loser=next(r for r in competing if r.status_code==409)
        self.code(loser,'COOKING_REVISION_CONFLICT')
        with ThreadPoolExecutor(max_workers=2) as pool:
            replay=list(pool.map(lambda _:self.post(chosen,1,'ready',key='complete-shared'),range(2)))
        self.assertEqual([r.status_code for r in replay],[201,201])
        self.assertEqual(replay[0].json(),replay[1].json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(KitchenTaskEvent)),2)

    def test_real_source_accepts_only_current_branch_day_and_retains_prior_receipt(self):
        self.forecast()
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='test-kitchen',mapping_version='v1',branch_id=self.branch,
                authorization_reference='private-test-attestation',purpose='test_fixture',actor_id='operator'))
            for record in db.scalars(select(Record).filter_by(organization_id='A')):
                record.data=dict(record.data,data_origin='REAL')
            db.flush()
            previous=rows_for(db,'A','inventory_lots',self.branch)[0]
            insert_rows(db,'A','inventory_lots',[dict(previous,snapshot_date='2025-12-31')])
            f=db.get(Forecast,'forecast')
            f.result=dict(f.result,data_origin='REAL',execution_context=execution_context(db,'A',self.branch,'2025-12-31'),
                          input_lineage=capture_lineage(db,'A',[dict(kind='daily_sales',branch_id=self.branch,date_lte='2025-12-31',
                              rows=rows_for(db,'A','daily_sales',self.branch))]))
        selection=self.choose(self.variant(6))
        with patch('apps.api.cooking_queue.business_clock',return_value=(None,date(2025,12,31))):
            self.assertEqual(self.read().json()['blocked_reason'],'outside_business_day')
            self.code(self.post(selection),'COOKING_DAY_LOCKED')
        with patch('apps.api.cooking_queue.business_clock',return_value=(None,date(2026,1,1))):
            response=self.post(selection,key='only-today')
            self.assertEqual(response.status_code,201,response.text)
            self.assertNotIn('private-test-attestation',self.read().text)
        with patch('apps.api.cooking_queue.business_clock',return_value=(None,date(2026,1,2))):
            self.code(self.post(selection,1,'ready'),'COOKING_DAY_LOCKED')
            self.assertEqual(self.post(selection,key='only-today').json(),response.json())
            with self.factory.begin() as db:
                sale=db.scalar(select(Record).filter_by(organization_id='A',kind='daily_sales'))
                sale.data=dict(sale.data,units_sold=8,available_portions=8)
            previous=self.read().json()
            self.assertEqual((previous['blocked_reason'],previous['plan_freshness'],previous['write_allowed']),
                             ('outside_business_day','changed',False))
        with self.factory.begin() as db:
            db.get(OrganizationSource,'A').mapping_version='v2'
        self.code(self.post(selection,key='only-today'),'IDEMPOTENCY_CONFLICT')
        self.code(self.read(),'COOKING_SOURCE_CHANGED')
