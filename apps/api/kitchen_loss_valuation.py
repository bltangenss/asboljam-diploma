"""Value registered cooked-portion waste using historical recipe and receipt evidence."""
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from fractions import Fraction
from itertools import groupby
from typing import Literal

from fastapi import Depends
from pydantic import BaseModel, Field
from sqlalchemy import select

from .cost_insights import _rounded
from .data_policy import DataPolicyError, ensure_rows, policy_context
from .day_close import DayCloseError, PositivePortions, WASTE_REASONS, WasteReason
from .db import RecipeActivation
from .kitchen_losses import kitchen_loss_report, kitchen_report_snapshot
from .purchase_prices import receipt_price_state
from .stock import StockError, fingerprint, quantity


class WasteIngredientCost(BaseModel):
    ingredient_id: str
    ingredient_name: str | None
    unit: str
    gross_quantity: str
    unit_cost_kzt: str | None
    estimated_cost_kzt: str | None
    receipt_id: str | None
    receipt_date: str | None
    price_status: Literal['known', 'missing_price', 'ambiguous_price', 'unit_mismatch']


class WasteReasonPortions(BaseModel):
    reason: WasteReason
    portions: PositivePortions


class WasteValue(BaseModel):
    business_date: str
    meal_id: str
    meal_name: str | None
    waste_portions: int
    waste_reason: str = Field(description="Single recorded reason, or 'multiple' when waste is allocated across reasons.")
    waste_breakdown: list[WasteReasonPortions] | None = Field(default=None, exclude_if=lambda value: value is None)
    closure_version: int
    status: Literal['complete', 'partial', 'unpriced', 'missing_recipe', 'invalid_recipe']
    recipe_version: str | None
    activation_id: str | None
    recipe_effective_date: str | None
    estimated_cost_kzt: str | None
    known_cost_kzt: str | None
    missing_ingredient_ids: list[str]
    ingredients: list[WasteIngredientCost]


class WasteValueSummary(BaseModel):
    measured_meal_days: int
    observed_waste_portions: int | None
    fully_valued_portions: int
    partially_valued_portions: int
    unvalued_portions: int
    fully_valued_cost_kzt: str | None
    partial_known_cost_kzt: str | None
    estimated_total_kzt: str | None


class WasteReasonCost(BaseModel):
    reason: WasteReason
    portions: int
    fully_valued_portions: int
    partially_valued_portions: int
    unvalued_portions: int
    fully_valued_cost_kzt: str | None
    partial_known_cost_kzt: str | None
    estimated_total_kzt: str | None


class KitchenLossValuation(BaseModel):
    branch_id: str
    date_from: str
    date_to: str
    data_origin: str
    usage_mode: str
    currency: Literal['KZT']
    coverage: dict[str, int]
    summary: WasteValueSummary
    items: list[WasteValue]
    by_reason: list[WasteReasonCost]


@dataclass
class ReasonSubtotal:
    complete: int = 0
    partial: int = 0
    unvalued: int = 0
    complete_cost: Fraction = Fraction(0)
    partial_cost: Fraction = Fraction(0)


def _record_reason_costs(subtotals, row, status, amount):
    portions = row['waste_portions']
    allocations = row.get('waste_breakdown') or [{'reason': row['waste_reason'], 'portions': portions}]
    for allocation in allocations:
        count = allocation['portions']
        subtotal = subtotals[allocation['reason']]
        if status == 'complete':
            subtotal.complete += count
            subtotal.complete_cost += amount * count / portions
        elif status == 'partial':
            subtotal.partial += count
            subtotal.partial_cost += amount * count / portions
        else:
            subtotal.unvalued += count


