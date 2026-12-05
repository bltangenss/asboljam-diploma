"""Staff counts of explicitly requested, unserved portions in archived branch shifts."""
from datetime import date

from fastapi import Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select

from .data_policy import DataPolicyError, policy_context
from .day_close import TIME, DayCloseError, day_policy
from .day_finalization import _closure_document, _digest
from .db import DayClosure, DayFinalization, Record
from .importing import natural_key
from .kitchen_losses import MAX_REPORT_DAYS, kitchen_report_snapshot
from .kitchen_loss_comparison import ComparisonSource
from .stock_service import public_context


class StockoutObservation(BaseModel):
    business_date: date
    closure_version: int
    unserved_portions: int | None
    units_sold: int | None = None
    stockout_time: str | None = None
    replenished_time: str | None = None
    recorded_interval_minutes: int | None = None


class StockoutMeal(BaseModel):
    meal_id: str
    meal_name: str | None
    stockout_days: int
    counted_cases: int
    zero_cases: int
    unknown_cases: int
    unserved_from_counted: int | None
    observations: list[StockoutObservation]


class StockoutCoverage(BaseModel):
    calendar_days: int
    closed_service_days: int
    closed_without_service_days: int
    draft_days: int
    missing_days: int
    excluded_closed_days: int
    distinct_stockout_days: int


class StockoutTotals(BaseModel):
    cases: int
    counted_cases: int
    zero_cases: int
    unknown_cases: int
    unserved_from_counted: int | None


class UnservedReport(BaseModel):
    branch_id: str
    date_from: date
    date_to: date
    meal_id: str | None = None
    before_plan_date: date | None = None
    data_origin: str
    usage_mode: str
    source: ComparisonSource | None
    coverage: StockoutCoverage
    totals: StockoutTotals
    meals: list[StockoutMeal]
    total_meals: int
    cursor: int
    limit: int
    next_cursor: int | None


def _recorded_clock(value):
    return value if isinstance(value, str) and value.isascii() and TIME.fullmatch(value) else None


def _recorded_timing(line):
    start = _recorded_clock(line.get('stockout_time'))
    end = _recorded_clock(line.get('replenished_time'))
    if start is None and end is None:
        return {}
    interval = None
    if start is not None and end is not None and start <= end:
        interval = (int(end[:2]) - int(start[:2])) * 60 + int(end[3:]) - int(start[3:])
    return dict(stockout_time=start, replenished_time=end, recorded_interval_minutes=interval)


def _stockouts(lines, *, include_sales=False):
    """Return one observation per distinct dish, or None if the archived day is ambiguous."""
    if not isinstance(lines, list) or not 1 <= len(lines) <= 1000:
        return None
    seen, observations = set(), []
    for line in lines:
        if not isinstance(line, dict):
            return None
        meal = line.get('meal_id')
        if not isinstance(meal, str) or not meal or meal in seen:
            return None
        seen.add(meal)
        stockout, count = line.get('stockout_flag'), line.get('unserved_portions')
        if line.get('state') == 'not_offered' and stockout is None and count is None:
            continue
        if line.get('state') != 'sold' or type(stockout) is not int or stockout not in (0, 1):
            return None
        if count is not None and (not stockout or type(count) is not int or not 0 <= count <= 1_000_000_000):
            return None
        if stockout:
            observation = dict(unserved_portions=count, **_recorded_timing(line))
            if include_sales:
                sold = line.get('units_sold')
                observation['units_sold'] = sold if type(sold) is int and 0 <= sold <= 1_000_000_000 else None
            observations.append((meal, observation))
    return observations


def _meal_names(db, org, origin, ids):
    if not ids:
        return {}
    keys = [natural_key('meals', {'meal_id': meal_id}) for meal_id in ids]
    rows = db.scalars(select(Record.data).where(Record.organization_id == org, Record.kind == 'meals',
                                                Record.data['data_origin'].as_string() == origin,
                                                Record.natural_key.in_(keys)))
    return {row['meal_id']: row.get('meal_name') for row in rows}


def _current_signature(closure, version, signed_hash, signed_closure, signed_source, revoked, context):
    if revoked is not None or version != closure.version or signed_source != context:
        return False
    try:
        return signed_hash == _digest(signed_closure) == _digest(_closure_document(closure))
    except (TypeError, ValueError):
        return False


