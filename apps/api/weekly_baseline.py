"""Paired observed-sales errors for an issued forecast and its frozen sale exactly one week earlier."""

from collections import Counter
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Annotated, Literal, NamedTuple
from zoneinfo import ZoneInfo

from fastapi import Depends, Query
from pydantic import BaseModel
from sqlalchemy import Text, and_, cast, func, select
from sqlalchemy.orm import Session

from .data_policy import DEMO_TARGET, business_clock
from .day_finalization import (
    FinalizationError,
    capture_finalization_dependency,
    finalization_was_valid_at,
    validate_finalization_dependency,
)
from .db import DayClosure, DayFinalization, Forecast, Job, Record, User
from .engine import _hash, replay_forecast_sales, validate_calculation_context
from .forecast_review import _fact_status, _finalization_timing, _instant, _number
from .importing import natural_key
from .lineage import VERSION, row_digest
from .meal_reservations import source_context
from .procurement_overlap import PublicSource
from .production import SourceId, reject
from .sales_comparison import natural_number

MAX_CANDIDATES = 32
MAX_DOCUMENT_CHARS = 32_000_000
MAX_PERIOD_CHARS = 128_000_000
MAX_PERIOD_SEALS = 2_048
MAX_MEALS = 500


class Pair(BaseModel):
    meal_id: str
    meal_name: str | None
    actual_units: int
    model_point: float
    baseline_units: int
    model_absolute_error: float
    baseline_absolute_error: int


class MissingMeal(BaseModel):
    meal_id: str
    reason: str


class Day(BaseModel):
    date: date
    baseline_date: date
    forecast_id: str | None
    issued_at: str | None
    status: Literal['compared', 'excluded']
    reason: str | None
    rows: list[Pair]
    exclusions: list[MissingMeal]


class Summary(BaseModel):
    pairs: int
    meal_count: int
    day_count: int
    model_mae: float | None
    baseline_mae: float | None
    mae_difference: float | None
    model_better_days: int
    baseline_better_days: int
    tied_days: int


class Exclusions(BaseModel):
    reason: str
    days: int
    meal_days: int


class WeeklyBaseline(BaseModel):
    method: Literal['issued_vs_week_ago_v1']
    branch_id: str
    data_origin: str
    usage_mode: str
    source: PublicSource | None
    timezone: str
    date_from: date
    date_to: date
    mode: Literal['prospective', 'synthetic_replay']
    status: Literal['available', 'no_pairs']
    summary: Summary
    days: list[Day]
    exclusions: list[Exclusions]


class Excluded(Exception):
    """A calendar day cannot support the paired comparison."""


class IssuedForecast(NamedTuple):
    requested_at: datetime
    forecast_id: str
    job_id: str
    issued_at: datetime


def issued(db, org, branch, day, cutoff, real):
    # Rank by the time of the request before inspecting any sales or prediction errors.
    # A damaged selected run is reported as such; no better-looking alternative is substituted.
    scope = (
        Forecast.organization_id == org,
        Forecast.branch_id == branch,
        Forecast.result['target_date'].as_string() == day,
    )
    query = (
        select(Forecast.id, Forecast.created_at, Job.id, Job.created_at, Job.finished_at)
        .outerjoin(
            Job,
            and_(
                Job.organization_id == org,
                Job.branch_id == branch,
                Job.kind == 'forecast',
                Job.status == 'succeeded',
                Job.result_id == Forecast.id,
            ),
        )
        .where(*scope)
        .limit(MAX_CANDIDATES + 1)
    )
    headers = list(db.execute(query))
    if not headers:
        raise Excluded('no_forecast')
    if len(headers) > MAX_CANDIDATES:
        raise Excluded('comparison_limit')
    seen = set()
    eligible = []
    for forecast_id, published, job_id, created, finished in headers:
        if forecast_id in seen:
            raise Excluded('snapshot_unverified')
        seen.add(forecast_id)
        times = [_instant(s) for s in (created, finished, published)]
        if not job_id or None in times or times[0] > min(times[1:]):
            continue
        if not real or max(times) < cutoff:
            eligible.append(IssuedForecast(times[0], forecast_id, job_id, max(times[1:])))
    if not eligible:
        raise Excluded('forecast_not_prior' if real else 'snapshot_unverified')
    return max(eligible)


