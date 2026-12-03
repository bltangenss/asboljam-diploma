"""Theoretical recipe consumption priced from quotations or dated receipts."""
from datetime import date, timedelta
from decimal import Decimal
from fractions import Fraction
from math import ceil
import re
from typing import Annotated, Literal

from fastapi import Depends, Query, Request
from sqlalchemy import select

from .data_policy import DEMO_TARGET, business_clock, ensure_rows, metadata
from .db import RecipeActivation
from .importing import rows_for
from .stock import day, decimal_text, quantity, reject
from .stock_recipes import resolve_recipes
from .stock_service import _actor, public_context


def _rounded(value, places=2):
    """Exact rational half-up rounding, with no intermediate float/Decimal loss."""
    sign = -1 if value < 0 else 1
    value = abs(value) * 10**places
    ticks, remainder = divmod(value.numerator, value.denominator)
    if remainder * 2 >= value.denominator:
        ticks += 1
    digits = str(ticks).zfill(places + 1)
    result = digits if not places else digits[:-places] + '.' + digits[-places:]
    return ('-' if sign < 0 and ticks else '') + result


def _integer(value):
    if type(value) is not int or not 0 <= value <= 1_000_000_000:
        reject('COST_OFFER_INVALID', 'Stored offer limits must be nonnegative bounded integers.', 409)
    return value


def _offers(rows, suppliers, ingredients):
    """One deterministic available quotation per ingredient, without ordering."""
    candidates = {}
    seen = set()
    for row in rows:
        supplier, ingredient = row['supplier_id'], row['ingredient_id']
        key = supplier, ingredient
        if key in seen:
            reject('COST_OFFER_INVALID', 'Duplicate current ingredient quotation.', 409)
        seen.add(key)
        unit_cost = quantity(row['unit_cost_kzt'], positive=True)
        pack_qty = quantity(row['pack_qty'], positive=True, allow_zero=False)
        minimum, maximum, lead = (_integer(row[field]) for field in ('min_packs', 'max_packs', 'lead_time_days'))
        if minimum > maximum:
            reject('COST_OFFER_INVALID', 'Minimum packs exceed the offer limit.', 409)
        if supplier not in suppliers or ingredient not in ingredients or lead != 0 or maximum == 0:
            continue
        candidate = dict(supplier_id=supplier, supplier_name=suppliers[supplier].get('supplier_name'),
                         unit_cost_kzt=decimal_text(unit_cost), pack_qty=decimal_text(pack_qty),
                         pack_cost_kzt=_rounded(Fraction(unit_cost) * Fraction(pack_qty)),
                         min_packs=minimum, max_packs=maximum, lead_time_days=lead)
        previous = candidates.get(ingredient)
        if previous is None or (unit_cost, supplier) < (Decimal(previous['unit_cost_kzt']), previous['supplier_id']):
            candidates[ingredient] = candidate
    return candidates


PriceBasis = Literal['current_supplier_offers', 'last_receipt']
TARGET_PERCENT_FORMAT = r'^[0-9]{1,3}(\.[0-9]{1,2})?$'


def _target_percentage(text):
    if not isinstance(text, str) or not re.fullmatch(TARGET_PERCENT_FORMAT, text):
        reject('COST_TARGET_INVALID', 'Use a percentage greater than zero and at most 100 with up to two decimals.')
    percentage = Fraction(text)
    if not 0 < percentage <= 100:
        reject('COST_TARGET_INVALID', 'The ingredient cost target must be greater than zero and at most 100%.')
    return percentage


def _target_comparison(menu_price, percentage, cost=None):
    rate = percentage / 100
    budget = Fraction(menu_price) * rate if menu_price else None
    result = dict(status='unknown', allowed_ingredient_cost_kzt=_rounded(budget) if budget is not None else None,
                  remaining_ingredient_budget_kzt=None, minimum_menu_price_kzt=None)
    if cost is None:
        return result
    # A percentage requires a strictly positive menu price, even for a zero-cost recipe.
    minimum_tiyn = max(1, ceil(cost * 100 / rate))
    result['minimum_menu_price_kzt'] = _rounded(Fraction(minimum_tiyn, 100))
    if budget is not None:
        remaining = budget - cost
        result['status'] = 'above' if remaining < 0 else 'within' if remaining > 0 else 'exact'
        result['remaining_ingredient_budget_kzt'] = _rounded(remaining)
    return result


