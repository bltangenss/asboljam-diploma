"""History-model choice is isolated from the reported test and the live input snapshot."""
from datetime import date, timedelta
from random import Random
import unittest
from unittest.mock import patch

from apps.api import engine
from apps.api.db import Job
from apps.api.importing import insert_rows
from apps.worker.main import run_once
import test_import_lineage as fixture


END = date(2025, 12, 31)


def sales(meal='01', n=112, value=lambda step: 7 + step % 7):
    return [dict(date=(END - timedelta(days=n - 1 - step)).isoformat(), branch_id='1',
                 meal_id=meal, units_sold=value(step)) for step in range(n)]


def auto(rows, **options):
    return engine.forecast(rows, '1', END.isoformat(), model=engine.AUTO_HISTORY, **options)


class HistorySelectionTests(unittest.TestCase):
    def test_heldout_labels_and_future_signals_do_not_influence_choice(self):
        rows = sales() + sales('middle', 128, lambda i: 38 + i % 11)
        result = auto(rows)
        evidence = result['metadata']['auto_selection']
        self.assertLess(evidence['selection_train_end'], evidence['validation_start'])
        self.assertLess(evidence['validation_end'], result['metadata']['test_start'])
        self.assertEqual(evidence['evaluation_start'], result['metadata']['test_start'])
        self.assertEqual(evidence['validation_observations'], 2 * 28)
        self.assertEqual(result['metadata']['test_observations'], 2 * 28)
        changed = [dict(row, units_sold=9999, stockout_flag=1) if row['date'] >= evidence['evaluation_start']
                   else dict(row, demand_multiplier=1024, latent_demand_ORACLE_ONLY=1024)
                   for row in rows]
        changed += [dict(rows[0], date='2026-01-01', units_sold=978020)]
        poisoned = auto(changed, factors=[{'this_would_fail_a_factor_model': True}])
        self.assertEqual(poisoned['metadata']['auto_selection'], evidence)
        self.assertNotEqual(poisoned['selected_model_metrics']['mae'], result['selected_model_metrics']['mae'])
        self.assertEqual([r['model'] for r in poisoned['metrics']], list(engine.HISTORY_MODELS))

    def test_recomputes_each_candidate_on_same_meal_days_and_uses_the_winner_for_prediction(self):
        # One dish is observed for longer. Validation still has exactly 28 points per dish.
        rows = sales('01', 112) + sales('02', 149, lambda i: 20 + i % 7)
        engine._validation_scores.cache_clear()
        with patch.object(engine, '_fit_boosting', wraps=engine._fit_boosting) as fits:
            result = auto(rows)
        self.assertEqual(sum(c.kwargs.get('point_only') is True for c in fits.call_args_list), 1)
        evidence = result['metadata']['auto_selection']
        old_rows = [row for row in rows if row['date'] <= evidence['validation_end']]
        comparison = engine.forecast(old_rows, '1', evidence['validation_end'])
        self.assertEqual(evidence['scores'], [dict(model=r['model'], mae=r['mae'], n_observations=56)
                                             for r in comparison['metrics']])
        self.assertEqual(evidence['selected_model'], 'seasonal_naive_7')
        manual = engine.forecast(rows, '1', END.isoformat(), model=evidence['selected_model'])
        self.assertEqual(result['predictions'], manual['predictions'])
        self.assertEqual(result['selected_model_metrics'], manual['selected_model_metrics'])
        self.assertNotIn('auto_selection', manual['metadata'])
        self.assertTrue(all(row[key] is None for row in result['predictions'] for key in ('p10','p50','p90')))

    def test_shortest_dish_controls_whole_menu_fallback(self):
        rows = sales('already-known', 150) + sales('newer', 84)
        with patch.object(engine, '_validation_scores', side_effect=AssertionError('No partial-menu contest')):
            fallback = auto(rows)
        evidence = fallback['metadata']['auto_selection']
        self.assertEqual((evidence['status'], evidence['reason'], evidence['shortest_history_days']),
                         ('fallback', 'insufficient_common_history', 84))
        self.assertIsNone(evidence['validation_start'])
        self.assertEqual(evidence['scores'], [])
        self.assertEqual((fallback['model'], fallback['metadata']['final_fit_end']),
                         ('hist_gradient_boosting', END.isoformat()))
        manual = engine.forecast(rows, '1', END.isoformat(), model='hist_gradient_boosting')
        self.assertEqual(fallback['predictions'], manual['predictions'])
        for row in fallback['predictions']:
            self.assertIsNotNone(row['p10'])
        self.assertEqual(auto(sales(n=111))['metadata']['auto_selection']['status'], 'fallback')
        self.assertEqual(auto(sales(n=112))['metadata']['auto_selection']['status'], 'selected')

    def test_fixed_simple_ties_and_explicit_all_zero_selection(self):
        tied = auto(sales(value=lambda i: 20))
        self.assertEqual((tied['model'], tied['metadata']['auto_selection']['reason']),
                         ('seasonal_naive_7', 'tie_simpler_model'))
        # Only the independent test has positive sales. It must never break the zero-prefix tie.
        formerly_zero = auto(sales(value=lambda i: 0 if i < 84 else 30))
        choice = formerly_zero['metadata']['auto_selection']
        self.assertEqual((choice['selected_model'], choice['reason']), ('seasonal_naive_7', 'all_zero_validation_history'))
        self.assertEqual([r['mae'] for r in choice['scores']], [0.0, 0.0, 0.0])
        zero = auto(sales(value=lambda i: 0))
        self.assertEqual(choice, zero['metadata']['auto_selection'])
        self.assertIsNone(zero['selected_model_metrics']['wape'])

    def test_selected_rolling_mean_is_kept_even_when_another_model_wins_final_test(self):
        # This generated series intentionally exercises disagreement between the two windows.
        rng = Random(1)
        rows = sales(value=lambda _: rng.randint(10, 30))
        result = auto(rows)
        self.assertEqual(result['model'], 'rolling_mean_28')
        final_scores = {r['model']: r['mae'] for r in result['metrics']}
        self.assertLess(final_scores['hist_gradient_boosting'], final_scores['rolling_mean_28'])
        prediction, = result['predictions']
        self.assertEqual(prediction['point_forecast'], sum(row['units_sold'] for row in rows[-28:]) / 28)
        self.assertIsNone(prediction['p90'])

    def test_invalid_data_is_not_a_reason_to_silently_drop_dishes(self):
        with self.assertRaisesRegex(ValueError,'at least 84'):
            auto(sales('longer', 150) + sales('shorter', 83))
        rows = sales()
        with self.assertRaisesRegex(ValueError,'Missing daily sales'):
            auto(rows[:60] + rows[61:])


