"""Manager-confirmed labor norms and saved staffing estimates on isolated databases."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import date
from unittest.mock import patch
import unittest

from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from apps.api.data_policy import execution_context
from apps.api.db import Audit, DayClosure, Forecast, Idempotency, Organization, OrganizationSource, Plan, ProductionPlan, Record, StockMovement, User
from apps.api.importing import rows_for
from apps.api.lineage import capture_lineage
from apps.api.production_workload import WorkloadSheet
import test_production_plans as fixture


class ProductionWorkloadTests(unittest.TestCase):
    setUpClass=classmethod(fixture.ProductionPlanTests.setUpClass.__func__)
    setUp=fixture.ProductionPlanTests.setUp
    client=fixture.ProductionPlanTests.client
    compute_forecast=fixture.ProductionPlanTests.compute_forecast
    correct_sale=fixture.ProductionPlanTests.correct_sale
    save=fixture.ProductionPlanTests.save
    payload=fixture.ProductionPlanTests.payload

    def data(self,**changes):
        return dict(branch_id='1',common_minutes='10',available_minutes_per_cook=30,planned_cooks=1,
                    norms=[dict(meal_id='1',batch_size=10,minutes_per_batch='8.50',setup_minutes='2')]) | changes

    def plan(self,c,portions=23):
        return self.save(c,self.compute_forecast(c),portions)

    def preview(self,c,plan,**changes):
        return c.post('/api/v1/production-plans/'+plan['id']+'/workload/preview',json=self.data(**changes))

    def persist(self,c,plan,preview,key='save-workload',**changes):
        body=self.data(**changes) | dict(expected_fingerprint=preview['preview_fingerprint'],reason='Chef reviewed shift')
        return c.post('/api/v1/production-plans/'+plan['id']+'/workload',json=body,headers={'Idempotency-Key':key})

    def get_sheet(self,c,doc,branch='1'):
        return c.get('/api/v1/workload-sheets/'+doc['id'],params={'branch_id':branch})

    def test_batches_person_minutes_capacity_lower_bound_and_immutable_snapshot(self):
        c=self.client();plan=self.plan(c)
        before=deepcopy(plan['portions'])
        response=self.preview(c,plan)
        self.assertEqual(response.status_code,200,response.text)
        doc=response.json()
        self.assertEqual((doc['rows'][0]['batches'],doc['rows'][0]['person_minutes']),(3,'27.50'))
        self.assertEqual((doc['known_person_minutes'],doc['total_person_minutes'],doc['minimum_cooks'],
                          doc['available_person_minutes'],doc['shortage_minutes'],doc['spare_minutes']),('37.50','37.50',2,'30.00','7.50','0.00'))
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(WorkloadSheet)),0)
        posted=self.persist(c,plan,doc)
        self.assertEqual(posted.status_code,201,posted.text)
        saved=posted.json()
        self.assertEqual(self.get_sheet(c,saved).json(),saved)
        self.assertEqual(self.persist(c,plan,doc).json(),saved)
        self.assertEqual(self.persist(c,plan,doc,planned_cooks=2).status_code,409)
        self.assertEqual(self.persist(c,plan,doc,key='new-sheet-key',planned_cooks=2).json()['detail']['code'],'WORKLOAD_PREVIEW_CHANGED')
        for cooks, expected in [(0,('0.00','37.50','0.00')),(2,('60.00','0.00','22.50'))]:
            alternate=self.preview(c,plan,planned_cooks=cooks).json()
            self.assertEqual(tuple(alternate[k] for k in ('available_person_minutes','shortage_minutes','spare_minutes')),expected)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(WorkloadSheet)),1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='production_workload.saved')),1)
            self.assertEqual(db.get(ProductionPlan,plan['id']).document['portions'],before)
            for model in (Plan,StockMovement):
                self.assertEqual(db.scalar(select(func.count()).select_from(model)),0)

    def test_incomplete_zero_portion_and_zero_time_are_distinct_and_partial_can_be_saved(self):
        c=self.client();forecast=self.compute_forecast(c)
        with self.factory.begin() as db:
            row=db.get(Forecast,forecast)
            row.result=row.result | {'predictions':row.result['predictions'] + [
                dict(meal_id='002',meal_name='Side',point_forecast=5),dict(meal_id='003',meal_name='Closed',point_forecast=0)]}
        payload=self.payload(forecast) | {'portions':[dict(meal_id='1',portions=23),dict(meal_id='002',portions=8),dict(meal_id='003',portions=0)]}
        saved=c.post('/api/v1/production-plans',json=payload,headers={'Idempotency-Key':'multi-dish-plan'})
        self.assertEqual(saved.status_code,201,saved.text)
        plan=saved.json()
        partial=self.preview(c,plan).json()
        self.assertEqual((partial['status'],partial['known_person_minutes'],partial['missing_meal_ids']),('incomplete','37.50',['002']))
        for name in ('total_person_minutes','minimum_cooks','shortage_minutes','spare_minutes'):
            self.assertIsNone(partial[name])
        by_id={r['meal_id']:r for r in partial['rows']}
        self.assertEqual((by_id['002']['batches'],by_id['002']['person_minutes']),(None,None))
        self.assertEqual((by_id['003']['batches'],by_id['003']['person_minutes']),(0,'0.00'))
        self.assertEqual(self.persist(c,plan,partial).status_code,201)
        norms=self.data()['norms']+[dict(meal_id='002',batch_size=8,minutes_per_batch='0'),dict(meal_id='003',batch_size=5,minutes_per_batch='1',setup_minutes='400')]
        full=self.preview(c,plan,norms=norms).json()
        self.assertEqual(full['status'],'complete')
        self.assertEqual(full['total_person_minutes'],'37.50')

    def test_copies_norms_only_from_selected_scoped_prior_sheet_and_marks_edited_norms(self):
        c=self.client();first=self.plan(c)
        saved=self.persist(c,first,self.preview(c,first).json()).json()
        second=self.save(c,first['forecast_id'],portions=11)
        source=dict(norms_source_sheet_id=saved['id'],common_minutes='3.33',planned_cooks=0)
        doc=self.preview(c,second,**source).json()
        self.assertEqual((doc['settings']['planned_cooks'],doc['rows'][0]['portions'],doc['rows'][0]['norm_source']),(0,11,'copied'))
        self.assertEqual(doc['norms_source']['production_plan_id'],first['id'])
        self.assertEqual(doc['total_person_minutes'],'22.33')
        changed=[dict(self.data()['norms'][0],minutes_per_batch='4.25')]
        self.assertEqual(self.preview(c,second,**source,norms=changed).json()['rows'][0]['norm_source'],'manual')
        self.assertEqual(self.preview(c,second,norms_source_sheet_id='no-document').status_code,404)
        with self.factory.begin() as db:
            # Guard against a later dated sheet even when the source remains in the same branch.
            db.get(WorkloadSheet,saved['id']).target_date='2026-01-02'
        self.assertEqual(self.preview(c,second,**source).json()['detail']['code'],'WORKLOAD_NORMS_FUTURE')

    def test_roles_branch_org_staleness_and_replay_after_data_changes(self):
        c=self.client();b=self.client('B');plan=self.plan(c)
        preview=self.preview(c,plan).json()
        saved=self.persist(c,plan,preview).json()
        self.assertEqual(self.get_sheet(b,saved).status_code,404)
        self.assertEqual(self.preview(b,plan).status_code,404)
        self.assertEqual(self.get_sheet(c,saved,branch='2').status_code,403)
        self.assertEqual(self.preview(c,plan,branch_id='2').status_code,403)
        self.correct_sale(14)
        self.assertEqual(self.preview(c,plan).json()['detail']['code'],'INPUTS_CHANGED')
        self.assertEqual(self.persist(c,plan,preview).json(),saved)
        self.assertEqual(self.persist(c,plan,preview,key='another-attempt').status_code,409)
        for role in ('analyst','warehouse'):
            with self.factory.begin() as db:
                db.get(User,'A-user').role=role
            self.assertEqual(self.preview(c,plan).status_code,403)
            self.assertEqual(self.persist(c,plan,preview).status_code,403)
            self.assertEqual(self.get_sheet(c,saved).json(),saved)
            listing=c.get('/api/v1/workload-sheets',params=dict(branch_id='1',production_plan_id=plan['id'])).json()
            self.assertEqual((listing['total'],listing['items'][0]['id']),(1,saved['id']))
        with self.factory.begin() as db:
            db.get(Organization,'A').timezone='UTC'
        self.assertEqual(self.get_sheet(c,saved).json()['detail']['code'],'WORKLOAD_SOURCE_CHANGED')

    def test_real_today_tomorrow_only_closed_day_and_explicit_warehouse_read(self):
        c=self.client();forecast=self.compute_forecast(c)
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='generated-test',mapping_version='fixture-v1',
                branch_id='1',authorization_reference='private-fixture-reference',purpose='test_fixture',actor_id='operator'))
            for record in db.scalars(select(Record).where(Record.organization_id=='A')):
                record.data=dict(record.data,data_origin='REAL')
            db.flush()
            context=execution_context(db,'A','1','2025-12-31')
            row=db.get(Forecast,forecast)
            lineage=capture_lineage(db,'A',[dict(kind='daily_sales',rows=rows_for(db,'A','daily_sales','1'),branch_id='1',date_lte='2025-12-31')])
            row.result=dict(row.result,data_origin='REAL',execution_context=context,input_lineage=lineage)
        plan=self.save(c,forecast,21)
        for day in (date(2025,12,30),date(2026,1,2)):
            with patch('apps.api.production_workload.business_clock',return_value=(None,day)):
                self.assertEqual(self.preview(c,plan).json()['detail']['code'],'WORKLOAD_DAY_LOCKED')
        with patch('apps.api.production_workload.business_clock',return_value=(None,date(2025,12,31))):
            preview=self.preview(c,plan)
            self.assertEqual(preview.status_code,200,preview.text)
            self.assertEqual(preview.json()['usage_mode'],'TEST')
            saved=self.persist(c,plan,preview.json()).json()
            self.assertNotIn('private-fixture-reference',str(saved))
        with self.factory.begin() as db:
            db.add(DayClosure(organization_id='A',branch_id='1',business_date='2026-01-01',status='closed',version=2,
                is_open=1,created_by='A-user',updated_by='A-user',closed_by='A-user',closed_at='2026-01-01T15:00:00Z',
                lines=[],batch_ids=[],data_origin='REAL'))
        with patch('apps.api.production_workload.business_clock',return_value=(None,date(2026,1,1))):
            self.assertEqual(self.preview(c,plan).json()['detail']['code'],'WORKLOAD_DAY_LOCKED')
            self.assertEqual(self.get_sheet(c,saved).json(),saved)

    def test_invalid_rows_idempotent_race_and_database_rollback(self):
        c=self.client();plan=self.plan(c);norm=self.data()['norms'][0]
        for changes in ({'norms':[norm,norm]},{'norms':[norm | {'meal_id':'other'}]},
                        {'norms':[norm | {'batch_size':0}]},{'norms':[norm | {'minutes_per_batch':'1.003'}]},
                        {'available_minutes_per_cook':0},{'planned_cooks':False},{'norms':[norm | {'salary':'no'}]}):
            self.assertEqual(self.preview(c,plan,**changes).status_code,422)
        preview=self.preview(c,plan).json()
        pg=self.app.state.engine.dialect.name=='postgresql'
        with self.factory.begin() as db:
            if pg:
                db.execute(text("""CREATE FUNCTION workload_abort() RETURNS trigger LANGUAGE plpgsql AS
                    $$ BEGIN RAISE EXCEPTION 'fixture failure' USING ERRCODE='23514'; END $$"""))
                db.execute(text("""CREATE TRIGGER workload_failure BEFORE INSERT ON production_workload_sheets
                    FOR EACH ROW EXECUTE FUNCTION workload_abort()"""))
            else:
                db.execute(text("""CREATE TRIGGER workload_failure BEFORE INSERT ON production_workload_sheets
                    BEGIN SELECT RAISE(ABORT,'fixture failure'); END"""))
        self.assertEqual(self.persist(c,plan,preview).status_code,409)
        with self.factory.begin() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(WorkloadSheet)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Idempotency).where(Idempotency.key=='save-workload')),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='production_workload.saved')),0)
            db.execute(text('DROP TRIGGER workload_failure ON production_workload_sheets' if pg else 'DROP TRIGGER workload_failure'))
        def send(_):
            with TestClient(self.app) as parallel:
                parallel.cookies.update(c.cookies);parallel.headers.update(c.headers)
                return self.persist(parallel,plan,preview)
        with ThreadPoolExecutor(max_workers=2) as pool:
            result=list(pool.map(send,range(2)))
        self.assertEqual([r.status_code for r in result],[201,201])
        self.assertEqual(result[0].json(),result[1].json())
        previews=[preview,self.preview(c,plan,planned_cooks=2).json()]
        def competing(i):
            with TestClient(self.app) as parallel:
                parallel.cookies.update(c.cookies)
                parallel.headers.update(c.headers)
                return self.persist(parallel,plan,previews[i],key='different-variant-race',planned_cooks=i+1)
        with ThreadPoolExecutor(max_workers=2) as pool:
            conflicting=list(pool.map(competing,range(2)))
        self.assertEqual(sorted(r.status_code for r in conflicting),[201,409])
        self.assertEqual(next(r for r in conflicting if r.status_code==409).json()['detail']['code'],'IDEMPOTENCY_CONFLICT')
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(WorkloadSheet)),2)
