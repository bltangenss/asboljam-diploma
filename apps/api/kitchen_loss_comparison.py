"""Compare recorded cooked-portion waste at fixed, matched meal and weekday exposures."""

from collections import Counter, defaultdict
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal, localcontext
from itertools import zip_longest
from typing import Annotated, Literal

from fastapi import Depends
from pydantic import BaseModel, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .data_policy import DataPolicyError, policy_context
from .day_close import DayCloseError, KitchenEntry, day_policy, kitchen_completeness
from .day_finalization import _closure_document, _digest, _instant, sales_digest
from .db import DayClosure, DayFinalization, Record, User, now
from .forecast_review import _fact_status
from .production import SourceId

MAX_DAYS = 28
MAX_MEAL_DAYS = 16_000


class PeriodTotals(BaseModel):
    sold_portions: int | None
    waste_portions: int | None
    waste_per_100_sold: str | None


class Period(PeriodTotals):
    date_from: date
    date_to: date


class Rates(BaseModel):
    baseline_per_100: str | None
    comparison_per_100: str | None
    difference_per_100: str | None


class MealComparison(BaseModel):
    meal_id: str
    meal_name: str | None
    matched_meal_days: int
    common_exposure_sold: int
    baseline: PeriodTotals
    comparison: PeriodTotals
    standardized: Rates


DayStatus = Literal[
    'verified',
    'unpaired',
    'missing_closure',
    'draft',
    'no_service',
    'source_mismatch',
    'missing_seal',
    'invalid_seal',
    'inconsistent_closure',
]
Reason = Literal[
    'absent_meal',
    'not_offered',
    'missing_kitchen',
    'incomplete_kitchen',
    'stockout',
    'zero_sales',
    'sales_mismatch',
]


class Pair(BaseModel):
    baseline_date: date | None
    comparison_date: date | None
    baseline_status: DayStatus
    comparison_status: DayStatus
    matched_meal_days: int


class Exclusion(BaseModel):
    reason: Reason
    baseline: int
    comparison: int


class Coverage(BaseModel):
    calendar_pairs: int
    eligible_calendar_pairs: int
    matched_meal_days: int
    unpaired_dates: int
    excluded_meal_pairs: int


class ComparisonSource(BaseModel):
    source_id: str
    mapping_version: str
    branch_id: str
    purpose: Literal['test_fixture', 'pilot']
    version: int


class Comparison(BaseModel):
    branch_id: str
    data_origin: str
    usage_mode: str
    source: ComparisonSource | None
    method: Literal['matched_meal_weekday_v1']
    status: Literal['ready', 'no_comparable_pairs']
    baseline: Period
    comparison: Period
    common_exposure_sold: int
    standardized: Rates
    coverage: Coverage
    date_pairs: list[Pair]
    exclusions: list[Exclusion]
    meals: list[MealComparison]


def dates(first, last):
    size = (last - first).days + 1
    if not 1 <= size <= MAX_DAYS:
        raise DayCloseError('KITCHEN_COMPARISON_RANGE', 'Укажите от 1 до 28 дней в каждом периоде.', 422)
    return [first + timedelta(days=n) for n in range(size)]


def calendar_pairs(baseline, comparison):
    buckets = [defaultdict(list), defaultdict(list)]
    for source, slots in zip((baseline, comparison), buckets):
        for day in source:
            slots[day.weekday()].append(day.isoformat())
    paired = [p for weekday in range(7) for p in zip_longest(buckets[0][weekday], buckets[1][weekday])]
    return sorted(paired, key=lambda p: (p[0] is None, p[0] or '', p[1] or ''))


def latest_seals(db, org, branch, days):
    latest = (
        select(DayFinalization.business_date, func.max(DayFinalization.closure_version).label('version'))
        .where(
            DayFinalization.organization_id == org,
            DayFinalization.branch_id == branch,
            DayFinalization.business_date.in_(days),
        )
        .group_by(DayFinalization.business_date)
        .subquery()
    )
    query = (
        select(DayFinalization)
        .join(
            latest,
            (DayFinalization.business_date == latest.c.business_date)
            & (DayFinalization.closure_version == latest.c.version),
        )
        .where(DayFinalization.organization_id == org, DayFinalization.branch_id == branch)
    )
    return {seal.business_date: seal for seal in db.scalars(query)}


