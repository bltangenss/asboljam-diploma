"""A real branch may explicitly retain its complete, gap-free suffix per observed meal."""
from copy import deepcopy
from datetime import date, timedelta
import hashlib
import json
import unittest

from sqlalchemy import func, select

from apps.api import engine
from apps.api.data_policy import execution_context
from apps.api.db import Forecast, Job, Organization, Record
from apps.api.importing import insert_rows
from apps.worker.calculation_process import calculate_snapshot
from apps.worker.main import run_once
from scripts.pilot_fixture import BRANCH
import test_day_finalization as service_day
import test_real_api as real


END=date(2026,3,31)
MODE='continuous_tail'


def sales(meal,days,older=()):
    offsets=[*older,*range(days)]
    return [dict(branch_id=BRANCH,meal_id=meal,date=(END-timedelta(days=i)).isoformat(),units_sold=4+i%11,
                 available_portions=50,is_open=1,stockout_flag=i%2,promo=i%2,price_kzt='1000',data_origin='REAL') for i in offsets]


class TailSelectionTests(unittest.TestCase):
    def test_meal_specific_cutoff_zeros_dates_duplicates_old_invalid_values(self):
        data=sales('a',84,(100,102))+sales('b',99,(130,))
        data[2]['units_sold']=0
        future=sales('future-only',1)[0]|{'date':(END+timedelta(days=1)).isoformat(),'units_sold':'irrelevant'}
        use,hist,manifest=engine.select_forecast_sales([future,*reversed(data)],BRANCH,END,MODE,{'data_origin':'REAL'})
        self.assertEqual((len(use),len(hist),manifest['used_observations'],manifest['omitted_observations']),(183,183,183,3))
        self.assertIn(('a',END.isoformat(),0),hist)
        self.assertEqual([(m['meal_id'],m['used_days'],m['omitted_observations']) for m in manifest['meals']],[('a',84,2),('b',99,1)])
        self.assertEqual(engine.select_forecast_sales(data,BRANCH,END,MODE,{'data_origin':'REAL'})[1:],(hist,manifest))
        with self.assertRaisesRegex(ValueError,'Missing daily sales'):
            engine.validate_forecast_history(data,BRANCH,END.isoformat())
        for rows,pattern in ((data+[data[0]],'Duplicate'),(data+[data[1]|{'date':'2001-01-01','units_sold':'-1'}],'nonnegative'),
                             (data+sales('retired',0,(400,)),'0 uninterrupted'),
                             (data+sales('new',83),'83 uninterrupted')):
            with self.subTest(pattern=pattern),self.assertRaisesRegex(ValueError,pattern):
                engine.select_forecast_sales(rows,BRANCH,END,MODE,{'data_origin':'REAL'})
        for context in (None,{'data_origin':'SYNTHETIC'}):
            with self.assertRaisesRegex(ValueError,'require REAL'):
                engine.select_forecast_sales(data,BRANCH,END,MODE,context)


