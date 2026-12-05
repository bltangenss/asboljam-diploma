"""Confirmed meal commitments for one service day, maintained by the branch manager."""
from collections import Counter
from datetime import date, timedelta
from typing import Annotated
import unicodedata
import uuid

from fastapi import Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from .data_policy import DEMO_TARGET, business_clock, ensure_rows, policy_context
from .db import DayClosure, Idempotency, MealReservation, now
from .importing import rows_for
from .stock import fingerprint


SourceId = Annotated[str, Field(pattern=r'^[A-Za-z0-9_-]{1,64}$')]
ServiceDate = Annotated[str, Field(pattern=r'^\d{4}-\d{2}-\d{2}$')]
CommandKey = Annotated[str, Header(alias='Idempotency-Key', pattern=r'^[A-Za-z0-9_.:-]{8,128}$')]
WRITE_ROLES = ('admin', 'manager')
READ_ROLES = (*WRITE_ROLES, 'warehouse', 'analyst')


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')


class ReservationLine(Input):
    meal_id: SourceId
    portions: Annotated[int, Field(strict=True, ge=1, le=1_000_000_000)]


def clean_text(value):
    if not isinstance(value, str) or any(unicodedata.category(c).startswith('C') for c in value):
        raise ValueError('Use printable text.')
    return value.strip()


class ReservationInput(Input):
    branch_id: SourceId
    service_date: ServiceDate
    reference: str = Field(min_length=1, max_length=120)
    lines: list[ReservationLine] = Field(min_length=1, max_length=1000)
    _reference = field_validator('reference', mode='before')(clean_text)


class CancelInput(Input):
    branch_id: SourceId
    expected_version: Annotated[int, Field(strict=True, ge=1, le=2)]
    reason: str = Field(min_length=3, max_length=1000)
    _reason = field_validator('reason', mode='before')(clean_text)


def reject(code, message, status=422):
    raise HTTPException(status, {'code':code, 'message':message})


def service_day(value, context):
    try:
        parsed = date.fromisoformat(value)
        if parsed.isoformat() != value:
            raise ValueError()
    except ValueError:
        reject('RESERVATION_DATE_INVALID', 'Укажите календарную дату обслуживания.')
    if context['data_origin'] == 'SYNTHETIC' and value != DEMO_TARGET:
        reject('DEMO_DATE_FIXED', 'Дата обслуживания демонстрационного сценария фиксирована.')
    return parsed


def source_context(db, organization_id, branch_id):
    context = policy_context(db, organization_id)
    source = context.get('source')
    if context['data_origin'] is None:
        reject('TENANT_DATA_POLICY_REQUIRED', 'Для организации не выбран источник данных.', 403)
    if source and source['branch_id'] != branch_id:
        reject('SOURCE_BRANCH_MISMATCH', 'Филиал не соответствует источнику данных.', 409)
    return context


def booking_rows(db, organization_id, branch_id, service_date, context, *, confirmed_only=False):
    query = select(MealReservation).where(
        MealReservation.organization_id == organization_id, MealReservation.branch_id == branch_id,
        MealReservation.service_date == service_date)
    if confirmed_only:
        query = query.where(MealReservation.status == 'confirmed')
    rows = list(db.scalars(query.order_by(MealReservation.created_at.desc(), MealReservation.id)))
    signature = fingerprint(context)
    if any(row.source_fingerprint != signature for row in rows):
        reject('RESERVATION_SOURCE_CHANGED', 'Источник данных заявок изменился.', 409)
    return rows


def totals(rows):
    amounts = Counter()
    for row in rows:
        if row.status == 'confirmed':
            for line in row.lines:
                amounts[line['meal_id']] += line['portions']
    return dict(sorted(amounts.items()))


def confirmed_portions(db, organization_id, branch_id, service_date):
    """Read the confirmed minimum for an already-authorized planning scope."""
    context = source_context(db, organization_id, branch_id)
    service_day(service_date, context)
    return totals(booking_rows(db, organization_id, branch_id, service_date, context, confirmed_only=True))