def cost_insights(db, user, branch_id, recipe_date, price_basis: PriceBasis = 'current_supplier_offers',
                  ingredient_cost_target_pct: str | None = None):
    """Price the recipe on a chosen day; a missing input leaves the full cost unknown."""
    user, context = _actor(db, user, branch_id)
    day(recipe_date)
    target = None
    target_context = {}
    if ingredient_cost_target_pct is not None:
        target = _target_percentage(ingredient_cost_target_pct)
        if context['currency'] != 'KZT':
            reject('COST_CURRENCY_UNSUPPORTED', 'The ingredient cost target supports KZT only.', 409)
        target_context = dict(ingredient_cost_target_pct=_rounded(target), source=public_context(context)['source'])
    synthetic = context['data_origin'] == 'SYNTHETIC'
    today = date.fromisoformat(DEMO_TARGET) if synthetic else business_clock(context)[1]
    latest = today if synthetic else today + timedelta(days=1)
    receipt_cutoff = min(today.isoformat(), recipe_date)
    if date.fromisoformat(recipe_date) > latest:
        reject('COST_DATE_OUT_OF_RANGE', 'Choose a recipe date no later than the next business day (fixed demo: 2026-01-01).')
    organization = user.organization_id
    meals = sorted(rows_for(db, organization, 'meals'), key=lambda row: row['meal_id'])
    ingredients = {row['ingredient_id']: row for row in rows_for(db, organization, 'ingredients')}
    csv_recipes = rows_for(db, organization, 'recipes')
    ensure_rows(context, meals + list(ingredients.values()) + csv_recipes)
    offers, receipts = {}, {}
    if price_basis == 'current_supplier_offers':
        suppliers = {row['supplier_id']: row for row in rows_for(db, organization, 'suppliers')}
        offer_rows = rows_for(db, organization, 'supplier_offers')
        ensure_rows(context, list(suppliers.values()) + offer_rows)
        offers = _offers(offer_rows, suppliers, ingredients)
    elif price_basis == 'last_receipt':
        from .purchase_prices import latest_receipt_prices
        receipts = latest_receipt_prices(db, organization, branch_id, receipt_cutoff)
    else:
        reject('COST_PRICE_BASIS_INVALID', 'Choose a supported source of ingredient prices.')
    active_ids = set(db.scalars(select(RecipeActivation.meal_id).where(
        RecipeActivation.organization_id == organization, RecipeActivation.branch_id == branch_id,
        RecipeActivation.effective_date <= recipe_date)))
    # A branch using dated recipes never silently fills uncovered meals from CSV.
    mode = 'dated_activations' if active_ids.intersection(row['meal_id'] for row in meals) else 'canonical_csv'
    results = []
    for meal in meals:
        meal_id = meal['meal_id']
        price = quantity(meal['base_price_kzt'], positive=True)
        result = dict(meal_id=meal_id, meal_name=meal.get('meal_name'), status='missing_recipe',
                      recipe_version=None, recipe_source=mode, catalog_price_kzt=decimal_text(price),
                      estimated_ingredient_cost_kzt=None, known_ingredient_subtotal_kzt='0.00',
                      catalog_price_less_ingredients_kzt=None, ingredient_cost_share_pct=None,
                      missing_ingredient_ids=[], ingredients=[])
        if target is not None:
            result['ingredient_cost_target'] = _target_comparison(price, target)
        if mode == 'dated_activations':
            selected = resolve_recipes(db, organization, branch_id, recipe_date, [meal_id]) if meal_id in active_ids else None
            recipe = selected['recipes'] if selected else []
        else:
            recipe = [row for row in csv_recipes if row['meal_id'] == meal_id]
        if not recipe:
            results.append(result)
            continue
        versions = {row['recipe_version'] for row in recipe}
        if len(versions) != 1 or len({row['ingredient_id'] for row in recipe}) != len(recipe):
            result['status'] = 'ambiguous_recipe'
            results.append(result)
            continue
        result['recipe_version'] = next(iter(versions))
        subtotal = Fraction(0)
        for row in sorted(recipe, key=lambda item: item['ingredient_id']):
            ingredient_id = row['ingredient_id']
            ingredient = ingredients.get(ingredient_id)
            if ingredient is None:
                result['missing_ingredient_ids'].append(ingredient_id)
                continue
            if ingredient.get('unit') not in {'kg', 'L'} or row.get('unit', ingredient['unit']) != ingredient['unit']:
                reject('STOCK_UNIT_MISMATCH', 'Recipe and ingredient units must agree without conversion.', 409)
            net = quantity(row['net_qty_per_portion'], positive=True, allow_zero=False)
            yield_factor = quantity(row.get('captured_yield_factor', ingredient['yield_factor']), positive=True, allow_zero=False)
            if yield_factor > 1:
                reject('STOCK_YIELD_INVALID', 'Recipe yield must be at most one.', 409)
            gross = Fraction(net) / Fraction(yield_factor)
            offer = offers.get(ingredient_id)
            receipt = receipts.get(ingredient_id)
            if receipt and receipt['unit'] != ingredient['unit']:
                reject('STOCK_UNIT_MISMATCH', 'Receipt and recipe units must agree without conversion.', 409)
            price_source = receipt or offer
            estimated = gross * Fraction(price_source['unit_cost_kzt']) if price_source else None
            if estimated is None:
                result['missing_ingredient_ids'].append(ingredient_id)
            else:
                subtotal += estimated
            result['ingredients'].append(dict(
                ingredient_id=ingredient_id, ingredient_name=ingredient.get('ingredient_name'), unit=ingredient['unit'],
                net_qty_per_portion=decimal_text(net), yield_factor=decimal_text(yield_factor),
                gross_qty_per_portion=_rounded(gross, 9), estimated_cost_kzt=_rounded(estimated, 9) if estimated is not None else None,
                offer=offer, receipt=receipt))
        result['known_ingredient_subtotal_kzt'] = _rounded(subtotal)
        result['status'] = 'incomplete_prices' if result['missing_ingredient_ids'] else 'complete'
        if result['status'] == 'complete':
            result['estimated_ingredient_cost_kzt'] = _rounded(subtotal)
            result['catalog_price_less_ingredients_kzt'] = _rounded(Fraction(price) - subtotal)
            result['ingredient_cost_share_pct'] = _rounded(subtotal / Fraction(price) * 100) if price else None
            if target is not None:
                result['ingredient_cost_target'] = _target_comparison(price, target, subtotal)
        results.append(result)
    return dict(branch_id=branch_id, recipe_date=recipe_date, **metadata(db, organization), **target_context, currency=context['currency'],
                price_basis=price_basis, price_effective_date=None,
                receipt_cutoff=receipt_cutoff if price_basis == 'last_receipt' else None,
                historical_cost_supported=False, purchase_total_supported=False, recipe_mode=mode,
                coverage=dict(meals=len(results), costed_meals=sum(row['status'] == 'complete' for row in results),
                              missing_recipe=sum(row['status'] in {'missing_recipe', 'ambiguous_recipe'} for row in results),
                              incomplete_prices=sum(row['status'] == 'incomplete_prices' for row in results)),
                meals=results,
                exclusions=['pack_rounding_and_moq', 'budget_and_capacity', 'packaging', 'delivery_fees', 'taxes', 'labor_and_overheads'],
                rounding='meal_totals_half_up_2dp_after_exact_fraction_sum; component_estimates_half_up_9dp')


def register_cost_insight_routes(app, *, current, get_db, roles, branch_access):
    from .menu_channel import register_channel_comparison
    register_channel_comparison(app, current=current, get_db=get_db, roles=roles, branch_access=branch_access)

    @app.get('/api/v1/cost-insights')
    def read_cost_insights(request: Request,
                          branch_id: Annotated[str, Query(pattern=r'^[A-Za-z0-9_-]{1,64}$')],
                          recipe_date: Annotated[str, Query(pattern=r'^\d{4}-\d{2}-\d{2}$')],
                          price_basis: PriceBasis = 'current_supplier_offers',
                          ingredient_cost_target_pct: Annotated[str | None, Query(pattern=TARGET_PERCENT_FORMAT,
                              description='Optional manager-specified ingredient cost target, greater than zero and at most 100 percent.')] = None,
                          user=Depends(current), db=Depends(get_db)):
        if request.state.auth.kind != 'web':
            reject('NATIVE_STOCK_UNSUPPORTED', 'Use the web cost workflow.', 403)
        roles(user, 'admin', 'manager', 'warehouse', 'analyst')
        branch_access(db, user, branch_id)
        return cost_insights(db, user, branch_id, recipe_date, price_basis, ingredient_cost_target_pct)
