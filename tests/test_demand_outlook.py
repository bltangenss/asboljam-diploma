"""Two-week direct predictions, honest origin boundaries and actual queue integration."""
from datetime import date,timedelta
import unittest
from unittest.mock import patch

import numpy as np

from apps.api import demand_outlook as outlook
from apps.api.db import Forecast, Job
from apps.api.importing import insert_rows
from apps.worker.calculation_process import calculate_snapshot
from apps.worker.main import run_once
from test_auto_history import END, sales
import test_import_lineage as fixture


class RepeatKnownWeek:
    def predict(self,x):
        return x[:,outlook.FEATURES.index('last_matching_weekday')]


class DemandOutlookTests(unittest.TestCase):
    def test_matrix_features_use_only_data_through_each_anchor_including_horizons_8_to_14(self):
        dates=date(2024,2,1)
        values=np.vstack((np.arange(112),10000+np.arange(112)))
        anchors=np.array([36,70])
        matrix=outlook.features(values,anchors,dates).reshape(2,2,14,-1)
        for m in range(2):
            for sample,a in enumerate(anchors):
                for h in range(1,15):
                    row=dict(zip(outlook.FEATURES,matrix[m,sample,h-1],strict=True))
                    observed=values[m,:a+1]
                    self.assertEqual(row['meal_category'],m)
                    self.assertEqual(row['latest_sales'],observed[-1])
                    self.assertEqual(row['target_weekday'],(dates+timedelta(days=int(a+h))).weekday())
                    self.assertEqual(row['horizon_day'],h)
                    self.assertEqual(row['last_matching_weekday'],observed[-7+(h-1)%7])
                    self.assertEqual(row['mean_last_four_matching_weekdays'],observed[-28:].reshape(4,7)[:,(h-1)%7].mean())
        contaminated=values.copy()
        contaminated[:,37:]+=100000
        changed=outlook.features(contaminated,anchors,dates).reshape(2,2,14,-1)
        np.testing.assert_array_equal(matrix[:,0],changed[:,0])
        self.assertFalse(np.array_equal(matrix[:,1],changed[:,1]))

    def test_fold_training_labels_stop_at_origin_and_future_observations_cannot_enter_predictions(self):
        rows=sales('m',145,lambda t:t)
        calls=[]
        def record_fit(x,y,q):
            self.assertIsNone(q)
            recorded={'x':x.copy(),'y':y.copy()}
            calls.append(recorded)
            class Predictor:
                def predict(self,target):
                    recorded['target']=target.copy()
                    return target[:,4]+0.25
            return Predictor()
        with patch.object(outlook,'_fit_hgb',side_effect=record_fit):
            result=outlook.outlook(rows,'1',END.isoformat())
        cutoffs=[144-h for h in (56,42,28,14,0)]
        for fit,cutoff in zip(calls,cutoffs,strict=True):
            self.assertEqual(fit['y'].max(),cutoff)
            np.testing.assert_array_equal(fit['y'],fit['x'][:,4]+fit['x'][:,3])
            self.assertEqual(fit['x'][:,4].max(),cutoff-14)
            self.assertEqual(set(fit['target'][:,4]),{cutoff})
        origins=result['validation']['origins']
        self.assertEqual(len(origins),4)
        for fold,entry in enumerate(origins):
            self.assertEqual(entry['fit']['last_training_target'],entry['origin'])
            self.assertLess(entry['fit']['last_train_origin'],entry['origin'])
            if fold:
                self.assertLess(origins[fold-1]['test_end'],entry['test_start'])
        # Perturb all 14 future actuals of the first evaluation. Its predictions,
        # training features and labels must stay fixed, while its measured error changes.
        first=calls[0];calls.clear()
        changed=[r|{'units_sold':r['units_sold']+1000} if origins[0]['test_start']<=r['date']<=origins[0]['test_end'] else r for r in rows]
        with patch.object(outlook,'_fit_hgb',side_effect=record_fit):
            other=outlook.outlook(changed,'1',END.isoformat())
        for key in ('x','y','target'):
            np.testing.assert_array_equal(first[key],calls[0][key])
        self.assertNotEqual(origins[0]['model_mae'],other['validation']['origins'][0]['model_mae'])

    def test_target_week_totals_use_raw_daily_values_and_weekly_error_uses_absolute_sum_per_meal(self):
        measured=np.zeros((4,2,14))
        model=np.zeros_like(measured)
        model[:,0,:7]=[0.4,0.4,0.4,0.4,0.4,0.4,0.4]
        model[:,1,:7]=[-1,1,-1,1,-1,1,0]
        model[0,:,7:]=[1,2,3,4,5,6,7]
        compare=outlook.comparison(measured,model,measured)
        self.assertAlmostEqual(compare['weeks'][0]['model_total_mae'],1.4)
        self.assertAlmostEqual(compare['weeks'][1]['model_total_mae'],7)
        self.assertEqual(compare['weeks'][1]['meal_windows'],8)
        self.assertEqual(len(compare['by_horizon']),14)
        class Fractional:
            def predict(self,x):return 0.4+np.zeros(len(x))
        with patch.object(outlook,'_fit_hgb',return_value=Fractional()):
            out=outlook.outlook(sales('m',140),'1',END.isoformat())
        meal=out['meals'][0]
        self.assertAlmostEqual(meal['weeks'][0]['model_total'],2.8)
        self.assertGreater(meal['validation']['model_mae'],meal['validation']['baseline_mae'])
        self.assertEqual(meal['validation']['baseline_mae'],0)
        self.assertEqual((meal['days'][0]['date'],meal['days'][-1]['date']),('2026-01-01','2026-01-14'))
        self.assertEqual([w['date_to'] for w in meal['weeks']],['2026-01-07','2026-01-14'])

    def test_honest_history_cutoff_scope_unavailable_and_bounded_training(self):
        rows=sales('A',220)+sales('B',200,lambda i:i%13)
        future=dict(branch_id='1',date='2026-01-01',meal_id='future',units_sold='wrong')
        with patch.object(outlook,'_fit_hgb',return_value=RepeatKnownWeek()):
            a=outlook.outlook(rows,'1',END.isoformat())
            b=outlook.outlook([r|{'price_kzt':'999','stockout_flag':1} for r in rows]+[future,future|{'branch_id':'other'}],'1',END.isoformat())
            for key in ('data_hash','target_fit','validation','meals'):
                self.assertEqual(a[key],b[key])
            self.assertEqual(a['available_common_days'],200)
            self.assertEqual(a['target_fit']['training_rows'],84*2*14)
            _,_,cap=outlook.fit_at(np.ones((50,181)),date(2025,1,1))
            self.assertEqual(cap['training_rows'],58800)
        with patch.object(outlook,'_fit_hgb',side_effect=AssertionError('must not fit')):
            short=outlook.outlook(rows+sales('new',139),'1',END.isoformat())
            self.assertEqual(short['short_meals'],[{'meal_id':'new','available_days':139}])
            self.assertEqual(short['reason'],'insufficient_common_history')
            self.assertIsNone(short['target_fit'])
            self.assertIsNone(short['validation'])
            self.assertEqual(short['meals'],[])
            many=outlook.outlook([r for i in range(51) for r in sales(str(i),140)],'1',END.isoformat())
            self.assertEqual(many['reason'],'meal_limit_exceeded')

    def test_legacy_snapshot_and_opt_in_do_not_change_the_one_day_result(self):
        payload={'branch_id':'1','origin':END.isoformat(),'model':'hist_gradient_boosting'}
        snapshot={'sales':sales('m',140)}
        original=calculate_snapshot(payload,snapshot,'forecast')
        with patch.object(outlook,'_fit_hgb',return_value=RepeatKnownWeek()):
            optional=calculate_snapshot(payload|{'weekly_outlook':True},snapshot,'forecast')
        self.assertNotIn('weekly_outlook',original['metadata'])
        self.assertEqual(original['predictions'],optional['predictions'])
        self.assertEqual(original['metrics'],optional['metrics'])
        self.assertEqual(original['metadata']['data_hash'],optional['metadata']['weekly_outlook']['data_hash'])
        delegated_off=calculate_snapshot(payload|{'weekly_outlook':False},snapshot,'forecast')
        self.assertNotIn('weekly_outlook',delegated_off['metadata'])
        with self.assertRaises(ValueError):
            calculate_snapshot(payload|{'weekly_outlook':'true'},snapshot,'forecast')


