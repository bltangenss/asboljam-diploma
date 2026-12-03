"""Read-only per-portion comparison using a frozen recipe and dated receipt evidence."""
from datetime import date, timedelta
from fractions import Fraction
from math import ceil
from typing import Annotated, Literal

from fastapi import Depends, Query, Request
from pydantic import BaseModel
from sqlalchemy import select

from .cost_insights import _rounded
from .data_policy import DEMO_TARGET, business_clock, ensure_rows
from .db import RecipeActivation, Record
from .importing import natural_key
from .kitchen_loss_valuation import WasteIngredientCost, _frozen_recipe, price_recipe_portions
from .purchase_prices import receipt_price_state
from .stock import day, reject
from .stock_service import _actor


class ChannelResult(BaseModel):
    channel: Literal['hall', 'delivery']
    price_kzt: str
    commission_pct: str
    commission_kzt: str
    packaging_kzt: str
    other_fixed_kzt: str
    remainder_kzt: str | None
    remainder_sign: Literal['negative','zero','positive'] | None
    meets_target: bool | None
    threshold_status: Literal['available','incomplete_cost','unattainable']
    minimum_price_kzt: str | None
    below_minimum_price_kzt: str | None
    minimum_meets_target: bool | None
    below_minimum_meets_target: bool | None


class ChannelIngredient(WasteIngredientCost):
    source_reference: str | None
    supplier_invoice_number: str | None = None
    receipt_basis: str | None


class MenuChannelComparison(BaseModel):
    branch_id: str
    meal_id: str
    meal_name: str
    recipe_date: str
    price_as_of: str
    usage_mode: str
    data_origin: str
    currency: Literal['KZT']
    recipe_version: str | None
    recipe_effective_date: str | None
    activation_id: str | None
    cost_status: Literal['complete','missing_recipe','invalid_recipe','incomplete_prices']
    ingredients: list[ChannelIngredient]
    known_ingredient_subtotal_kzt: str | None
    ingredient_cost_kzt: str | None
    target_remainder_kzt: str
    channels: list[ChannelResult]


def channel_result(channel, price_kzt, commission_pct, packaging_kzt, fixed_kzt, raw_cost, target):
    price, rate, packaging, fixed = map(Fraction, (price_kzt, commission_pct, packaging_kzt, fixed_kzt))
    if rate > 100:
        reject('CHANNEL_COMMISSION_INVALID', 'Commission must be within 0–100%.')
    retained = 1 - rate / 100
    result = dict(channel=channel, price_kzt=_rounded(price), commission_pct=commission_pct,
                  commission_kzt=_rounded(price * rate / 100), packaging_kzt=_rounded(packaging),
                  other_fixed_kzt=_rounded(fixed), remainder_kzt=None, remainder_sign=None, meets_target=None,
                  threshold_status='incomplete_cost', minimum_price_kzt=None, minimum_meets_target=None,
                  below_minimum_price_kzt=None, below_minimum_meets_target=None)
    if raw_cost is None:
        return result
    cost = raw_cost + packaging + fixed
    remainder = price * retained - cost
    result.update(remainder_kzt=_rounded(remainder), meets_target=remainder >= target,
                  remainder_sign='negative' if remainder < 0 else 'positive' if remainder > 0 else 'zero')
    if not retained and cost + target > 0:
        result['threshold_status'] = 'unattainable'
        return result
    minimum = Fraction(ceil((cost + target) * 100 / retained), 100) if retained else Fraction(0)
    result.update(threshold_status='available', minimum_price_kzt=_rounded(minimum),
                  minimum_meets_target=minimum * retained - cost >= target)
    if minimum:
        below = minimum - Fraction(1, 100)
        result.update(below_minimum_price_kzt=_rounded(below), below_minimum_meets_target=below * retained - cost >= target)
    return result


Identifier = Annotated[str, Query(pattern=r'^[A-Za-z0-9_-]{1,64}$')]
Money = Annotated[str, Query(pattern=r'^[0-9]{1,12}(\.[0-9]{1,2})?$')]
Rate = Annotated[str, Query(pattern=r'^[0-9]{1,3}(\.[0-9]{1,4})?$')]


