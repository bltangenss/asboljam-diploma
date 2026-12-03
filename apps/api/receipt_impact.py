"""Reprice a fixed recipe at a particular receipt boundary in the stock journal."""
from collections import defaultdict
from fractions import Fraction

from sqlalchemy import select

from .cost_insights import _rounded
from .data_policy import ensure_rows
from .db import RecipeActivation, StockMovement, StockReceiptPrice
from .importing import rows_for
from .purchase_prices import _price_map, receipt_price_state, source_fields
from .stock import quantity, reject
from .stock_recipes import resolve_recipes
from .stock_service import _actor, _ledger


def _selected_prices(entries, evidence):
    prices = _price_map(evidence)
    by_ingredient = defaultdict(list)
    for entry in entries:
        ingredient_id = entry['ingredient_id']
        by_ingredient[ingredient_id].append((entry['unit'], prices.get((ingredient_id, entry['lot_id']))))
    selected = {}
    for ingredient_id, observations in by_ingredient.items():
        prices_seen = set(observations)
        known = {(unit, price) for unit, price in prices_seen if price is not None}
        reason = None
        if len(known) > 1:
            reason = 'ambiguous_receipt_price'
        elif len(known) != len(prices_seen) or not known:
            reason = 'missing_receipt_price'
        unit, price = next(iter(known)) if known and reason is None else (observations[0][0], None)
        selected[ingredient_id] = dict(unit=unit, unit_cost_kzt=price, reason=reason)
    return selected


def _recipes(db, org, branch, cutoff, meal_ids, context):
    active = set(db.scalars(select(RecipeActivation.meal_id).where(
        RecipeActivation.organization_id == org, RecipeActivation.branch_id == branch,
        RecipeActivation.effective_date <= cutoff))).intersection(meal_ids)
    recipes = defaultdict(list)
    if active:
        # Match the ordinary cost screen: never fill gaps in dated recipes from an undated CSV.
        mode = 'dated_activations'
        ids = sorted(active)
        for start in range(0, len(ids), 500):
            resolved = resolve_recipes(db, org, branch, cutoff, ids[start:start + 500])
            for row in resolved['recipes']:
                recipes[row['meal_id']].append(row)
    else:
        mode = 'canonical_csv'
        rows = rows_for(db, org, 'recipes')
        ensure_rows(context, rows)
        for row in rows:
            recipes[row['meal_id']].append(row)
    return mode, recipes


def _gross(row, ingredient):
    if ingredient is None:
        return None
    unit = ingredient['unit']
    if unit not in {'kg', 'L'} or row.get('unit', unit) != unit:
        reject('STOCK_UNIT_MISMATCH', 'The recipe unit differs from the ingredient unit.', 409)
    net = quantity(row['net_qty_per_portion'], positive=True, allow_zero=False)
    yield_factor = quantity(row.get('captured_yield_factor', ingredient['yield_factor']),
                            positive=True, allow_zero=False)
    if yield_factor > 1:
        reject('STOCK_YIELD_INVALID', 'Recipe yield is greater than one.', 409)
    return Fraction(net) / Fraction(yield_factor)


def _unit_cost(evidence, unit):
    if evidence is None or evidence['unit_cost_kzt'] is None or unit is None:
        return None
    if unit != evidence['unit']:
        reject('STOCK_UNIT_MISMATCH', 'The invoice and recipe use different units.', 409)
    return Fraction(evidence['unit_cost_kzt'])