def _allocate_tiyin(costs):
    """Round an exact bucket once, then distribute residual tiyin by largest remainder."""
    scaled = {reason: cost * 100 for reason, cost in costs.items()}
    ticks = {reason: int(value) for reason, value in scaled.items()}
    rounded_total = int(sum(scaled.values(), Fraction(0)) + Fraction(1, 2))
    # Canonical reason order breaks equal remainders independently of SQL/input row order.
    order = sorted(costs, key=lambda reason: (ticks[reason] - scaled[reason], WASTE_REASONS.index(reason)))
    for reason in order[:rounded_total - sum(ticks.values())]:
        ticks[reason] += 1
    return {reason: _rounded(Fraction(value, 100)) for reason, value in ticks.items()}


def _reason_rows(subtotals):
    complete = _allocate_tiyin({key: value.complete_cost for key, value in subtotals.items() if value.complete})
    partial = _allocate_tiyin({key: value.partial_cost for key, value in subtotals.items() if value.partial})
    rows = []
    for reason in WASTE_REASONS:
        if reason not in subtotals:
            continue
        value = subtotals[reason]
        rows.append(dict(reason=reason, portions=value.complete + value.partial + value.unvalued,
                         fully_valued_portions=value.complete, partially_valued_portions=value.partial,
                         unvalued_portions=value.unvalued, fully_valued_cost_kzt=complete.get(reason),
                         partial_known_cost_kzt=partial.get(reason),
                         estimated_total_kzt=complete.get(reason) if not (value.partial or value.unvalued) else None))
    return rows


def _frozen_recipe(activation, context):
    """Use quantities, units and yield frozen at activation, independent of today's catalog."""
    if (activation.data_context != context or not isinstance(activation.rows, list) or not activation.rows
            or activation.snapshot_sha256 != fingerprint(activation.rows)):
        return None
    result = {}
    for row in activation.rows:
        if not isinstance(row, dict):
            return None
        ingredient = row.get('ingredient_id')
        unit = row.get('unit')
        if not isinstance(ingredient, str) or not ingredient or ingredient in result or unit not in ('kg', 'L'):
            return None
        try:
            net = quantity(row.get('net_qty_per_portion'), positive=True, allow_zero=False)
            effective_yield = quantity(row.get('captured_yield_factor'), positive=True, allow_zero=False)
        except StockError:
            return None
        if effective_yield > 1:
            return None
        catalog = row.get('ingredient_catalog')
        name = catalog.get('ingredient_name') if isinstance(catalog, dict) else None
        display_name = name if isinstance(name, str) and name.strip() else ingredient
        result[ingredient] = (unit, Fraction(net) / Fraction(effective_yield), display_name)
    return result


def _value(observation, activation, recipe, prices):
    result = dict(**observation, status='missing_recipe', recipe_version=None, activation_id=None,
                  recipe_effective_date=None, estimated_cost_kzt=None, known_cost_kzt=None,
                  missing_ingredient_ids=[], ingredients=[])
    if activation is None:
        return result, None
    result.update(recipe_version=activation.recipe_version, activation_id=activation.id,
                  recipe_effective_date=activation.effective_date)
    if recipe is None:
        result['status'] = 'invalid_recipe'
        return result, None

    ingredients, total = price_recipe_portions(recipe, observation['waste_portions'], prices)
    result['ingredients'] = ingredients
    result['missing_ingredient_ids'] = [r['ingredient_id'] for r in ingredients if r['price_status'] != 'known']
    if total is None:
        result['status'] = 'unpriced'
        return result, None
    result['known_cost_kzt'] = _rounded(total)
    if result['missing_ingredient_ids']:
        result['status'] = 'partial'
    else:
        result.update(status='complete', estimated_cost_kzt=_rounded(total))
    return result, total


def price_recipe_portions(recipe, portions, prices):
    """Return evidence by ingredient and the exact subtotal of known receipt costs."""
    ingredients, known = [], []
    for ingredient, (unit, per_portion, ingredient_name) in sorted(recipe.items()):
        gross = per_portion * portions
        price = prices.get(ingredient)
        item = dict(ingredient_id=ingredient, ingredient_name=ingredient_name, unit=unit, gross_quantity=_rounded(gross, 9),
                    unit_cost_kzt=None, estimated_cost_kzt=None, receipt_id=None, receipt_date=None)
        if price is None:
            item['price_status'] = 'ambiguous_price' if ingredient in prices else 'missing_price'
        elif price['unit'] != unit:
            item['price_status'] = 'unit_mismatch'
        else:
            value = gross * Fraction(price['unit_cost_kzt'])
            known.append(value)
            item.update(price_status='known', unit_cost_kzt=price['unit_cost_kzt'],
                        estimated_cost_kzt=_rounded(value), receipt_id=price['movement_id'],
                        receipt_date=price['business_date'])
        ingredients.append(item)
    return ingredients, sum(known, Fraction(0)) if known else None


