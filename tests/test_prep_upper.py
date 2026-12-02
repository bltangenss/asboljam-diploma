"""The preparation guide freezes the same quantile fit across calibration and use."""
import unittest
from unittest.mock import patch

import numpy as np

from apps.api import engine, prep_upper
from apps.api.db import Forecast, Job
from apps.api.importing import insert_rows
from apps.worker.calculation_process import calculate_snapshot
from apps.worker.main import run_once
from test_auto_history import END, sales
import test_import_lineage as fixture


class PrepUpperTests(unittest.TestCase):
    def test_discrete_order_statistic_ties_upper_bound_and_no_shrinkage(self):
        observed=np.arange(28)
        self.assertEqual(prep_upper.RANK,27)
        self.assertEqual(prep_upper.addition(observed,np.zeros(28)),26)
        self.assertEqual(prep_upper.addition(observed,np.full(28,100)),0)
        tied=np.array([20]*2+[10]*25+[0])
        self.assertEqual(prep_upper.addition(tied,np.full(28,7)),13)
        with self.assertRaises(ValueError):
            prep_upper.addition(observed[:27],np.zeros(27))

    def test_two_fits_train_strictly_before_calibration_then_predict_calibration_and_use_with_same_object(self):
        rows=sales('dish',112,lambda i:i)
        fits=[]
        class RecordingFit:
            def __init__(self,y):
                self.train=y.copy()
                self.lags=[]
            def predict(self,x):
                self.lags.append(x[:,3].copy())  # lag1 is exactly yesterday's observed sales.
                return np.full(len(x),self.train[-1],dtype=float)
        def fixed(x,y,q):
            self.assertEqual(q,0.9)
            fit=RecordingFit(y)
            fits.append(fit)
            return fit
        with patch.object(prep_upper,'_fit_hgb',side_effect=fixed):
            report=prep_upper.guide(rows,'1',END.isoformat())
        self.assertEqual(len(fits),2)
        previous,target=fits
        np.testing.assert_array_equal(previous.train,np.arange(28,56))
        np.testing.assert_array_equal(previous.lags[0],np.arange(55,83))
        np.testing.assert_array_equal(previous.lags[1],np.arange(83,111))
        np.testing.assert_array_equal(target.train,np.arange(28,84))
        np.testing.assert_array_equal(target.lags[0],np.arange(83,111))
        np.testing.assert_array_equal(target.lags[1],[111])
        row=report['meals'][0]
        self.assertEqual((row['raw_upper'],row['added_portions'],row['adjusted_upper']),(83,27,110))
        tested=row['validation']
        self.assertEqual((tested['raw_exceedances'],tested['adjusted_exceedances'],tested['raw_mean_upper'],tested['adjusted_mean_upper']),(28,28,55,82))
        self.assertEqual(report['target_fit']['calibration_start'],'2025-12-04')
        self.assertEqual(report['retrospective']['train_end'],'2025-11-05')
        self.assertEqual(report['retrospective']['calibration_end'],'2025-12-03')
        self.assertEqual(report['retrospective']['test_start'],'2025-12-04')
        self.assertEqual(report['retrospective']['test_end'],'2025-12-31')

    def test_exact_threshold_all_meals_and_no_partial_substitution(self):
        rows=sales('enough',140)+sales('newer',111)
        with patch.object(prep_upper,'_fit_hgb',side_effect=AssertionError('No fallback fit')):
            report=prep_upper.guide(rows,'1',END.isoformat())
        self.assertEqual(report['status'],'unavailable')
        self.assertEqual(report['short_meals'],[dict(meal_id='newer',available_days=111)])
        self.assertEqual((report['target_fit'],report['retrospective'],report['meals']),(None,None,[]))
        zero=prep_upper.guide(sales('001',112,lambda _:0),'1',END.isoformat())
        self.assertEqual(zero['status'],'ready')
        item=zero['meals'][0]
        self.assertEqual((item['raw_upper'],item['adjusted_upper'],item['validation']['raw_exceedances'],item['validation']['adjusted_exceedances']),(0,0,0,0))

    def test_other_branches_future_truth_oracle_and_stockout_do_not_change_measurement(self):
        rows=sales('shorter',112,lambda i:(i*i)%19)+sales('001',144,lambda i:40+i%9)
        real=prep_upper.guide(rows,'1',END.isoformat())
        extra=dict(rows[0],date='2026-01-01',units_sold=100000)
        poisoned=[dict(r,stockout_flag=1,promo=1,price_kzt='99',latent_demand_ORACLE_ONLY=100000) for r in rows]
        duplicates=[dict(r,branch_id='other',units_sold=100000) for r in rows]
        again=prep_upper.guide(list(reversed(poisoned))+[extra]+duplicates,'1',END.isoformat())
        self.assertEqual(again,real)
        self.assertEqual([r['meal_id'] for r in real['meals']],['001','shorter'])
        self.assertEqual(real['retrospective']['observations'],56)
        self.assertEqual(real['data_hash'],engine._hash(engine._normalize_sales(rows,'1',END)))
        for r in real['meals']:
            self.assertLessEqual(r['validation']['adjusted_exceedances'],r['validation']['raw_exceedances'])

    def test_unrequested_run_does_no_extra_work_and_selected_hgb_keeps_forecast_unchanged(self):
        rows=sales('1',112)
        snapshot={'sales':rows}
        payload=dict(model='hist_gradient_boosting',branch_id='1',origin=END.isoformat())
        with patch.object(prep_upper,'guide',side_effect=AssertionError('No work without an option')):
            plain=calculate_snapshot(payload,snapshot,'forecast')
            legacy=calculate_snapshot(payload | {'calibrate_upper':False},snapshot,'forecast')
        option=calculate_snapshot(payload | {'calibrate_upper':True},snapshot,'forecast')
        self.assertNotIn('prep_upper',legacy['metadata'])
        self.assertNotIn('prep_upper',plain['metadata'])
        self.assertEqual(option['metadata']['prep_upper']['data_hash'],plain['metadata']['data_hash'])
        for key in ('model','predictions','metrics','selected_model_metrics'):
            self.assertEqual(plain[key],option[key])
        with self.assertRaises(ValueError):
            calculate_snapshot(payload | {'model':'auto_history','calibrate_upper':True},snapshot,'forecast')


