"""Read-only, same-branch scenario for an item with little observed sales history."""
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from fractions import Fraction
import re
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import Depends
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select

from .data_policy import DEMO_TARGET, business_clock, ensure_rows
from .day_finalization import current_finalization
from .db import RecipeActivation, Record
from .meal_reservations import READ_ROLES, ServiceDate, SourceId, reject, source_context
from .stock import fingerprint


OWN_DAYS = 84
MATCH_WEEKS = 8
MIN_DAYS = 4
MAX_ANALOGS = 3
MAX_MEALS = 500
MAX_INGREDIENTS = 5000
MAX_RECIPE_ROWS = 30000
QUANTITY = re.compile(r'[0-9]{1,10}(?:\.[0-9]{1,9})?')


class Analog(BaseModel):
    meal_id: str
    meal_name: str
    similarity: float
    matched_ingredients: list[str]
    observation_days: int
    stockout_days: int
    mean_observed_sales: float | None
    eligible: bool
    reason: Literal['selected', 'outside_top_three', 'low_similarity', 'insufficient_weekdays', 'missing_recipe']


class ObservedRange(BaseModel):
    min: int
    max: int


class LaunchScenario(BaseModel):
    branch_id: str
    meal_id: str
    target_date: str
    status: Literal['estimate', 'sufficient_own_history', 'single_analog', 'insufficient_analogs', 'missing_recipe']
    method: Literal['recipe_weekday_analogs_v1']
    history_start: str
    history_end: str
    own_observation_days: int
    own_required_days: int
    analog_weeks: int
    minimum_analog_days: int
    minimum_similarity: float
    minimum_analogs: int
    candidates: list[Analog]
    estimated_observed_sales: int | None
    observed_range: ObservedRange | None
    recipe_source: Literal['canonical_csv', 'dated_activations']
    sales_basis: Literal['current_records_before_target']
    recipe_as_of_utc: str | None
    data_origin: str
    usage_mode: str
    scenario_date: str | None


def validated_recipe(recipe):
    """Reject the whole recipe when any ingredient cannot be compared safely."""
    result = {}
    for ingredient, (unit, amount) in recipe.items():
        text = str(amount)
        if unit not in {'kg', 'L'} or not QUANTITY.fullmatch(text):
            return {}
        value = Decimal(text)
        if not 0 < value <= 1_000_000_000:
            return {}
        result[ingredient] = (unit, Fraction(value))
    return result


def recipe_similarity(target, other):
    # Each ingredient contributes a dimensionless ratio. Unmatched IDs score zero.
    shared = sorted(i for i in target.keys() & other.keys() if target[i][0] == other[i][0])
    score = sum((min(target[i][1], other[i][1]) / max(target[i][1], other[i][1])
                 for i in shared), Fraction())
    return score / len(target.keys() | other.keys()), shared


def natural_number(value):
    if type(value) is int:
        return value if 0 <= value <= 1_000_000_000 else None
    if isinstance(value, str) and len(value) <= 10 and value.isascii() and value.isdigit():
        number = int(value)
        return number if number <= 1_000_000_000 else None
    return None


def observations(history, meal_id, meals, end, weekdays):
    result = defaultdict(dict)
    seen = set()
    days = {(end - timedelta(days=i)).isoformat() for i in range(1, OWN_DAYS + 1)}
    for row in history:
        item, day = row.get('meal_id'), row.get('date')
        if (item not in meals or not isinstance(day, str) or day not in days
                or (item != meal_id and day not in weekdays)):
            continue
        key = (item, day)
        if key in seen:
            result[item].pop(day, None)
            continue
        seen.add(key)
        offered, sold = natural_number(row.get('available_portions')), natural_number(row.get('units_sold'))
        if row.get('is_open') in (1, '1') and offered and sold is not None and sold <= offered:
            result[item][day] = (sold, row.get('stockout_flag') in (1, '1'))
    return result


