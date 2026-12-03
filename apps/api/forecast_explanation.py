"""Non-causal explanations reconstructed from a run's immutable, scoped input.

No current sales, weather or menu values are used. An archived result without a
matching job snapshot is explicitly unavailable rather than explained with today's data.
No fitting or prediction is performed here.
"""
from datetime import date, timedelta
import math
import numpy as np
from sqlalchemy import select

from .db import Job
from .engine import (FEATURES, FACTOR_MODEL, SALES_FACTOR_FEATURES, _features, _hash, _series,
                     forecast_factor_inputs, prior_sale_factors, replay_forecast_sales, sale_factor_history)
from .factors import IMPORTED
from .sales_comparison import weekday_comparisons


def _saved_target_factors(metadata, factor_rows, target, *, verify_target):
    """Bind the stored final feature names and values to the saved target-day data when present."""
    names = metadata['features']
    version = metadata.get('feature_version')
    if (version not in (None, 'past_sales_v2') or not isinstance(names, list) or not names
            or any(not isinstance(name, str) for name in names) or len(set(names)) != len(names)):
        raise ValueError('Unknown saved factor feature specification')
    derived = SALES_FACTOR_FEATURES if version == 'past_sales_v2' else ('menu_price_ratio', 'promo', 'stockout_recent')
    imported = set(names) - set(FEATURES) - set(derived)
    target_values = {code: value for day, code, value in factor_rows if day == target.isoformat()}
    saved = {}
    for item in metadata.get('used', []):
        code, value = item['code'], item['target_value']
        if code not in imported or code in saved or isinstance(value, bool):
            raise ValueError('Invalid saved external factor')
        value = None if value is None else float(value)
        if value is not None and not math.isfinite(value):
            raise ValueError('Invalid saved external factor value')
        # A v1 card without day rows can preserve a historical feature name.
        # When the source is available, a missing target value is valid only for a sparse factor.
        if verify_target:
            if code not in IMPORTED or value != target_values.get(code):
                raise ValueError('Saved factor value does not match the target date')
            if value is None and not (IMPORTED[code]['sparse'] and any(row[1] == code for row in factor_rows)):
                raise ValueError('Missing evidence for the selected external factor')
        saved[code] = value
    if imported != set(saved):
        raise ValueError('The saved target factors do not match the features')
    return saved


def explain_forecast(db, forecast):
    result = forecast.result
    unavailable = {'source': 'unavailable', 'reason': 'SAVED_INPUT_UNAVAILABLE', 'rows': []}
    job = db.scalar(select(Job).where(Job.organization_id == forecast.organization_id,
        Job.branch_id == forecast.branch_id, Job.kind == 'forecast', Job.status == 'succeeded',
        Job.result_id == forecast.id).order_by(Job.created_at.desc(), Job.id.desc()).limit(1))
    if not job or not isinstance(job.snapshot, dict):
        return unavailable
    try:
        origin = date.fromisoformat(result['origin'])
        target = date.fromisoformat(result['target_date'])
        if target != origin + timedelta(days=1):
            return unavailable
        sales = job.snapshot.get('sales', [])
        context = job.snapshot.get('execution_context')
        meta = result.get('metadata', {})
        if (job.payload or {}).get('history_window') and context!=result.get('execution_context'):
            return {**unavailable, 'reason':'SAVED_INPUT_MISMATCH'}
        selected,history = replay_forecast_sales(sales,forecast.branch_id,origin,job.payload,meta,context)
        if _hash(history) != result.get('metadata', {}).get('data_hash'):
            return {**unavailable, 'reason': 'SAVED_INPUT_MISMATCH'}
        series = _series(history, origin)
    except (KeyError, TypeError, ValueError):
        return unavailable
    model = result.get('model')
    points = {str(row['meal_id']): row['point_forecast'] for row in result.get('predictions', [])}
    factor_metadata = result.get('metadata', {}).get('factor_model') or {}
    extra_history = {}
    factor_evidence = {}
    if model == FACTOR_MODEL:
        if not isinstance(factor_metadata, dict) or 'features' not in factor_metadata:
            return unavailable
        if 'features' in meta and factor_metadata['features'] != meta['features']:
            return {**unavailable, 'reason': 'SAVED_INPUT_MISMATCH'}
        try:
            # Archived runs can retain till inputs even when no external-factor rows survived.
            # History-only model evaluation may skip these columns, a saved factor explanation cannot.
            factor_rows,extras = forecast_factor_inputs(sales,forecast.branch_id,origin,target,
                job.snapshot.get('day_factors'),meta.get('history_window'),require_sales_extras=True)
        except (ValueError, KeyError, TypeError):
            return unavailable
        for field, data in (('sales_extras_hash', extras), ('factors_hash', factor_rows)):
            if (field in factor_metadata or factor_metadata.get('feature_version') == 'past_sales_v2') and factor_metadata.get(field) != _hash(data):
                return {**unavailable, 'reason': 'SAVED_INPUT_MISMATCH'}
        verify_target = 'day_factors' in job.snapshot or 'factors_hash' in factor_metadata
        try:
            target_factors = _saved_target_factors(factor_metadata, factor_rows, target,
                verify_target=verify_target)
        except (KeyError, ValueError, TypeError, OverflowError):
            return {**unavailable, 'reason': 'SAVED_INPUT_MISMATCH'}
        if target_factors:
            factor_evidence['external_factor_source'] = 'saved_day_factors' if verify_target else 'saved_model_metadata'
        extra_history = sale_factor_history(extras)
    rows = []
    comparable = weekday_comparisons(selected, result.get('input_lineage'),
                                     forecast.organization_id, forecast.branch_id, target, series)
    for category, meal in enumerate(sorted(series)):
        days, values = series[meal]
        features = dict(zip(FEATURES, [float(value) for value in _features(values, target, category)]))
        basis = None
        if model == 'seasonal_naive_7':
            when = (target - timedelta(days=7)).isoformat()
            basis = {'method': model, 'from': when, 'to': when, 'value': float(values[-7])}
        elif model == 'rolling_mean_28':
            basis = {'method': model, 'from': (target - timedelta(days=28)).isoformat(),
                     'to': origin.isoformat(), 'value': float(np.mean(values[-28:]))}
        if basis and not math.isclose(basis['value'], points.get(meal, float('nan')), rel_tol=1e-9, abs_tol=1e-9):
            return {**unavailable, 'reason': 'SAVED_RESULT_MISMATCH'}
        if model == FACTOR_MODEL:
            features.update(target_factors)
            features.update(zip(SALES_FACTOR_FEATURES, prior_sale_factors(target, extra_history[meal]), strict=True))
            # Archived v1 runs explicitly assumed zero promotion on their target date.
            if 'promo' in factor_metadata.get('features', []):
                features['promo'] = 0
            # Stored feature names are authoritative for what this run actually used.
            features = {key: value for key, value in features.items() if key in factor_metadata.get('features', [])}
        rows.append({'meal_id': meal, 'basis': basis, 'comparison_days': comparable.get(meal),
            'history': [{'date': day.isoformat(), 'units_sold': float(value)} for day, value in zip(days[-28:], values[-28:])],
            'features': {key: float(value) if value is not None and math.isfinite(float(value)) else None for key, value in features.items()}})
    return {'source': 'saved_job_snapshot', **factor_evidence, 'origin': origin.isoformat(), 'target_date': target.isoformat(),
            'model': model, 'rows': rows, 'interpretation': 'reconstructed_inputs_not_causal_contributions'}