def frozen_rows(db, org, branch, target, candidate, context, budget):
    forecast_id, job_id = candidate.forecast_id, candidate.job_id
    day, origin, week = (
        target.isoformat(),
        (target - timedelta(days=1)).isoformat(),
        (target - timedelta(days=7)).isoformat(),
    )
    size = db.execute(
        select(func.length(cast(Forecast.result, Text)), func.length(cast(Job.snapshot, Text)))
        .select_from(Forecast)
        .join(
            Job,
            and_(
                Job.id == job_id,
                Job.result_id == Forecast.id,
                Job.organization_id == org,
                Job.branch_id == branch,
            ),
        )
        .where(Forecast.id == forecast_id, Forecast.organization_id == org, Forecast.branch_id == branch)
    ).one()
    chars = sum(size)
    if chars > MAX_DOCUMENT_CHARS or chars > budget['characters']:
        raise Excluded('comparison_limit')
    budget['characters'] -= chars
    forecast, job = db.get(Forecast, forecast_id), db.get(Job, job_id)
    result, snapshot = forecast.result, job.snapshot
    execution = result.get('execution_context') if isinstance(result, dict) else None
    if (
        not isinstance(snapshot, dict)
        or not isinstance(execution, dict)
        or execution != snapshot.get('execution_context')
        or any(execution.get(k) != v for k, v in context.items())
        or execution.get('organization_id') != org
        or execution.get('branch_id') != branch
        or result.get('branch_id') != branch
        or execution.get('target_date') != day
        or result.get('target_date') != day
        or execution.get('origin') != origin
        or result.get('origin') != origin
        or result.get('data_origin') != context['data_origin']
    ):
        raise Excluded('forecast_context_unverified')
    try:
        validate_calculation_context(execution, branch, origin=origin, target_date=day)
        if (
            context['data_origin'] == 'REAL'
            and _instant(execution['as_of_utc']) > candidate.requested_at
        ):
            raise Excluded('forecast_context_unverified')
    except (KeyError, TypeError, ValueError):
        raise Excluded('forecast_context_unverified') from None
    sales = snapshot.get('sales')
    lineage = result.get('input_lineage')
    if (
        not isinstance(sales, list)
        or not isinstance(lineage, dict)
        or lineage != snapshot.get('input_lineage')
        or lineage.get('version') != VERSION
        or lineage.get('organization_id') != org
        or lineage.get('complete') is not True
        or not isinstance(lineage.get('records'), list)
        or not isinstance(lineage.get('selectors'), list)
    ):
        raise Excluded('snapshot_unverified')
    try:
        if any(
            not isinstance(r, dict)
            or r.get('branch_id') != branch
            or r.get('data_origin') != context['data_origin']
            or not isinstance(r.get('meal_id'), str)
            or not isinstance(r.get('date'), str)
            or r['date'] > origin
            for r in sales
        ):
            raise Excluded('snapshot_unverified')
        sales, history = replay_forecast_sales(
            sales, branch, date.fromisoformat(origin), job.payload, result['metadata'], execution
        )
        if _hash(history) != result['metadata']['data_hash']:
            raise Excluded('snapshot_unverified')
    except (KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
        raise Excluded('snapshot_unverified') from None
    predictions = result.get('predictions')
    if not isinstance(predictions, list) or not predictions:
        raise Excluded('snapshot_unverified')
    if len(predictions) > MAX_MEALS:
        raise Excluded('comparison_limit')
    points = {}
    for r in predictions:
        if not isinstance(r, dict) or not isinstance(r.get('meal_id'), str) or r['meal_id'] in points:
            raise Excluded('snapshot_unverified')
        points[r['meal_id']] = _number(r.get('point_forecast'))

    previous = {r['meal_id']: r for r in sales if r['date'] == week and r.get('meal_id') in points}
    previous = verified_snapshot_rows(previous, lineage, branch, origin)
    if context['data_origin'] == 'REAL':
        previous = signed_previous_week(
            db, org, branch, forecast, job, candidate, target, week, context, lineage, previous, budget
        )
    catalogue = snapshot.get('meals')
    names = (
        {
            r['meal_id']: r['meal_name']
            for r in catalogue
            if isinstance(r, dict)
            and isinstance(r.get('meal_id'), str)
            and r['meal_id'] in points
            and r.get('data_origin') == context['data_origin']
            and isinstance(r.get('meal_name'), str)
        }
        if isinstance(catalogue, list)
        else {}
    )
    return points, previous, names


def verified_snapshot_rows(previous, lineage, branch, origin):
    keys = {natural_key('daily_sales', r) for r in previous.values()}
    hashes = {}
    for entry in lineage['records']:
        if (
            isinstance(entry, dict)
            and entry.get('kind') == 'daily_sales'
            and entry.get('branch_id') == branch
            and isinstance(entry.get('natural_key'), str)
            and entry['natural_key'] in keys
        ):
            key = entry['natural_key']
            hashes[key] = entry.get('row_sha256') if key not in hashes else None
    selected = set()
    for sel in lineage['selectors']:
        if (
            isinstance(sel, dict)
            and sel.get('kind') == 'daily_sales'
            and sel.get('branch_id') == branch
            and sel.get('date_lte') == origin
            and isinstance(sel.get('natural_keys'), list)
        ):
            selected.update(key for key in sel['natural_keys'] if isinstance(key, str) and key in keys)
    verified = {}
    for meal, row in previous.items():
        key = natural_key('daily_sales', row)
        try:
            if key in selected and hashes.get(key) == row_digest(row):
                verified[meal] = row
        except (ValueError, TypeError):
            continue
    return verified


def signed_previous_week(
    db, org, branch, forecast, job, candidate, target, week, context, lineage, previous, budget
):
    dependencies = lineage.get('day_finalizations', [])
    if not isinstance(dependencies, list):
        raise Excluded('snapshot_unverified')
    if len(dependencies) > budget['seals']:
        raise Excluded('comparison_limit')
    budget['seals'] -= len(dependencies)
    cutoff = datetime.combine(target, time.min, ZoneInfo(context['timezone'])).astimezone(UTC)
    try:
        if not _finalization_timing(db, org, branch, forecast, job, cutoff)['valid']:
            raise Excluded('forecast_not_prior')
    except (KeyError, ValueError, TypeError, AttributeError):
        raise Excluded('snapshot_unverified') from None
    # Bind the previous week's source and flags to its then-active immutable signed closure.
    weekly = [e for e in dependencies if isinstance(e, dict) and e.get('business_date') == week]
    if len(weekly) != 1 or not previous:
        return {}
    dep = weekly[0]
    try:
        validate_finalization_dependency(
            db, org, branch, dep, as_of_utc=candidate.requested_at.isoformat(), require_current=False
        )
        bound = db.get(DayFinalization, dep['id'])
        if bound.source_context != context or not finalization_was_valid_at(
            db, org, branch, dep, cutoff.isoformat()
        ):
            return {}
        sealed = {
            r['meal_id']: r
            for r in bound.sealed_sales
            if r['branch_id'] == branch and r['date'] == week and r['data_origin'] == 'REAL'
        }
        return {
            m: r for m, r in previous.items() if m in sealed and row_digest(r) == row_digest(sealed[m])
        }
    except (FinalizationError, KeyError, TypeError, ValueError):
        return {}


def target_rows(db, org, branch, day, context):
    closure = db.get(DayClosure, (org, branch, day))
    if closure is None or closure.status != 'closed' or closure.data_origin != context['data_origin']:
        raise Excluded('target_not_confirmed')
    if context['data_origin'] == 'REAL':
        try:
            capture_finalization_dependency(db, org, branch, day)
        except FinalizationError:
            raise Excluded('target_not_confirmed') from None
    if not isinstance(closure.lines, list) or len(closure.lines) > MAX_MEALS:
        raise Excluded('comparison_limit')
    rows = list(
        db.scalars(
            select(Record)
            .where(
                Record.organization_id == org,
                Record.branch_id == branch,
                Record.kind == 'daily_sales',
                Record.data['date'].as_string() == day,
            )
            .limit(MAX_MEALS + 1)
        )
    )
    if len(rows) > MAX_MEALS:
        raise Excluded('comparison_limit')
    if any(not isinstance(r.data, dict) or not isinstance(r.data.get('meal_id'), str) for r in rows):
        raise Excluded('target_incomplete')
    records = {r.data['meal_id']: r for r in rows}
    if (
        len(records) != len(rows)
        or any(
            r.data.get('branch_id') != branch or r.data.get('data_origin') != context['data_origin']
            for r in rows
        )
        or any(not isinstance(r, dict) or not isinstance(r.get('meal_id'), str) for r in closure.lines)
    ):
        raise Excluded('target_incomplete')
    lines = {r['meal_id']: r for r in closure.lines}
    if len(lines) != len(closure.lines):
        raise Excluded('target_incomplete')
    try:
        status = {
            m: _fact_status(closure, lines.get(m, {}), records.get(m))
            for m in lines.keys() | records.keys()
        }
    except (ValueError, TypeError):
        raise Excluded('target_incomplete') from None
    if not status or any(value not in ('closed', 'not_offered') for value in status.values()):
        raise Excluded('target_incomplete')
    return {m: records[m].data if closure.is_open == 1 and status[m] == 'closed' else {} for m in status}


def observed(row, side):
    if row is None:
        return None, side + '_unverified'
    if not row:
        return None, side + '_not_offered'
    opened, available, sold, stockout = [
        natural_number(row.get(k))
        for k in ('is_open', 'available_portions', 'units_sold', 'stockout_flag')
    ]
    if (
        opened not in (0, 1)
        or stockout not in (0, 1)
        or available is None
        or sold is None
        or sold > available
    ):
        return None, side + '_unverified'
    if not opened or not available:
        if sold or stockout or (not opened and available):
            return None, side + '_unverified'
        return None, side + '_not_offered'
    if stockout:
        return None, side + '_stockout'
    return sold, None


def compare_day(db, org, branch, target, context, budget):
    day = target.isoformat()
    evidence = {
        'date': day,
        'baseline_date': (target - timedelta(days=7)).isoformat(),
        'status': 'excluded',
        'reason': None,
        'forecast_id': None,
        'issued_at': None,
        'rows': [],
        'exclusions': [],
    }
    try:
        cutoff = datetime.combine(
            target, time.min, ZoneInfo(context.get('timezone') or 'UTC')
        ).astimezone(UTC)
        candidate = issued(db, org, branch, day, cutoff, context['data_origin'] == 'REAL')
        actual = target_rows(db, org, branch, day, context)
        points, previous, names = frozen_rows(db, org, branch, target, candidate, context, budget)
        evidence.update(forecast_id=candidate.forecast_id, issued_at=candidate.issued_at.isoformat())
        if points.keys() - actual.keys():
            raise Excluded('target_incomplete')
        for meal in sorted(points.keys() | actual.keys()):
            truth, reason = observed(actual.get(meal), 'target')
            point = points.get(meal)
            baseline, prior_reason = observed(previous.get(meal), 'baseline')
            reason = reason or ('model_point_unverified' if point is None else prior_reason)
            if reason:
                evidence['exclusions'].append({'meal_id': meal, 'reason': reason})
                continue
            error = abs(Decimal(str(point)) - truth)
            evidence['rows'].append(
                {
                    'meal_id': meal,
                    'meal_name': names.get(meal),
                    'actual_units': truth,
                    'model_point': point,
                    'baseline_units': baseline,
                    'model_absolute_error': error,
                    'baseline_absolute_error': abs(baseline - truth),
                }
            )
        if not evidence['rows']:
            raise Excluded('no_eligible_meals')
        evidence['status'] = 'compared'
    except Excluded as exc:
        evidence['reason'] = str(exc)
    return evidence


def summarize(days):
    meals = set()
    pairs = used = model_wins = rule_wins = ties = 0
    model_total = Decimal(0)
    rule_total = 0
    omitted_days, omitted_meals = Counter(), Counter()
    for day in days:
        if day['reason']:
            omitted_days[day['reason']] += 1
        omitted_meals.update(e['reason'] for e in day['exclusions'])
        rows = day['rows']
        if not rows:
            continue
        model = sum(r['model_absolute_error'] for r in rows)
        rule = sum(r['baseline_absolute_error'] for r in rows)
        pairs += len(rows)
        used += 1
        meals.update(r['meal_id'] for r in rows)
        model_total += model
        rule_total += rule
        if model < rule:
            model_wins += 1
        elif model > rule:
            rule_wins += 1
        else:
            ties += 1
    return (
        {
            'pairs': pairs,
            'meal_count': len(meals),
            'day_count': used,
            'model_mae': float(model_total / pairs) if pairs else None,
            'baseline_mae': rule_total / pairs if pairs else None,
            'mae_difference': float((model_total - rule_total) / pairs) if pairs else None,
            'model_better_days': model_wins,
            'baseline_better_days': rule_wins,
            'tied_days': ties,
        },
        [
            {'reason': r, 'days': omitted_days[r], 'meal_days': omitted_meals[r]}
            for r in sorted(omitted_days.keys() | omitted_meals.keys())
        ],
    )


def register_weekly_baseline(app, *, current, get_db, roles, branch_access):
    def read_snapshot(db: Annotated[Session, Depends(get_db)]):
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db

    @app.get('/api/v1/forecast-review/weekly-baseline', response_model=WeeklyBaseline)
    def read(
        branch_id: SourceId,
        db: Annotated[Session, Depends(read_snapshot)],
        user: Annotated[User, Depends(current)],
        days: Annotated[int, Query(ge=1, le=28)] = 7,
        end_date: date | None = None,
    ):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        org = user.organization_id
        context = source_context(db, org, branch_id)
        today = (
            date.fromisoformat(DEMO_TARGET)
            if context['data_origin'] == 'SYNTHETIC'
            else business_clock(context)[1]
        )
        latest = db.scalar(
            select(func.max(DayClosure.business_date)).where(
                DayClosure.organization_id == org,
                DayClosure.branch_id == branch_id,
                DayClosure.status == 'closed',
                DayClosure.business_date <= today.isoformat(),
            )
        )
        end = end_date or (date.fromisoformat(latest) if latest else today)
        if end > today or end.toordinal() < days + 7:
            reject('WEEKLY_BASELINE_RANGE', 'Выберите завершившийся период до сегодняшнего дня.', 422)
        start = end - timedelta(days=days - 1)
        budget = {'characters': MAX_PERIOD_CHARS, 'seals': MAX_PERIOD_SEALS}
        calendar = [
            compare_day(db, org, branch_id, start + timedelta(days=n), context, budget)
            for n in range(days)
        ]
        summary, exclusions = summarize(calendar)
        source = context['source']
        return {
            'method': 'issued_vs_week_ago_v1',
            'branch_id': branch_id,
            'timezone': context.get('timezone') or 'UTC',
            'data_origin': context['data_origin'],
            'usage_mode': context['usage_mode'],
            'source': {k: source[k] for k in PublicSource.model_fields} if source else None,
            'date_from': start,
            'date_to': end,
            'mode': 'synthetic_replay' if context['data_origin'] == 'SYNTHETIC' else 'prospective',
            'status': 'available' if summary['pairs'] else 'no_pairs',
            'summary': summary,
            'days': calendar,
            'exclusions': exclusions,
        }
