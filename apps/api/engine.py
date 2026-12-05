"""Reproducible observed-sales forecasting and auditable procurement.

No file access, database access, oracle columns, or generator parameters are used.
All model features are explicitly constructed from dates and past observed sales.
Money and ingredient quantities leave the procurement API as decimal strings.
"""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from itertools import groupby
import hashlib
import importlib.metadata
import json
import math
import platform
import time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np
from threadpoolctl import threadpool_limits
from .budget_recovery import budget_recovery

from .factors import IMPORTED, MIN_COVERAGE, ORDER as FACTOR_ORDER, SALES_FACTOR_FEATURES, check_value
from .forecast_reliability import HoldoutPredictions


# Models that read only the sales history; the research comparison keeps exactly these.
HISTORY_MODELS = ("seasonal_naive_7", "rolling_mean_28", "hist_gradient_boosting")
# The same gradient boosting with known-in-advance day factors (apps.api.factors).
FACTOR_MODEL = "hist_gradient_boosting_factors"
MODELS = HISTORY_MODELS + (FACTOR_MODEL,)
AUTO_HISTORY = "auto_history"
SEED = 42
TEST_DAYS = 28
MIN_HISTORY_DAYS = 84
FEATURES = [
    "meal_category", "day_of_week", "month", "lag_1", "lag_7", "lag_14",
    "lag_28", "rolling_mean_7", "rolling_mean_28", "rolling_std_7",
    "rolling_std_28",
]
ZERO = Decimal("0")
QUANTITY_TOLERANCE = Decimal("0.000001")


def _date(value: object, field: str) -> date:
    try:
        parsed = date.fromisoformat(str(value))
        if parsed.isoformat() != str(value):
            raise ValueError()
        return parsed
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field} must be an ISO date YYYY-MM-DD") from exc


def validate_calculation_context(context: dict, branch_id: str, *,
                                 origin: str | None = None,
                                 target_date: str | None = None) -> None:
    """Validate the captured contract without a database or today's clock.

    Authorization and current source registration are checked by the worker.
    Unknown synthetic timezone is retained for migrated demo organizations.
    """
    try:
        if (not isinstance(context, dict) or context.get('version') not in {'execution-v1', 'execution-v2'}
                or not isinstance(context.get('organization_id'), str) or not context['organization_id']
                or context.get('branch_id') != branch_id or context.get('horizon_days') != 1
                or isinstance(context.get('horizon_days'), bool) or context.get('currency') != 'KZT'):
            raise ValueError()
        origin_day = _date(context['origin'], 'execution origin')
        target = _date(context['target_date'], 'execution target')
        if (target != origin_day + timedelta(days=1)
                or context.get('inventory_snapshot_date') != target.isoformat()
                or origin is not None and context['origin'] != origin
                or target_date is not None and context['target_date'] != target_date):
            raise ValueError()
        as_of = _date(context['as_of_date'], 'execution as_of')
        captured = datetime.fromisoformat(context['as_of_utc'].replace('Z', '+00:00'))
        zone = ZoneInfo(context['timezone']) if context.get('timezone') else timezone.utc
        if (captured.tzinfo is None or captured.utcoffset() != timedelta(0)
                or captured.astimezone(zone).date() != as_of):
            raise ValueError()
        source_origin = context.get('data_origin')
        if source_origin == 'SYNTHETIC':
            if (context.get('version') != 'execution-v1' or context.get('finalization') is not None
                    or context.get('data_policy') != 'synthetic_only'
                    or context.get('date_policy') != 'synthetic_fixed'
                    or context.get('usage_mode') != 'DEMO' or context.get('source') is not None
                    or context.get('historical') is not False
                    or context['origin'] != '2025-12-31' or context['target_date'] != '2026-01-01'):
                raise ValueError()
        elif source_origin == 'REAL':
            source = context.get('source')
            explicit = context.get('version') == 'execution-v2'
            if (context.get('data_policy') != 'real_only'
                    or context.get('date_policy') != ('explicit_service_day' if explicit else 'explicit_closed_day')
                    or context.get('usage_mode') not in {'PILOT', 'TEST'}
                    or not isinstance(source, dict) or source.get('branch_id') != branch_id
                    or not context.get('timezone') or (origin_day > as_of if explicit else origin_day >= as_of)
                    or context.get('historical') is not (target < as_of)):
                raise ValueError()
            if explicit:
                evidence = context.get('finalization')
                if (not isinstance(evidence, dict) or evidence.get('version') != 'service-day-v1'
                        or evidence.get('organization_id') != context['organization_id']
                        or evidence.get('branch_id') != branch_id or evidence.get('business_date') != context['origin']
                        or evidence.get('timezone') != context['timezone']
                        or not isinstance(evidence.get('id'), str) or not evidence['id']
                        or type(evidence.get('closure_version')) is not int or evidence['closure_version'] < 1
                        or evidence.get('mode') not in {'service_end_declared', 'calendar_elapsed'}):
                    raise ValueError()
                declared = datetime.fromisoformat(evidence['declared_at_utc'].replace('Z', '+00:00'))
                if (declared.tzinfo is None or declared.utcoffset() != timedelta(0) or declared > captured
                        or (origin_day == as_of and evidence['mode'] != 'service_end_declared')):
                    raise ValueError()
                for field in ('sales_sha256', 'closure_sha256'):
                    value = evidence.get(field)
                    if not isinstance(value, str) or len(value) != 64 or any(c not in '0123456789abcdef' for c in value):
                        raise ValueError()
                source_context = evidence.get('source_context')
                if not isinstance(source_context, dict) or any(source_context.get(key) != context.get(key)
                        for key in ('data_policy', 'data_origin', 'usage_mode', 'timezone', 'currency', 'source')):
                    raise ValueError()
            elif context.get('finalization') is not None:
                raise ValueError()
        else:
            raise ValueError()
    except (KeyError, TypeError, AttributeError, ValueError, OverflowError, ZoneInfoNotFoundError):
        raise ValueError('Invalid calculation execution context') from None


def _validate_context_rows(context: dict, rows: list, *, branch_id: str | None = None) -> None:
    if not isinstance(rows, list):
        raise ValueError('Calculation inputs must be row collections')
    for row in rows:
        if not isinstance(row, dict) or row.get('data_origin') != context['data_origin']:
            raise ValueError('Calculation input origin does not match execution context')
        if branch_id is not None and row.get('branch_id') != branch_id:
            raise ValueError('Calculation input branch does not match execution context')


def _context_result(context: dict | None) -> dict:
    return {'execution_context': deepcopy(context), 'data_origin': context['data_origin']} if context is not None else {}


def _decimal(value: object, field: str, *, positive: bool = False) -> Decimal:
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"{field} must be a finite decimal") from exc
    if not result.is_finite() or result < 0 or (positive and result == 0):
        raise ValueError(f"{field} must be finite and {'positive' if positive else 'nonnegative'}")
    return result


def _integer(value: object, field: str) -> int:
    parsed = _decimal(value, field)
    if parsed != parsed.to_integral_value():
        raise ValueError(f"{field} must be an integer")
    return int(parsed)


def _string(value: Decimal) -> str:
    rendered = format(value, "f")
    return rendered.rstrip("0").rstrip(".") if "." in rendered else rendered


