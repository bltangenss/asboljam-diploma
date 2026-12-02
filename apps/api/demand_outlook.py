"""Optional direct 14-day estimates of observed portions from one cutoff per prediction.

Each fit pools all meal/origin/horizon examples. Training origins may overlap,
while validation blocks do not. No forecast-day sales, prices, bookings, weather
or stock are supplied to the estimator. Weekly errors compare sums per meal.
"""
from datetime import timedelta
from time import perf_counter

import numpy as np
from threadpoolctl import threadpool_limits

from .engine import SEED, _date, _fit_hgb, _hash, _normalize_sales, _series, _versions


HORIZON = 14
FOLDS = 4
LOOKBACK = 28
REQUIRED_DAYS = 140  # 84 complete days before the first of four 14-day test blocks.
MAX_MEALS = 50
MAX_TRAIN_ORIGINS = 84
MAX_TRAIN_ROWS = MAX_MEALS * HORIZON * MAX_TRAIN_ORIGINS
KEEP_DAYS = FOLDS * HORIZON + LOOKBACK + HORIZON + MAX_TRAIN_ORIGINS - 1
FEATURES = ('meal_category', 'target_weekday', 'target_month', 'horizon_day', 'latest_sales',
            'mean_last_7', 'mean_last_28', 'std_last_28', 'last_week_minus_previous_week',
            'last_matching_weekday', 'previous_matching_weekday', 'mean_last_four_matching_weekdays')


def features(prefix, anchors, first_day):
    """Build rows in meal, origin, horizon order using at most anchor-day sales."""
    meal_count = len(prefix)
    horizons = np.arange(1, HORIZON + 1)
    targets = anchors[:, None] + horizons
    target_days = [first_day + timedelta(days=int(index)) for index in targets.flat]
    weekdays = [day.weekday() for day in target_days]
    months = [day.month for day in target_days]
    matching_day = (horizons - 1) % 7
    past_index = anchors[:, None] + np.arange(1 - LOOKBACK, 1)
    matrix = np.empty((meal_count, len(anchors) * HORIZON, len(FEATURES)), dtype=np.float64)
    for category, values in enumerate(prefix):
        past = values[past_index]
        weeks = past.reshape(len(anchors), 4, 7)
        columns = matrix[category].T
        columns[0] = category
        columns[1] = weekdays
        columns[2] = months
        columns[3] = np.tile(horizons, len(anchors))
        columns[4] = np.repeat(past[:, -1], HORIZON)
        columns[5] = np.repeat(weeks[:, -1].mean(axis=1), HORIZON)
        columns[6] = np.repeat(past.mean(axis=1), HORIZON)
        columns[7] = np.repeat(past.std(axis=1), HORIZON)
        columns[8] = np.repeat(weeks[:, -1].mean(axis=1) - weeks[:, -2].mean(axis=1), HORIZON)
        columns[9] = weeks[:, -1, matching_day].ravel()
        columns[10] = weeks[:, -2, matching_day].ravel()
        columns[11] = weeks.mean(axis=1)[:, matching_day].ravel()
    return matrix.reshape(-1, len(FEATURES))


def fit_at(prefix, first_day):
    """A fit has no access to the subsequent evaluation block, including day one."""
    origin = prefix.shape[1] - 1
    last = origin - HORIZON
    first = max(LOOKBACK - 1, last - MAX_TRAIN_ORIGINS + 1)
    anchors = np.arange(first, last + 1)
    if not len(anchors) or len(prefix) * len(anchors) * HORIZON > MAX_TRAIN_ROWS:
        raise ValueError('Two-week fit is outside supported training bounds')
    x = features(prefix, anchors, first_day)
    y = prefix[:, anchors[:, None] + np.arange(1, HORIZON + 1)].ravel()
    # The shared HGB treats meal, weekday and month as categorical, with fixed seed
    # and no internal shuffled validation split. Each horizon has its own training label.
    with threadpool_limits(limits=1):
        predictor = _fit_hgb(x, y, None)
        estimate = predictor.predict(features(prefix, np.asarray([origin]), first_day))
    prediction = np.maximum(0, estimate.reshape(len(prefix), HORIZON))
    baseline = np.tile(prefix[:, -7:], (1, 2))
    fit = dict(first_train_origin=(first_day + timedelta(days=first)).isoformat(),
               last_train_origin=(first_day + timedelta(days=last)).isoformat(),
               last_training_target=(first_day + timedelta(days=origin)).isoformat(),
               training_origins_per_meal=len(anchors), training_rows=len(y))
    return prediction, baseline, fit


