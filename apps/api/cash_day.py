"""Daily branch-wide observed till totals, each accepted revision immutable."""
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Literal
import uuid

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from .data_policy import DEMO_TARGET, business_clock
from .db import CashDayRevision, DayClosure, Idempotency, now
from .meal_reservations import CommandKey, SourceId, clean_text, previous_response, source_context
from .stock import fingerprint


CalendarDate = Annotated[str, Field(pattern=r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')]
Money = Annotated[str, Field(strict=True, max_length=15, pattern=r'^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$')]
Reason = Annotated[str, Field(min_length=3, max_length=500)]
WRITE_ROLES = ('admin', 'manager')


class CashCommand(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: SourceId
    business_date: CalendarDate
    expected_version: Annotated[int, Field(strict=True, ge=0, le=2_147_483_646)]


class CashReportInput(CashCommand):
    source_kind: Literal['z_report', 'pos_daily_summary']
    source_reference: str = Field(min_length=1, max_length=80)
    currency: Literal['KZT']
    all_registers_included: Literal[True]
    sale_receipt_count: Annotated[int, Field(strict=True, ge=0, le=1_000_000_000)]
    sales_amount_kzt: Money
    refund_amount_kzt: Money
    correction_reason: Reason | None = None
    _reference = field_validator('source_reference', mode='before')(clean_text)

    @field_validator('correction_reason', mode='before')
    @classmethod
    def clean_reason(cls, value):
        return clean_text(value) if value is not None else None

    @field_validator('all_registers_included', mode='before')
    @classmethod
    def all_registers(cls, value):
        if value is not True:
            raise ValueError('Confirm that all tills are included.')
        return value


class CashVoidInput(CashCommand):
    reason: Reason
    _reason = field_validator('reason', mode='before')(clean_text)


def reject(code, message, status=422):
    raise HTTPException(status, {'code': code, 'message': message})


def calendar_day(value):
    try:
        return date.fromisoformat(value)
    except ValueError:
        reject('CASH_DATE_INVALID', 'Укажите календарную дату.')


def metadata(context):
    scenario = DEMO_TARGET if context['data_origin'] == 'SYNTHETIC' else None
    return dict(data_origin=context['data_origin'], usage_mode=context['usage_mode'], scenario_date=scenario,
                business_today=scenario or business_clock(context)[1].isoformat())


def check_day(value, meta):
    calendar_day(value)
    if meta['scenario_date'] and value != meta['scenario_date']:
        reject('DEMO_DATE_FIXED', 'Выберите дату демонстрационного сценария.')
    if value > meta['business_today']:
        reject('CASH_FUTURE_DATE', 'Кассовые итоги доступны за текущий и прошедшие дни.')


def money(minor):
    return format(Decimal(minor).scaleb(-2), '.2f')


def totals(receipts, sales, refunds):
    average = (Decimal(sales) / receipts).quantize(Decimal('1'), rounding=ROUND_HALF_UP) if receipts else None
    return dict(sale_receipt_count=receipts, sales_amount_kzt=money(sales), refund_amount_kzt=money(refunds),
                net_turnover_kzt=money(sales - refunds), average_sale_receipt_kzt=money(average) if average is not None else None)


def sum_reports(rows):
    return (sum(row.sale_receipt_count for row in rows), sum(row.sales_minor for row in rows),
            sum(row.refunds_minor for row in rows))


def average_change(current, previous):
    """Difference of the two unrounded receipt-weighted means, in tiyn rounded half up."""
    current_count, current_sales, _ = current
    previous_count, previous_sales, _ = previous
    if not current_count or not previous_count:
        return None
    numerator = current_sales * previous_count - previous_sales * current_count
    denominator = current_count * previous_count
    rounded = (2 * abs(numerator) + denominator) // (2 * denominator)
    return money(-rounded if numerator < 0 else rounded)


def weekday_comparison(by_day, start, size, shift, meta, source):
    current, previous, pairs = [], [], []
    for i in range(size):
        current_date = start + timedelta(days=i)
        previous_date = current_date - shift
        a, b = by_day.get(current_date.isoformat()), by_day.get(previous_date.isoformat())
        a_status, b_status = a.status if a else 'missing', b.status if b else 'missing'
        if a_status != 'reported' or b_status != 'reported':
            status = 'uncovered'
        elif any(row.source_fingerprint != source or row.data_origin != meta['data_origin'] or
                 row.usage_mode != meta['usage_mode'] or row.currency != 'KZT' for row in (a, b)):
            status = 'different_source'
        elif a.source_kind != b.source_kind or a.source_kind not in ('z_report', 'pos_daily_summary'):
            status = 'different_report_type'
        else:
            # The immutable cash-report command only accepts confirmed, branch-wide KZT totals.
            status = 'paired'
            current.append(a)
            previous.append(b)
        pairs.append(dict(current_date=current_date.isoformat(), previous_date=previous_date.isoformat(), status=status,
                          current_status=a_status, previous_status=b_status))
    result = dict(method='paired_weekdays_v1', shift_days=shift.days, previous_date_from=(start - shift).isoformat(),
                  previous_date_to=(start - shift + timedelta(days=size-1)).isoformat(), matched_days=len(current),
                  pairs=pairs, current_totals=None, previous_totals=None, change=None)
    if current:
        a, b = sum_reports(current), sum_reports(previous)
        count, sales, refunds = (left - right for left,right in zip(a, b, strict=True))
        result.update(current_totals=totals(*a), previous_totals=totals(*b),
                      change=dict(sale_receipt_count=count, sales_amount_kzt=money(sales), refund_amount_kzt=money(refunds),
                                  net_turnover_kzt=money(sales-refunds), average_sale_receipt_kzt=average_change(a,b)))
    return result


def revision(row):
    if row is None:
        return dict(version=0, status='missing', report=None, recorded_at=None, correction_reason=None)
    report = None
    if row.status == 'reported':
        report = dict(source_kind=row.source_kind, source_reference=row.source_reference, currency=row.currency,
                      all_registers_included=True, **totals(row.sale_receipt_count, row.sales_minor, row.refunds_minor))
    return dict(version=row.version, status=row.status, report=report, recorded_at=row.recorded_at,
                correction_reason=row.correction_reason)


def scoped_query(actor, branch_id):
    return select(CashDayRevision).where(CashDayRevision.organization_id == actor.organization_id,
                                         CashDayRevision.branch_id == branch_id)


def check_sources(rows, source):
    if any(row.source_fingerprint != source for row in rows):
        reject('CASH_SOURCE_CHANGED', 'Источник организации изменился. Проверьте происхождение кассовой сводки.', 409)


def day_state(db, actor, branch_id, day, meta, row):
    closed = db.scalar(select(DayClosure.status).where(DayClosure.organization_id == actor.organization_id,
                       DayClosure.branch_id == branch_id, DayClosure.business_date == day)) == 'closed'
    return dict(branch_id=branch_id, business_date=day, day_closed=closed, write_allowed=actor.role in WRITE_ROLES,
                **meta, **revision(row))


def register_cash_day_routes(app, *, current, get_db, roles, branch_access, audit):
    def access(request, db, actor, branch_id, write=False):
        if request.state.auth.kind != 'web':
            reject('WEB_SESSION_REQUIRED', 'Откройте кассовый отчёт в веб-кабинете.', 403)
        roles(actor, *(WRITE_ROLES if write else (*WRITE_ROLES, 'analyst')))
        branch_access(db, actor, branch_id)
        context = source_context(db, actor.organization_id, branch_id)
        if context['currency'] != 'KZT':
            reject('CASH_CURRENCY_UNSUPPORTED', 'Кассовый отчёт поддерживает тенге.', 409)
        return metadata(context), fingerprint(context)

    @app.get('/api/v1/cash-day')
    def read_day(request: Request, branch_id: SourceId, business_date: CalendarDate, include_history: bool = False,
                 actor=Depends(current), db=Depends(get_db)):
        meta, source = access(request, db, actor, branch_id)
        check_day(business_date, meta)
        query = scoped_query(actor, branch_id).where(CashDayRevision.business_date == business_date).order_by(CashDayRevision.version.desc())
        rows = list(db.scalars(query if include_history else query.limit(1)))
        check_sources(rows, source)
        result = day_state(db, actor, branch_id, business_date, meta, rows[0] if rows else None)
        if include_history:
            result['history'] = [revision(row) for row in rows]
        return result

    @app.get('/api/v1/cash-days')
    def read_period(request: Request, branch_id: SourceId, date_from: CalendarDate, date_to: CalendarDate, compare_weekdays: bool = False,
                    actor=Depends(current), db=Depends(get_db)):
        meta, source = access(request, db, actor, branch_id)
        start, end = calendar_day(date_from), calendar_day(date_to)
        size = (end - start).days + 1
        if not 1 <= size <= 31 or date_to > meta['business_today']:
            reject('CASH_PERIOD_INVALID', 'Выберите от 1 до 31 дня включительно, до текущего бизнес-дня.')
        period = CashDayRevision.business_date.between(date_from, date_to)
        shift = timedelta(days=7 * ((size + 6) // 7))
        if compare_weekdays:
            if start.toordinal() <= shift.days:
                reject('CASH_COMPARISON_RANGE_INVALID', 'Для этой даты нет предшествующего календарного периода.')
            period = period | CashDayRevision.business_date.between((start - shift).isoformat(), (end - shift).isoformat())
        scoped = scoped_query(actor, branch_id).where(period)
        latest = scoped.with_only_columns(CashDayRevision.business_date, func.max(CashDayRevision.version).label('version')
                                          ).group_by(CashDayRevision.business_date).subquery()
        rows = list(db.scalars(scoped.join(latest, (CashDayRevision.business_date == latest.c.business_date) &
                                                  (CashDayRevision.version == latest.c.version))))
        current_rows = [row for row in rows if row.business_date >= date_from]
        check_sources(current_rows, source)
        by_day = {row.business_date: row for row in rows}
        days, uncovered = [], []
        for offset in range(size):
            day = (start + timedelta(days=offset)).isoformat()
            item = revision(by_day.get(day))
            days.append(dict(business_date=day, version=item['version'], status=item['status'], report=item['report']))
            if item['report'] is None:
                uncovered.append(day)
        reported = [row for row in current_rows if row.status == 'reported']
        observed = totals(*sum_reports(reported)) if reported else None
        comparison = {'comparison':weekday_comparison(by_day, start, size, shift, meta, source)} if compare_weekdays else {}
        return dict(branch_id=branch_id, date_from=date_from, date_to=date_to, currency='KZT', **meta, days=days,
                    total_days=size, reported_days=len(reported), uncovered_dates=uncovered, observed_totals=observed, **comparison)

    def post_revision(data, request, key, actor, db, *, void):
        branch_id, day = data.branch_id, data.business_date
        meta, source = access(request, db, actor, branch_id, write=True)
        check_day(day, meta)
        action = 'cash_day.voided' if void else ('cash_day.corrected' if data.expected_version else 'cash_day.reported')
        signature = fingerprint(dict(operation=action, source=source, payload=data.model_dump()))
        previous = previous_response(db, actor, key, signature)
        if previous is not None:
            return previous
        latest = db.scalar(scoped_query(actor, branch_id).where(CashDayRevision.business_date == day)
                          .order_by(CashDayRevision.version.desc()).limit(1))
        check_sources([latest] if latest else [], source)
        version = latest.version if latest else 0
        if version != data.expected_version:
            reject('CASH_VERSION_CONFLICT', 'Сводка изменилась. Обновите её и проверьте текущую версию.', 409)
        values = {}
        if void:
            if latest is None or latest.status != 'reported':
                reject('CASH_NOT_REPORTED', 'Аннулировать можно только действующую сводку.', 409)
            reason = data.reason
        else:
            reason = data.correction_reason
            if version and not reason:
                reject('CASH_CORRECTION_REASON_REQUIRED', 'Укажите причину изменения кассовой сводки.')
            sales_minor = int(Decimal(data.sales_amount_kzt) * 100)
            if not data.sale_receipt_count and sales_minor:
                reject('CASH_RECEIPTS_REQUIRED', 'При положительной сумме продаж укажите число чеков продажи.')
            values = dict(source_kind=data.source_kind, source_reference=data.source_reference,
                          sale_receipt_count=data.sale_receipt_count, sales_minor=sales_minor,
                          refunds_minor=int(Decimal(data.refund_amount_kzt) * 100))
        row = CashDayRevision(organization_id=actor.organization_id, branch_id=branch_id, business_date=day,
                              version=version + 1, status='voided' if void else 'reported', currency='KZT',
                              data_origin=meta['data_origin'], usage_mode=meta['usage_mode'], source_fingerprint=source,
                              recorded_at=now(), recorded_by=actor.id, correction_reason=reason, **values)
        # Resolve the independent kitchen closure before adding pending writes (no premature autoflush).
        response = day_state(db, actor, branch_id, day, meta, row)
        db.add(row)
        db.add(Idempotency(id=uuid.uuid4().hex, organization_id=actor.organization_id, actor_id=actor.id,
                           key=key, payload_hash=signature, response=response))
        audit(db, actor, action, day, branch=branch_id, details={'version': row.version, 'data_origin': row.data_origin})
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            reject('CASH_WRITE_CONFLICT', 'Сохранение не завершено. Проверьте текущую сводку.', 409)
        return response

    @app.post('/api/v1/cash-day')
    def report_day(data: CashReportInput, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        return post_revision(data, request, key, actor, db, void=False)

    @app.post('/api/v1/cash-day/void')
    def void_day(data: CashVoidInput, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        return post_revision(data, request, key, actor, db, void=True)