class PrepUpperApiTests(unittest.TestCase):
    setUpClass=classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp=fixture.ImportLineageTests.setUp
    client=fixture.ImportLineageTests.client

    def test_request_restrictions_worker_saved_and_unavailable_regular_forecast_returns(self):
        c=self.client()
        for wrong in ('auto_history','seasonal_naive_7','rolling_mean_28','hist_gradient_boosting_factors'):
            rejected=c.post('/api/v1/forecasts',json=dict(branch_id='1',model=wrong,calibrate_upper=True))
            self.assertEqual(rejected.status_code,422,rejected.text)
            self.assertEqual(rejected.json()['detail']['code'],'PREP_UPPER_MODEL_REQUIRED')
        request=dict(branch_id='1',model='hist_gradient_boosting',calibrate_upper=True)
        self.assertEqual(c.post('/api/v1/forecasts',json=request | {'calibrate_upper':'true'}).status_code,422)
        def fill(rows):
            with self.factory.begin() as db:
                insert_rows(db,'A','daily_sales',[dict(r,data_origin='SYNTHETIC',price_kzt='1000',promo=0,
                    stockout_flag=0,available_portions=100,is_open=1) for r in rows])
        rows=sales('1',112)
        fill(rows[1:-1])
        for expected in ('unavailable','ready'):
            submitted=c.post('/api/v1/forecasts',json=request)
            self.assertEqual(submitted.status_code,202,submitted.text)
            key=submitted.json()['run_id']
            with self.factory() as db:
                self.assertIs(db.get(Job,key).payload['calibrate_upper'],True)
            self.assertTrue(run_once(self.factory))
            response=c.get('/api/v1/forecasts/'+key)
            self.assertEqual(response.status_code,200,response.text)
            reported=response.json()['metadata']['prep_upper']
            self.assertEqual(reported['status'],expected)
            self.assertEqual(response.json()['model'],'hist_gradient_boosting')
            self.assertIsNotNone(response.json()['predictions'][0]['p90'])
            with self.factory() as db:
                self.assertEqual(db.get(Forecast,key).result['metadata']['prep_upper'],reported)
            if expected=='unavailable':
                fill(rows[:1])
