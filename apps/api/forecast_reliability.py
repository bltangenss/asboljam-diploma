"""Summarize the chosen model's existing frozen-test predictions per dish."""
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class HoldoutPredictions:
    meals: tuple[str, ...]
    categories: np.ndarray
    observed: np.ndarray
    predictions: dict[str, tuple[np.ndarray, np.ndarray | None]]
    dates: tuple[str, ...] = ()

    def summarize(self, model: str, metadata: dict) -> dict:
        point, quantiles = self.predictions[model]
        if self.categories.shape != self.observed.shape or point.shape != self.observed.shape:
            raise ValueError('Meal backtest arrays describe different observations')
        if quantiles is not None and quantiles.shape != (len(point), 3):
            raise ValueError('Each meal backtest observation must have three ordered quantiles')
        days = metadata['test_days']
        if len(self.observed) != len(self.meals) * days:
            raise ValueError('Incomplete meal-day backtest evidence')
        rows = []
        for category, meal in enumerate(self.meals):
            mask = self.categories == category
            actual = self.observed[mask]
            if len(actual) != days:
                raise ValueError('Each dish must cover the same temporal test dates')
            error = point[mask] - actual
            interval = None
            if quantiles is not None:
                low, high = quantiles[mask, 0], quantiles[mask, 2]
                below = int(np.count_nonzero(actual < low))
                above = int(np.count_nonzero(actual > high))
                covered = days - below - above
                interval = dict(below_p10_days=below, above_p90_days=above, covered_days=covered,
                                coverage=covered / days, mean_width=float(np.mean(high - low)))
            rows.append(dict(meal_id=meal, observations=len(actual), mae=float(np.mean(np.abs(error))),
                             bias=float(np.mean(error)), underpredicted_days=int(np.count_nonzero(error < 0)),
                             overpredicted_days=int(np.count_nonzero(error > 0)), interval=interval))
        return dict(version=1, model=model, data_hash=metadata['data_hash'], target='units_sold',
                    test_start=metadata['test_start'], test_end=metadata['test_end'], test_days=days,
                    bias_definition='predicted_minus_observed', nominal_coverage=0.8 if quantiles is not None else None,
                    meals=rows)