class TailApiTests(unittest.TestCase):
    setUp=real.RealApiTests.setUp
    preview=real.RealApiTests.preview
    upload_all=real.RealApiTests.upload_all
    calculate_plan=real.RealApiTests.calculate_plan

    def queue(self,**kw):
        return self.client.post('/api/v1/forecasts',json={'branch_id':BRANCH,'origin':END.isoformat(),**kw})

    def result(self,queue):
        self.assertEqual(queue.status_code,202,queue.text)
        self.assertTrue(run_once(self.factory))
        fid=queue.json()['run_id']
        out=self.client.get('/api/v1/forecasts/'+fid)
        self.assertEqual(out.status_code,200,out.text)
        return fid,out.json()

    def test_real_http_worker_archived_explanation_procurement_full_lineage_and_hash(self):
        self.rows['daily_sales']=sales('test-meal',140,(160,166))
        self.upload_all()
        refusal=self.queue()
        self.assertEqual(refusal.json()['detail']['code'],'DATA_HISTORY_INCOMPLETE')
        self.assertEqual(refusal.json()['detail']['coverage']['meals'][0]['continuous_days_through_origin'],140)
        self.assertNotIn('history_window',refusal.json()['detail']['coverage'])
        fid,result=self.result(self.queue(history_window=MODE,model='hist_gradient_boosting',weekly_outlook=True,calibrate_upper=True))
        self.assertEqual(result['explanation']['source'],'saved_job_snapshot')
        meta=result['metadata']
        self.assertEqual((meta['history_window']['meal_count'],meta['history_window']['used_observations'],meta['history_window']['omitted_observations']),(1,140,2))
        for key in ('prep_upper','weekly_outlook'):
            self.assertEqual((meta[key]['status'],meta[key]['data_hash']),('ready',meta['data_hash']))
        self.assertEqual(meta['meal_backtest']['data_hash'],meta['data_hash'])
        with self.factory() as db:
            snapshot=db.get(Job,fid).snapshot
            self.assertEqual(len(snapshot['sales']),142)
            self.assertEqual(sum(r['kind']=='daily_sales' for r in snapshot['input_lineage']['records']),142)
            self.assertEqual(result['input_snapshot_sha256'],hashlib.sha256(json.dumps(snapshot,sort_keys=True,separators=(',',':')).encode()).hexdigest())
            self.assertEqual(engine._hash(engine._normalize_sales(sales('test-meal',140),BRANCH,END)),meta['data_hash'])
        plan=self.calculate_plan(result)
        self.assertEqual(plan['forecast_id'],fid)
        older=min(self.rows['daily_sales'],key=lambda r:r['date'])
        response=self.preview('daily_sales',[older|{'units_sold':1}],mode='correction',reason='Verify archived history')
        self.assertTrue(response.json()['valid'],response.text)
        posted=self.client.post('/api/v1/imports/'+response.json()['id']+'/commit')
        self.assertEqual(posted.status_code,200,posted.text)
        after=self.client.get('/api/v1/forecasts/'+fid).json()
        self.assertEqual(after['input_freshness'],'changed')
        self.assertEqual((after['explanation'],after['metadata']['data_hash']),(result['explanation'],meta['data_hash']))
        with self.factory.begin() as db:
            f=db.get(Forecast,fid)
            value=deepcopy(f.result)
            value['metadata']['history_window']['used_observations']+=1;f.result=value
        self.assertEqual(self.client.get('/api/v1/forecasts/'+fid).json()['explanation']['source'],'unavailable')

    def test_rejects_a_single_ended_dish_synthetic_and_invalid_finalization(self):
        self.rows['meals'].append(self.rows['meals'][0]|{'meal_id':'ended'})
        self.rows['daily_sales']=sales('test-meal',84,(99,))+sales('ended',0,(3,4,5))
        self.upload_all()
        for body in ({},{'history_window':MODE}):
            rejection=self.queue(**body)
            self.assertEqual(rejection.status_code,422)
            self.assertEqual(rejection.json()['detail']['code'],'DATA_HISTORY_INCOMPLETE')
        coverage=rejection.json()['detail']['coverage']
        self.assertEqual((coverage['history_window'],coverage['ready_meals']),(MODE,1))
        observed={m['meal_id']:m for m in coverage['meals']}
        self.assertEqual((observed['ended']['status'],observed['ended']['continuous_days_through_origin']),('ended',0))
        self.assertEqual(observed['test-meal']['status'],'ready')
        self.assertNotEqual(self.queue(history_window=MODE,expected_finalization_id='invalid').status_code,202)
        with self.factory.begin() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Job)),0)
            db.get(Organization,'fixture').data_policy='synthetic_only'
        response=self.client.post('/api/v1/forecasts',json={'branch_id':BRANCH,'history_window':MODE})
        self.assertEqual((response.status_code,response.json()['detail']['code']),(422,'HISTORY_WINDOW_REAL_REQUIRED'))

    def test_auto_and_factors_match_manual_trim_and_preserve_validation_of_omitted_values(self):
        data=sales('test-meal',112,(280,))+sales('second',120,(300,301))
        filtered=sales('test-meal',112)+sales('second',120)
        for group in (data,filtered):
            previous = next(row for row in group if row['date']==END.isoformat() and row['meal_id']=='test-meal')
            previous.update(price_kzt='2000', promo=1)
        def factor(lag):
            return dict(branch_id=BRANCH,date=(END-timedelta(days=lag)).isoformat(),factor='nauryz',value=str(lag%2),data_origin='REAL')
        factors=[factor(i) for i in range(-1,120)]
        self.rows['meals'].append(self.rows['meals'][0]|{'meal_id':'second'})
        self.rows['daily_sales']=data
        self.rows['day_factors']=factors+[factor(250)]
        self.upload_all()
        with self.factory() as db:scope=execution_context(db,'fixture',BRANCH,END.isoformat())
        for model in ('auto_history','hist_gradient_boosting_factors'):
            options={'execution_context':scope,'model':model}
            actual=engine.forecast(data,BRANCH,END.isoformat(),history_window=MODE,factors=factors+[factor(250)],**options)
            expected=engine.forecast(filtered,BRANCH,END.isoformat(),factors=factors,**options)
            self.assertEqual((actual['predictions'],actual['metrics']),(expected['predictions'],expected['metrics']))
            for key in ('data_hash','meal_backtest','auto_selection' if model=='auto_history' else 'factor_model'):
                self.assertEqual(actual['metadata'][key],expected['metadata'][key])
            self.assertNotIn('history_window',expected['metadata'])
        _,archived=self.result(self.queue(history_window=MODE,model='hist_gradient_boosting_factors'))
        self.assertEqual(archived['explanation']['source'],'saved_job_snapshot')
        explained = {row['meal_id']:row['features'] for row in archived['explanation']['rows']}
        self.assertEqual(set(explained),{'test-meal','second'})
        self.assertEqual((explained['test-meal']['nauryz'],explained['second']['nauryz']),(1,1))
        self.assertEqual((explained['test-meal']['promo_lag_1'],explained['second']['promo_lag_1']),(1,0))
        self.assertEqual(explained['second']['menu_price_ratio'],1)
        self.assertAlmostEqual(explained['test-meal']['menu_price_ratio'],2000 / ((27 * 1000 + 2000) / 28))
        self.assertAlmostEqual(explained['test-meal']['stockout_recent'],3/7)
        self.assertEqual(archived['metadata']['factor_model'],actual['metadata']['factor_model'])
        bad=deepcopy(data);bad[0]['price_kzt']='invalid'
        with self.assertRaisesRegex(ValueError,'price_kzt'):
            engine.forecast(bad,BRANCH,END.isoformat(),'hist_gradient_boosting_factors',history_window=MODE,execution_context=scope,factors=factors)


