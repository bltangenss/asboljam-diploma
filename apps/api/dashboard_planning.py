"""Planning documents for the chosen date, independently of the dashboard's recent history."""
from fastapi import HTTPException
from sqlalchemy import select

from .data_policy import DataPolicyError
from .db import Forecast, Plan
from .production import forecast_context
from .working_plan import current_plan_reference


def matching_purchase(db, org, branch, target, forecast, production):
    query = select(Plan).where(Plan.organization_id == org, Plan.branch_id == branch,
                               Plan.forecast_id == forecast.id, Plan.result['target_date'].as_string() == target)
    if production is None:
        # Forecast-based purchases have no manual evidence. A different variant may use the same forecast.
        query = query.where(Plan.result['demand_basis'].as_string().is_(None),
                            Plan.result['production_plan_id'].as_string().is_(None),
                            Plan.result['production_plan_evidence'].as_string().is_(None))
    else:
        query = query.where(Plan.result['demand_basis'].as_string() == 'production_plan',
                            Plan.result['production_plan_id'].as_string() == production.id)
    purchase = db.scalar(query.order_by(Plan.created_at.desc(), Plan.id.desc()).limit(1))
    if purchase is None:
        return None
    if (purchase.result.get('branch_id') != branch
            or purchase.result.get('data_origin') != forecast.result.get('data_origin')
            or purchase.result.get('execution_context') != forecast.result.get('execution_context')):
        return None
    if production is not None and purchase.result.get('production_plan_evidence') != production.document:
        return None
    return purchase


def planning_basis(db, org, branch, target, workspace, cache, forecast_view, purchase_view):
    reference, production, forecast = current_plan_reference(db, org, branch, target, state_cache=cache)
    scope = {field: workspace[field] for field in ('branch_id', 'data_origin', 'usage_mode', 'source')}
    result = dict(target_date=target, public_context={'organization_id': org, **scope},
                  selection_id=reference['selection_id'], selection_version=reference['selection_version'],
                  production_plan_id=reference['production_plan_id'], plan_name=reference['plan_name'],
                  demand_basis='unavailable', plan_freshness=reference['freshness'], reason=reference['reason'],
                  planned_portions=None, forecast=None, purchase=None)
    if reference['selection_id'] is None:
        forecast = db.scalar(select(Forecast).where(Forecast.organization_id == org, Forecast.branch_id == branch,
            Forecast.result['target_date'].as_string() == target).order_by(Forecast.created_at.desc(), Forecast.id.desc()).limit(1))
        if forecast is None:
            return result | dict(reason='no_forecast')
        try:
            context = forecast_context(db, org, forecast)
            if forecast.result.get('execution_context') != context:
                return result | dict(reason='plan_unverified')
        except (HTTPException, DataPolicyError, ValueError, TypeError, KeyError, AttributeError):
            return result | dict(reason='plan_unverified')
    elif reference['freshness'] != 'unchanged':
        return result
    view = forecast_view(forecast, cache)
    result['plan_freshness'] = view['input_freshness']
    if result['plan_freshness'] != 'unchanged':
        return result | dict(reason='plan_changed' if result['plan_freshness'] == 'changed' else 'plan_unverified')
    purchase = matching_purchase(db, org, branch, target, forecast, production)
    return result | dict(demand_basis='production_plan' if production is not None else 'forecast', reason=None,
                         planned_portions=sum(row['portions'] for row in production.document['portions']) if production is not None else None,
                         forecast=view, purchase=purchase_view(purchase, cache) if purchase is not None else None)