def comparison(actual, model, baseline):
    """Arrays have fold × meal × horizon axes, including when restricted to one meal."""
    diff = model - actual
    naive_diff = baseline - actual
    weeks = []
    for week in range(2):
        days = slice(7 * week, 7 * (week + 1))
        weeks.append(dict(week=week+1, origins=len(actual), meal_windows=len(actual) * actual.shape[1],
                          model_total_mae=float(np.abs(diff[:, :, days].sum(axis=2)).mean()),
                          baseline_total_mae=float(np.abs(naive_diff[:, :, days].sum(axis=2)).mean())))
    return dict(observations=actual.size, model_mae=float(np.abs(diff).mean()), baseline_mae=float(np.abs(naive_diff).mean()),
                weeks=weeks, by_horizon=[
                    dict(horizon=h+1, origins=len(actual), model_mae=float(np.abs(diff[:, :, h]).mean()),
                         baseline_mae=float(np.abs(naive_diff[:, :, h]).mean())) for h in range(HORIZON)])


def outlook(sales, branch_id, origin):
    started = perf_counter()
    end = _date(origin, 'origin')
    history = _normalize_sales(sales, str(branch_id), end)
    series = _series(history, end)
    meals = sorted(series)
    available = min(len(series[m][0]) for m in meals)
    report = dict(version=1, status='unavailable', reason=None, method='direct_hgb_14', baseline='repeat_last_7',
                  target='observed_units_sold', branch_id=str(branch_id), origin=origin,
                  date_from=(end + timedelta(days=1)).isoformat(), date_to=(end + timedelta(days=HORIZON)).isoformat(),
                  data_hash=_hash(history), seed=SEED, required_days=REQUIRED_DAYS, available_common_days=available,
                  meal_count=len(meals), limits=dict(max_meals=MAX_MEALS, max_training_origins_per_meal=MAX_TRAIN_ORIGINS,
                                                    max_training_rows=MAX_TRAIN_ROWS),
                  features=list(FEATURES), feature_count=len(FEATURES), lookback_days=LOOKBACK,
                  runtime_versions=_versions(), target_fit=None, validation=None, meals=[],
                  short_meals=[])
    if len(meals) > MAX_MEALS:
        return report | dict(reason='meal_limit_exceeded', elapsed_seconds=round(perf_counter()-started, 6))
    if available < REQUIRED_DAYS:
        short = [dict(meal_id=m, available_days=len(series[m][0])) for m in meals if len(series[m][0]) < REQUIRED_DAYS]
        return report | dict(reason='insufficient_common_history', short_meals=short, elapsed_seconds=round(perf_counter()-started, 6))
    kept = min(available, KEEP_DAYS)
    values = np.stack([series[m][1][-kept:] for m in meals])
    first_day = end - timedelta(days=kept-1)
    actuals, predictions, baselines, origins = [], [], [], []
    for fold in range(FOLDS, 0, -1):
        stop = kept - HORIZON * fold
        cutoff = first_day + timedelta(days=stop-1)
        pred, baseline, fit = fit_at(values[:, :stop], first_day)
        actual = values[:, stop:stop+HORIZON]
        origins.append(dict(origin=cutoff.isoformat(), test_start=(cutoff+timedelta(days=1)).isoformat(),
                            test_end=(cutoff+timedelta(days=HORIZON)).isoformat(), fit=fit, observations=actual.size,
                            model_mae=float(np.abs(pred-actual).mean()), baseline_mae=float(np.abs(baseline-actual).mean())))
        actuals.append(actual)
        predictions.append(pred)
        baselines.append(baseline)
    measured, estimated, seasonal = np.stack(actuals), np.stack(predictions), np.stack(baselines)
    validation = comparison(measured, estimated, seasonal) | dict(origins=origins, daily_error_scope='meal_day',
                                                                   weekly_error_scope='per_meal_7day_totals')
    final, repeat, fit = fit_at(values, first_day)
    dates = [(end + timedelta(days=h+1)).isoformat() for h in range(HORIZON)]
    outputs = []
    for i, meal in enumerate(meals):
        days = [dict(date=target, horizon=h+1, model_estimate=float(final[i,h]), baseline_estimate=float(repeat[i,h]))
                for h, target in enumerate(dates)]
        weeks = [dict(week=w+1, date_from=dates[7*w], date_to=dates[7*w+6], model_total=float(final[i,7*w:7*w+7].sum()),
                      baseline_total=float(repeat[i,7*w:7*w+7].sum())) for w in range(2)]
        outputs.append(dict(meal_id=meal, days=days, weeks=weeks,
                            validation=comparison(measured[:,i:i+1], estimated[:,i:i+1], seasonal[:,i:i+1])))
    return report | dict(status='ready', target_fit=fit, validation=validation, meals=outputs,
                         elapsed_seconds=round(perf_counter()-started, 6))