class DemandOutlookWorkerTests(unittest.TestCase):
    setUpClass=classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp=fixture.ImportLineageTests.setUp
    client=fixture.ImportLineageTests.client

    def test_http_enqueue_durable_worker_and_immutable_stored_result(self):
        c=self.client()
        req=dict(branch_id='1',model='hist_gradient_boosting',weekly_outlook=True)
        for wrong in ('seasonal_naive_7','rolling_mean_28','auto_history','hist_gradient_boosting_factors'):
            response=c.post('/api/v1/forecasts',json=req|{'model':wrong})
            self.assertEqual(response.status_code,422)
            self.assertEqual(response.json()['detail']['code'],'WEEKLY_OUTLOOK_MODEL_REQUIRED')
        self.assertEqual(c.post('/api/v1/forecasts',json=req|{'weekly_outlook':'true'}).status_code,422)
        self.assertEqual(c.post('/api/v1/forecasts',json=req|{'branch_id':'2'}).status_code,403)
        rows=sales('1',140)
        def fill(days):
            with self.factory.begin() as db:
                insert_rows(db,'A','daily_sales',[dict(r,data_origin='SYNTHETIC',price_kzt='1000',promo=0,
                            stockout_flag=0,available_portions=100,is_open=1) for r in days])
        # The fixture already contains the last day. A missing day at the beginning
        # keeps a valid one-day result, but does not invent a fourth test fold.
        fill(rows[1:-1])
        limited=c.post('/api/v1/forecasts',json=req)
        self.assertEqual(limited.status_code,202,limited.text)
        old_key=limited.json()['run_id']
        self.assertTrue(run_once(self.factory))
        old=c.get('/api/v1/forecasts/'+old_key).json()
        self.assertIsNotNone(old['predictions'][0]['p90'])
        self.assertEqual(old['metadata']['weekly_outlook']['reason'],'insufficient_common_history')
        self.assertIsNone(old['metadata']['weekly_outlook']['validation'])
        fill(rows[:1])
        queued=c.post('/api/v1/forecasts',json=req)
        self.assertEqual(queued.status_code,202,queued.text)
        key=queued.json()['run_id']
        with self.factory() as db:
            self.assertIs(db.get(Job,key).payload['weekly_outlook'],True)
        self.assertTrue(run_once(self.factory))
        response=c.get('/api/v1/forecasts/'+key)
        self.assertEqual(response.status_code,200,response.text)
        obj=response.json()
        self.assertEqual(obj['target_date'],'2026-01-01')
        saved=obj['metadata']['weekly_outlook']
        self.assertEqual(saved['status'],'ready')
        self.assertEqual(saved['target_fit']['last_training_target'],'2025-12-31')
        self.assertEqual(len(saved['meals'][0]['days']),14)
        self.assertEqual(saved['meals'][0]['validation']['observations'],56)
        with self.factory() as db:
            self.assertEqual(db.get(Forecast,key).result['metadata']['weekly_outlook'],saved)
        historical=c.get('/api/v1/forecasts/'+old_key).json()
        self.assertEqual(historical['metadata']['weekly_outlook'],old['metadata']['weekly_outlook'])
