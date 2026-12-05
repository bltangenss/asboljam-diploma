"""Read-only ingredient picking for one saved shift, from a single database snapshot."""
from datetime import date, timedelta
from decimal import Decimal, localcontext

from fastapi import Depends, HTTPException, Query, Request
from sqlalchemy import or_, select

from . import stock_service as journal
from .data_policy import DEMO_TARGET, DataPolicyError, business_clock
from .db import DayClosure, DayFinalization, Forecast, ProductionPlan, RecipeActivation, WorkingPlanSelection, now
from .meal_reservations import SourceId
from .production import digest, forecast_context, reject, require_fresh, validate_production_binding
from .stock import StockError, decimal_text, recipe_requirements, reconciliation, replay
from .stock_recipes import resolve_recipes


def allocate(requirements, stock, ingredients, target):
    """Aggregate demand is already rounded once per ingredient. No mixing kg and L."""
    lots = {}
    for lot in stock.values():
        if lot['expiry_date'] >= target and Decimal(lot['on_hand_qty']) > 0:
            lots.setdefault((lot['ingredient_id'], lot['unit']), []).append(lot)
    result = []
    with localcontext() as precision:
        precision.prec = 50
        for requirement in requirements:
            ingredient, unit = requirement['ingredient_id'], requirement['unit']
            required = Decimal(requirement['gross_required'])
            remaining, available = required, Decimal(0)
            picks = []
            for lot in sorted(lots.get((ingredient, unit), []), key=lambda r: (r['expiry_date'], r['lot_id'])):
                balance = Decimal(lot['on_hand_qty'])
                available += balance
                if remaining:
                    amount = min(remaining, balance)
                    picks.append(dict(lot_id=lot['lot_id'], expiry_date=lot['expiry_date'],
                                      on_hand_qty=lot['on_hand_qty'], pick_qty=decimal_text(amount)))
                    remaining -= amount
            result.append(dict(**requirement, ingredient_name=ingredients[ingredient].get('ingredient_name') or ingredient,
                               available_qty=decimal_text(available), pick_qty=decimal_text(required-remaining),
                               short_qty=decimal_text(remaining), lots=picks))
    return result


def overlapping_usage(movements, meals):
    reversed_ids = {r['reverses_id'] for r in movements if r['kind'] == 'reversal'}
    for row in movements:
        if row['kind'] != 'recipe_usage' or row['id'] in reversed_ids:
            continue
        evidence = (row.get('recipe_evidence') or {}).get('rows')
        if (not isinstance(evidence, list) or not evidence
                or any(not isinstance(r, dict) or not isinstance(r.get('meal_id'), str) or r['meal_id'] in meals for r in evidence)):
            return True
    return False


