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
from .sales_comparison import weekday_comparisons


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
    if model == FACTOR_MODEL:
        try:
            factor_rows,extras = forecast_factor_inputs(sales,forecast.branch_id,origin,target,
                job.snapshot.get('day_factors'),meta.get('history_window'))
        except (ValueError, KeyError, TypeError):
            return unavailable
        for field, data in (('sales_extras_hash', extras), ('factors_hash', factor_rows)):
            if (field in factor_metadata or factor_metadata.get('feature_version') == 'past_sales_v2') and factor_metadata.get(field) != _hash(data):
                return {**unavailable, 'reason': 'SAVED_INPUT_MISMATCH'}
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
            for item in factor_metadata.get('used', []):
                features[item['code']] = item.get('target_value')
            features.update(zip(SALES_FACTOR_FEATURES, prior_sale_factors(target, extra_history[meal]), strict=True))
            # Archived v1 runs explicitly assumed zero promotion on their target date.
            if 'promo' in factor_metadata.get('features', []):
                features['promo'] = 0
            # Stored feature names are authoritative for what this run actually used.
            features = {key: value for key, value in features.items() if key in factor_metadata.get('features', [])}
        rows.append({'meal_id': meal, 'basis': basis, 'comparison_days': comparable.get(meal),
            'history': [{'date': day.isoformat(), 'units_sold': float(value)} for day, value in zip(days[-28:], values[-28:])],
            'features': {key: float(value) if value is not None and math.isfinite(float(value)) else None for key, value in features.items()}})
    return {'source': 'saved_job_snapshot', 'origin': origin.isoformat(), 'target_date': target.isoformat(),
            'model': model, 'rows': rows, 'interpretation': 'reconstructed_inputs_not_causal_contributions'}