def day_rules(db, organization_id, branch_id, service_date, context):
    target = service_day(service_date, context)
    today = date.fromisoformat(DEMO_TARGET) if context['data_origin'] == 'SYNTHETIC' else business_clock(context)[1]
    closed = db.scalar(select(DayClosure.status).where(DayClosure.organization_id == organization_id,
        DayClosure.branch_id == branch_id, DayClosure.business_date == service_date)) == 'closed'
    return today.isoformat(), closed, target >= today and not closed


def document(row):
    return {name:getattr(row, name) for name in ('id','branch_id','service_date','reference','lines','status','version',
        'created_at','created_by','cancelled_at','cancelled_by','cancellation_reason','data_origin','usage_mode')}


def previous_response(db, actor, key, signature):
    stored = db.scalar(select(Idempotency).where(Idempotency.organization_id == actor.organization_id,
        Idempotency.actor_id == actor.id, Idempotency.key == key))
    if stored is None:
        return None
    if stored.payload_hash != signature:
        reject('IDEMPOTENCY_CONFLICT', 'Этот ключ уже использован для другого запроса.', 409)
    return stored.response


def complete(db, actor, key, signature, row, action, audit):
    result = document(row)
    db.add(Idempotency(id=uuid.uuid4().hex, organization_id=actor.organization_id, actor_id=actor.id,
                       key=key, payload_hash=signature, response=result))
    audit(db, actor, action, row.id, branch=row.branch_id, details={'service_date':row.service_date,'version':row.version})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        reject('RESERVATION_CONFLICT', 'Заявка изменилась. Обновите список.', 409)
    return result


