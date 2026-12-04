"""Read-only expiry review of an exact counted snapshot and existing recipes.

Counts are never carried forward to another day. Recipe links identify ingredient
usage only, not a feasible joint cooking plan. Expired lots have no usage links.
"""
from datetime import date, timedelta
from decimal import Decimal, localcontext
from typing import Annotated

from fastapi import Depends, Query, Request

from .data_policy import DEMO_TARGET, business_clock, ensure_rows, metadata
from .importing import rows_for
from .stock import StockError, day, decimal_text, opening_state, quantity, reject
from .stock_recipes import activation_recipe_rows, active_on_date
from .stock_service import _actor, _ledger, reconcile


def _recipe_links(db, organization_id, branch_id, snapshot_date, context, ingredients):
    meals = sorted(rows_for(db, organization_id, 'meals'), key=lambda row: row['meal_id'])
    csv_rows = rows_for(db, organization_id, 'recipes')
    ensure_rows(context, meals + csv_rows)
    # Read current menu evidence only. Chunking keeps large menus within SQL bind limits.
    active = {}
    for start in range(0, len(meals), 500):
        meal_ids = [row['meal_id'] for row in meals[start:start + 500]]
        active.update(active_on_date(db, organization_id, branch_id, snapshot_date, meal_ids))
    mode = 'dated_activations' if active else 'canonical_csv'
    csv_by_meal = {}
    if mode == 'canonical_csv':
        for row in csv_rows:
            csv_by_meal.setdefault(row['meal_id'], []).append(row)
    links, issues, linked_meals = {}, [], 0
    for meal in meals:
        meal_id = meal['meal_id']
        try:
            if mode == 'dated_activations':
                recipe = activation_recipe_rows(active[meal_id], context, ingredients) if meal_id in active else []
            else:
                recipe = csv_by_meal.get(meal_id, [])
            if not recipe:
                issues.append({'meal_id': meal_id, 'code': 'MISSING_RECIPE'})
                continue
            versions = {row['recipe_version'] for row in recipe}
            if len(versions) != 1 or len({row['ingredient_id'] for row in recipe}) != len(recipe):
                issues.append({'meal_id': meal_id, 'code': 'AMBIGUOUS_RECIPE'})
                continue
            for row in recipe:
                ingredient = ingredients.get(row['ingredient_id'])
                if ingredient is None:
                    reject('STOCK_INGREDIENT_UNKNOWN', 'Recipe ingredient is absent from the catalog.', 409)
                if ingredient['unit'] not in {'kg', 'L'} or row.get('unit', ingredient['unit']) != ingredient['unit']:
                    reject('STOCK_UNIT_MISMATCH', 'Recipe units must match without conversion.', 409)
                quantity(row['net_qty_per_portion'], positive=True, allow_zero=False)
                yield_factor = quantity(row.get('captured_yield_factor', ingredient['yield_factor']), positive=True, allow_zero=False)
                if yield_factor > 1:
                    reject('STOCK_YIELD_INVALID', 'Recipe yield must be at most one.', 409)
            reference = {'meal_id': meal_id, 'meal_name': meal.get('meal_name'),
                         'recipe_version': next(iter(versions)), 'recipe_source': mode}
            for row in recipe:
                links.setdefault(row['ingredient_id'], []).append(reference)
            linked_meals += 1
        except StockError as exc:
            issues.append({'meal_id': meal_id, 'code': exc.code})
    return links, {'mode': mode, 'total_meals': len(meals), 'linked_meals': linked_meals,
                   'unavailable_meals': len(issues)}, issues