def picklist(db, user, branch, plan_id, working_version=None):
    actor, context = journal._actor(db, user, branch)
    org = actor.organization_id
    plan = db.scalar(select(ProductionPlan).filter_by(organization_id=org, branch_id=branch, id=plan_id))
    if plan is None:
        reject('PICKLIST_PLAN_NOT_FOUND', 'План в этом филиале не найден.', 404)
    target = plan.target_date
    today = DEMO_TARGET if context['data_origin']=='SYNTHETIC' else business_clock(context)[1].isoformat()
    report = dict(plan_id=plan.id, branch_id=branch, target_date=target, business_today=today, name=plan.document.get('name'),
                  data_origin=context['data_origin'], usage_mode=context['usage_mode'], checked_at=now(),
                  status='unavailable', reason=None, rows=[], meals=[], source=None)
    def unavailable(reason, **details):
        return report | dict(reason=reason, **details)

    if target != today:
        return unavailable('outside_business_day')
    if working_version is not None:
        selection = db.scalar(select(WorkingPlanSelection).filter_by(organization_id=org, branch_id=branch, target_date=target)
                              .order_by(WorkingPlanSelection.version.desc()).limit(1))
        if selection is None or selection.version != working_version or selection.production_plan_id != plan.id:
            return unavailable('working_plan_changed')
    day = dict(organization_id=org, branch_id=branch, business_date=target)
    if db.scalar(select(or_(select(DayClosure.version).filter_by(**day,status='closed').exists(),
                            select(DayFinalization.id).filter_by(**day,revoked_at=None).exists()))):
        return unavailable('day_closed')
    forecast = db.get(Forecast, plan.forecast_id)
    if not forecast:
        return unavailable('plan_changed')
    try:
        validate_production_binding(plan, forecast, branch)
        frozen = forecast_context(db, org, forecast)
        if plan.document.get('execution_context') != frozen:
            return unavailable('plan_changed')
        require_fresh(db, org, plan.input_lineage)
        require_fresh(db, org, forecast.result.get('input_lineage'))
    except HTTPException as error:
        if error.status_code in (409, 422):
            return unavailable('plan_changed')
        raise
    except DataPolicyError as error:
        if error.status == 409:
            return unavailable('plan_changed')
        raise
    portions = {r['meal_id']: r['portions'] for r in plan.document['portions'] if r['portions'] > 0}
    report['meals'] = [dict(meal_id=r['meal_id'], meal_name=r.get('meal_name') or r['meal_id'], portions=r['portions'])
                       for r in plan.document['portions'] if r['meal_id'] in portions]
    if not portions:
        return report | dict(status='empty')
    try:
        resolved = resolve_recipes(db, org, branch, target, list(portions))
        requirements, recipe_evidence = recipe_requirements(resolved['recipes'], resolved['ingredients'], portions, resolved['versions'])
    except StockError as error:
        if error.code == 'STOCK_RECIPE_NOT_ACTIVE':
            active_ids = set(db.scalars(select(RecipeActivation.meal_id).where(RecipeActivation.organization_id==org,
                RecipeActivation.branch_id==branch, RecipeActivation.meal_id.in_(portions), RecipeActivation.effective_date<=target).distinct()))
            return unavailable('recipes_unverified', missing_meals=[m for m in report['meals'] if m['meal_id'] not in active_ids])
        if error.code == 'STOCK_QUANTITY_INVALID':
            return unavailable('quantity_unsupported')
        if error.status in (409, 422):
            return unavailable('recipes_unverified')
        raise
    ledger = journal._ledger(db, org, branch, required=False)
    if not ledger:
        return unavailable('journal_missing')
    anchors = journal._anchors(db, ledger)
    history = journal._history(db, ledger, anchors)
    if ledger.baseline_date > target or (history and history[-1]['business_date'] > target) or (anchors and anchors[-1].count_date > target):
        return unavailable('journal_outside_cutoff')
    anchor = journal._selected_anchor(anchors, target)
    freshness = journal._freshness(db, ledger, context, anchor)
    if freshness['effective_freshness'] != 'unchanged' or freshness['context_freshness'] != 'unchanged':
        return unavailable('opening_changed')
    try:
        _, counted, count_lineage = journal._snapshot(db, org, branch, target, context, journal._ingredients(db, org, context))
    except StockError as error:
        if error.code == 'STOCK_BASELINE_REQUIRED':
            return unavailable('count_missing')
        raise
    opening, _ = journal._position(ledger, history, target, anchors)
    result = reconciliation(opening, counted, baseline_date=anchor.count_date if anchor else ledger.baseline_date, target_date=target)
    if result['status'] != 'matched':
        return unavailable('count_mismatch')
    known = {lot['ingredient_id'] for lot in counted.values()}
    missing = sorted({r['ingredient_id'] for r in requirements} - known)
    if missing:
        return unavailable('ingredients_uncounted', missing_ingredients=[
            dict(ingredient_id=i, ingredient_name=resolved['ingredients'][i].get('ingredient_name') or i) for i in missing])
    same_day = [r for r in history if r['business_date'] == target]
    if overlapping_usage(same_day, portions):
        return unavailable('usage_already_posted')
    after, _ = replay(opening, same_day, baseline_date=target, target_date=(date.fromisoformat(target)+timedelta(days=1)).isoformat(),
                      ingredients=journal._frozen_catalog(ledger, history, anchors), starting_sequence=len(history)-len(same_day))
    rows = allocate(requirements, after, resolved['ingredients'], target)
    evidence = dict(plan_sha256=digest(plan.document), recipes_sha256=resolved['fingerprint'], counted_sha256=digest(count_lineage),
                    ledger_id=ledger.id, journal_version=ledger.version, through_sequence=len(history),
                    anchor_id=anchor.id if anchor else None, position_sha256=digest(journal._rows(after)))
    evidence['fingerprint'] = digest(dict(branch_id=branch, organization_id=org, target_date=target, **evidence))
    for meal in report['meals']:
        meal['recipe_version'] = resolved['versions'][meal['meal_id']]
    # Keep the dated, captured recipe norms in plain decimal notation even for
    # one billionth kg/L. The warehouse arithmetic has already used these rows.
    for line in recipe_evidence['rows']:
        for field in ('net_qty_per_portion','yield_factor'):
            line[field] = decimal_text(Decimal(line[field]))
    return report | dict(status='shortage' if any(r['short_qty']!='0' for r in rows) else 'ready',
                         rows=rows, source=evidence, recipe_evidence=recipe_evidence)


def register_kitchen_picklist(app, *, current, get_db, roles, branch_access):
    def read_snapshot(db=Depends(get_db)):
        # Establish isolation before the authentication dependency's first SELECT.
        # In sqlite3 legacy transaction mode SELECT alone does not begin a snapshot.
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level':'REPEATABLE READ'})
        return db

    @app.get('/api/v1/production-plans/{plan_id}/picklist')
    def get_picklist(plan_id: SourceId, branch_id: SourceId, request: Request,
                     working_version: int | None=Query(None,ge=1), db=Depends(read_snapshot), user=Depends(current)):
        if request.state.auth.kind != 'web':
            reject('WEB_SESSION_REQUIRED', 'Откройте лист отбора в веб-кабинете.', 403)
        roles(user, 'admin', 'manager', 'warehouse', 'analyst')
        branch_access(db, user, branch_id)
        return picklist(db, user, branch_id, plan_id, working_version)
