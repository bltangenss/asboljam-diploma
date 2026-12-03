"""Prespecified factorial masks, strict time boundary and paired scoring for the research replay."""
from datetime import date, timedelta
import json
import unittest
from unittest.mock import patch

import numpy as np

from scripts import run_direct_lag_ablation as trial


class DirectLagTests(unittest.TestCase):
    def setUp(self):
        self.design = json.loads(trial.DESIGN.read_bytes())

    def test_four_nested_feature_sets_keep_every_other_column_and_training_row_equal(self):
        design = self.design
        masks = {'full': [], 'without_lag_1': [3], 'without_lag_7': [4], 'without_both': [3, 4]}
        self.assertEqual(set(masks), set(design['removed_columns']))
        x = np.arange(55).reshape(5, 11)
        y = np.array([9, 2, 1, 3, 0])
        tx = x[:2, :] + 100
        params = {'categorical_features':[0, 1, 2], 'random_state':42}
        for variant, hide in masks.items():
            seen = []
            class Model:
                def get_params(self, deep):
                    return params
                def predict(self, matrix):
                    seen.append(matrix.copy())
                    return np.array([-1, 2.5])
            def fake(matrix, values, *, point_only):
                self.assertTrue(point_only)
                seen.extend([matrix.copy(), values.copy()])
                return [Model()]
            with self.subTest(variant=variant), patch.object(trial.history.engine, '_fit_boosting', side_effect=fake):
                result = trial.predict((x, y, tx), design, variant, params)
                np.testing.assert_array_equal(seen[0], np.delete(x, hide, axis=1))
                np.testing.assert_array_equal(seen[1], y)
                np.testing.assert_array_equal(seen[2], np.delete(tx, hide, axis=1))
                np.testing.assert_array_equal(result, [0, 2.5])

    def test_target_future_and_pre_window_canaries_cannot_enter_training_or_prediction(self):
        start = date(2025, 1, 1)
        target = start + timedelta(days=170)
        first = target - timedelta(days=168)
        sales = {(meal, start + timedelta(days=i)): (i*3+offset) % 43 for meal, offset in [('11',7),('2',2)] for i in range(174)}
        alternate = {k: (n if first <= k[1] < target else 32100+n) for k,n in sales.items()}
        original = trial.daily_matrix(trial.history.prepare_branch(sales), target, self.design)
        changed = trial.daily_matrix(trial.history.prepare_branch(alternate), target, self.design)
        self.assertEqual(original[0].shape, (2 * 140, 11))
        for a, b in zip(original, changed, strict=True):
            np.testing.assert_array_equal(a, b)
        for i, meal in enumerate(['11','2']):
            self.assertEqual(original[2][i,3], sales[meal,target-timedelta(days=1)])
            self.assertEqual(original[2][i,4], sales[meal,target-timedelta(days=7)])

    def test_wape_uses_sales_denominator_and_bias_preserves_sign_including_explicit_zero(self):
        rows = [dict(quarter='2025-Q1', meal_id='1', units_sold=0, full=2, without_lag_1=0, without_lag_7=3, without_both=1),
                dict(quarter='2025-Q1', meal_id='2', units_sold=10, full=8, without_lag_1=9, without_lag_7=7, without_both=10)]
        summary = {(r['scope'],r['group_id'],r['variant']): r for r in trial.summarize(rows, self.design['removed_columns'])}
        full = summary['all','all','full']
        self.assertEqual((float(full['wape_pct']), float(full['mae_units']), float(full['bias_units'])), (40,2,0))
        self.assertEqual((full['below'],full['equal'],full['above']), (1,0,1))
        one = summary['all','all','without_lag_1']
        self.assertEqual((float(one['delta_wape_pp']),float(one['bias_units'])),(-30,-0.5))
        both = summary['all','all','without_both']
        self.assertEqual(float(both['interaction_wape_pp']), 10 - 10 - 60 + 40)
        zero = summary['meal_id','1','without_both']
        self.assertEqual((zero['wape_pct'],zero['delta_wape_pp'],zero['interaction_wape_pp']),('','',''))
