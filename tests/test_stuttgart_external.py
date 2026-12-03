"""Offline software tests on a deterministic SYNTHETIC fixture, independent of the public restaurant data."""
import unittest
from unittest.mock import patch

from apps.api import engine
from scripts import run_stuttgart_external as study
from scripts.verify_stuttgart_external import verified_errors


class StuttgartExternalStudyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # All quantities in this fixture are generated, including explicit zeros.
        cls.target = study.TRAIN_START + 120 * study.DAY
        cls.observations = {
            study.TRAIN_START + i * study.DAY: {
                code: (i * (category + 2) + 3 * (i % 7) + category) % 23
                for category, code in enumerate(study.PRODUCTS)}
            for i in range(124)
        }

    def test_each_training_and_prediction_row_receives_its_own_strict_prefix(self):
        target = self.target
        observations = self.observations
        calls = []
        original_features = engine._features
        values = {code: [observations[d][code] for d in study.days_between(study.TRAIN_START, target - study.DAY)]
                  for code in study.PRODUCTS}

        class CompletedOnly(dict):
            def __getitem__(self, day):
                if not study.TRAIN_START <= day < target:
                    raise AssertionError("Day not available at prediction time")
                return observations[day]

        def verify_prefix(past, when, index):
            size = (when - study.TRAIN_START).days
            self.assertEqual(past.tolist(), values[study.PRODUCTS[index]][:size])
            self.assertLessEqual(when, target)
            calls.append((when, index))
            return original_features(past, when, index)

        with patch.object(engine, "_features", side_effect=verify_prefix):
            result = study.predict_at(CompletedOnly(), target)
        self.assertEqual(len(calls), (120 - 28 + 1) * len(study.PRODUCTS))
        self.assertEqual(len(set(calls)), len(calls))
        self.assertEqual(set(result), set(study.PRODUCTS))

    def test_changed_target_and_future_do_not_affect_predictions_but_known_past_does(self):
        target = self.target
        original = study.predict_at(self.observations, target)
        altered = {day: ({code: 1_000_000 for code in study.PRODUCTS} if day >= target else values)
                   for day, values in self.observations.items()}
        self.assertEqual(original, study.predict_at(altered, target))
        code = "FISCH"
        lag_day = target - 7 * study.DAY
        altered[lag_day] = {**altered[lag_day], code: altered[lag_day][code] + 14}
        new = study.predict_at(altered, target)[code]
        self.assertEqual(new["seasonal_naive_7"], original[code]["seasonal_naive_7"] + 14)
        self.assertAlmostEqual(new["rolling_mean_28"], original[code]["rolling_mean_28"] + 0.5)

    def test_missing_date_or_product_is_not_a_zero(self):
        missing = dict(self.observations)
        del missing[self.target - study.DAY]
        with self.assertRaises(KeyError):
            study.predict_at(missing, self.target)
        missing[self.target - study.DAY] = {"FISCH": 0}
        with self.assertRaisesRegex(ValueError, "actual observation"):
            study.predict_at(missing, self.target)

    def test_synthetic_points_match_the_full_application_forecast(self):
        # The production path additionally estimates quantiles and performs its internal backtest.
        origin = self.target - study.DAY
        input_rows = [{"date": day.isoformat(), "branch_id": "external-benchmark", "meal_id": code, "units_sold": units}
                      for day in study.days_between(study.TRAIN_START, origin)
                      for code, units in self.observations[day].items()]
        predictions = study.predict_at(self.observations, self.target)
        for method in study.MODELS:
            result = engine.forecast(input_rows, "external-benchmark", origin.isoformat(), method)
            self.assertEqual(result["target_date"], self.target.isoformat())
            for row in result["predictions"]:
                self.assertEqual(row["point_forecast"], predictions[row["meal_id"]][method])

    def test_independent_checker_rejects_altered_forecast_values(self):
        truth = {(day, code): amount for day, values in self.observations.items() for code, amount in values.items()}
        keys = [(self.target, code) for code in study.PRODUCTS]
        predicted = study.predict_at(self.observations, self.target)
        rows = [{"actual": str(truth[key]), **{m: str(v) for m, v in predicted[key[1]].items()}} for key in keys]
        verified_errors(keys, rows, truth)
        rows[0]["rolling_mean_28"] = "12000"
        with self.assertRaisesRegex(ValueError, "Rolling reference differs"):
            verified_errors(keys, rows, truth)

    def test_no_wape_if_all_recorded_sales_are_zero(self):
        row = {"actual": 0, "point": 1.5}
        self.assertEqual(study.metrics([row], "point"),
                         {"observations": 1, "observed_portions": 0, "mae": 1.5, "wape": None})


if __name__ == "__main__":
    unittest.main()