class AutoHistoryApiTest(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp = fixture.ImportLineageTests.setUp
    client = fixture.ImportLineageTests.client

    def test_queue_worker_and_saved_forecast_keep_actual_model_and_ignore_day_factors(self):
        rows = [row | dict(data_origin='SYNTHETIC', price_kzt='1200', available_portions=25,
                           stockout_flag=0, is_open=1, promo=0) for row in sales('1')[:-1]]
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'daily_sales', rows)
            insert_rows(db, 'A', 'day_factors', [dict(branch_id='1', date='2026-01-01', factor='public_holiday',
                                                      value='1', data_origin='SYNTHETIC')])
        client = self.client()
        queued = client.post('/api/v1/forecasts', json={'branch_id':'1', 'model':'auto_history'})
        self.assertEqual(queued.status_code, 202, queued.text)
        identifier = queued.json()['run_id']
        with self.factory() as db:
            job = db.get(Job, identifier)
            self.assertEqual(job.payload['model'], 'auto_history')
            self.assertNotIn('day_factors', job.snapshot)
            self.assertNotIn('day_factors', {r['kind'] for r in job.snapshot['input_lineage']['selectors']})
        self.assertTrue(run_once(self.factory))
        saved = client.get('/api/v1/forecasts/' + identifier)
        self.assertEqual(saved.status_code, 200, saved.text)
        doc = saved.json()
        self.assertEqual(doc['data_origin'], 'SYNTHETIC')
        self.assertEqual(doc['model'], 'seasonal_naive_7')
        self.assertEqual(doc['selected_model_metrics']['model'], doc['model'])
        self.assertEqual(doc['metadata']['auto_selection']['validation_observations'], 28)
        self.assertEqual(doc['input_freshness'], 'unchanged')