def _hash(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


def _versions() -> dict:
    return {"python": platform.python_version(), **{
        name: importlib.metadata.version(name)
        for name in ("numpy", "scipy", "scikit-learn", "threadpoolctl")
    }}


def _normalize_sales(sales: list[dict], branch_id: str, origin: date) -> tuple:
    observed = {}
    for row in sales:
        if str(row["branch_id"]) != branch_id:
            continue
        day = _date(row["date"], "sales.date")
        if day > origin:
            continue  # A later import must never alter this historical run.
        meal = str(row["meal_id"])
        key = (meal, day.isoformat())
        if key in observed:
            raise ValueError(f"Duplicate sales key for branch {branch_id}, meal {meal}, {day}")
        amount = _decimal(row["units_sold"], "units_sold")
        if amount != amount.to_integral_value() or amount > 1_000_000_000:
            raise ValueError("units_sold must be an integer between 0 and 1000000000")
        observed[key] = float(amount)
    if not observed:
        raise ValueError("No observed sales for this branch on or before forecast origin")
    return tuple((meal, day, value) for (meal, day), value in sorted(observed.items()))


def select_forecast_sales(sales, branch_id, origin, mode=None, execution_context=None):
    """Select observed calendar suffixes only after validating the entire observed prefix."""
    history = _normalize_sales(sales, branch_id, origin)
    if mode is None:
        return sales, history, None
    if mode != 'continuous_tail' or not execution_context or execution_context.get('data_origin') != 'REAL':
        raise ValueError('Continuous history windows require REAL data')
    starts, details, selected = {}, [], []
    for meal, observations in groupby(history, key=lambda row:row[0]):
        rows = list(observations)
        count = 0
        for _, when, _ in reversed(rows):
            if (origin-date.fromisoformat(when)).days != count:
                break
            count += 1
        if count < MIN_HISTORY_DAYS:
            raise ValueError(f'Meal {meal} has {count} uninterrupted days through origin; at least {MIN_HISTORY_DAYS} are required')
        start = rows[-count][1]
        starts[meal] = start
        selected.extend(rows[-count:])
        details.append(dict(meal_id=meal,start=start,end=origin.isoformat(),used_days=count,omitted_observations=len(rows)-count))
    if len(details) > 255:
        raise ValueError('This model supports at most 255 meal categories per branch')
    end = origin.isoformat()
    used = [r for r in sales if str(r['branch_id'])==branch_id and str(r['meal_id']) in starts and
            starts[str(r['meal_id'])] <= _date(r['date'],'sales.date').isoformat() <= end]
    info = dict(mode=mode,origin=end,meal_count=len(details),used_observations=len(selected),
                omitted_observations=len(history)-len(selected),meals=details)
    return used, tuple(selected), info


def replay_forecast_sales(sales, branch_id, origin, payload, metadata, execution_context):
    """Bind a stored selection to its immutable queued request and complete saved sales."""
    mode = (payload or {}).get('history_window')
    if mode is not None:
        if payload.get('branch_id')!=branch_id or payload.get('origin')!=origin.isoformat():
            raise ValueError('Saved history scope mismatch')
        validate_calculation_context(execution_context,branch_id,origin=origin.isoformat())
        _validate_context_rows(execution_context,sales,branch_id=branch_id)
        if execution_context.get('version')=='execution-v2':
            from .day_finalization import validate_finalization_snapshot
            validate_finalization_snapshot(execution_context['finalization'],sales)
    used, history, info = select_forecast_sales(sales,branch_id,origin,mode,execution_context)
    if (info is None and 'history_window' in metadata) or (info is not None and
            _hash(info)!=_hash(metadata.get('history_window'))):
        raise ValueError('Saved history window mismatch')
    return used, history


def _series(history: tuple, origin: date) -> dict:
    grouped = defaultdict(dict)
    for meal, day, value in history:
        grouped[meal][_date(day, "date")] = value
    result = {}
    for meal, values in grouped.items():
        start = min(values)
        count = (origin - start).days + 1
        if count < MIN_HISTORY_DAYS:
            raise ValueError(f"Meal {meal} needs at least {MIN_HISTORY_DAYS} daily observations through origin")
        days = [start + timedelta(days=index) for index in range(count)]
        missing = next((day for day in days if day not in values), None)
        if missing:
            raise ValueError(f"Missing daily sales for meal {meal} on {missing}; missing is not zero")
        result[meal] = (days, np.asarray([values[day] for day in days], dtype=float))
    if len(result) > 255:
        raise ValueError("This model supports at most 255 meal categories per branch")
    return result


def history_coverage(sales: list[dict], branch_id: str, origin: str, *, required_days: int = MIN_HISTORY_DAYS,
                     history_window=None) -> dict:
    """Per-meal diagnostics for an origin. It explains a refusal; it never decides one.

    validate_forecast_history remains the only eligibility rule. Missing days stay
    missing (never zero); statuses name the first thing an operator has to fix.
    """
    origin_day = _date(origin, 'origin')
    days_by_meal = defaultdict(set)
    for row in sales:
        if str(row.get('branch_id')) != str(branch_id):
            continue
        try:
            day = _date(row['date'], 'sales.date')
        except (KeyError, ValueError):
            continue  # Invalid rows are refused by validation, not described here.
        if day <= origin_day:
            days_by_meal[str(row['meal_id'])].add(day)
    meals = []
    for meal, days in sorted(days_by_meal.items()):
        first, last = min(days), max(days)
        span = (origin_day - first).days + 1
        missing = span-len(days)
        first_missing = None
        if missing:
            dates = sorted(days)
            for left,right in zip(dates,dates[1:]):
                if (right-left).days>1:
                    first_missing=left+timedelta(days=1)
                    break
            if first_missing is None:
                first_missing=last+timedelta(days=1)
        continuous = 0
        while continuous<span and origin_day - timedelta(days=continuous) in days:
            continuous += 1
        status = ('ended' if last < origin_day else 'gap' if missing else
                  'too_short' if span < required_days else 'ready')
        if history_window=='continuous_tail' and continuous>=required_days:
            status='ready'
        meals.append({'meal_id': meal, 'status': status, 'first_date': first.isoformat(),
                      'last_date': last.isoformat(), 'observed_days': len(days), 'missing_days': missing,
                      'first_missing_date': first_missing.isoformat() if first_missing else None,
                      'continuous_days_through_origin': continuous})
        if history_window=='continuous_tail':
            meals[-1]['tail_start']=(origin_day-timedelta(days=continuous-1)).isoformat() if continuous else None
            meals[-1]['tail_break_date']=(origin_day-timedelta(days=continuous)).isoformat() if continuous<span else None
    return {**({'history_window':history_window} if history_window else {}),'origin': origin_day.isoformat(), 'required_days': required_days,
            'ready_meals': sum(item['status'] == 'ready' for item in meals), 'meals': meals}


def validate_forecast_history(sales: list[dict], branch_id: str, origin: str, *, history_window=None, execution_context=None) -> dict:
    """Check completeness without fitting any model or starting a worker job."""
    origin_day = _date(origin, 'origin')
    _,history,_ = select_forecast_sales(sales,str(branch_id),origin_day,history_window,execution_context)
    series = _series(history, origin_day)
    return {'history_start': min(day for _, day, _ in history), 'history_end': origin,
            'meal_count': len(series), 'observations': len(history)}


def _features(past: np.ndarray, target: date, category: int) -> list[float]:
    """The caller passes a strict prefix ending on target minus one day."""
    if len(past) < 28:
        raise ValueError("At least 28 past observations are needed for features")
    return [category, target.weekday(), target.month, past[-1], past[-7], past[-14],
            past[-28], float(np.mean(past[-7:])), float(np.mean(past[-28:])),
            float(np.std(past[-7:])), float(np.std(past[-28:]))]


def _fit_hgb(x: np.ndarray, y: np.ndarray, quantile: float | None):
    # Validation and queue supervision also import this module. Load the model
    # only in a process that actually fits it, not every API/worker process.
    from sklearn.ensemble import HistGradientBoostingRegressor

    # Enter after importing sklearn so newly loaded OpenMP/BLAS libraries are
    # included even on the first fit in a fresh interpreter.
    with threadpool_limits(limits=1):
        return HistGradientBoostingRegressor(
            loss="squared_error" if quantile is None else "quantile",
            quantile=quantile, learning_rate=0.08, max_iter=70,
            max_leaf_nodes=15, min_samples_leaf=15,
            categorical_features=[0, 1, 2], early_stopping=False, random_state=SEED,
        ).fit(x, y)


def _fit_boosting(x: np.ndarray, y: np.ndarray, *, point_only: bool = False) -> list:
    return [_fit_hgb(x, y, quantile) for quantile in ((None,) if point_only else (None, 0.1, 0.5, 0.9))]


def _boost_predictions(models: list, x: np.ndarray) -> tuple:
    with threadpool_limits(limits=1):
        point = np.maximum(models[0].predict(x), 0)
        raw = np.column_stack([model.predict(x) for model in models[1:]])
    crossing = np.any(np.diff(raw, axis=1) < 0, axis=1)
    corrected = np.sort(np.maximum(raw, 0), axis=1)
    return point, corrected, crossing


def _metrics(model: str, actual: np.ndarray, point: np.ndarray,
             quantiles: np.ndarray | None, crossing: np.ndarray | None,
             test_start: str, test_end: str) -> dict:
    error = point - actual
    total_actual = float(np.sum(np.abs(actual)))
    return {
        "model": model, "mae": float(np.mean(np.abs(error))),
        "rmse": float(np.sqrt(np.mean(error ** 2))),
        "wape": float(np.sum(np.abs(error)) / total_actual) if total_actual else None,
        "wape_notice": None if total_actual else "WAPE is undefined: total observed test sales is zero.",
        "bias": float(np.mean(error)),
        "bias_definition": "mean(predicted - observed), portions",
        "coverage": float(np.mean((actual >= quantiles[:, 0]) & (actual <= quantiles[:, 2])))
        if quantiles is not None else None,
        "nominal_coverage": 0.8 if quantiles is not None else None,
        "crossing_rate": float(np.mean(crossing)) if crossing is not None else None,
        "crossing_definition": "fraction of raw quantile triplets crossing before sorting",
        "n_observations": len(actual), "test_start": test_start, "test_end": test_end,
    }


@dataclass
class _HistoryWindow:
    x_train: np.ndarray
    y_train: np.ndarray
    x_test: np.ndarray
    actual: np.ndarray
    seasonal: np.ndarray
    rolling: np.ndarray
    train_start: str
    train_end: str
    test_dates: tuple[str, ...]


def _history_window(series: dict, test_start: date) -> _HistoryWindow:
    """A single frozen fit with strictly past lags at each daily test origin."""
    x_train, y_train, x_test, y_test = [], [], [], []
    seasonal, rolling = [], []
    train_dates, test_dates = [], []
    for category, (_, (days, values)) in enumerate(sorted(series.items())):
        for index in range(28, len(values)):
            target = days[index]
            features = _features(values[:index], target, category)
            if target < test_start:
                x_train.append(features)
                y_train.append(values[index])
                train_dates.append(target)
            else:
                x_test.append(features)
                y_test.append(values[index])
                test_dates.append(target.isoformat())
                seasonal.append(values[index - 7])
                rolling.append(np.mean(values[index - 28:index]))
    if not y_train or len(y_test) != TEST_DAYS * len(series):
        raise ValueError("Insufficient daily data for a common 28-day temporal test")
    return _HistoryWindow(np.asarray(x_train), np.asarray(y_train), np.asarray(x_test), np.asarray(y_test),
                          np.asarray(seasonal), np.asarray(rolling), min(train_dates).isoformat(),
                          max(train_dates).isoformat(), tuple(test_dates))


@lru_cache(maxsize=8)
def _evaluate(history: tuple, origin_text: str) -> tuple:
    start_timer = time.perf_counter()
    origin = _date(origin_text, "origin")
    test_start = origin - timedelta(days=TEST_DAYS - 1)
    series = _series(history, origin)
    window = _history_window(series, test_start)
    with threadpool_limits(limits=1):
        boosted = _fit_boosting(window.x_train, window.y_train)
        point, quantiles, crossing = _boost_predictions(boosted, window.x_test)
    bounds = (test_start.isoformat(), origin.isoformat())
    metrics = [
        _metrics(MODELS[0], window.actual, window.seasonal, None, None, *bounds),
        _metrics(MODELS[1], window.actual, window.rolling, None, None, *bounds),
        _metrics(MODELS[2], window.actual, point, quantiles, crossing, *bounds),
    ]
    metadata = {
        "seed": SEED, "features": FEATURES[:], "target": "observed units_sold",
        "data_hash": _hash(history), "runtime_versions": _versions(),
        "history_start": min(day for _, day, _ in history), "history_end": origin_text,
        "train_start": window.train_start, "train_end": window.train_end,
        "test_start": bounds[0], "test_end": bounds[1], "test_days": TEST_DAYS,
        "training_observations": len(window.y_train), "test_observations": len(window.actual),
        "evaluation": "One-step rolling origins; fit frozen before test, earlier test observations become past lags.",
        "target_notice": "Observed sales can be censored by stockouts; this is not unconstrained demand.",
        "quantile_correction": "Clamp at zero, then sort p10/p50/p90; raw crossing rate retained.",
        "evaluation_seconds": round(time.perf_counter() - start_timer, 6),
        "model_parameters": {"max_iter": 70, "max_leaf_nodes": 15, "learning_rate": 0.08,
                             "min_samples_leaf": 15, "early_stopping": False},
    }
    held_out = HoldoutPredictions(tuple(sorted(series)), window.x_test[:, 0].copy(), window.actual, {
        MODELS[0]: (window.seasonal, None), MODELS[1]: (window.rolling, None),
        MODELS[2]: (point, quantiles)}, window.test_dates)
    return metrics, metadata, held_out


@lru_cache(maxsize=8)
def _validation_scores(prefix: tuple, validation_end: date) -> dict:
    """Only this pre-test prefix is accessible while fitting and scoring candidates."""
    validation_start = validation_end - timedelta(days=TEST_DAYS - 1)
    window = _history_window(_series(prefix, validation_end), validation_start)
    if all(value == 0 for _, _, value in prefix):
        # All three point predictors are identically zero on an all-zero prefix.
        scores = [0.0] * len(HISTORY_MODELS)
        reason = "all_zero_validation_history"
    else:
        point_model, = _fit_boosting(window.x_train, window.y_train, point_only=True)
        with threadpool_limits(limits=1):
            boosted = np.maximum(point_model.predict(window.x_test), 0)
        candidates = (window.seasonal, window.rolling, boosted)
        scores = [float(np.mean(np.abs(predicted - window.actual))) for predicted in candidates]
        reason = "tie_simpler_model" if scores.count(min(scores)) > 1 else "lowest_validation_mae"
    best = scores.index(min(scores))  # HISTORY_MODELS is the published simplicity priority.
    return dict(status="selected", reason=reason, selected_model=HISTORY_MODELS[best],
                selection_train_start=window.train_start, selection_train_end=window.train_end,
                validation_start=validation_start.isoformat(), validation_end=validation_end.isoformat(),
                validation_observations=len(window.actual), selection_data_hash=_hash(prefix),
                scores=[dict(model=model, mae=score, n_observations=len(window.actual))
                        for model, score in zip(HISTORY_MODELS, scores)])


def _select_history_model(history: tuple, series: dict, origin: date) -> dict:
    evaluation_start = origin - timedelta(days=TEST_DAYS - 1)
    required = MIN_HISTORY_DAYS + TEST_DAYS
    shortest = min(len(values) for _, values in series.values())
    selection = dict(requested_model=AUTO_HISTORY, criterion="mae", tie_priority=list(HISTORY_MODELS),
                     required_days_per_meal=required, shortest_history_days=shortest, meal_count=len(series),
                     evaluation_start=evaluation_start.isoformat(), evaluation_end=origin.isoformat())
    if shortest < required:
        return dict(**selection, status="fallback", reason="insufficient_common_history", selected_model=HISTORY_MODELS[2],
                    selection_train_start=None, selection_train_end=None, validation_start=None, validation_end=None,
                    validation_observations=0, scores=[], selection_data_hash=None)
    cutoff = evaluation_start.isoformat()
    prefix = tuple(record for record in history if record[1] < cutoff)
    return selection | deepcopy(_validation_scores(prefix, evaluation_start - timedelta(days=1)))


def _factor_rows(rows: list | None, branch_id: str, target: date) -> tuple:
    """Hashable (date, code, value) of one branch up to the target day, checked like sales."""
    result, seen = [], set()
    for row in rows or ():
        if str(row["branch_id"]) != branch_id:
            continue
        day = _date(row["date"], "day_factors.date")
        if day > target:
            continue  # A later import must never alter this run.
        code = str(row["factor"])
        try:
            number = Decimal(str(row["value"]))
        except (InvalidOperation, ValueError) as exc:
            raise ValueError("day_factors.value must be a finite decimal") from exc
        if not number.is_finite() or check_value(code, number):
            raise ValueError(f"Invalid day factor {code} on {day}")
        if (day, code) in seen:
            raise ValueError(f"Duplicate day factor {code} on {day}")
        seen.add((day, code))
        result.append((day.isoformat(), code, float(number)))
    return tuple(sorted(result))


def _sales_extras(sales: list[dict], branch_id: str, origin: date) -> tuple:
    """Menu price, planned promotion and stockout flag per meal and past day."""
    result = []
    for row in sales:
        if str(row["branch_id"]) != branch_id:
            continue
        day = _date(row["date"], "sales.date")
        if day > origin:
            continue
        if any(row.get(field) is None for field in ("price_kzt", "promo", "stockout_flag")):
            raise ValueError("The factor model needs price_kzt, promo and stockout_flag in every sales row")
        result.append((str(row["meal_id"]), day.isoformat(), float(_decimal(row["price_kzt"], "price_kzt")),
                       _integer(row["promo"], "promo"), _integer(row["stockout_flag"], "stockout_flag")))
    return tuple(sorted(result))


def forecast_factor_inputs(sales, branch_id, origin, target, factors, history_window, *, require_sales_extras=False):
    """Select exactly the external and till inputs for evaluation or replay of a saved factor run."""
    factor_rows = _factor_rows(factors, branch_id, target)
    extras = _sales_extras(sales,branch_id,origin) if factor_rows or require_sales_extras else ()
    if history_window is not None:
        starts = {row['meal_id']:row['start'] for row in history_window['meals']}
        first = min(starts.values())
        factor_rows = tuple(row for row in factor_rows if row[0]>=first)
        extras = tuple(row for row in extras if row[1]>=starts[row[0]])
    return factor_rows,extras


def _factor_plan(table: dict, dates: list, target: date | None) -> tuple:
    """Which imported factors enter the model, and why the others do not."""
    used, skipped = [], []
    for code in FACTOR_ORDER:
        if code not in IMPORTED:
            continue
        present = sum(1 for day in dates if code in table.get(day, {}))
        coverage = round(present / len(dates), 4) if dates else 0.0
        value = table.get(target, {}).get(code) if target is not None else None
        if not present and value is None:
            skipped.append({"code": code, "reason": "no_data", "coverage": 0.0})
        elif IMPORTED[code]["sparse"]:
            # Absent days mean "not applicable" (iftar outside Ramadan), not missing data.
            if present:
                used.append({"code": code, "coverage": coverage, "target_value": value})
            else:
                skipped.append({"code": code, "reason": "no_training_values", "coverage": 0.0})
        elif target is not None and value is None:
            skipped.append({"code": code, "reason": "no_target_value", "coverage": coverage})
        elif coverage < MIN_COVERAGE:
            skipped.append({"code": code, "reason": "low_coverage", "coverage": coverage})
        else:
            used.append({"code": code, "coverage": coverage, "target_value": value})
    return used, skipped


def _factor_table(factor_rows: tuple) -> dict:
    table = defaultdict(dict)
    for day, code, value in factor_rows:
        table[_date(day, "day_factors.date")][code] = value
    return table


# Days a factor choice may look at. "evaluation" sees the training part of the common
# temporal test only, so the metrics row never selects on its own test days; "final"
# sees every day through the origin, the data the refit that predicts the target day uses.
SELECTION_DAYS = {"evaluation": "training", "final": "all_history_through_origin"}


@lru_cache(maxsize=8)
def _factor_selection(history: tuple, origin_text: str, factor_rows: tuple, selection: str) -> dict:
    """Which factors enter the model in one selection mode; decided without any fitting."""
    if selection not in SELECTION_DAYS:
        raise ValueError(f"Unknown factor selection; choose one of {', '.join(SELECTION_DAYS)}")
    origin = _date(origin_text, "origin")
    target, test_start = origin + timedelta(days=1), origin - timedelta(days=TEST_DAYS - 1)
    dates = sorted({days[index] for days, values in _series(history, origin).values()
                    for index in range(28, len(values)) if selection == "final" or days[index] < test_start})
    used, skipped = _factor_plan(_factor_table(factor_rows), dates, target if selection == "final" else None)
    return {"used": used, "skipped": skipped, "codes": [item["code"] for item in used],
            "selection_days": SELECTION_DAYS[selection], "days": len(dates)}


def sale_factor_history(extras):
    by_meal = defaultdict(dict)
    for meal, day, price, promo, stockout in extras:
        by_meal[meal][_date(day, "sales.date")] = (price, promo, stockout)
    return by_meal


def prior_sale_factors(day, observed):
    """The same information is available at training, evaluation and service time."""
    preceding = [observed.get(day - timedelta(days=lag)) for lag in range(1, 29)]
    previous = preceding[0]
    prices = [row[0] for row in preceding if row is not None]
    average = float(np.mean(prices)) if prices else 0.0
    scaled_price = previous[0] / average if previous is not None and average > 0 else math.nan
    promo = float(previous[1]) if previous is not None else math.nan
    stockouts = [row[2] for row in preceding[:7] if row is not None]
    return [scaled_price, promo, float(np.mean(stockouts)) if stockouts else math.nan]


@lru_cache(maxsize=8)
def _factor_matrices(history: tuple, origin_text: str, factor_rows: tuple, extras: tuple,
                     selection: str) -> dict | None:
    """Feature rows of the factor model on exactly the split used by _evaluate.

    The factor columns are the codes of one selection mode. A day without a value
    stays NaN (HistGradientBoosting routes it); it is never filled with an invented one.
    """
    plan = _factor_selection(history, origin_text, factor_rows, selection)
    if not plan["codes"]:
        return None
    origin = _date(origin_text, "origin")
    target, test_start = origin + timedelta(days=1), origin - timedelta(days=TEST_DAYS - 1)
    series = _series(history, origin)
    table = _factor_table(factor_rows)
    observed = sale_factor_history(extras)
    codes = plan["codes"]

    def row(category: int, meal: str, past: np.ndarray, day: date) -> list:
        return (_features(past, day, category) + [table.get(day, {}).get(code, math.nan) for code in codes]
                + prior_sale_factors(day, observed[meal]))

    x_train, y_train, x_test, y_test, x_future, meals, test_dates = [], [], [], [], [], [], []
    for category, (meal, (days, values)) in enumerate(sorted(series.items())):
        meals.append(meal)
        for index in range(28, len(values)):
            features = row(category, meal, values[:index], days[index])
            if days[index] < test_start:
                x_train.append(features)
                y_train.append(values[index])
            else:
                x_test.append(features)
                y_test.append(values[index])
                test_dates.append(days[index].isoformat())
        x_future.append(row(category, meal, values, target))
    return {"x_train": np.asarray(x_train), "y_train": np.asarray(y_train), "x_test": np.asarray(x_test),
            "y_test": np.asarray(y_test), "x_future": np.asarray(x_future), "meals": meals, **plan,
            "bounds": (test_start.isoformat(), origin.isoformat()), "test_dates": tuple(test_dates)}


@lru_cache(maxsize=8)
def _evaluate_factors(history: tuple, origin_text: str, factor_rows: tuple, extras: tuple) -> tuple | None:
    """Fourth metrics row; its factors are chosen on the training days, never on the test days."""
    data = _factor_matrices(history, origin_text, factor_rows, extras, "evaluation")
    if data is None:
        return None
    with threadpool_limits(limits=1):
        boosted = _fit_boosting(data["x_train"], data["y_train"])
        point, quantiles, crossing = _boost_predictions(boosted, data["x_test"])
    metrics = _metrics(FACTOR_MODEL, data["y_test"], point, quantiles, crossing, *data["bounds"])
    evaluation = {**{key: data[key] for key in ("used", "skipped", "selection_days", "days")},
                  "features": FEATURES + data["codes"] + list(SALES_FACTOR_FEATURES)}
    held_out = HoldoutPredictions(tuple(data['meals']), data['x_test'][:, 0].copy(), data['y_test'],
                                  {FACTOR_MODEL: (point, quantiles)}, data['test_dates'])
    return metrics, evaluation, held_out


def _factor_metadata(final: dict, evaluation: dict, factor_rows: tuple, extras: tuple) -> dict:
    """What the refit through the origin uses; the metrics row's own choice sits under "evaluation"."""
    return {
        "features": FEATURES + final["codes"] + list(SALES_FACTOR_FEATURES), "used": final["used"], "skipped": final["skipped"],
        "selection_days": final["selection_days"], "days": final["days"], "evaluation": evaluation,
        "feature_version": "past_sales_v2", "derived": list(SALES_FACTOR_FEATURES), "min_coverage": MIN_COVERAGE,
        "assumptions": ["PRICE_AND_PROMO_PREVIOUS_DAY", "ARCHIVED_FACTOR_PUBLICATION_UNVERIFIED"],
        "known_in_advance": "Sales-derived features use only earlier dates. Imported day factors describe the target date; historical publication times are not recorded.",
        "factors_hash": _hash(factor_rows), "sales_extras_hash": _hash(extras),
    }


@lru_cache(maxsize=4)
def _factor_forecast(history: tuple, origin_text: str, factor_rows: tuple, extras: tuple) -> tuple:
    """Refit through the origin, as the history-only HGB does, and predict the target day."""
    data = _factor_matrices(history, origin_text, factor_rows, extras, "final")
    if data is None:
        raise ValueError("No day factor keeps enough coverage through the origin for the final factor model fit")
    with threadpool_limits(limits=1):
        estimators = _fit_boosting(np.vstack([data["x_train"], data["x_test"]]),
                                   np.concatenate([data["y_train"], data["y_test"]]))
        points, intervals, crossing = _boost_predictions(estimators, data["x_future"])
    return data["meals"], points, intervals, float(np.mean(crossing))


def forecast(sales: list[dict], branch_id: str, origin: str = "2025-12-31",
             model: str = "seasonal_naive_7", *, execution_context: dict | None = None,
             factors: list[dict] | None = None, history_window=None, include_portion_evidence=False) -> dict:
    """Forecast origin+1; all three models share the same real temporal test.

    History models read only date, branch_id, meal_id and units_sold. Baselines deliberately
    have null quantiles. HGB is refitted through origin for its final prediction. When day
    factors are supplied the factor model is evaluated on the same test as a fourth row; that
    row chooses its factors on training days only, the refit through origin on every day.
    Auto mode chooses a history-only point model on a separate preceding window.
    """
    started = time.perf_counter()
    if model not in (*MODELS, AUTO_HISTORY):
        raise ValueError(f"Unknown model; choose one of {', '.join((*MODELS, AUTO_HISTORY))}")
    if model == AUTO_HISTORY:
        factors = None
    branch_id = str(branch_id)
    if execution_context is not None:
        validate_calculation_context(execution_context, branch_id, origin=origin)
        _validate_context_rows(execution_context, sales, branch_id=branch_id)
        if execution_context.get('version') == 'execution-v2':
            from .day_finalization import validate_finalization_snapshot
            validate_finalization_snapshot(execution_context['finalization'], sales)
        if factors is not None:
            _validate_context_rows(execution_context, factors, branch_id=branch_id)
    origin_day = _date(origin, "origin")
    _,history,window = select_forecast_sales(sales,branch_id,origin_day,history_window,execution_context)
    series = _series(history, origin_day)
    selection = None
    if model == AUTO_HISTORY:
        selection = _select_history_model(history, series, origin_day)
        model = selection["selected_model"]
    metrics, metadata, held_out = _evaluate(history, origin)
    metrics, metadata = deepcopy(metrics), deepcopy(metadata)
    if window is not None:
        metadata['history_window'] = window
    if selection is not None:
        metadata["auto_selection"] = selection
    target = origin_day + timedelta(days=1)
    meals = sorted(series)
    intervals = None
    factor_rows, extras = forecast_factor_inputs(sales,branch_id,origin_day,target,factors,window)
    evaluated = _evaluate_factors(history, origin, factor_rows, extras) if factor_rows else None
    if evaluated is not None:
        metrics.append(deepcopy(evaluated[0]))
        final = deepcopy(_factor_selection(history, origin, factor_rows, "final"))
        metadata["factor_model"] = _factor_metadata(final, deepcopy(evaluated[1]), factor_rows, extras)
    if model == FACTOR_MODEL and evaluated is None:
        raise ValueError("The factor model needs at least one usable day factor for this branch")
    if model == FACTOR_MODEL:
        held_out = evaluated[2]
        factor_meals, points, intervals, raw_crossing = _factor_forecast(history, origin, factor_rows, extras)
        if factor_meals != meals:
            raise ValueError("Factor model meals do not match the sales history")
        intervals = np.asarray(intervals)
        metadata["final_fit_start"] = metadata["train_start"]
        metadata["final_fit_end"] = origin
        metadata["prediction_raw_crossing_rate"] = raw_crossing
    elif model == MODELS[2]:
        x_train, y_train, x_future, fit_dates = [], [], [], []
        for category, meal in enumerate(meals):
            days, values = series[meal]
            for index in range(28, len(values)):
                x_train.append(_features(values[:index], days[index], category))
                y_train.append(values[index])
                fit_dates.append(days[index])
            x_future.append(_features(values, target, category))
        with threadpool_limits(limits=1):
            estimators = _fit_boosting(np.asarray(x_train), np.asarray(y_train))
            points, intervals, raw_crossing = _boost_predictions(estimators, np.asarray(x_future))
        metadata["final_fit_start"] = min(fit_dates).isoformat()
        metadata["final_fit_end"] = origin
        metadata["prediction_raw_crossing_rate"] = float(np.mean(raw_crossing))
    else:
        points = np.asarray([series[meal][1][-7] if model == MODELS[0]
                             else np.mean(series[meal][1][-28:]) for meal in meals])
        metadata["final_fit_start"] = None
        metadata["final_fit_end"] = None
        metadata["prediction_raw_crossing_rate"] = None
    predictions = [{
        "meal_id": meal, "point_forecast": float(points[index]),
        **{name: float(intervals[index, column]) if intervals is not None else None
           for column, name in enumerate(("p10", "p50", "p90"))},
    } for index, meal in enumerate(meals)]
    metadata["meal_backtest"] = held_out.summarize(model, metadata)
    metadata["elapsed_seconds"] = round(time.perf_counter() - started, 6)
    metadata["mode"] = "LIVE_COMPUTE"
    metadata["hash_fields"] = ["meal_id", "date", "units_sold"]
    if model == FACTOR_MODEL:
        metadata["features"] = metadata["factor_model"]["features"]
    metadata["branch_id"] = branch_id
    result = {
        **_context_result(execution_context),
        "branch_id": branch_id, "origin": origin, "target_date": target.isoformat(),
        "model": model, "predictions": predictions, "metrics": metrics,
        "selected_model_metrics": next(item for item in metrics if item["model"] == model),
        "metadata": metadata,
    }
    if include_portion_evidence:
        from .portion_replay import capture_evidence
        result["_portion_evidence"], metadata["portion_adjustment"] = capture_evidence(held_out, sales, result)
    return result


def forecast_for_job(*args, **kwargs):
    return forecast(*args, **kwargs, include_portion_evidence=True)


def _validate_solution(packs: list[int], offers: list[dict], requirements: list[dict],
                       budget: Decimal) -> tuple[bool, list[str]]:
    """Recompute feasibility using Decimal, independently of the solver matrix."""
    errors, purchases = [], defaultdict(lambda: ZERO)
    cost = ZERO
    if len(packs) != len(offers):
        return False, ["Wrong number of offer decisions"]
    for count, offer in zip(packs, offers):
        if not isinstance(count, int) or count < 0 or count > offer["max_packs"]:
            errors.append("Package count is not an integer within offer limits")
        if count and count < offer["min_packs"]:
            errors.append("An active offer violates MOQ")
        if count and offer["lead_time_days"] != 0:
            errors.append("An order cannot arrive on the target day")
        purchases[offer["ingredient_id"]] += count * offer["pack_qty"]
        cost += count * offer["pack_qty"] * offer["unit_cost_kzt"]
    if cost > budget:
        errors.append("Exact decimal total exceeds the budget")
    for row in requirements:
        if row["usable_stock"] + purchases[row["ingredient_id"]] > row["storage_capacity"] + QUANTITY_TOLERANCE:
            errors.append(f"Storage capacity exceeded for ingredient {row['ingredient_id']}")
    return not errors, errors


def milp(*args, **kwargs):
    """Load the optimizer only for a calculation, retaining the solver test seam."""
    from scipy.optimize import milp as solve_milp
    return solve_milp(*args, **kwargs)


def _solve(offers: list[dict], requirements: list[dict], budget: Decimal) -> tuple:
    """Lexicographic MILP: relative shortages first, purchase cost second."""
    n, m = len(offers), len(requirements)
    zero_packs = [0] * n
    if not any(row["required_purchase"] > 0 for row in requirements):
        return zero_packs, "no_purchase_required", {"message": "Usable inventory covers the selected forecast."}
    if not offers:
        return [], "no_eligible_offers", {"message": "No offer can arrive on the target date."}
    from scipy.optimize import Bounds, LinearConstraint

    size = 2 * n + m  # integer packs, binary offer activation, continuous shortage
    lower, upper = np.zeros(size), np.full(size, np.inf)
    integrality = np.zeros(size)
    upper[:n] = [offer["max_packs"] for offer in offers]
    upper[n:2*n] = 1
    integrality[:2*n] = 1
    objective = np.zeros(size)
    cost_objective = np.zeros(size)
    for index, offer in enumerate(offers):
        cost_objective[index] = float(offer["pack_qty"] * offer["unit_cost_kzt"])
    rows, lb, ub = [], [], []

    def constraint(coefficients: np.ndarray, low: float, high: float) -> None:
        rows.append(coefficients)
        lb.append(low)
        ub.append(high)

    for index, offer in enumerate(offers):
        maximum = np.zeros(size)
        maximum[index], maximum[n + index] = 1, -offer["max_packs"]
        constraint(maximum, -np.inf, 0)
        minimum = np.zeros(size)
        minimum[index], minimum[n + index] = -1, offer["min_packs"]
        constraint(minimum, -np.inf, 0)
    for index, requirement in enumerate(requirements):
        incoming = np.zeros(size)
        for j, offer in enumerate(offers):
            if offer["ingredient_id"] == requirement["ingredient_id"]:
                incoming[j] = float(offer["pack_qty"])
        constraint(incoming.copy(), -np.inf,
                   float(requirement["storage_capacity"] - requirement["usable_stock"]))
        incoming[2*n + index] = 1
        needed = float(requirement["required_purchase"])
        upper[2*n + index] = needed
        if needed > 0:
            objective[2*n + index] = 1 / needed
        constraint(incoming, needed, np.inf)
    constraint(cost_objective.copy(), -np.inf, float(budget))
    constraints = LinearConstraint(np.asarray(rows), np.asarray(lb), np.asarray(ub))
    options = {"time_limit": 8.0, "mip_rel_gap": 1e-8, "presolve": True}
    metadata = {"objective": "Minimize sum of ingredient shortage/required_purchase; then minimize exact pack cost.",
                "time_limit_seconds_per_phase": 8, "phases": []}

    def candidate(result: object) -> tuple[list[int] | None, list[str]]:
        vector = getattr(result, "x", None)
        if vector is None or len(vector) < n or not np.all(np.isfinite(vector[:n])):
            return None, ["Solver returned no finite incumbent"]
        rounded = np.rint(vector[:n])
        if np.any(np.abs(vector[:n] - rounded) > 0.00001):
            return None, ["Solver incumbent has fractional package counts"]
        proposed = [int(number) for number in rounded]
        valid, errors = _validate_solution(proposed, offers, requirements, budget)
        return (proposed if valid else None), errors

    try:
        first = milp(objective, integrality=integrality, bounds=Bounds(lower, upper),
                     constraints=constraints, options=options)
        chosen, errors = candidate(first)
        metadata["phases"].append({"phase": "shortage", "status": int(first.status),
                                   "message": str(first.message), "incumbent_valid": chosen is not None})
        metadata["incumbent_errors"] = errors
        if chosen is None:
            metadata["message"] = "No validated incumbent; a zero-purchase plan explicitly retains shortages."
            return zero_packs, "fallback_no_valid_incumbent", metadata
        if first.status != 0:
            return chosen, "feasible_time_limit" if first.status == 1 else "feasible_solver_stopped", metadata
        # Lock the best normalized shortage, then avoid unnecessary purchases.
        best_shortage = float(np.dot(objective, first.x))
        cost_constraints = LinearConstraint(np.vstack([rows, objective]),
                                           np.append(lb, -np.inf), np.append(ub, best_shortage + 1e-9))
        second = milp(cost_objective, integrality=integrality, bounds=Bounds(lower, upper),
                      constraints=cost_constraints, options=options)
        cheaper, errors = candidate(second)
        metadata["phases"].append({"phase": "cost", "status": int(second.status),
                                   "message": str(second.message), "incumbent_valid": cheaper is not None})
        if cheaper is not None:
            # Independently verify phase two did not sacrifice service to save cost.
            def shortage_score(counts: list[int]) -> float:
                purchases = defaultdict(lambda: ZERO)
                for count, offer in zip(counts, offers):
                    purchases[offer["ingredient_id"]] += count * offer["pack_qty"]
                return sum(float(max(ZERO, row["required_purchase"] - purchases[row["ingredient_id"]]) /
                                 row["required_purchase"])
                           for row in requirements if row["required_purchase"] > 0)
            if shortage_score(cheaper) <= shortage_score(chosen) + 1e-7:
                chosen = cheaper
            else:
                cheaper = None
                errors.append("Cost phase worsened independently recomputed shortages")
        metadata["incumbent_errors"] = errors
        status = "optimal" if second.status == 0 and cheaper is not None else "feasible_cost_phase_incomplete"
        if second.status == 1:
            status = "feasible_time_limit"
        return chosen, status, metadata
    except Exception as exc:
        metadata["message"] = f"MILP failed ({type(exc).__name__}); zero purchases retain explicit shortages."
        return zero_packs, "fallback_solver_error", metadata


def procurement(forecast_result: dict, ingredients: list, recipes: list,
                inventory: list, offers: list, suppliers: list, branch_id: str,
                target_date: str, budget: str, strategy: str = "point", *,
                execution_context: dict | None = None) -> dict:
    """Produce a validated same-day integer-package purchasing proposal.

    Snapshot date must equal target date. Expiry on target date is usable under
    this demo convention. Capacity applies before cooking: usable stock+delivery.
    Offer lead time is authoritative, regardless of supplier default lead time.
    """
    branch_id = str(branch_id)
    if execution_context is not None:
        validate_calculation_context(execution_context, branch_id, target_date=target_date)
        if (forecast_result.get('data_origin') != execution_context['data_origin']
                or (forecast_result.get('execution_context') != execution_context
                    and not (execution_context['data_origin'] == 'SYNTHETIC'
                             and forecast_result.get('execution_context') is None))):
            raise ValueError('Forecast execution context does not match procurement')
    if str(forecast_result.get("branch_id")) != branch_id or forecast_result.get("target_date") != target_date:
        raise ValueError("Forecast branch and target date must match procurement")
    fields = {"point": "point_forecast", "p50": "p50", "p90_stress": "p90"}
    if strategy not in fields:
        raise ValueError("strategy must be point, p50, or p90_stress")
    selected = {}
    for row in forecast_result["predictions"]:
        meal = str(row["meal_id"])
        if meal in selected:
            raise ValueError(f"Duplicate meal prediction {meal}")
        value = row.get(fields[strategy])
        if value is None:
            raise ValueError(f"{strategy} requires available model quantiles; use point for baselines")
        selected[meal] = _decimal(value, fields[strategy])
    if not selected:
        raise ValueError("Forecast has no meal predictions")
    return _procurement_for_portions(selected, {"forecast": forecast_result["predictions"]},
        ingredients, recipes, inventory, offers, suppliers, branch_id, target_date, budget,
        strategy, execution_context=execution_context)


def manual_procurement(basis_id: str, document: dict, ingredients: list, recipes: list,
                       inventory: list, offers: list, suppliers: list, branch_id: str,
                       target_date: str, budget: str, *, execution_context: dict) -> dict:
    """Calculate from positive saved portions on their own dated basis."""
    from .manual_procurement import validate_manual_context, validate_manual_evidence
    validate_manual_context(execution_context, branch_id, target_date=target_date)
    portions = validate_manual_evidence(document, basis_id, branch_id, context=execution_context)
    gross = manual_gross_requirements(document, portions, recipes, ingredients)
    result = _procurement_for_portions(
        {meal: Decimal(amount) for meal, amount in portions.items()},
        {"manual_basis": document}, ingredients, recipes, inventory, offers, suppliers,
        branch_id, target_date, budget, "point", execution_context=execution_context,
        manual_gross=gross)
    return {**result, "demand_basis": "manual_portions", "manual_basis_id": basis_id,
            "manual_basis_evidence": deepcopy(document)}


def manual_gross_requirements(document, portions, recipes, ingredients):
    """Reproduce the sealed preview's one upward rounding per ingredient at kg/L precision."""
    from .stock import recipe_requirements
    catalog = {row['ingredient_id']: row for row in ingredients}
    try:
        saved = document['recipe_evidence']
        versions = {meal: saved['versions'][meal] for meal in portions}
        if any(row['recipe_version'] != versions[row['meal_id']] or not row['activation_id']
               or not row['captured_yield_factor'] for row in recipes):
            raise ValueError()
        rows, arithmetic = recipe_requirements(recipes, catalog, portions, versions)
        named = [dict(row, ingredient_name=catalog[row['ingredient_id']]['ingredient_name']) for row in rows]
        if named != document['requirements'] or any(value != saved.get(key) for key, value in arithmetic.items()):
            raise ValueError()
        return {row['ingredient_id']: Decimal(row['gross_required']) for row in rows}
    except (KeyError, TypeError, ValueError):
        raise ValueError('Manual portions and recipe quantities must match the saved review') from None


def procurement_input_hash(demand_input, ingredients, recipes, inventory, offers, suppliers,
                           branch_id, target_date, budget, strategy):
    return _hash({**demand_input, "ingredients": ingredients, "recipes": recipes,
                  "inventory": inventory, "offers": offers, "suppliers": suppliers,
                  "budget": budget, "strategy": strategy, "branch_id": branch_id,
                  "target_date": target_date})


def _procurement_for_portions(selected, demand_input, ingredients, recipes, inventory,
                              offers, suppliers, branch_id, target_date, budget, strategy,
                              *, execution_context, manual_gross=None):
    started = time.perf_counter()
    if execution_context is not None:
        for rows in (ingredients, recipes, offers, suppliers):
            _validate_context_rows(execution_context, rows)
        _validate_context_rows(execution_context, inventory, branch_id=branch_id)
    target = _date(target_date, "target_date")
    budget_amount = _decimal(budget, "budget")
    if budget_amount > Decimal("1000000000000"):
        raise ValueError("budget must not exceed 1000000000000 KZT")
    catalog = {}
    for row in ingredients:
        ingredient = str(row["ingredient_id"])
        if ingredient in catalog:
            raise ValueError(f"Duplicate ingredient {ingredient}")
        yield_factor = _decimal(row["yield_factor"], "yield_factor", positive=True)
        if yield_factor > 1:
            raise ValueError("yield_factor must be at most one")
        if row["unit"] not in ("kg", "L"):
            raise ValueError("Ingredient unit must be kg or L")
        catalog[ingredient] = {
            "ingredient_id": ingredient, "ingredient_name": row.get("ingredient_name", ingredient),
            "unit": row["unit"], "yield_factor": yield_factor,
            "storage_capacity": _decimal(row["storage_capacity"], "storage_capacity"),
        }
    net = defaultdict(lambda: ZERO)
    captured_net, captured_gross = defaultdict(lambda: ZERO), defaultdict(lambda: ZERO)
    recipe_keys, recipe_meals = set(), set()
    for row in recipes:
        meal, ingredient = str(row["meal_id"]), str(row["ingredient_id"])
        if meal not in selected:
            continue
        if ingredient not in catalog:
            raise ValueError(f"Recipe refers to unknown ingredient {ingredient}")
        if (meal, ingredient) in recipe_keys:
            raise ValueError("Multiple recipe rows/versions for one meal and ingredient are ambiguous")
        recipe_keys.add((meal, ingredient))
        recipe_meals.add(meal)
        needed = selected[meal] * _decimal(row["net_qty_per_portion"], "net_qty_per_portion", positive=True)
        net[ingredient] += needed
        if 'captured_yield_factor' in row:
            if not row.get('activation_id') or row.get('unit') != catalog[ingredient]['unit']:
                raise ValueError('Captured recipe yield requires activation evidence and matching units')
            factor = _decimal(row['captured_yield_factor'], 'captured_yield_factor', positive=True)
            if factor > 1:
                raise ValueError('Captured yield must be at most one')
            captured_net[ingredient] += needed
            if manual_gross is None:
                captured_gross[ingredient] += needed / factor
    missing_recipes = sorted(set(selected) - recipe_meals)
    if missing_recipes:
        raise ValueError(f"Missing recipe for meals: {', '.join(missing_recipes)}")
    snapshot = [row for row in inventory if str(row["branch_id"]) == branch_id
                and row["snapshot_date"] == target_date]
    if not snapshot:
        raise ValueError(f"No inventory snapshot for branch {branch_id} on {target_date}; stale stock is not current stock")
    require_count = manual_gross is not None or execution_context is not None and execution_context['data_origin'] == 'REAL'
    supplied = {str(row['ingredient_id']) for row in snapshot}
    if require_count:
        if set(net) - supplied:
            raise ValueError('Inventory snapshot is incomplete for required ingredients; unknown stock is not zero')
    stock = defaultdict(lambda: ZERO)
    lot_keys, expired_lots = set(), []
    for row in snapshot:
        ingredient, lot = str(row["ingredient_id"]), str(row["lot_id"])
        if ingredient not in catalog:
            raise ValueError(f"Inventory refers to unknown ingredient {ingredient}")
        if (ingredient, lot) in lot_keys:
            raise ValueError(f"Duplicate inventory lot {lot}")
        lot_keys.add((ingredient, lot))
        if row["unit"] != catalog[ingredient]["unit"]:
            raise ValueError(f"Inventory unit mismatch for ingredient {ingredient}")
        quantity = _decimal(row["on_hand_qty"], "on_hand_qty")
        if _date(row["expiry_date"], "expiry_date") < target:
            expired_lots.append(lot)
        else:
            stock[ingredient] += quantity
    requirements = []
    for ingredient, details in sorted(catalog.items()):
        # A catalog entry is not evidence of a counted zero balance. Required
        # ingredients were checked above; retain other rows only when counted.
        if require_count and ingredient not in net and ingredient not in supplied:
            continue
        if stock[ingredient] > details["storage_capacity"] + QUANTITY_TOLERANCE:
            raise ValueError(f"Inventory already exceeds storage capacity for ingredient {ingredient}")
        # Keep legacy arithmetic unchanged. Dated recipe rows freeze their own
        # yield, which may differ between meals sharing the same ingredient.
        gross = (manual_gross.get(ingredient, ZERO) if manual_gross is not None else
                 (net[ingredient] - captured_net[ingredient]) / details["yield_factor"] + captured_gross[ingredient])
        yield_details = ({'yield_factor': None, 'yield_basis': 'captured_recipe_rows'}
                         if captured_net.get(ingredient) else {})
        requirements.append({**details, **yield_details, "net_required": net[ingredient], "gross_required": gross,
                             "usable_stock": stock[ingredient],
                             "required_purchase": max(ZERO, gross - stock[ingredient])})
    planned_ingredients = {row['ingredient_id'] for row in requirements}
    supplier_map = {str(row["supplier_id"]): row for row in suppliers}
    eligible, excluded, offer_keys = [], [], set()
    for row in offers:
        supplier, ingredient = str(row["supplier_id"]), str(row["ingredient_id"])
        if ingredient not in catalog:
            raise ValueError(f"Offer refers to unknown ingredient {ingredient}")
        key = (supplier, ingredient)
        if key in offer_keys:
            raise ValueError("Duplicate supplier/ingredient offer")
        offer_keys.add(key)
        lead_time = _integer(row["lead_time_days"], "offers.lead_time_days")
        offer = {"supplier_id": supplier, "ingredient_id": ingredient,
                 "pack_qty": _decimal(row["pack_qty"], "pack_qty", positive=True),
                 "unit_cost_kzt": _decimal(row["unit_cost_kzt"], "unit_cost_kzt"),
                 "min_packs": _integer(row["min_packs"], "min_packs"),
                 "max_packs": _integer(row["max_packs"], "max_packs"),
                 "lead_time_days": lead_time}
        if offer["min_packs"] > offer["max_packs"]:
            raise ValueError("min_packs must not exceed max_packs")
        if ingredient not in planned_ingredients:
            excluded.append({"supplier_id": supplier, "ingredient_id": ingredient,
                             "reason": "unobserved_stock_not_required"})
            continue
        if supplier not in supplier_map or lead_time != 0 or offer["max_packs"] == 0:
            excluded.append({"supplier_id": supplier, "ingredient_id": ingredient,
                             "reason": "unknown_supplier" if supplier not in supplier_map
                             else "lead_time" if lead_time else "unavailable"})
        else:
            eligible.append(offer)
    eligible.sort(key=lambda row: (row["ingredient_id"], row["supplier_id"]))
    packs, status, solver = _solve(eligible, requirements, budget_amount)
    valid, errors = _validate_solution(packs, eligible, requirements, budget_amount)
    if not valid:
        raise RuntimeError(f"Internal feasibility check rejected the final plan: {'; '.join(errors)}")
    purchased, total_cost, lines = defaultdict(lambda: ZERO), ZERO, []
    for count, offer in zip(packs, eligible):
        if count == 0:
            continue
        quantity = count * offer["pack_qty"]
        cost = quantity * offer["unit_cost_kzt"]
        total_cost += cost
        purchased[offer["ingredient_id"]] += quantity
        lines.append({
            **{key: _string(value) if isinstance(value, Decimal) else value for key, value in offer.items()},
            "supplier_name": supplier_map[offer["supplier_id"]].get("supplier_name", offer["supplier_id"]),
            "packs": count, "purchased_qty": _string(quantity), "line_cost_kzt": _string(cost),
            "unit": catalog[offer["ingredient_id"]]["unit"],
        })
    rendered = []
    for row in requirements:
        quantity = purchased[row["ingredient_id"]]
        ending = row["usable_stock"] + quantity - row["gross_required"]
        result = {**row, "purchased_qty": quantity, "shortage_qty": max(ZERO, -ending),
                  "ending_stock": max(ZERO, ending), "excess_qty": max(ZERO, ending)}
        rendered.append({key: _string(value) if isinstance(value, Decimal) else value for key, value in result.items()})
    shortage_count = sum(Decimal(row["shortage_qty"]) > QUANTITY_TOLERANCE for row in rendered)
    warnings = []
    if shortage_count:
        demand_warning = ("the saved manual portions cannot be fully prepared" if manual_gross is not None
                          else "the selected forecast cannot be fully served")
        warnings.append(f"{shortage_count} ingredients have shortages; {demand_warning}.")
    if budget_amount == 0:
        warnings.append("The budget is zero; only existing stock and zero-cost eligible offers can be used.")
    if status not in ("optimal", "no_purchase_required"):
        warnings.append(f"Solver status: {status}. Only independently validated package decisions are shown.")
    if strategy == "p90_stress":
        warnings.append("Summed marginal p90 is a stress heuristic, not a joint 90% service guarantee.")
    if expired_lots:
        warnings.append(f"{len(expired_lots)} expired inventory lots were excluded.")
    budget_options = {}
    if shortage_count:
        recovery = budget_recovery(eligible, requirements, budget_amount, QUANTITY_TOLERANCE, _validate_solution)
        for alternative in recovery['orders']:
            supplier = alternative['supplier_id']
            alternative['supplier_name'] = supplier_map[supplier].get('supplier_name') or supplier
        budget_options['budget_recovery'] = recovery
    return {
        **_context_result(execution_context),
        "branch_id": branch_id, "target_date": target_date, "strategy": strategy,
        **budget_options,
        "requirements": rendered, "lines": lines, "total_cost": _string(total_cost),
        "budget": _string(budget_amount), "remaining_budget": _string(budget_amount - total_cost),
        "shortage_count": shortage_count, "solver_status": status, "constraints_valid": valid,
        "constraint_errors": errors, "warnings": warnings, "excluded_offers": excluded,
        "expired_lot_ids": expired_lots, "solver": solver,
        "metadata": {
            "input_hash": procurement_input_hash(demand_input, ingredients, recipes, snapshot,
                offers, suppliers, branch_id, target_date, budget, strategy),
            "runtime_versions": _versions(), "elapsed_seconds": round(time.perf_counter() - started, 6),
            "mode": "LIVE_COMPUTE", "snapshot_date": target_date,
            "capacity_basis": "Usable beginning inventory plus received purchases, before preparation.",
            "cost_basis": "packs * pack_qty * unit_cost_kzt; delivery charges and taxes are absent from source data.",
            "shortage_tolerance": _string(QUANTITY_TOLERANCE),
            "inventory_convention": "Snapshot is before target-day operations; expiry_date >= target_date is usable.",
        },
    }