def inspect_day(closure, records, context, seal, instant):
    if closure is None:
        return 'missing_closure', {}
    if closure.status != 'closed':
        return 'draft', {}
    if closure.data_origin != context['data_origin']:
        return 'source_mismatch', {}
    if context['data_origin'] == 'REAL':
        if seal is None:
            return 'missing_seal', {}
        # The latest seal wins even after revocation. Validate the frozen and
        # current documents with the same digests used by the closing operation.
        if seal.source_context != context:
            return 'source_mismatch', {}
        try:
            current_sales = [r.data for r in records.values()]
            valid = (
                not seal.revoked_at
                and seal.closure_version == closure.version
                and _instant(seal.declared_at_utc) <= instant
                and seal.closure_sha256
                == _digest(seal.sealed_closure)
                == _digest(_closure_document(closure))
                and seal.sales_sha256 == sales_digest(seal.sealed_sales) == sales_digest(current_sales)
            )
        except (ValueError, KeyError, TypeError, AttributeError):
            valid = False
        if not valid:
            return 'invalid_seal', {}
    if closure.is_open == 0:
        return 'no_service', {}
    if closure.is_open != 1 or not isinstance(closure.lines, list) or not closure.lines:
        return 'inconsistent_closure', {}
    lines = {}
    for row in closure.lines:
        if (
            not isinstance(row, dict)
            or not isinstance(row.get('meal_id'), str)
            or row['meal_id'] in lines
            or row.get('state') not in ('sold', 'not_offered')
        ):
            return 'inconsistent_closure', {}
        lines[row['meal_id']] = row
    if set(records) - set(lines):
        return 'inconsistent_closure', {}
    observations = {}
    for meal, line in lines.items():
        record = records.get(meal)
        if record is not None and record.data.get('data_origin') != context['data_origin']:
            observations[meal] = 'sales_mismatch'
            continue
        fact = _fact_status(closure, line, record)
        if fact == 'not_offered':
            observations[meal] = 'not_offered'
            continue
        if fact != 'closed':
            observations[meal] = 'sales_mismatch'
            continue
        kitchen = line.get('kitchen')
        if kitchen is None:
            observations[meal] = 'missing_kitchen'
            continue
        try:
            KitchenEntry.model_validate(kitchen)
            missing, invalid = kitchen_completeness(line)
        except (ValidationError, ValueError, TypeError):
            missing, invalid = [], [True]
        sold = line.get('units_sold')
        if (
            missing
            or invalid
            or type(sold) is not int
            or not 0 <= sold <= 10**9
            or type(line.get('stockout_flag')) is not int
            or line['stockout_flag'] not in (0, 1)
        ):
            observations[meal] = 'incomplete_kitchen'
        elif line['stockout_flag'] == 1:
            observations[meal] = 'stockout'
        elif sold == 0:
            observations[meal] = 'zero_sales'
        else:
            observations[meal] = (sold, kitchen['waste_portions'])
    return 'verified', observations


def rate(value):
    rounded = value.quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
    return str(abs(rounded) if not rounded else rounded)


class Measurements:
    def __init__(self):
        self.count = 0
        self.common = 0
        self.sold = [0, 0]
        self.waste = [0, 0]
        self.weighted = [Decimal(0), Decimal(0)]

    def add(self, first, second):
        self.count += 1
        w = min(first[0], second[0])
        self.common += w
        for j, (sold, waste) in enumerate((first, second)):
            self.sold[j] += sold
            self.waste[j] += waste
            self.weighted[j] += Decimal(w * waste) / sold

    def view(self):
        periods = [
            {
                'sold_portions': self.sold[j] if self.count else None,
                'waste_portions': self.waste[j] if self.count else None,
                'waste_per_100_sold': rate(Decimal(100 * self.waste[j]) / self.sold[j])
                if self.count
                else None,
            }
            for j in (0, 1)
        ]
        weighted = [v * 100 / self.common for v in self.weighted] if self.common else []
        return {
            'baseline': periods[0],
            'comparison': periods[1],
            'common_exposure_sold': self.common,
            'standardized': {
                'baseline_per_100': rate(weighted[0]) if weighted else None,
                'comparison_per_100': rate(weighted[1]) if weighted else None,
                'difference_per_100': rate(weighted[1] - weighted[0]) if weighted else None,
            },
        }


def summarize(pairs, observations):
    total = Measurements()
    by_meal = defaultdict(Measurements)
    causes = [Counter(), Counter()]
    calendar = []
    eligible = unpaired = excluded = 0
    with localcontext() as precision:
        precision.prec = 50
        for first, second in pairs:
            status_a, a = observations.get(first, ('unpaired', {}))
            status_b, b = observations.get(second, ('unpaired', {}))
            matched = 0
            if first is None or second is None:
                unpaired += 1
            elif status_a == status_b == 'verified':
                eligible += 1
                for meal in sorted(a.keys() | b.keys()):
                    x = a.get(meal, 'absent_meal')
                    y = b.get(meal, 'absent_meal')
                    if isinstance(x, str) or isinstance(y, str):
                        excluded += 1
                        if isinstance(x, str):
                            causes[0][x] += 1
                        if isinstance(y, str):
                            causes[1][y] += 1
                    else:
                        total.add(x, y)
                        by_meal[meal].add(x, y)
                        matched += 1
            calendar.append(
                {
                    'baseline_date': first,
                    'comparison_date': second,
                    'baseline_status': status_a,
                    'comparison_status': status_b,
                    'matched_meal_days': matched,
                }
            )
        return dict(
            status='ready' if total.count else 'no_comparable_pairs',
            **total.view(),
            coverage={
                'calendar_pairs': len(pairs) - unpaired,
                'unpaired_dates': unpaired,
                'eligible_calendar_pairs': eligible,
                'matched_meal_days': total.count,
                'excluded_meal_pairs': excluded,
            },
            date_pairs=calendar,
            exclusions=[
                {'reason': r, 'baseline': causes[0][r], 'comparison': causes[1][r]}
                for r in sorted(causes[0].keys() | causes[1].keys())
            ],
            meals=[
                dict(meal_id=m, meal_name=None, matched_meal_days=v.count, **v.view())
                for m, v in sorted(by_meal.items())
            ],
        )


