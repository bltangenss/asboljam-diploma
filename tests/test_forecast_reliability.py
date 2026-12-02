"""Per-dish evidence is the common one-step holdout, never today's future target."""
import unittest
from unittest.mock import patch

import numpy as np

from apps.api import engine
from apps.api.db import Forecast
from apps.api.forecast_reliability import HoldoutPredictions
from apps.api.importing import insert_rows
from apps.worker.main import run_once
from test_auto_history import END, sales
import test_day_factors as factor_fixture
import test_import_lineage as fixture


class MealHoldoutTests(unittest.TestCase):
    def test_counts_inclusive_tails_and_direction_match_hand_computed_interleaved_labels(self):
        # Rows deliberately cross meal boundaries, so slicing every N rows would be wrong.
        model = 'test'
        category = np.array([1,0,0,1,1,0])
        observed = np.array([5,1,3,2,4,8])
        point = np.array([5,0,5,2,4,6])
        intervals = np.array([[5,5,5], [1,2,4], [4,5,5], [0,1,2], [4,4,4], [3,6,7]])
        sample = HoldoutPredictions(('001','other'), category, observed, {model:(point, intervals)})
        rows = sample.summarize(model, dict(test_start='2025-01-01',test_end='2025-01-03',test_days=3,data_hash='h'))['meals']
        first, second = rows
        self.assertEqual((first['meal_id'],first['underpredicted_days'],first['overpredicted_days']),('001',2,1))
        self.assertAlmostEqual(first['bias'],-1/3)
        self.assertAlmostEqual(first['mae'],5/3)
        self.assertEqual(first['interval'],dict(below_p10_days=1,above_p90_days=1,covered_days=1,coverage=1/3,mean_width=8/3))
        self.assertEqual((second['underpredicted_days'],second['overpredicted_days'],second['interval']['coverage']),(0,0,1))

    def test_two_baselines_use_actual_strict_past_and_have_no_interval(self):
        rows = sales('newer',84,lambda i: 3+i%11+i//12) + sales('001',144,lambda i: (i//14)*2)
        engine._evaluate.cache_clear()
        with patch.object(engine,'_fit_boosting',wraps=engine._fit_boosting) as fits:
            for model in engine.HISTORY_MODELS[:2]:
                result=engine.forecast(rows,'1',END.isoformat(),model=model)
                evidence=result['metadata']['meal_backtest']
                self.assertEqual((evidence['model'],evidence['test_days'],evidence['test_start'],evidence['test_end']),
                                 (model,28,'2025-12-04','2025-12-31'))
                self.assertEqual(evidence['data_hash'],result['metadata']['data_hash'])
                self.assertIsNone(evidence['nominal_coverage'])
                for dish in evidence['meals']:
                    units=[r['units_sold'] for r in rows if r['meal_id']==dish['meal_id']]
                    errors=[]
                    for i in range(len(units)-28,len(units)):
                        prediction=units[i-7] if model=='seasonal_naive_7' else sum(units[i-28:i])/28
                        errors.append(prediction-units[i])
                    self.assertEqual(dish['observations'],28)
                    self.assertIsNone(dish['interval'])
                    self.assertAlmostEqual(dish['bias'],sum(errors)/28)
                    self.assertAlmostEqual(dish['mae'],sum(abs(x) for x in errors)/28)
                    self.assertEqual(dish['underpredicted_days'],sum(e<0 for e in errors))
                    self.assertEqual(dish['overpredicted_days'],sum(e>0 for e in errors))
                # Only the pre-existing common comparison fits HGB once, across both requests.
                self.assertEqual(fits.call_count,1)

    def test_baseline_hgb_factors_and_auto_match_their_existing_branch_metrics_and_no_new_fit(self):
        rows,factors,_ = factor_fixture.history()
        engine._evaluate.cache_clear()
        engine._evaluate_factors.cache_clear()
        engine._factor_forecast.cache_clear()
        for mode in (engine.FACTOR_MODEL,engine.HISTORY_MODELS[2],engine.AUTO_HISTORY):
            with patch.object(engine,'_fit_boosting',wraps=engine._fit_boosting) as fits:
                result=engine.forecast(rows,'1',factor_fixture.LAST.isoformat(),model=mode,factors=factors)
            if mode==engine.FACTOR_MODEL:
                self.assertEqual(fits.call_count,3)  # Existing common test, optional factor test, final factor fit.
            item=result['metadata']['meal_backtest']
            self.assertEqual(item['model'],result['model'])
            self.assertEqual([d['meal_id'] for d in item['meals']],[r['meal_id'] for r in result['predictions']])
            aggregate = result['selected_model_metrics']
            for field in ('mae','bias'):
                self.assertAlmostEqual(np.mean([m[field] for m in item['meals']]),aggregate[field])
            self.assertEqual(sum(m['observations'] for m in item['meals']),aggregate['n_observations'])
            if aggregate['coverage'] is not None:
                self.assertEqual(item['nominal_coverage'],0.8)
                bands=[m['interval'] for m in item['meals']]
                self.assertAlmostEqual(np.mean([r['coverage'] for r in bands]),aggregate['coverage'])
                for r in bands:
                    self.assertEqual(r['below_p10_days']+r['above_p90_days']+r['covered_days'],28)
                    self.assertGreaterEqual(r['mean_width'],0)

    def test_zero_and_future_rows_do_not_create_probabilities_or_modify_the_test(self):
        rows=sales('zero',112,lambda i:0)
        first=engine.forecast(rows,'1',END.isoformat(),model=engine.AUTO_HISTORY)
        polluted=rows+[dict(date='2026-01-01',branch_id='1',meal_id='zero',units_sold=9999)]
        after=engine.forecast(polluted,'1',END.isoformat(),model=engine.AUTO_HISTORY)
        self.assertEqual(first['metadata']['meal_backtest'],after['metadata']['meal_backtest'])
        self.assertIsNone(first['selected_model_metrics']['wape'])
        self.assertEqual(first['metadata']['meal_backtest']['meals'],[dict(meal_id='zero',observations=28,mae=0,bias=0,
                                          underpredicted_days=0,overpredicted_days=0,interval=None)])


class SavedMealReliabilityTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp = fixture.ImportLineageTests.setUp
    client = fixture.ImportLineageTests.client

    def test_real_worker_persists_only_aggregates_and_old_records_stay_unknown(self):
        rows=[row | dict(data_origin='SYNTHETIC',price_kzt='1200',available_portions=100,stockout_flag=0,is_open=1,promo=0)
              for row in sales('1')[:-1]]
        with self.factory.begin() as db:
            insert_rows(db,'A','daily_sales',rows)
        c=self.client()
        queued=c.post('/api/v1/forecasts',json={'branch_id':'1','model':'rolling_mean_28'})
        self.assertEqual(queued.status_code,202,queued.text)
        self.assertTrue(run_once(self.factory))
        identifier=queued.json()['run_id']
        viewed=c.get('/api/v1/forecasts/'+identifier)
        self.assertEqual(viewed.status_code,200,viewed.text)
        summary=viewed.json()['metadata']['meal_backtest']
        with self.factory.begin() as db:
            saved=db.get(Forecast,identifier)
            self.assertEqual(saved.result['metadata']['meal_backtest'],summary)
            self.assertEqual(set(summary['meals'][0]),{'meal_id','observations','mae','bias','underpredicted_days','overpredicted_days','interval'})
            old_meta=dict(saved.result['metadata'])
            old_meta.pop('meal_backtest')
            db.add(Forecast(id='previous-forecast',organization_id='A',branch_id='1',
                            result=dict(saved.result,metadata=old_meta)))
        legacy=c.get('/api/v1/forecasts/previous-forecast')
        self.assertEqual(legacy.status_code,200,legacy.text)
        self.assertNotIn('meal_backtest',legacy.json()['metadata'])
