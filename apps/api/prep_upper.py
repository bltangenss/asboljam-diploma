"""Optional upper preparation guide for observed sales using chronological score calibration.

Rank calibration follows the split-sample quantile principle of Romano, Patterson &
Candès (2019), https://papers.nips.cc/paper_files/paper/2019/hash/5103c3584b063c431bd1268e9b5e76fb-Abstract.html.
Here the score is one-sided and clipped at zero. Barber, Candès, Ramdas &
Tibshirani (2023), https://arxiv.org/abs/2202.13415, discuss dependence and
distribution shift. The chronological evaluation measures observed sales, which can
be censored by stockouts. Future service levels remain unknown.
"""
from datetime import timedelta

import numpy as np
from threadpoolctl import threadpool_limits

from .engine import SEED, TEST_DAYS, _date, _features, _fit_hgb, _hash, _normalize_sales, _series


REQUIRED_DAYS = 112
RANK = (9 * (TEST_DAYS + 1) + 9) // 10  # Exact ceiling for the 90% one-sided rank.


def addition(observed, upper):
    scores = np.maximum(0, observed - upper)
    if len(scores) != TEST_DAYS:
        raise ValueError('A dish needs 28 complete calibration days')
    return float(np.partition(scores, RANK - 1)[RANK - 1])


def frozen_predictions(series, origin, cal_start, cal_end, evaluation):
    x_train, y_train, train_dates = [], [], []
    x_cal, y_cal, x_test, y_test = [], [], [], []
    for category, meal in enumerate(sorted(series)):
        dates, sales = series[meal]
        for i in range(28, len(sales)):
            target = dates[i]
            row = _features(sales[:i], target, category)
            if target < cal_start:
                x_train.append(row)
                y_train.append(sales[i])
                train_dates.append(target)
            elif target <= cal_end:
                x_cal.append(row)
                y_cal.append(sales[i])
            else:
                x_test.append(row)
                y_test.append(sales[i])
        if not evaluation:
            x_test.append(_features(sales, origin + timedelta(days=1), category))
    with threadpool_limits(limits=1):
        estimator = _fit_hgb(np.asarray(x_train), np.asarray(y_train), 0.9)
        cal_upper = np.maximum(0, estimator.predict(np.asarray(x_cal))).reshape(len(series), TEST_DAYS)
        upper = np.maximum(0, estimator.predict(np.asarray(x_test))).reshape(len(series), -1)
    observed = np.asarray(y_cal).reshape(len(series), TEST_DAYS)
    additions = np.asarray([addition(obs, raw) for obs, raw in zip(observed, cal_upper, strict=True)])
    training = dict(train_start=min(train_dates).isoformat(), train_end=max(train_dates).isoformat(),
                    training_observations=len(y_train), calibration_start=cal_start.isoformat(), calibration_end=cal_end.isoformat(),
                    calibration_count=TEST_DAYS, calibration_observations=len(y_cal))
    return training, upper, additions, np.asarray(y_test).reshape(len(series), TEST_DAYS) if evaluation else None


def guide(sales, branch_id, origin):
    end = _date(origin, 'origin')
    history = _normalize_sales(sales, str(branch_id), end)
    series = _series(history, end)
    base = dict(version=1, method='one_sided_positive_residual', model='hist_gradient_boosting',
                branch_id=str(branch_id), origin=origin, target_date=(end + timedelta(days=1)).isoformat(),
                target='observed_units_sold', nominal_upper=0.9, seed=SEED, data_hash=_hash(history),
                calibration_days=TEST_DAYS, rank=RANK, required_days=REQUIRED_DAYS)
    short = [dict(meal_id=meal, available_days=len(days)) for meal,(days, _) in sorted(series.items()) if len(days) < REQUIRED_DAYS]
    if short:
        return dict(**base, status='unavailable', reason='insufficient_continuous_history', short_meals=short,
                    target_fit=None, retrospective=None, meals=[])
    before = timedelta(days=TEST_DAYS)
    start = end - timedelta(days=TEST_DAYS - 1)
    test_fit, raw, test_add, actual = frozen_predictions(series, end, start - before, end - before, True)
    target_fit, target, target_add, _ = frozen_predictions(series, end, start, end, False)
    meals = []
    raw_exceeds, corrected_exceeds = actual > raw, actual > (raw + test_add[:, None])
    for i, meal in enumerate(sorted(series)):
        check = dict(observations=TEST_DAYS, raw_exceedances=int(np.sum(raw_exceeds[i])),
                     adjusted_exceedances=int(np.sum(corrected_exceeds[i])), raw_exceedance_rate=float(np.mean(raw_exceeds[i])),
                     adjusted_exceedance_rate=float(np.mean(corrected_exceeds[i])), raw_mean_upper=float(np.mean(raw[i])),
                     adjusted_mean_upper=float(np.mean(raw[i] + test_add[i])), added_portions=float(test_add[i]))
        meals.append(dict(meal_id=meal, raw_upper=float(target[i, 0]), adjusted_upper=float(target[i, 0] + target_add[i]),
                          added_portions=float(target_add[i]), validation=check))
    retrospective = dict(**test_fit, test_origin=(start - timedelta(days=1)).isoformat(), test_start=start.isoformat(), test_end=origin,
        observations=int(actual.size), raw_exceedances=int(np.sum(raw_exceeds)), adjusted_exceedances=int(np.sum(corrected_exceeds)),
        raw_exceedance_rate=float(np.mean(raw_exceeds)), adjusted_exceedance_rate=float(np.mean(corrected_exceeds)),
        mean_added_portions=float(np.mean(test_add)))
    return dict(**base, status='ready', reason=None, target_fit=target_fit, retrospective=retrospective, meals=meals)
