"""Current workday conditions and per-user read receipts, never business approvals.

GET has no side effects. Stable keys include the condition's evidence, so refreshing a
page cannot create duplicates. Resolved conditions disappear; a changed condition is
new evidence, not a previously dismissed warning. Demo dates never follow the clock.
"""
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import hashlib
import json
import uuid
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .data_policy import DEMO_ORIGIN, DEMO_TARGET, business_clock, policy_context
from .day_close import completeness, sales_rows
from .day_finalization import FinalizationError, capture_finalization_dependency, current_finalization
from .db import DayClosure, Forecast, NotificationReceipt, Plan, RecipeActivation, Record, now
from .importing import rows_for
from .lineage import canonical_row, input_freshness
from .stock import StockError
from .stock_recipes import resolve_recipes
from .workday_history import history_for_workday


def _hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


def workday_tasks(db, user, branch_id):
    context = policy_context(db, user.organization_id)
    synthetic = context['data_origin'] == 'SYNTHETIC'
    instant, business_day = (None, date.fromisoformat(DEMO_TARGET)) if synthetic else business_clock(context)
    close_day = business_day if synthetic else business_day - timedelta(days=1)
    target = business_day.isoformat()
    origin = DEMO_ORIGIN if synthetic else close_day.isoformat()
    finalization = None
    blocked_finalization = None
    if not synthetic:
        known_finalization = current_finalization(db, user.organization_id, branch_id, business_day.isoformat())
        try:
            finalization = capture_finalization_dependency(db, user.organization_id, branch_id,
                business_day.isoformat(), as_of_utc=instant.isoformat())
        except FinalizationError as exc:
            if known_finalization is not None:
                blocked_finalization = exc.code
        if finalization:
            close_day, origin = business_day, business_day.isoformat()
            target = (business_day + timedelta(days=1)).isoformat()
    planning_context = {'origin': origin, 'target_date': target,
        'finalization_id': finalization['id'] if finalization else None,
        'mode': 'service_end_declared' if finalization else 'calendar_elapsed'}
    expires_at = None if synthetic else datetime.combine(business_day + timedelta(days=1), time.min,
        ZoneInfo(context['timezone'])).astimezone(timezone.utc).isoformat()
    org = user.organization_id
    menu = rows_for(db, org, 'meals')
    meal_ids = {str(row['meal_id']) for row in menu}
    sales = db.scalars(select(Record.data).where(Record.organization_id == org, Record.kind == 'daily_sales',
        Record.branch_id == branch_id, Record.data['date'].as_string() == close_day.isoformat()))
    facts = {str(row['meal_id']): row for row in sales}
    closure = db.get(DayClosure, (org, branch_id, close_day.isoformat()))
    closure_status = closure.status if closure else 'missing'
    if closure and closure.status == 'closed':
        complete = completeness(closure, menu)
        expected = sales_rows(closure, menu, context['data_origin']) if complete['complete'] else []
        # Extra rows (for example a POS correction of "not offered") also require review.
        if closure.is_open == 0:
            # Current menu prices are not evidence that a closed day's zero sales changed.
            expected = [{key: value for key, value in row.items() if key != 'price_kzt'} for row in expected]
            compared = {meal: {key: value for key, value in row.items() if key != 'price_kzt'} for meal, row in facts.items()}
        else:
            compared = facts
        if not complete['complete'] or {str(row['meal_id']): canonical_row(row) for row in expected} != {
                meal: canonical_row(row) for meal, row in compared.items()}:
            closure_status = 'changed'
    coverage = history_for_workday(db, org, branch_id, origin)
    observed = {item['meal_id'] for item in coverage['meals']}
    history_ready = bool(meal_ids) and meal_ids <= observed and all(item['status'] == 'ready' for item in coverage['meals'])
    forecast = db.scalar(select(Forecast).where(Forecast.organization_id == org,
        Forecast.branch_id == branch_id, Forecast.result['target_date'].as_string() == target)
        .order_by(Forecast.created_at.desc(), Forecast.id.desc()).limit(1))
    freshness_cache = {}
    fresh = input_freshness(db, org, forecast.result.get('input_lineage'), state_cache=freshness_cache) if forecast else 'missing'
    relevant_dates = {target, business_day.isoformat()}
    affected_target = (business_day + timedelta(days=1)).isoformat() if blocked_finalization else None
    if affected_target:
        relevant_dates.add(affected_target)
    plans = list(db.scalars(select(Plan).where(Plan.organization_id == org, Plan.branch_id == branch_id,
        Plan.result['target_date'].as_string().in_(relevant_dates))
        .order_by(Plan.created_at.desc(), Plan.id.desc())))
    recipe_status = 'available'
    active = db.scalar(select(RecipeActivation.id).where(RecipeActivation.organization_id == org,
        RecipeActivation.branch_id == branch_id, RecipeActivation.effective_date <= target).limit(1))
    if active and meal_ids:
        try:
            recipes = resolve_recipes(db, org, branch_id, target, meal_ids)['recipes']
        except StockError:
            recipe_status = 'incomplete'
            recipes = []
    else:
        recipes = rows_for(db, org, 'recipes')
    grouped = {meal: set() for meal in meal_ids}
    required = set()
    for row in recipes:
        meal = str(row['meal_id'])
        if meal in meal_ids:
            grouped[meal].add(row['recipe_version'])
            required.add(str(row['ingredient_id']))
    missing_recipes = sorted(meal for meal, versions in grouped.items() if len(versions) != 1)
    if not meal_ids or missing_recipes:
        recipe_status = 'incomplete'
    inventory_dates = {target, business_day.isoformat()}
    snapshots = {day: [] for day in inventory_dates}
    for lot in db.scalars(select(Record.data).where(Record.organization_id == org, Record.kind == 'inventory_lots',
            Record.branch_id == branch_id, Record.data['snapshot_date'].as_string().in_(inventory_dates))):
        snapshots[lot['snapshot_date']].append(lot)
    lots = snapshots[target]
    missing_stock = sorted(required - {str(row['ingredient_id']) for row in lots})
    stock_status = 'available' if lots and not missing_stock else 'incomplete'
    readiness = {
        'sales': {'status': 'complete' if closure_status == 'closed' else 'unconfirmed', 'date': close_day.isoformat(), 'rows': len(facts)},
        'closure': {'status': closure_status, 'date': close_day.isoformat(), 'version': closure.version if closure else 0},
        'history': {'status': 'available' if history_ready else 'incomplete', **coverage, 'missing_meal_ids': sorted(meal_ids - observed)},
        'recipes': {'status': recipe_status, 'date': target, 'missing_meal_ids': missing_recipes},
        'inventory': {'status': stock_status, 'date': target, 'missing_ingredient_ids': missing_stock},
        'forecast': {'status': fresh, 'id': forecast.id if forecast else None, 'date': target},
    }
    items = []

    def add(code, priority, url, details, evidence=None, day=target):
        key = _hash([org, branch_id, day, code, evidence if evidence is not None else details])
        items.append({'id': key, 'code': code, 'priority': priority, 'branch_id': branch_id,
                      'business_date': day, 'action_url': url, 'details': details,
                      'viewed': False, 'expires_at': expires_at})

    if closure_status != 'closed':
        add('DAY_NEEDS_CLOSE', 1, '/day-close?date=' + close_day.isoformat(), readiness['closure'],
            [readiness['closure'], _hash(facts)], close_day.isoformat())
    if blocked_finalization:
        today_closure = db.get(DayClosure, (org, branch_id, business_day.isoformat()))
        details = {'status': today_closure.status if today_closure else 'missing', 'date': business_day.isoformat(),
            'version': today_closure.version if today_closure else 0, 'finalization_status': blocked_finalization}
        add('DAY_NEEDS_CLOSE', 1, '/day-close?date=' + business_day.isoformat(), details, day=business_day.isoformat())
        affected = db.scalar(select(Forecast).where(Forecast.organization_id == org,
            Forecast.branch_id == branch_id, Forecast.result['target_date'].as_string() == affected_target)
            .order_by(Forecast.created_at.desc(), Forecast.id.desc()).limit(1))
        if affected:
            affected_freshness = input_freshness(db, org, affected.result.get('input_lineage'), state_cache=freshness_cache)
            if affected_freshness != 'unchanged':
                add('FORECAST_STALE', 1, '/forecasts/' + affected.id, {'freshness': affected_freshness},
                    [affected.id, affected_freshness], day=affected_target)
    if not history_ready:
        add('HISTORY_INCOMPLETE', 1, '/sales', {'required_days': coverage['required_days'],
            'ready_meals': coverage['ready_meals'], 'total_meals': len(meal_ids)}, readiness['history'])
    if recipe_status != 'available':
        add('RECIPES_INCOMPLETE', 1, '/recipes', readiness['recipes'])
    if stock_status != 'available':
        add('INVENTORY_INCOMPLETE', 1, '/inventory', readiness['inventory'])
    if forecast and fresh != 'unchanged':
        add('FORECAST_STALE', 1, '/forecasts/' + forecast.id, {'freshness': fresh}, [forecast.id, fresh])
    for plan in plans:
        if plan.status == 'rejected' or (plan.status != 'ready' and plan.result.get('shortage_count', 0) <= 0):
            continue
        plan_freshness = input_freshness(db, org, plan.result.get('input_lineage'), state_cache=freshness_cache)
        plan_day = plan.result.get('target_date', target)
        if plan.status == 'ready':
            add('PROCUREMENT_NEEDS_DECISION', 2, '/procurement/' + plan.id,
                {'plan_id': plan.id, 'freshness': plan_freshness}, [plan.id, plan.version, plan_freshness], day=plan_day)
        if plan.status != 'rejected' and plan.result.get('shortage_count', 0) > 0:
            add('PROCUREMENT_SHORTAGE', 3, '/procurement/' + plan.id,
                {'count': plan.result['shortage_count'], 'freshness': plan_freshness}, [plan.id, plan.version, plan_freshness], day=plan_day)
    operational_lots = snapshots[business_day.isoformat()]
    expiring = [row for row in operational_lots if row['expiry_date'] <= (business_day + timedelta(days=2)).isoformat()
                and Decimal(row['on_hand_qty']) > 0]
    if expiring:
        counted_on = business_day.isoformat()
        expired = sum(row['expiry_date'] < counted_on for row in expiring)
        due_today = sum(row['expiry_date'] == counted_on for row in expiring)
        link = '/expiry-actions?' + urlencode({'branch_id': branch_id, 'snapshot_date': counted_on})
        add('LOTS_EXPIRING', 4, link, {'count': len(expiring), 'snapshot_date': counted_on,
            'expired_count': expired, 'due_today_count': due_today, 'due_next_two_days_count': len(expiring) - expired - due_today},
            sorted((row['ingredient_id'], row['lot_id'], row['expiry_date'], row['on_hand_qty']) for row in expiring), day=business_day.isoformat())
    if forecast and fresh == 'unchanged':
        add('FORECAST_READY', 5, '/forecasts/' + forecast.id, {'forecast_id': forecast.id}, forecast.id)
    keys = [item['id'] for item in items]
    receipt_query = select(NotificationReceipt.notification_key).where(
        NotificationReceipt.organization_id == org, NotificationReceipt.branch_id == branch_id,
        NotificationReceipt.user_id == user.id)
    viewed = set()
    for offset in range(0, len(keys), 500):
        viewed.update(db.scalars(receipt_query.where(NotificationReceipt.notification_key.in_(keys[offset:offset+500]))))
    for item in items:
        item['viewed'] = item['id'] in viewed
    return {'branch_id': branch_id, 'business_date': business_day.isoformat(), 'planning_context': planning_context, 'data_origin': context['data_origin'],
            'usage_mode': context['usage_mode'], 'items': sorted(items, key=lambda item: (item['priority'], item['code'])),
            'readiness': readiness, 'readiness_notice': 'Data availability is not model confidence or permission to approve procurement.'}


class ViewedInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: str = Field(min_length=1, max_length=64)


def register_workday_task_routes(app, *, current, get_db, roles, branch_access, fail):
    def read_snapshot(db=Depends(get_db)):
        # Sales facts and their calendar summary must describe the same committed history.
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db

    @app.get('/api/v1/workday-tasks')
    def task_list(branch_id: str, db=Depends(read_snapshot), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst');branch_access(db, user, branch_id)
        return workday_tasks(db, user, branch_id)

    @app.post('/api/v1/workday-tasks/{notification_id}/view')
    def mark_viewed(notification_id: str, data: ViewedInput, user=Depends(current), db=Depends(get_db)):
        roles(user, 'admin', 'manager', 'analyst');branch_access(db, user, data.branch_id)
        if not any(item['id'] == notification_id for item in workday_tasks(db, user, data.branch_id)['items']):
            fail('NOT_FOUND', 'Тапсырма өзекті емес немесе табылмады.', 404)
        conditions = (NotificationReceipt.organization_id == user.organization_id,
            NotificationReceipt.branch_id == data.branch_id, NotificationReceipt.user_id == user.id,
            NotificationReceipt.notification_key == notification_id)
        old = db.scalar(select(NotificationReceipt).where(*conditions))
        if not old:
            db.add(NotificationReceipt(id=uuid.uuid4().hex, organization_id=user.organization_id,
                branch_id=data.branch_id, user_id=user.id, notification_key=notification_id, viewed_at=now()))
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                if db.scalar(select(NotificationReceipt).where(*conditions)) is None:
                    raise
        return {'id': notification_id, 'viewed': True}