def _assess_meal(meal, recipe, ingredients, selected, before):
    ids = [row['ingredient_id'] for row in recipe]
    versions = {row['recipe_version'] for row in recipe}
    affected = sorted(set(ids).intersection(selected))
    result = dict(meal_id=meal['meal_id'], meal_name=meal.get('meal_name'),
        recipe_version=None, affected_ingredient_ids=affected, before_cost_kzt=None,
        after_cost_kzt=None, delta_cost_kzt=None, known_affected_delta_kzt=None,
        missing_comparison_ids=[], component_changes=[], status='no_comparison', reason=None)
    if len(versions) != 1 or len(set(ids)) != len(ids):
        result.update(missing_comparison_ids=affected, reason='ambiguous_recipe')
        return result
    result['recipe_version'] = next(iter(versions))
    before_total = after_total = Fraction(0)
    comparable = []
    before_complete = after_complete = True
    reasons = set()
    for row in sorted(recipe, key=lambda r: r['ingredient_id']):
        ingredient_id = row['ingredient_id']
        ingredient = ingredients.get(ingredient_id)
        gross = _gross(row, ingredient)
        unit = ingredient['unit'] if ingredient else None
        old = before.get(ingredient_id)
        new = selected.get(ingredient_id, old)
        old_price, new_price = _unit_cost(old, unit), _unit_cost(new, unit)
        if old_price is None:
            before_complete = False
        else:
            before_total += gross * old_price
        if new_price is None:
            after_complete = False
        else:
            after_total += gross * new_price
        if ingredient_id not in selected:
            continue
        reason = selected[ingredient_id]['reason']
        if gross is None:
            reason = 'incomplete_recipe_cost'
        elif old_price is None and reason is None:
            reason = 'ambiguous_receipt_price' if ingredient_id in before else 'missing_receipt_price'
        change = None
        if reason is None:
            change = gross * (new_price - old_price)
            comparable.append(change)
        else:
            reasons.add(reason)
            result['missing_comparison_ids'].append(ingredient_id)
        result['component_changes'].append(dict(ingredient_id=ingredient_id,
            ingredient_name=ingredient.get('ingredient_name') if ingredient else None, unit=unit,
            before_unit_cost_kzt=old['unit_cost_kzt'] if old else None,
            prior_movement_id=old['movement_id'] if old else None,
            prior_source_reference=old['source_reference'] if old else None,
            prior_supplier_invoice_number=old.get('supplier_invoice_number') if old else None,
            after_unit_cost_kzt=selected[ingredient_id]['unit_cost_kzt'],
            gross_qty_per_portion=_rounded(gross, 9) if gross is not None else None,
            delta_per_portion_kzt=_rounded(change, 9) if change is not None else None,
            reason=reason))
    result['before_cost_kzt'] = _rounded(before_total) if before_complete else None
    result['after_cost_kzt'] = _rounded(after_total) if after_complete else None
    if comparable:
        result['known_affected_delta_kzt'] = _rounded(sum(comparable))
    if before_complete and after_complete:
        result.update(delta_cost_kzt=_rounded(after_total - before_total), status='complete')
    else:
        result['status'] = 'partial' if comparable else 'no_comparison'
        result['reason'] = next((code for code in ('ambiguous_receipt_price', 'missing_receipt_price')
                                 if code in reasons), 'incomplete_recipe_cost')
    return result


def receipt_impact(db, user, branch_id, movement_id):
    actor, context = _actor(db, user, branch_id)
    organization = actor.organization_id
    ledger = _ledger(db, organization, branch_id, required=False)
    scope = (StockMovement.organization_id == organization, StockMovement.branch_id == branch_id)
    movement = db.scalar(select(StockMovement).where(*scope, StockMovement.id == movement_id))
    if ledger is None or movement is None or movement.ledger_id != ledger.id:
        reject('STOCK_MOVEMENT_NOT_FOUND', 'This receipt is unavailable in the selected warehouse.', 404)
    if movement.kind != 'receipt':
        reject('STOCK_RECEIPT_REQUIRED', 'Choose a receipt to see its ingredient cost impact.')
    evidence = db.get(StockReceiptPrice, movement_id)
    before = receipt_price_state(db, organization, branch_id, movement.business_date, context,
                                 through_sequence=movement.sequence - 1)
    selected = _selected_prices(movement.entries, evidence)
    meals = sorted(rows_for(db, organization, 'meals'), key=lambda r: r['meal_id'])
    ingredients = {r['ingredient_id']: r for r in rows_for(db, organization, 'ingredients')}
    ensure_rows(context, meals + list(ingredients.values()))
    mode, recipes = _recipes(db, organization, branch_id, movement.business_date,
                             {r['meal_id'] for r in meals}, context)
    items = []
    unavailable = 0
    for meal in meals:
        recipe = recipes.get(meal['meal_id'])
        if not recipe:
            unavailable += 1
        elif any(row['ingredient_id'] in selected for row in recipe):
            items.append(_assess_meal(meal, recipe, ingredients, selected, before))
    reverse = db.scalar(select(StockMovement).where(*scope, StockMovement.ledger_id == ledger.id,
        StockMovement.kind == 'reversal', StockMovement.reverses_id == movement.id))
    return dict(branch_id=branch_id, movement_id=movement.id, business_date=movement.business_date,
        sequence=movement.sequence, source_reference=movement.source_reference,
        **source_fields(evidence.receipt_basis if evidence else None, movement.source_reference,
                        evidence.supplier_invoice_number if evidence else None),
        supplier_name=evidence.supplier_name if evidence else None, currency=context['currency'],
        data_origin=context['data_origin'], usage_mode=context['usage_mode'],
        status='reversed' if reverse else 'posted',
        reversal=dict(movement_id=reverse.id, business_date=reverse.business_date,
                      source_reference=reverse.source_reference) if reverse else None,
        recipe_mode=mode, unavailable_recipe_meals=unavailable, items=items)