def unserved_report(db, org, branch, start, end, cursor, limit, *, meal_id=None, before_plan_date=None):
    days = (end - start).days + 1
    if not 1 <= days <= MAX_REPORT_DAYS:
        raise DayCloseError('KITCHEN_REPORT_RANGE', 'Кезең 1–93 күн болуы керек.', 422)
    context = policy_context(db, org)
    policy = day_policy(db, org)
    if end > policy['editable_until']:
        raise DayCloseError('BUSINESS_DATE_IN_FUTURE', 'Бұл күн әлі келген жоқ.', 422)
    if before_plan_date is not None:
        last = min(before_plan_date.toordinal() - 1, policy['editable_until'].toordinal())
        if meal_id is None or end.toordinal() != last or days != 28:
            raise DayCloseError('KITCHEN_REPORT_RANGE', 'Жоспарға дейінгі қолжетімді 28 күнді және тағамды таңдаңыз.', 422)
    source = context.get('source')
    if source and source['branch_id'] != branch:
        raise DayCloseError('SOURCE_BRANCH_MISMATCH', 'Бөлімше дерек көзіне сәйкес келмейді.', 409)

    closed = DayClosure
    signed = DayFinalization
    first_day, last_day = start.isoformat(), end.isoformat()
    latest = (select(signed.business_date, func.max(signed.closure_version).label('version'))
              .where(signed.organization_id == org, signed.branch_id == branch,
                     signed.business_date.between(first_day, last_day)).group_by(signed.business_date).subquery())
    statement = select(closed, signed.closure_version, signed.closure_sha256, signed.sealed_closure,
                       signed.source_context, signed.revoked_at).outerjoin(latest, latest.c.business_date == closed.business_date).outerjoin(
        signed, (signed.organization_id == closed.organization_id) & (signed.branch_id == closed.branch_id)
        & (signed.business_date == closed.business_date) & (signed.closure_version == latest.c.version)
    ).where(closed.organization_id == org, closed.branch_id == branch,
            closed.business_date.between(first_day, last_day)).order_by(closed.business_date.desc())
    coverage = dict(calendar_days=days, closed_service_days=0, closed_without_service_days=0, draft_days=0,
                    missing_days=days, excluded_closed_days=0, distinct_stockout_days=0)
    by_meal = {}
    cases, counted, zeros, portions = 0, 0, 0, 0
    for closure, version, signed_hash, signed_closure, signed_source, revoked in db.execute(statement.execution_options(yield_per=8)):
        coverage['missing_days'] -= 1
        if closure.status != 'closed':
            coverage['draft_days'] += 1
            continue
        if (closure.data_origin != context['data_origin'] or closure.is_open not in (0, 1)
                or context['data_origin'] == 'REAL' and not _current_signature(
                    closure, version, signed_hash, signed_closure, signed_source, revoked, context)):
            coverage['excluded_closed_days'] += 1
            continue
        if closure.is_open == 0:
            coverage['closed_without_service_days'] += 1
            continue
        observations = _stockouts(closure.lines, include_sales=before_plan_date is not None)
        if observations is None:
            coverage['excluded_closed_days'] += 1
            continue
        if meal_id is not None:
            observations = [(dish, fact) for dish, fact in observations if dish == meal_id]
        coverage['closed_service_days'] += 1
        if observations:
            coverage['distinct_stockout_days'] += 1
        for dish_id, fact in observations:
            meal = by_meal.setdefault(dish_id, dict(meal_id=dish_id, counted_cases=0, zero_cases=0, observations=[],
                                                    unserved_from_counted=None))
            meal['observations'].append(dict(business_date=closure.business_date, closure_version=closure.version, **fact))
            cases += 1
            value = fact['unserved_portions']
            if value is not None:
                meal['counted_cases'] += 1
                meal['unserved_from_counted'] = (meal['unserved_from_counted'] or 0) + value
                counted += 1
                portions += value
                if value == 0:
                    meal['zero_cases'] += 1
                    zeros += 1
    ranked = sorted(by_meal.values(), key=lambda row: (-len(row['observations']), row['meal_id']))
    page = ranked[cursor:cursor+limit]
    names = _meal_names(db, org, context['data_origin'], [row['meal_id'] for row in page])
    for row in page:
        observations = row['observations']
        row.update(meal_name=names.get(row['meal_id']), stockout_days=len(observations),
                   unknown_cases=len(observations) - row['counted_cases'])
    return dict(branch_id=branch, date_from=start.isoformat(), date_to=end.isoformat(),
                **({'meal_id': meal_id} if meal_id is not None else {}),
                **({'before_plan_date': before_plan_date} if before_plan_date is not None else {}),
                data_origin=context['data_origin'], usage_mode=context['usage_mode'], source=public_context(context)['source'],
                coverage=coverage, totals=dict(cases=cases, counted_cases=counted, zero_cases=zeros, unknown_cases=cases-counted,
                                               unserved_from_counted=portions if counted else None),
                meals=page, total_meals=len(ranked), cursor=cursor, limit=limit,
                next_cursor=cursor+limit if cursor+limit<len(ranked) else None)


def register_unserved_report(app, *, current, get_db, roles, branch_access, fail):
    @app.get('/api/v1/kitchen-losses/unserved', response_model=UnservedReport, response_model_exclude_unset=True)
    def unserved_portions(branch_id: str, date_from: date, date_to: date,
                          cursor: int = Query(0, ge=0, le=100000), limit: int = Query(25, ge=1, le=50),
                          meal_id: str | None = Query(None, pattern=r'^[A-Za-z0-9_-]{1,64}$'),
                          before_plan_date: date | None = None,
                          db=Depends(kitchen_report_snapshot(get_db)), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        try:
            return unserved_report(db, user.organization_id, branch_id, date_from, date_to, cursor, limit,
                                   meal_id=meal_id, before_plan_date=before_plan_date)
        except (DayCloseError, DataPolicyError) as exc:
            fail(exc.code, exc.message, exc.status)