def register_reservation_routes(app, *, current, get_db, roles, branch_access, audit):
    def access(request, db, actor, branch_id, *, write=False):
        if request.state.auth.kind != 'web':
            reject('WEB_REQUIRED', 'Откройте журнал заявок в веб-приложении.', 403)
        roles(actor, *(WRITE_ROLES if write else READ_ROLES))
        branch_access(db, actor, branch_id)
        return source_context(db, actor.organization_id, branch_id)

    @app.get('/api/v1/meal-reservations')
    def list_bookings(request: Request, branch_id: SourceId, service_date: ServiceDate,
                      actor=Depends(current), db=Depends(get_db)):
        context = access(request, db, actor, branch_id)
        today, closed, editable = day_rules(db, actor.organization_id, branch_id, service_date, context)
        rows = booking_rows(db, actor.organization_id, branch_id, service_date, context)
        return dict(branch_id=branch_id, service_date=service_date, business_today=today, day_closed=closed,
            write_allowed=editable and actor.role in WRITE_ROLES, data_origin=context['data_origin'],
            usage_mode=context['usage_mode'], scenario_date=DEMO_TARGET if context['data_origin']=='SYNTHETIC' else None,
            items=[document(row) for row in rows],
            confirmed_portions=[dict(meal_id=meal, portions=count) for meal,count in totals(rows).items()])

    @app.get('/api/v1/meal-reservations/agenda')
    def booking_agenda(request: Request, branch_id: SourceId, start_date: ServiceDate,
                       actor=Depends(current), db=Depends(get_db)):
        context = access(request, db, actor, branch_id)
        start = service_day(start_date, context)
        days_ahead = 0 if context['data_origin'] == 'SYNTHETIC' else min(6, (date.max - start).days)
        end_date = (start + timedelta(days=days_ahead)).isoformat()
        query = select(MealReservation.service_date, MealReservation.status, MealReservation.lines,
                       MealReservation.source_fingerprint).where(
            MealReservation.organization_id == actor.organization_id, MealReservation.branch_id == branch_id,
            MealReservation.service_date.between(start_date, end_date)).order_by(MealReservation.service_date)
        by_day = {}
        source = fingerprint(context)
        for day, status, lines, signature in db.execute(query.execution_options(yield_per=128)):
            if signature != source:
                reject('RESERVATION_SOURCE_CHANGED', 'Источник данных заявок изменился.', 409)
            if status == 'confirmed':
                counts = by_day.setdefault(day, dict(service_date=day, confirmed_orders=0, confirmed_portions=0))
                counts['confirmed_orders'] += 1
                counts['confirmed_portions'] += sum(line['portions'] for line in lines)
        return dict(branch_id=branch_id, start_date=start_date, end_date=end_date,
                    data_origin=context['data_origin'], usage_mode=context['usage_mode'], days=list(by_day.values()))

    @app.post('/api/v1/meal-reservations', status_code=201)
    def create(data: ReservationInput, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        context = access(request, db, actor, data.branch_id, write=True)
        lines = sorted((line.model_dump() for line in data.lines), key=lambda line:line['meal_id'])
        source = fingerprint(context)
        signature = fingerprint(dict(operation='meal_reservation.create', branch_id=data.branch_id,
            service_date=data.service_date, reference=data.reference, lines=lines, source=source))
        prior = previous_response(db, actor, key, signature)
        if prior is not None:
            return prior
        if not day_rules(db, actor.organization_id, data.branch_id, data.service_date, context)[2]:
            reject('RESERVATION_DAY_LOCKED', 'Этот день завершён. Заявку изменить нельзя.', 409)
        conflicting_source = db.scalar(select(MealReservation.id).where(
            MealReservation.organization_id == actor.organization_id, MealReservation.branch_id == data.branch_id,
            MealReservation.service_date == data.service_date, MealReservation.source_fingerprint != source).limit(1))
        if conflicting_source is not None:
            reject('RESERVATION_SOURCE_CHANGED', 'Источник данных заявок изменился.', 409)
        meal_ids = {line['meal_id'] for line in lines}
        if len(meal_ids) != len(lines):
            reject('RESERVATION_DUPLICATE_MEAL', 'Укажите каждое блюдо один раз.')
        meals = rows_for(db, actor.organization_id, 'meals')
        ensure_rows(context, meals)
        if not meal_ids <= {row['meal_id'] for row in meals}:
            reject('RESERVATION_UNKNOWN_MEAL', 'Выберите блюдо из меню организации.')
        duplicate = db.scalar(select(MealReservation.id).where(MealReservation.organization_id==actor.organization_id,
            MealReservation.branch_id==data.branch_id, MealReservation.service_date==data.service_date,
            MealReservation.reference==data.reference))
        if duplicate:
            reject('RESERVATION_REFERENCE_EXISTS', 'В этом филиале на эту дату уже есть заявка с таким номером.', 409)
        row = MealReservation(id=uuid.uuid4().hex, organization_id=actor.organization_id, branch_id=data.branch_id,
            service_date=data.service_date, reference=data.reference, lines=lines, source_fingerprint=source,
            data_origin=context['data_origin'], usage_mode=context['usage_mode'], status='confirmed', version=1,
            created_at=now(), created_by=actor.id)
        db.add(row)
        return complete(db, actor, key, signature, row, 'meal_reservation.confirmed', audit)

    @app.post('/api/v1/meal-reservations/{reservation_id}/cancel')
    def cancel(reservation_id: SourceId, data: CancelInput, request: Request, key: CommandKey,
               actor=Depends(current), db=Depends(get_db)):
        context = access(request, db, actor, data.branch_id, write=True)
        scope = (MealReservation.id==reservation_id, MealReservation.organization_id==actor.organization_id,
                 MealReservation.branch_id==data.branch_id)
        row = db.scalar(select(MealReservation).where(*scope))
        if row is None:
            reject('RESERVATION_NOT_FOUND', 'Заявка не найдена.', 404)
        source = fingerprint(context)
        if row.source_fingerprint != source:
            reject('RESERVATION_SOURCE_CHANGED', 'Источник данных заявки изменился.', 409)
        signature = fingerprint(dict(operation='meal_reservation.cancel', reservation_id=reservation_id,
                                     source=source, **data.model_dump()))
        prior = previous_response(db, actor, key, signature)
        if prior is not None:
            return prior
        if not day_rules(db, actor.organization_id, data.branch_id, row.service_date, context)[2]:
            reject('RESERVATION_DAY_LOCKED', 'Этот день завершён. Заявку изменить нельзя.', 409)
        updated = db.execute(update(MealReservation).where(*scope, MealReservation.version==data.expected_version,
            MealReservation.status=='confirmed').values(status='cancelled', version=2, cancelled_at=now(),
                cancelled_by=actor.id, cancellation_reason=data.reason))
        if updated.rowcount != 1:
            reject('RESERVATION_CHANGED', 'Версия или статус заявки изменились. Обновите список.', 409)
        db.refresh(row)
        return complete(db, actor, key, signature, row, 'meal_reservation.cancelled', audit)