def expiry_actions(db, user, branch_id, snapshot_date, window_days=2):
    actor, context = _actor(db, user, branch_id)
    day(snapshot_date)
    if type(window_days) is not int or not 0 <= window_days <= 14:
        reject('EXPIRY_WINDOW_INVALID', 'Choose an expiry window from zero to fourteen days.')
    counted_day = date.fromisoformat(snapshot_date)
    reference_day = date.fromisoformat(DEMO_TARGET) if context['data_origin'] == 'SYNTHETIC' else business_clock(context)[1]
    if context['data_origin'] == 'REAL' and counted_day > reference_day:
        reject('STOCK_FUTURE_DATE', 'A counted snapshot cannot be in the future.')
    try:
        end = counted_day + timedelta(days=window_days)
    except OverflowError:
        reject('STOCK_DATE_INVALID', 'The expiry window must remain within supported calendar dates.')
    ingredients = {row['ingredient_id']: row for row in rows_for(db, actor.organization_id, 'ingredients')}
    inventory = rows_for(db, actor.organization_id, 'inventory_lots', branch_id)
    ensure_rows(context, list(ingredients.values()) + inventory)
    exact = [row for row in inventory if row['snapshot_date'] == snapshot_date]
    known = {row['ingredient_id'] for row in exact}
    latest = max((row['snapshot_date'] for row in inventory), default=None)
    counted = opening_state(exact, branch_id=branch_id, snapshot_date=snapshot_date,
                            data_origin=context['data_origin'], ingredients=ingredients) if exact else {}
    age = (reference_day - counted_day).days
    snapshot = {'status': 'available' if exact else 'missing', 'latest_available_date': latest,
                'is_latest_available': latest == snapshot_date, 'lot_count': len(exact),
                'known_ingredient_count': len(known), 'catalog_ingredient_count': len(ingredients),
                'missing_ingredient_ids': sorted(set(ingredients) - known), 'age_days': age,
                'temporal_status': 'reference_day' if age == 0 else 'historical_snapshot' if age > 0 else 'future_scenario'}
    ledger = _ledger(db, actor.organization_id, branch_id, required=False)
    journal = {'status': 'not_opened', 'ledger_id': None, 'version': None,
               'effective_freshness': 'unknown', 'context_freshness': 'unknown', 'difference_count': None}
    if ledger is not None:
        journal.update(ledger_id=ledger.id, version=ledger.version)
        if snapshot_date < ledger.baseline_date:
            journal['status'] = 'before_baseline'
        else:
            checked = reconcile(db, actor, branch_id=branch_id, count_date=snapshot_date)
            journal.update(status=checked['status'], effective_freshness=checked['effective_freshness'],
                           context_freshness=checked['context_freshness'],
                           difference_count=sum(row['status'] != 'matched' for row in checked['lines']))
    links, recipe_coverage, recipe_issues = _recipe_links(db, actor.organization_id, branch_id, snapshot_date, context, ingredients)
    near, expired, unit_totals = [], [], {}
    summary = {'near_expiry_lots': 0, 'expired_lots': 0, 'later_expiry_lots': 0, 'zero_quantity_lots': 0}
    with localcontext() as arithmetic:
        arithmetic.prec = 50
        for row in counted.values():
            qty = quantity(row['on_hand_qty'], positive=True)
            unit = row['unit']
            total = unit_totals.setdefault(unit, {'near_expiry_qty': Decimal(0), 'expired_qty': Decimal(0)})
            if qty == 0:
                summary['zero_quantity_lots'] += 1
                continue
            remaining = (date.fromisoformat(row['expiry_date']) - counted_day).days
            lot = {**row, 'ingredient_name': ingredients[row['ingredient_id']].get('ingredient_name'),
                   'days_until_expiry': remaining}
            if remaining < 0:
                expired.append(lot);total['expired_qty'] += qty
            elif row['expiry_date'] <= end.isoformat():
                near.append({**lot, 'recipes': links.get(row['ingredient_id'], [])})
                total['near_expiry_qty'] += qty
            else:
                summary['later_expiry_lots'] += 1
    summary.update(near_expiry_lots=len(near), expired_lots=len(expired))
    order = lambda row: (row['expiry_date'], row['ingredient_id'], row['lot_id'])
    warnings = []
    if not exact:
        warnings.append('COUNT_MISSING')
    if age != 0:
        warnings.append(snapshot['temporal_status'].upper())
    if snapshot['missing_ingredient_ids']:
        warnings.append('PARTIAL_INGREDIENT_COVERAGE')
    if journal['status'] in {'unresolved', 'before_baseline'}:
        warnings.append('JOURNAL_RECHECK_REQUIRED')
    return {'branch_id': branch_id, 'snapshot_date': snapshot_date, 'window_days': window_days,
            'window_end': end.isoformat(), 'business_today': reference_day.isoformat(), **metadata(db, actor.organization_id),
            'quantity_basis': 'exact_counted_snapshot', 'snapshot': snapshot, 'journal': journal,
            'actions_ready': bool(exact and age == 0 and journal['status'] in {'not_opened', 'matched'}),
            'near_expiry': sorted(near, key=order), 'expired': sorted(expired, key=order), 'summary': summary,
            'unit_totals': [{'unit': unit, **{key: decimal_text(value) for key, value in total.items()}}
                            for unit, total in sorted(unit_totals.items())],
            'recipe_coverage': recipe_coverage, 'recipe_issues': recipe_issues, 'warnings': warnings,
            'same_date_expiry_usable': True, 'joint_meal_capacity_supported': False, 'stock_posted': False}


def register_expiry_action_routes(app, *, current, get_db, roles, branch_access):
    @app.get('/api/v1/expiry-actions')
    def read_expiry_actions(request: Request,
                           branch_id: Annotated[str, Query(pattern=r'^[A-Za-z0-9_-]{1,64}$')],
                           snapshot_date: Annotated[str, Query(pattern=r'^\d{4}-\d{2}-\d{2}$')],
                           window_days: int = Query(2, ge=0, le=14), user=Depends(current), db=Depends(get_db)):
        if request.state.auth.kind != 'web':
            reject('NATIVE_STOCK_UNSUPPORTED', 'Use the web expiry review.', 403)
        roles(user, 'admin', 'manager', 'warehouse', 'analyst');branch_access(db, user, branch_id)
        return expiry_actions(db, user, branch_id, snapshot_date, window_days)
