"""Estimate a kitchen plan's interval objective using dated ingredient receipts."""
from datetime import date, timedelta
from fractions import Fraction
from typing import Literal

from sqlalchemy import and_, exists, func, or_, select
from pydantic import BaseModel

from .cost_insights import _rounded
from .data_policy import DEMO_TARGET, business_clock, ensure_rows
from .db import DayClosure, DayFinalization, RecipeActivation
from .importing import natural_key, rows_for
from .kitchen_capacity import interval_objective, weighted_portions
from .kitchen_loss_valuation import _frozen_recipe
from .lineage import row_digest
from .meal_reservations import booking_rows, service_day, source_context, totals
from .purchase_prices import receipt_price_state
from .stock import StockError, decimal_text, fingerprint, quantity, reject


class CostIngredient(BaseModel):
    ingredient_id: str
    ingredient_name: str
    unit: str
    net_qty_per_portion: str
    yield_factor: str
    receipt_id: str | None
    receipt_date: str | None
    unit_cost_kzt: str | None
    price_status: Literal['known','missing_price','ambiguous_price','unit_mismatch']


class MealCostComparison(BaseModel):
    meal_id: str
    meal_name: str
    p10: float
    p50: float
    p90: float
    status: Literal['ready','missing_menu_price','missing_recipe','invalid_recipe','incomplete_prices']
    issues: list[str]
    menu_price_kzt: str | None
    menu_price_sha256: str | None
    ingredient_cost_kzt: str | None
    underage_cost_kzt: str | None
    recipe_version: str | None
    activation_id: str | None
    recipe_effective_date: str | None
    recipe_sha256: str | None
    missing_ingredient_ids: list[str]
    ingredients: list[CostIngredient]
    confirmed_minimum: int
    balanced_portions: int
    weighted_portions: int | None


class ProductionCostComparison(BaseModel):
    status: Literal['ready','incomplete_costs']
    method: Literal['receipt_cost_minimax_v1']
    branch_id: str
    forecast_id: str
    target_date: str
    price_as_of: str
    currency: Literal['KZT']
    data_origin: str
    usage_mode: str
    capacity: int
    confirmed_total: int
    rows: list[MealCostComparison]
    reservations_fingerprint: str | None
    balanced_total_portions: int
    weighted_total_portions: int | None
    weighted_objective_kzt: str | None
    balanced_objective_kzt: str | None
    cost_fingerprint: str | None


def _active_recipes(db, org, branch, target, meal_ids):
    a = RecipeActivation
    scope = (a.organization_id == org, a.branch_id == branch, a.meal_id.in_(meal_ids), a.effective_date <= target)
    dates = select(a.meal_id, func.max(a.effective_date).label('day')).where(*scope).group_by(a.meal_id).subquery()
    statement = select(a).join(dates, and_(dates.c.meal_id == a.meal_id, dates.c.day == a.effective_date)).where(*scope)
    return {active.meal_id:active for active in db.scalars(statement)}


def _meal_evidence(prediction, meal, captured, active, context, prices):
    meal_id = prediction['meal_id']
    issues, components, missing = [], [], []
    menu_price = None
    if meal and captured and captured.get('row_sha256') == row_digest(meal):
        try:
            menu_price = quantity(meal.get('base_price_kzt'), positive=True)
        except StockError:
            pass
    if menu_price is None:
        issues.append('missing_menu_price')
    recipe = _frozen_recipe(active, context) if active else None
    gross_cost = Fraction(0)
    if not recipe:
        issues.append('invalid_recipe' if active else 'missing_recipe')
    else:
        source_rows = {r['ingredient_id']:r for r in active.rows}
        for ingredient, (unit, gross, name) in sorted(recipe.items()):
            evidence = prices.get(ingredient)
            source = source_rows[ingredient]
            component = dict(ingredient_id=ingredient, ingredient_name=name or ingredient, unit=unit,
                net_qty_per_portion=source['net_qty_per_portion'], yield_factor=source['captured_yield_factor'],
                receipt_id=None, receipt_date=None, unit_cost_kzt=None, price_status='known')
            if not evidence:
                component['price_status'] = 'ambiguous_price' if ingredient in prices else 'missing_price'
            elif evidence['unit'] != unit:
                component['price_status'] = 'unit_mismatch'
            else:
                component.update(receipt_id=evidence['movement_id'], receipt_date=evidence['business_date'],
                                 unit_cost_kzt=evidence['unit_cost_kzt'])
                gross_cost += gross * Fraction(evidence['unit_cost_kzt'])
            if component['price_status'] != 'known':
                missing.append(ingredient)
            components.append(component)
    if missing:
        issues.append('incomplete_prices')
    cost_known = bool(recipe) and not missing
    underage = max(Fraction(0), Fraction(menu_price) - gross_cost) if not issues else None
    row = dict(meal_id=meal_id, meal_name=prediction.get('meal_name') or (meal or {}).get('meal_name') or meal_id,
        p10=prediction['p10'], p50=prediction['p50'], p90=prediction['p90'], status=issues[0] if issues else 'ready',
        issues=issues, menu_price_kzt=decimal_text(menu_price) if menu_price is not None else None,
        menu_price_sha256=captured['row_sha256'] if menu_price is not None else None,
        ingredient_cost_kzt=_rounded(gross_cost) if cost_known else None,
        underage_cost_kzt=_rounded(underage) if underage is not None else None,
        recipe_version=active.recipe_version if active else None, activation_id=active.id if active else None,
        recipe_effective_date=active.effective_date if active else None, recipe_sha256=active.snapshot_sha256 if active else None,
        missing_ingredient_ids=missing, ingredients=components)
    return row, (gross_cost, underage) if not issues else None