def kitchen_loss_valuation(db, organization, branch, start, end):
    context = policy_context(db, organization)
    ensure_rows(context, [dict(branch_id=branch, data_origin=context['data_origin'])])
    observations = []
    measured = kitchen_loss_report(db, organization, branch, start, end, on_measured_waste=observations.append)
    coverage = measured['coverage']
    portions = measured['totals']['waste_portions'] if measured['totals'] is not None else None
    recipes = defaultdict(list)
    if observations:
        statement = select(RecipeActivation).where(
            RecipeActivation.organization_id == organization, RecipeActivation.branch_id == branch,
            RecipeActivation.meal_id.in_({row['meal_id'] for row in observations}),
            RecipeActivation.effective_date <= end.isoformat()).order_by(RecipeActivation.effective_date)
        for activation in db.scalars(statement):
            recipes[activation.meal_id].append(activation)
    items, recipe_cache = [], {}
    reason_costs = defaultdict(ReasonSubtotal)
    complete = partial = unvalued = 0
    complete_cost = partial_cost = Fraction(0)
    for day, day_rows in groupby(observations, key=lambda row: row['business_date']):
        prices = None
        for row in sorted(day_rows, key=lambda item: item['meal_id']):
            history = recipes[row['meal_id']]
            index = bisect_right(history, day, key=lambda activation: activation.effective_date)
            active = history[index - 1] if index else None
            if active and active.id not in recipe_cache:
                recipe_cache[active.id] = _frozen_recipe(active, context)
            recipe = recipe_cache[active.id] if active else None
            if recipe and prices is None:
                prices = receipt_price_state(db, organization, branch, day, context)
            valued, amount = _value(row, active, recipe, prices)
            items.append(valued)
            _record_reason_costs(reason_costs, row, valued['status'], amount)
            if valued['status'] == 'complete':
                complete += row['waste_portions']
                complete_cost += amount
            elif valued['status'] == 'partial':
                partial += row['waste_portions']
                partial_cost += amount
            else:
                unvalued += row['waste_portions']
    # A measured zero is a real zero. A day without a measurement has no amount.
    known_zero = portions == 0
    return dict(branch_id=branch, date_from=start.isoformat(), date_to=end.isoformat(),
                data_origin=context['data_origin'], usage_mode=context['usage_mode'], currency='KZT',
                coverage=coverage, items=items, by_reason=_reason_rows(reason_costs), summary=dict(
                    measured_meal_days=coverage['measured_meal_days'], observed_waste_portions=portions,
                    fully_valued_portions=complete, partially_valued_portions=partial, unvalued_portions=unvalued,
                    fully_valued_cost_kzt=_rounded(complete_cost) if complete or known_zero else None,
                    partial_known_cost_kzt=_rounded(partial_cost) if partial else None,
                    estimated_total_kzt=_rounded(complete_cost) if portions is not None and complete == portions else None))


def register_kitchen_loss_valuation(app, *, current, get_db, roles, branch_access, fail):
    @app.get('/api/v1/kitchen-loss-valuation', response_model=KitchenLossValuation)
    def valuation(branch_id: str, date_from: date, date_to: date,
                  db=Depends(kitchen_report_snapshot(get_db)), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        try:
            return kitchen_loss_valuation(db, user.organization_id, branch_id, date_from, date_to)
        except (DayCloseError, DataPolicyError, StockError) as exc:
            fail(exc.code, exc.message, exc.status)