def compare(db, org, branch, baseline_from, baseline_to, comparison_from, comparison_to):
    a = dates(baseline_from, baseline_to)
    b = dates(comparison_from, comparison_to)
    if baseline_to >= comparison_from:
        raise DayCloseError(
            'KITCHEN_COMPARISON_OVERLAP', 'Первый период должен закончиться до начала второго.', 422
        )
    context = policy_context(db, org)
    if context['data_origin'] == 'REAL' and context['source']['branch_id'] != branch:
        raise DayCloseError('SOURCE_BRANCH_MISMATCH', 'Источник данных привязан к другому филиалу.', 403)
    if comparison_to > day_policy(db, org)['editable_until']:
        raise DayCloseError('BUSINESS_DATE_IN_FUTURE', 'Период ещё не завершён.', 422)
    days = [d.isoformat() for d in a + b]
    closures = {
        r.business_date: r
        for r in db.scalars(
            select(DayClosure).where(
                DayClosure.organization_id == org,
                DayClosure.branch_id == branch,
                DayClosure.business_date.in_(days),
            )
        )
    }

    def limit():
        raise DayCloseError(
            'KITCHEN_COMPARISON_LIMIT',
            'В периодах слишком много блюд и дат. Выберите меньшие интервалы.',
            422,
        )

    if sum(len(c.lines) for c in closures.values() if isinstance(c.lines, list)) > MAX_MEAL_DAYS:
        limit()
    recorded = defaultdict(dict)
    records = db.scalars(
        select(Record)
        .where(
            Record.organization_id == org,
            Record.branch_id == branch,
            Record.kind == 'daily_sales',
            Record.data['date'].as_string().in_(days),
        )
        .limit(MAX_MEAL_DAYS + 1)
    )
    for count, r in enumerate(records, 1):
        if count > MAX_MEAL_DAYS:
            limit()
        if r.data.get('branch_id') == branch:
            recorded[r.data['date']][r.data.get('meal_id')] = r
    seals = latest_seals(db, org, branch, days) if context['data_origin'] == 'REAL' else {}
    instant = _instant(now())
    states = {d: inspect_day(closures.get(d), recorded[d], context, seals.get(d), instant) for d in days}
    result = summarize(calendar_pairs(a, b), states)
    ids = [r['meal_id'] for r in result['meals']]
    if ids:
        names = {
            r['meal_id']: r.get('meal_name')
            for r in db.scalars(
                select(Record.data).where(
                    Record.organization_id == org,
                    Record.kind == 'meals',
                    Record.data['data_origin'].as_string() == context['data_origin'],
                    Record.data['meal_id'].as_string().in_(ids),
                )
            )
        }
        for r in result['meals']:
            r['meal_name'] = names.get(r['meal_id'])
    result['baseline'].update(date_from=baseline_from, date_to=baseline_to)
    result['comparison'].update(date_from=comparison_from, date_to=comparison_to)
    # Expose only the public binding that the operator can see in workspace settings.
    source = context['source']
    return dict(
        branch_id=branch,
        data_origin=context['data_origin'],
        usage_mode=context['usage_mode'],
        source={key: source[key] for key in ComparisonSource.model_fields} if source is not None else None,
        method='matched_meal_weekday_v1',
        **result,
    )


def register_loss_comparison(app, *, current, get_db, roles, branch_access, fail):
    def read_snapshot(db: Annotated[Session, Depends(get_db)]):
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db

    @app.get('/api/v1/kitchen-losses/comparison', response_model=Comparison)
    def read(
        branch_id: SourceId,
        baseline_from: date,
        baseline_to: date,
        comparison_from: date,
        comparison_to: date,
        db: Annotated[Session, Depends(read_snapshot)],
        user: Annotated[User, Depends(current)],
    ):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        try:
            return compare(
                db,
                user.organization_id,
                branch_id,
                baseline_from,
                baseline_to,
                comparison_from,
                comparison_to,
            )
        except (DayCloseError, DataPolicyError) as e:
            fail(e.code, e.message, e.status)