def objective_kzt(rows, portions, weights):
    return _rounded(sum((interval_objective(row, portions[row['meal_id']], *weights[row['meal_id']])
                         for row in rows), Fraction(0)))


def compare_costs(db, forecast, capacity, suggestion):
    org, branch, target = forecast.organization_id, forecast.branch_id, forecast.result['target_date']
    context = source_context(db, org, branch)
    target_date = service_day(target, context)
    today = date.fromisoformat(DEMO_TARGET) if context['data_origin'] == 'SYNTHETIC' else business_clock(context)[1]
    if context['data_origin'] == 'REAL':
        if not today <= target_date <= today + timedelta(days=1):
            reject('PRODUCTION_COST_DATE_INVALID', 'Для планирования по ценам выберите сегодня или завтра по времени филиала.', 409)
        day = dict(organization_id=org, branch_id=branch, business_date=target)
        closed = exists(select(DayClosure.version).filter_by(**day, status='closed'))
        finalized = exists(select(DayFinalization.id).filter_by(**day, revoked_at=None))
        if db.scalar(select(or_(closed, finalized))):
            reject('PRODUCTION_COST_DAY_CLOSED', 'Смена на дату приготовления уже закрыта.', 409)
    cutoff = min(today, target_date).isoformat()
    bookings = booking_rows(db, org, branch, target, context, confirmed_only=True)
    booked = totals(bookings)
    balanced = suggestion(db, forecast, capacity, 'balanced', booked=booked)
    predictions = sorted(forecast.result['predictions'], key=lambda r:r['meal_id'])
    catalog = rows_for(db, org, 'meals')
    ensure_rows(context, catalog)
    menu = {r['meal_id']:r for r in catalog}
    captured = {r['natural_key']:r for r in forecast.result['input_lineage']['records'] if r['kind']=='meals'}
    active = _active_recipes(db, org, branch, target, [p['meal_id'] for p in predictions])
    prices = receipt_price_state(db, org, branch, cutoff, context)
    rows, weights = [], {}
    for prediction, baseline in zip(predictions, balanced['rows'], strict=True):
        meal = prediction['meal_id']
        row, values = _meal_evidence(prediction, menu.get(meal), captured.get(natural_key('meals',prediction)),
                                     active.get(meal), context, prices)
        row.update(confirmed_minimum=baseline['confirmed_minimum'], balanced_portions=baseline['portions'],
                   weighted_portions=None)
        rows.append(row)
        if values is not None:
            weights[meal] = values
    report = dict(status='incomplete_costs', method='receipt_cost_minimax_v1', branch_id=branch,
        forecast_id=forecast.id, target_date=target, price_as_of=cutoff, currency='KZT', data_origin=context['data_origin'],
        usage_mode=context['usage_mode'], capacity=capacity, confirmed_total=sum(booked.values()), rows=rows,
        reservations_fingerprint=balanced['reservations_fingerprint'], balanced_total_portions=balanced['total_portions'],
        weighted_total_portions=None, weighted_objective_kzt=None, balanced_objective_kzt=None, cost_fingerprint=None)
    if len(weights) == len(rows):
        result = weighted_portions(predictions, capacity, weights, booked)
        weighted_q = {r['meal_id']:r['portions'] for r in result['rows']}
        balanced_q = {r['meal_id']:r['balanced_portions'] for r in rows}
        for row in rows:
            row['weighted_portions'] = weighted_q[row['meal_id']]
        report.update(status='ready', weighted_total_portions=result['total_portions'],
            weighted_objective_kzt=objective_kzt(rows, weighted_q, weights),
            balanced_objective_kzt=objective_kzt(rows, balanced_q, weights))
        # The menu/recipe source digests and unrounded component values bind the exact
        # inputs. A replacement receipt or booking with identical values is still new evidence.
        report['cost_fingerprint'] = fingerprint(dict(organization_id=org, report=report,
            forecast_sha256=fingerprint(forecast.result),
            confirmed_bookings=sorted((r.id, r.version, r.lines) for r in bookings)))
    return report, weights


def saved_cost_basis(report, portions, weights):
    keep = ('method','capacity','target_date','price_as_of','currency','confirmed_total','reservations_fingerprint',
            'weighted_objective_kzt','cost_fingerprint')
    basis = {field:report[field] for field in keep}
    chosen = {row['meal_id']:row['portions'] for row in portions}
    basis['applied_objective_kzt'] = objective_kzt(report['rows'], chosen, weights)
    basis['rows'] = []
    for row in report['rows']:
        keys = ('meal_id','p10','p50','p90','confirmed_minimum','weighted_portions','menu_price_kzt','menu_price_sha256',
                'ingredient_cost_kzt','underage_cost_kzt','recipe_version','activation_id','recipe_effective_date','recipe_sha256')
        summary = {field:row[field] for field in keys}
        summary['components'] = [{key:c[key] for key in ('ingredient_id','unit','net_qty_per_portion','yield_factor',
                                  'unit_cost_kzt','receipt_id','receipt_date')} for c in row['ingredients']]
        basis['rows'].append(summary)
    return basis