def estimate_from_analogs(meal_id, target_date, meals, recipes, history):
    """Use only past, offered, open meal-days. Input meals/history must share a scope."""
    day = date.fromisoformat(target_date) if isinstance(target_date, str) else target_date
    start, end = (day - timedelta(days=OWN_DAYS)).isoformat(), day.isoformat()
    weekdays = {(day - timedelta(weeks=week)).isoformat() for week in range(1, MATCH_WEEKS + 1)}
    eligible_days = observations(history, meal_id, meals, day, weekdays)
    own_count = len(eligible_days[meal_id])
    result = dict(meal_id=meal_id, target_date=end, history_start=start,
                  history_end=(day - timedelta(days=1)).isoformat(), own_observation_days=own_count,
                  own_required_days=OWN_DAYS, candidates=[], estimated_observed_sales=None,
                  observed_range=None, method='recipe_weekday_analogs_v1', analog_weeks=MATCH_WEEKS,
                  minimum_analog_days=MIN_DAYS, minimum_similarity=0.5, minimum_analogs=2)
    if own_count >= OWN_DAYS:
        return dict(result, status='sufficient_own_history')
    target = validated_recipe(recipes.get(meal_id, {}))
    if not target:
        return dict(result, status='missing_recipe')
    candidates = []
    for item, name in meals.items():
        if item == meal_id:
            continue
        other = validated_recipe(recipes.get(item, {}))
        score, shared = recipe_similarity(target, other)
        values = [observation for day_key, observation in eligible_days[item].items() if day_key in weekdays]
        sales = [sold for sold, _ in values]
        mean = Fraction(sum(sales), len(sales)) if sales else None
        if not other:
            reason = 'missing_recipe'
        elif score < Fraction(1, 2):
            reason = 'low_similarity'
        elif len(sales) < MIN_DAYS:
            reason = 'insufficient_weekdays'
        else:
            reason = 'selected'
        line = dict(meal_id=item, meal_name=name, similarity=float(score), matched_ingredients=shared,
                    observation_days=len(sales), stockout_days=sum(flag for _, flag in values),
                    mean_observed_sales=None if mean is None else float(mean),
                    eligible=reason == 'selected', reason=reason)
        candidates.append((score, sales, mean, line))
    candidates.sort(key=lambda entry: (not entry[3]['eligible'], -entry[0], -len(entry[1]), entry[3]['meal_id']))
    selected = [candidate for candidate in candidates if candidate[3]['eligible']][:MAX_ANALOGS]
    for _, _, _, line in candidates[MAX_ANALOGS:]:
        if line['eligible']:
            line['reason'] = 'outside_top_three'
            line['eligible'] = False
    result['candidates'] = [line for _, _, _, line in candidates]
    if not selected:
        return dict(result, status='insufficient_analogs')
    sales = [value for _, values, _, _ in selected for value in values]
    observed_range = {'min': min(sales), 'max': max(sales)}
    if len(selected) < 2:
        return dict(result, status='single_analog', observed_range=observed_range)
    estimate = sum(score * mean for score, _, mean, _ in selected) / sum(score for score, _, _, _ in selected)
    return dict(result, status='estimate', estimated_observed_sales=int(estimate + Fraction(1, 2)),
                observed_range=observed_range)


def bounded(db, query, limit):
    rows = list(db.scalars(query.limit(limit + 1)))
    if len(rows) > limit:
        reject('MENU_LAUNCH_SCOPE_TOO_LARGE', 'Каталог превышает предел расчёта сценария.', 422)
    return rows


def catalog(db, org, kind, context, limit):
    rows = bounded(db, select(Record.data).where(Record.organization_id == org, Record.kind == kind), limit)
    ensure_rows(context, rows)
    return rows


def recipe_book(db, org, branch, target_day, context, ingredients, decision_time):
    item = RecipeActivation
    scope = (item.organization_id == org, item.branch_id == branch)
    possible = select(item.meal_id, func.max(item.effective_date).label('effective')).where(
        *scope, item.effective_date <= target_day.isoformat())
    if context['data_origin'] == 'REAL':
        possible = possible.where(item.created_at <= decision_time.isoformat())
    latest = possible.group_by(item.meal_id).subquery()
    active = bounded(db, select(item).join(latest, and_(item.meal_id == latest.c.meal_id,
        item.effective_date == latest.c.effective)).where(*scope), MAX_MEALS)
    recipes = defaultdict(dict)
    if active:
        if sum(len(row.rows) for row in active) > MAX_RECIPE_ROWS:
            reject('MENU_LAUNCH_SCOPE_TOO_LARGE', 'Слишком много строк активных рецептур.', 422)
        for entry in active:
            if entry.data_context != context or entry.snapshot_sha256 != fingerprint(entry.rows):
                reject('STOCK_RECIPE_CONTEXT_CHANGED', 'Источник или состав активной рецептуры изменился.', 409)
            for row in entry.rows:
                ingredient, unit = row['ingredient_id'], row['unit']
                if unit not in {'kg', 'L'} or ingredients.get(ingredient) != unit:
                    reject('STOCK_UNIT_MISMATCH', 'Проверьте единицу измерения ингредиента.', 409)
                if ingredient in recipes[entry.meal_id]:
                    reject('MENU_LAUNCH_RECIPE_AMBIGUOUS', 'Ингредиент повторяется в активной рецептуре.', 409)
                recipes[entry.meal_id][ingredient] = (unit, row['net_qty_per_portion'])
        return 'dated_activations', recipes
    versions = defaultdict(set)
    for row in catalog(db, org, 'recipes', context, MAX_RECIPE_ROWS):
        meal, ingredient = row['meal_id'], row['ingredient_id']
        versions[meal].add(row['recipe_version'])
        recipes[meal][ingredient] = (ingredients.get(ingredient), row['net_qty_per_portion'])
    return 'canonical_csv', {meal: recipe for meal, recipe in recipes.items() if len(versions[meal]) == 1}


