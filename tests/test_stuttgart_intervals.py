"""Source-independent checks of the registered forecast inputs, scoring and interval evidence."""
from copy import deepcopy
from datetime import timedelta
import unittest
from unittest.mock import patch

from scripts import run_stuttgart_intervals as study
from scripts import verify_stuttgart_intervals as verifier


def observations():
    return {date:{product:(offset+3*j)%35 for j,product in enumerate(study.PRODUCTS)}
            for offset,date in enumerate(study.days_between(study.TRAIN_START,study.END+study.DAY))}


def fake_prediction(history, target):
    rows = {}
    for product in study.PRODUCTS:
        a,b,c = study.empirical28([values[product] for _,values in history[-28:]])
        rows[product] = dict(raw_p10=11.0,raw_p50=-1.0,raw_p90=6.0,raw_crossing=1,p10=0.0,p50=6.0,p90=11.0,
                             empirical_p10=a,empirical_p50=b,empirical_p90=c)
    return rows


class StuttgartIntervalsTests(unittest.TestCase):
    def test_ranks_discrete_ties_and_inclusive_score_edges(self):
        self.assertEqual(study.empirical28(list(reversed(range(28)))),(2,13,25))
        self.assertEqual(study.empirical28([0]*26+[1,3]),(0,0,0))
        with self.assertRaises(ValueError):
            study.empirical28([0]*27)
        rows=[dict(actual=q,p10=2,p90=6,raw_crossing=int(q==2)) for q in (1,2,6,9)]
        metrics=study.group_metrics(rows,'')
        self.assertEqual((metrics['covered'],metrics['below'],metrics['above'],metrics['raw_crossings']),(2,1,1,1))
        self.assertEqual(metrics['mean_width'],4)
        self.assertEqual(metrics['mean_interval_score'],14)
        self.assertAlmostEqual(metrics['coverage_gap_pp'],-30)

    def test_actual_and_future_mutation_cannot_change_prediction_input(self):
        data = observations()
        target = study.START
        def capture(history, day):
            self.assertEqual(history[-1][0], target-timedelta(days=1))
            self.assertEqual(len(history),157)
            return deepcopy(history), day
        before = study.predict_at(data, target, capture)
        data[target][study.PRODUCTS[0]] = 100_000
        data[target+study.DAY][study.PRODUCTS[0]] = 200_000
        self.assertEqual(study.predict_at(data,target,capture),before)

    def test_production_postprocessing_receives_true_raw_triplet_without_fitting(self):
        import numpy as np
        data=observations()
        history=[(day,data[day]) for day in study.days_between(study.TRAIN_START,study.START-study.DAY)]
        class Fixed:
            def __init__(self,value):
                self.value=value
            def predict(self,x):
                if x.shape!=(7,11):
                    raise AssertionError(x.shape)
                expected = [data[study.START-n*study.DAY][study.PRODUCTS[0]] for n in (1,7,14,28)]
                np.testing.assert_array_equal(x[0,3:7], expected)
                return np.full(len(x),self.value,dtype=float)
        def fit(x,y,*,point_only):
            self.assertFalse(point_only)
            self.assertEqual((x.shape,y.shape),((903,11),(903,)))
            self.assertEqual(list(x[:129,0]),[0]*129)
            self.assertEqual(y[0],data[study.TRAIN_START+28*study.DAY][study.PRODUCTS[0]])
            for category in (0,6):
                product = study.PRODUCTS[category]
                for offset in (28,92,156):
                    day = study.TRAIN_START+offset*study.DAY
                    i = category*129+offset-28
                    self.assertEqual(y[i],data[day][product])
                    self.assertEqual(list(x[i,3:7]),[data[day-n*study.DAY][product] for n in (1,7,14,28)])
            return [Fixed(v) for v in (2,7,-3,4)]
        row=study.forecast_prefix(history,study.START,fit=fit)[study.PRODUCTS[0]]
        self.assertEqual([row[k] for k in ('raw_p10','raw_p50','raw_p90','raw_crossing')],[7,-3,4,1])
        self.assertEqual([row[k] for k in study.QUANTILES],[0,4,7])
        with self.assertRaises(ValueError):
            study.forecast_prefix(history[1:],study.START,fit=fit)

    def test_independent_decimal_replay_and_corrupted_matrix_rejection(self):
        data=observations()
        rows=study.evaluate(data,predict=fake_prediction)
        summary=study.summarize(rows)
        independent=verifier.independent_groups(study.matrix_bytes(rows),data)
        verifier.compare(independent,summary)
        self.assertEqual(len(summary),16)
        self.assertEqual(summary['overall']['hgb']['n'],392)
        self.assertEqual(summary['week/2015-07-26']['empirical_28']['n'],49)
        self.assertEqual(summary['product/STEAK']['hgb']['raw_crossings'],56)
        with self.assertRaises(ValueError):
            study.summarize(rows[:-1])
        for change in (dict(actual=999),dict(raw_crossing=0),dict(empirical_p50=999),dict(p90=99),
                       dict(date='2015-06-06'),dict(raw_p10=float('nan'))):
            with self.subTest(change=change), self.assertRaises(ValueError):
                verifier.independent_groups(study.matrix_bytes([dict(rows[0],**change),*rows[1:]]),data)
        damaged=deepcopy(summary)
        damaged['overall']['hgb']['mean_interval_score'] += .001
        with self.assertRaises(ValueError):
            verifier.compare(independent,damaged)
        with self.assertRaises(ValueError):
            study.check_protocol('wrong-commit')

    def test_first_day_product_parity_supplies_no_target_sales_and_checks_all_quantiles(self):
        data = observations()
        rows = study.evaluate(data,predict=fake_prediction)
        class CompletedOnly(dict):
            def __getitem__(self, key):
                if key>=study.START:
                    raise AssertionError('target or future sale accessed')
                return super().__getitem__(key)
        def product(history, branch_id, origin, model):
            self.assertEqual((len(history), max(row['date'] for row in history), origin, model),
                             (1099,'2015-06-06','2015-06-06','hist_gradient_boosting'))
            self.assertTrue(all(row['branch_id']==branch_id for row in history))
            return dict(target_date='2015-06-07',predictions=[dict(meal_id=p,p10=0.0,p50=6.0,p90=11.0)
                        for p in study.PRODUCTS], metadata=dict(final_fit_start='2015-01-29', final_fit_end=origin,
                                                                prediction_raw_crossing_rate=1.0))
        with patch('apps.api.engine.forecast',side_effect=product):
            got=verifier.check_first_product_forecast(study.matrix_bytes(rows),CompletedOnly(data))
            self.assertEqual(got['exact_matching_quantiles'],21)
            rows[6]['p50'] += .001
            with self.assertRaisesRegex(ValueError,'quantiles differ'):
                verifier.check_first_product_forecast(study.matrix_bytes(rows),CompletedOnly(data))