class TailServiceDayTests(unittest.TestCase):
    setUpClass=classmethod(service_day.DayFinalizationTests.setUpClass.__func__)
    setUp=service_day.DayFinalizationTests.setUp
    login=service_day.DayFinalizationTests.login
    command=service_day.DayFinalizationTests.command
    draft=service_day.DayFinalizationTests.draft
    close=service_day.DayFinalizationTests.close
    finish=service_day.DayFinalizationTests.finish

    def test_today_requires_current_seal_rejects_tampered_origin_and_reopening_cancels_job(self):
        rows=self.rows['daily_sales']
        with self.factory.begin() as db:
            insert_rows(db,'fixture','daily_sales',[*rows,rows[0]|{'date':'2021-01-01'}])
        body=dict(branch_id=BRANCH,origin=service_day.DAY,history_window=MODE)
        path='/api/v1/forecasts'
        self.assertNotEqual(self.client.post(path,json=body).status_code,202)
        seal=self.finish()['finalization']['id']
        response=self.client.post(path,json=body|{'expected_finalization_id':seal})
        self.assertEqual(response.status_code,202,response.text)
        fid=response.json()['run_id']
        with self.factory() as db:
            job=db.get(Job,fid)
            self.assertEqual(job.snapshot['execution_context']['version'],'execution-v2')
            bad=deepcopy(job.snapshot)
            next(r for r in bad['sales'] if r['date']==service_day.DAY)['units_sold']+=1
            with self.assertRaises(ValueError):
                calculate_snapshot(job.payload,bad,'forecast')
        reopened=self.command('/reopen',dict(branch_id=BRANCH,business_date=service_day.DAY,expected_version=2,reason='Count correction'))
        self.assertEqual(reopened.status_code,200,reopened.text)
        self.assertNotEqual(self.client.post(path,json=body|{'expected_finalization_id':seal}).status_code,202)
        with self.factory() as db:
            self.assertNotEqual(db.get(Job,fid).status,'queued')
            self.assertIsNone(db.get(Forecast,fid))
