"""Artificial REAL/PILOT enum fixtures for cutoff semantics; no enterprise measurements."""
from copy import deepcopy
from datetime import datetime
import hashlib
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from sqlalchemy.orm import sessionmaker
from apps.api.data_policy import policy_context
from apps.api.day_finalization import capture_finalization_dependency, sales_digest
from apps.api.db import (DayClosure, DayFinalization, Forecast, Job, Organization, OrganizationSource,
                         Plan, ProductionPlan, WorkingPlanSelection, make_engine)
from apps.api.forecast_review import reconcile_day
from apps.api.importing import insert_rows, rows_for
from apps.api.migrations import migrate
from apps.api.workday_tasks import workday_tasks

TODAY='2026-09-30'
TARGET='2026-10-01'
DECLARED='2026-09-30T17:00:00+00:00'
CREATED='2026-09-30T17:10:00+00:00'
FINISHED='2026-09-30T17:20:00+00:00'
CUTOFF='2026-09-30T19:00:00+00:00'


class ServiceDayReadModelTests(unittest.TestCase):
    def setUp(self):
        Path('.cache').mkdir(exist_ok=True)
        temporary=tempfile.TemporaryDirectory(dir='.cache',prefix='night-service-ui-api-')
        self.addCleanup(temporary.cleanup)
        self.engine=make_engine('sqlite:///'+(Path(temporary.name).resolve()/'fixture.sqlite').as_posix())
        self.addCleanup(self.engine.dispose);migrate(self.engine)
        self.db=sessionmaker(self.engine,expire_on_commit=False)();self.addCleanup(self.db.close)
        self.db.add(Organization(id='fixture',name='Artificial cutoff test',timezone='Asia/Qyzylorda',currency='KZT',status='active',data_policy='real_only',provenance='test_fixture'))
        self.db.add(OrganizationSource(organization_id='fixture',source_id='fixture-source',mapping_version='1',branch_id='001',authorization_reference='PRIVATE-AUTH-REFERENCE',purpose='pilot',actor_id='operator'))
        self.db.flush()
        insert_rows(self.db,'fixture','branches',[{'branch_id':'001','branch_name':'Fixture','data_origin':'REAL'}])
        insert_rows(self.db,'fixture','meals',[{'meal_id':'0009','meal_name':'Fixture meal','base_price_kzt':'1250.10','data_origin':'REAL'}])
        self.user=SimpleNamespace(id='manager',organization_id='fixture',branch_ids=['001'],role='manager')
        self.db.commit()

    def closed(self,day,units=7):
        sale=dict(date=day,branch_id='001',meal_id='0009',units_sold=units,available_portions=10,stockout_flag=0,promo=0,price_kzt='1250.10',is_open=1,data_origin='REAL')
        line={key:value for key,value in sale.items() if key in ('meal_id','units_sold','available_portions','stockout_flag','promo','price_kzt')}
        line['state']='sold'
        closure=DayClosure(organization_id='fixture',branch_id='001',business_date=day,status='closed',version=2,is_open=1,lines=[line],data_origin='REAL',created_by='manager',updated_by='manager',closed_by='manager',closed_at=DECLARED,batch_ids=[])
        self.db.add(closure);insert_rows(self.db,'fixture','daily_sales',[sale]);self.db.flush()
        return closure,sale

    def finalized(self,day=TODAY,identifier='final',declared=DECLARED):
        closure=self.db.get(DayClosure,('fixture','001',day))
        if closure is None:
            closure,sale=self.closed(day)
        else:
            sale=next(row for row in rows_for(self.db,'fixture','daily_sales','001') if row['date']==day)
        document=dict(organization_id='fixture',branch_id='001',business_date=day,closure_version=2,is_open=1,lines=closure.lines,data_origin='REAL')
        digest=hashlib.sha256(json.dumps(document,sort_keys=True,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()).hexdigest()
        row=DayFinalization(id=identifier,organization_id='fixture',branch_id='001',business_date=day,closure_version=2,mode='service_end_declared',declared_by='manager',declared_at_utc=declared,timezone='Asia/Qyzylorda',reason='Artificial service end fixture',source_context=policy_context(self.db,'fixture'),sealed_sales=[sale],sealed_closure=document,sales_sha256=sales_digest([sale]),closure_sha256=digest)
        self.db.add(row);self.db.commit()
        dependency=capture_finalization_dependency(self.db,'fixture','001',day,as_of_utc=declared)
        return row,dependency

    def forecast(self,dependency,*,created=CREATED,finished=FINISHED,published=None,additional=None):
        result={'branch_id':'001','data_origin':'REAL','target_date':TARGET,'origin':TODAY,'execution_context':{'version':'execution-v2','origin':TODAY,'target_date':TARGET,'timezone':'Asia/Qyzylorda','usage_mode':'PILOT','finalization':dependency},'input_lineage':{'day_finalizations':[dependency,*(additional or [])]},'predictions':[{'meal_id':'0009','point_forecast':8,'p10':6,'p90':10}]}
        row=Forecast(id='forecast',organization_id='fixture',branch_id='001',result=result,created_at=published or finished)
        self.db.add(row);self.db.add(Job(id='job',organization_id='fixture',branch_id='001',actor_id='manager',kind='forecast',status='succeeded',payload={},snapshot={},result_id='forecast',created_at=created,finished_at=finished));self.db.commit()
        return row

    def revoke(self,row,when):
        row.revoked_at=when;row.revoked_by='manager';row.revoked_reason='Artificial correction';self.db.commit()

    def review(self):
        return reconcile_day(self.db,'fixture','001',TARGET)

    def working(self,forecast):
        self.db.add(ProductionPlan(id='production',organization_id='fixture',branch_id='001',forecast_id=forecast.id,target_date=TARGET,actor_id='manager',document={'name':'Artificial kitchen plan','portions':[{'meal_id':'0009','portions':7}]},input_lineage={},forecast_sha256='a'*64,created_at=FINISHED))
        self.db.add(WorkingPlanSelection(id='selection',organization_id='fixture',branch_id='001',target_date=TARGET,production_plan_id='production',forecast_id=forecast.id,actor_id='manager',selected_at='2026-09-30T18:00:00+00:00',reason_code='manager_experience',reason='Artificial test choice',version=1,data_origin='REAL',usage_mode='PILOT'));self.db.commit()

    def test_revoke_before_cutoff_excludes_forecast_and_working_comparison(self):
        final,dep=self.finalized();forecast=self.forecast(dep);self.working(forecast);self.closed(TARGET);self.db.commit()
        before=self.review();self.assertTrue(before['eligible_for_performance']);self.assertTrue(before['rows'][0]['plan_comparison_eligible'])
        self.revoke(final,'2026-09-30T18:59:59+00:00');after=self.review()
        self.assertFalse(after['eligible_for_performance']);self.assertFalse(after['rows'][0]['plan_comparison_eligible'])
        self.assertIn('DAY_FINALIZATION_REVOKED_BEFORE_CUTOFF',after['exclusion_reasons'])
        self.assertNotEqual(before['fact_fingerprint'],after['fact_fingerprint'])
        self.assertEqual(after['demonstration_metrics']['n'],1)
        self.assertNotIn('PRIVATE-AUTH-REFERENCE',str(after))

    def historical_availability(self,when):
        final,dep=self.finalized();forecast=self.forecast(dep);self.working(forecast);self.closed(TARGET);self.db.commit()
        before=self.review();self.revoke(final,when);after=self.review()
        self.assertTrue(after['eligible_for_performance']);self.assertTrue(after['rows'][0]['plan_comparison_eligible'])
        self.assertEqual(before['fact_fingerprint'],after['fact_fingerprint'])

    def test_revoke_at_cutoff_keeps_historical_availability(self):
        self.historical_availability(CUTOFF)

    def test_revoke_after_cutoff_keeps_historical_availability(self):
        self.historical_availability('2026-10-01T12:00:00+00:00')

    def test_late_correction_does_not_substitute_mutable_origin_sales(self):
        final,dep=self.finalized();self.forecast(dep);self.closed(TARGET);self.db.commit();before=self.review()
        self.revoke(final,'2026-10-01T12:00:00+00:00')
        closure=self.db.get(DayClosure,('fixture','001',TODAY));closure.status='draft';closure.version=3;closure.lines=[];self.db.commit()
        after=self.review();self.assertTrue(after['eligible_for_performance']);self.assertEqual(before['fact_fingerprint'],after['fact_fingerprint'])

    def test_revoked_target_facts_are_unconfirmed_even_when_sales_return_to_same_values(self):
        _,dep=self.finalized();self.forecast(dep)
        target,_=self.finalized(TARGET,'target-proof',FINISHED)
        before=self.review();self.assertTrue(before['eligible_for_performance'])
        self.revoke(target,'2026-10-02T12:00:00+00:00')
        after=self.review();self.assertFalse(after['complete']);self.assertFalse(after['eligible_for_performance'])
        self.assertFalse(after['fact_finalization']['valid']);self.assertIn('FACT_FINALIZATION_INVALID',after['exclusion_reasons'])
        self.assertNotEqual(before['fact_fingerprint'],after['fact_fingerprint'])

    def test_all_history_dependencies_must_be_valid_at_cutoff(self):
        previous,old=self.finalized('2026-09-29','old','2026-09-29T17:00:00+00:00');_,dep=self.finalized();self.forecast(dep,additional=[old]);self.closed(TARGET);self.db.commit()
        self.revoke(previous,'2026-09-30T18:30:00+00:00');result=self.review()
        self.assertFalse(result['eligible_for_performance']);self.assertEqual(len(result['finalization_timing']['evidence']),2)

    def introduced_proof(self,declared):
        _,legacy=self.closed('2026-09-29');_,dep=self.finalized();self.forecast(dep)
        job=self.db.get(Job,'job');job.snapshot={'sales':[legacy]};self.db.commit()
        self.closed(TARGET);self.db.commit();before=self.review()
        self.finalized('2026-09-29','new-training-proof',declared)
        return before,self.review()

    def test_first_training_day_proof_introduced_before_cutoff_invalidates_old_basis(self):
        before,after=self.introduced_proof('2026-09-30T18:00:00+00:00')
        self.assertTrue(before['eligible_for_performance']);self.assertFalse(after['eligible_for_performance'])
        self.assertIn('DAY_FINALIZATION_CHANGED_BEFORE_CUTOFF',after['exclusion_reasons'])

    def test_first_training_day_proof_introduced_after_cutoff_preserves_old_decision(self):
        before,after=self.introduced_proof('2026-09-30T19:00:01+00:00')
        self.assertTrue(after['eligible_for_performance']);self.assertEqual(before['fact_fingerprint'],after['fact_fingerprint'])

    def test_completion_and_publication_remain_strictly_before_local_midnight(self):
        _,dep=self.finalized();self.forecast(dep,finished=CUTOFF);self.closed(TARGET);self.db.commit()
        self.assertFalse(self.review()['eligible_for_performance'])
        job=self.db.get(Job,'job');job.finished_at=FINISHED;self.db.commit()
        self.assertFalse(self.review()['eligible_for_performance'])

    def test_missing_v2_proof_or_proof_declared_after_enqueue_never_qualifies(self):
        _,dep=self.finalized();forecast=self.forecast(dep,created='2026-09-30T16:59:59+00:00');self.closed(TARGET);self.db.commit()
        self.assertIn('DAY_FINALIZATION_NOT_VALID_AT_DECISION',self.review()['exclusion_reasons'])
        result=deepcopy(forecast.result);result['execution_context'].pop('finalization');forecast.result=result;self.db.commit()
        self.assertFalse(self.review()['eligible_for_performance'])

    def test_evening_tasks_keep_business_day_expiry_and_existing_approval_warnings(self):
        final,dep=self.finalized();self.forecast(dep)
        insert_rows(self.db,'fixture','ingredients',[dict(ingredient_id='01',ingredient_name='Fixture',unit='kg',reference_cost_kzt='100',shelf_life_days=3,yield_factor='1',storage_capacity='10',data_origin='REAL')])
        insert_rows(self.db,'fixture','recipes',[dict(meal_id='0009',ingredient_id='01',net_qty_per_portion='0.1',recipe_version='1',data_origin='REAL')])
        insert_rows(self.db,'fixture','inventory_lots',[dict(branch_id='001',ingredient_id='01',lot_id='lot',snapshot_date=TODAY,expiry_date=TODAY,on_hand_qty='2.50',unit='kg',data_origin='REAL')])
        self.db.add(Plan(id='today-plan',organization_id='fixture',branch_id='001',forecast_id='old-forecast',status='ready',result={'target_date':TODAY,'shortage_count':1}));self.db.commit()
        self.db.add(Plan(id='tomorrow-plan',organization_id='fixture',branch_id='001',forecast_id='forecast',status='ready',result={'target_date':TARGET,'shortage_count':1}));self.db.commit()
        clock=(datetime.fromisoformat(FINISHED),datetime.fromisoformat(FINISHED).date())
        with patch('apps.api.workday_tasks.business_clock',return_value=clock):
            result=workday_tasks(self.db,self.user,'001')
        self.assertEqual(result['business_date'],TODAY)
        self.assertEqual(result['planning_context'],{'origin':TODAY,'target_date':TARGET,'finalization_id':'final','mode':'service_end_declared'})
        self.assertEqual(result['readiness']['inventory']['date'],TARGET);self.assertEqual(result['readiness']['inventory']['status'],'incomplete')
        expiring=next(item for item in result['items'] if item['code']=='LOTS_EXPIRING')
        self.assertEqual(expiring['business_date'],TODAY);self.assertEqual(expiring['details']['snapshot_date'],TODAY)
        self.assertTrue(any(item['code']=='PROCUREMENT_NEEDS_DECISION' and item['business_date']==TODAY for item in result['items']))
        self.revoke(final,'2026-09-30T18:00:00+00:00')
        with patch('apps.api.workday_tasks.business_clock',return_value=clock):
            result=workday_tasks(self.db,self.user,'001')
        self.assertEqual(result['planning_context']['target_date'],TODAY);self.assertIsNone(result['planning_context']['finalization_id'])
        self.assertTrue(any(item['code']=='DAY_NEEDS_CLOSE' and item['business_date']==TODAY for item in result['items']))
        self.assertTrue(any(item['code']=='FORECAST_STALE' and item['business_date']==TARGET and item['action_url']=='/forecasts/forecast' for item in result['items']))
        self.assertTrue(any(item['code']=='PROCUREMENT_NEEDS_DECISION' and item['business_date']==TARGET for item in result['items']))


if __name__=='__main__':unittest.main()