def scenario(db, org, branch, meal, target, context):
    try:
        day = date.fromisoformat(target)
        start = (day - timedelta(days=OWN_DAYS)).isoformat()
    except (ValueError, OverflowError):
        reject('MENU_LAUNCH_DATE_INVALID', 'Укажите корректную календарную дату.')
    instant, today = business_clock(context)
    synthetic = context['data_origin'] == 'SYNTHETIC'
    if synthetic and target != DEMO_TARGET:
        reject('DEMO_DATE_FIXED', 'Дата запуска для демонстрационного набора фиксирована.')
    if not synthetic and day > today + timedelta(days=1):
        reject('MENU_LAUNCH_DATE_INVALID', 'Сценарий доступен по завтрашний день включительно.')
    decision_time = instant
    if not synthetic and day < today:
        decision_time = datetime.combine(day, time.min, ZoneInfo(context['timezone'])).astimezone(timezone.utc)
    meals = {row['meal_id']: row['meal_name'] for row in catalog(db, org, 'meals', context, MAX_MEALS)}
    if meal not in meals:
        reject('MENU_LAUNCH_MEAL_UNKNOWN', 'Блюдо отсутствует в доступном каталоге.', 404)
    ingredients = {row['ingredient_id']: row['unit'] for row in catalog(db, org, 'ingredients', context, MAX_INGREDIENTS)}
    source, recipes = recipe_book(db, org, branch, day, context, ingredients, decision_time)
    weekdays = [(day - timedelta(weeks=week)).isoformat() for week in range(1, MATCH_WEEKS + 1)]
    end = target
    if not synthetic and day > today:
        # An open day is incomplete; it must not push the item over the readiness threshold.
        closure = current_finalization(db, org, branch, today.isoformat())
        if not closure or not closure['active']:
            end = today.isoformat()
    # Natural key starts with the business date (ISO); the existing unique index
    # can narrow this query even when a branch has years of operational history.
    history = bounded(db, select(Record.data).where(Record.organization_id == org, Record.kind == 'daily_sales',
        Record.branch_id == branch, Record.natural_key >= f'["{start}",', Record.natural_key < f'["{end}",',
        or_(Record.data['meal_id'].as_string() == meal, Record.data['date'].as_string().in_(weekdays))),
        OWN_DAYS + MATCH_WEEKS * MAX_MEALS)
    ensure_rows(context, history)
    result = estimate_from_analogs(meal, day, meals, recipes, history)
    return dict(result, branch_id=branch, recipe_source=source, data_origin=context['data_origin'],
                usage_mode=context['usage_mode'], scenario_date=DEMO_TARGET if synthetic else None,
                sales_basis='current_records_before_target', recipe_as_of_utc=None if synthetic else decision_time.isoformat())


def register_menu_launch_routes(app, *, current, get_db, roles, branch_access):
    @app.get('/api/v1/menu-launch', response_model=LaunchScenario)
    def menu_launch(branch_id: SourceId, meal_id: SourceId, target_date: ServiceDate,
                    actor=Depends(current), db=Depends(get_db)):
        roles(actor, *READ_ROLES)
        branch_access(db, actor, branch_id)
        context = source_context(db, actor.organization_id, branch_id)
        return scenario(db, actor.organization_id, branch_id, meal_id, target_date, context)