def register_channel_comparison(app, *, current, get_db, roles, branch_access):
    @app.get('/api/v1/menu-channel-comparison', response_model=MenuChannelComparison)
    def read(request: Request, branch_id: Identifier, meal_id: Identifier,
             recipe_date: Annotated[str, Query(pattern=r'^\d{4}-\d{2}-\d{2}$')],
             hall_price_kzt: Money, hall_commission_pct: Rate, hall_packaging_kzt: Money, hall_fixed_kzt: Money,
             delivery_price_kzt: Money, delivery_commission_pct: Rate, delivery_packaging_kzt: Money, delivery_fixed_kzt: Money,
             target_remainder_kzt: Money = '0', user=Depends(current), db=Depends(get_db)):
        if request.state.auth.kind != 'web':
            reject('NATIVE_STOCK_UNSUPPORTED', 'Use the web cost workflow.', 403)
        roles(user, 'admin', 'manager', 'warehouse', 'analyst')
        branch_access(db, user, branch_id)
        actor, context = _actor(db, user, branch_id)
        org = actor.organization_id
        target_date = date.fromisoformat(day(recipe_date))
        synthetic = context['data_origin'] == 'SYNTHETIC'
        today = date.fromisoformat(DEMO_TARGET) if synthetic else business_clock(context)[1]
        if target_date > (today if synthetic else today + timedelta(days=1)):
            reject('COST_DATE_OUT_OF_RANGE', 'Choose an eligible recipe date.')
        if context['currency'] != 'KZT':
            reject('CHANNEL_CURRENCY_UNSUPPORTED', 'This scenario supports KZT only.', 409)
        key = natural_key('meals', {'meal_id':meal_id})
        meal = db.scalar(select(Record.data).where(Record.organization_id == org, Record.kind == 'meals', Record.natural_key == key))
        if meal is None:
            reject('CHANNEL_MEAL_NOT_FOUND', 'The selected menu item is unavailable.', 404)
        ensure_rows(context, [meal])
        active = db.scalar(select(RecipeActivation).where(RecipeActivation.organization_id == org,
            RecipeActivation.branch_id == branch_id, RecipeActivation.meal_id == meal_id,
            RecipeActivation.effective_date <= recipe_date).order_by(RecipeActivation.effective_date.desc()).limit(1))
        cutoff = min(target_date, today).isoformat()
        recipe = _frozen_recipe(active, context) if active else None
        ingredients, subtotal, cost = [], None, None
        status = 'invalid_recipe' if active else 'missing_recipe'
        if recipe:
            prices = receipt_price_state(db, org, branch_id, cutoff, context)
            ingredients, subtotal = price_recipe_portions(recipe, 1, prices)
            for row in ingredients:
                proof = (prices.get(row['ingredient_id']) or {}) if row['receipt_id'] else {}
                row.update(source_reference=proof.get('source_reference'), supplier_invoice_number=proof.get('supplier_invoice_number'),
                           receipt_basis=proof.get('receipt_basis'))
            status = 'incomplete_prices'
            if all(row['price_status'] == 'known' for row in ingredients):
                status, cost = 'complete', subtotal
        target = Fraction(target_remainder_kzt)
        return dict(branch_id=branch_id, meal_id=meal_id, meal_name=meal.get('meal_name') or meal_id,
            recipe_date=recipe_date, price_as_of=cutoff, data_origin=context['data_origin'], usage_mode=context['usage_mode'],
            currency='KZT', recipe_version=active.recipe_version if active else None, activation_id=active.id if active else None,
            recipe_effective_date=active.effective_date if active else None, cost_status=status, ingredients=ingredients,
            known_ingredient_subtotal_kzt=_rounded(subtotal) if subtotal is not None else None,
            ingredient_cost_kzt=_rounded(cost) if cost is not None else None, target_remainder_kzt=_rounded(target),
            channels=[channel_result('hall', hall_price_kzt, hall_commission_pct, hall_packaging_kzt, hall_fixed_kzt, cost, target),
                      channel_result('delivery', delivery_price_kzt, delivery_commission_pct, delivery_packaging_kzt,
                                     delivery_fixed_kzt, cost, target)])
