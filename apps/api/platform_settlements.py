"""Branch-wide aggregate platform statements and explicitly matched bank transactions."""
from decimal import Decimal
from typing import Annotated, Literal
import unicodedata
import uuid

from fastapi import Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import CheckConstraint, Index, Integer, JSON, String, and_, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .cash_day import CalendarDate, Money, Reason, WRITE_ROLES, calendar_day, metadata, money, reject
from .db import Base, Idempotency, now
from .meal_reservations import CommandKey, SourceId, clean_text, previous_response, source_context
from .stock import fingerprint


class PlatformSettlementRevision(Base):
    __tablename__ = 'platform_settlement_revisions'
    organization_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    branch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    report_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    channel_code: Mapped[str] = mapped_column(String(32))
    report_reference: Mapped[str] = mapped_column(String(80))
    period_start: Mapped[str] = mapped_column(String(10))
    period_end: Mapped[str] = mapped_column(String(10))
    currency: Mapped[str] = mapped_column(String(3))
    status: Mapped[str] = mapped_column(String(16))
    report: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    bank_keys: Mapped[list] = mapped_column(JSON)
    correction_reason: Mapped[str | None] = mapped_column(String(500))
    data_origin: Mapped[str] = mapped_column(String(16))
    usage_mode: Mapped[str] = mapped_column(String(16))
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    recorded_at: Mapped[str] = mapped_column(String(64))
    recorded_by: Mapped[str] = mapped_column(String(64))
    __table_args__ = (
        Index('ix_platform_settlement_period', 'organization_id', 'branch_id', 'period_end', 'report_id'),
        CheckConstraint("version>0 AND (version=1 OR correction_reason IS NOT NULL) AND currency='KZT' "
                        "AND period_start<=period_end", name='ck_platform_settlement_period'),
        CheckConstraint("(status='reported' AND report IS NOT NULL) OR "
                        "(status='voided' AND version>1 AND report IS NULL)", name='ck_platform_settlement_state'))


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')


SignedMoney = Annotated[str, Field(strict=True, max_length=16, pattern=r'^-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$')]
Reference = Annotated[str, Field(min_length=1, max_length=80)]
Version = Annotated[int, Field(strict=True, ge=0, le=2_147_483_646)]
COMPONENTS = ('sales_after_discounts_kzt', 'refunds_kzt', 'commission_kzt', 'other_withholdings_kzt', 'compensation_kzt')


def reference(value):
    value = clean_text(value)
    if not all(c.isalnum() or c in ' ._/+#:№-' for c in value):
        raise ValueError('Use an internal reference number.')
    return value


def normalized_reference(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


class BankTransfer(Input):
    amount_kzt: SignedMoney
    transfer_date: CalendarDate
    bank_reference: Reference
    _reference = field_validator('bank_reference', mode='before')(reference)


class SettlementInput(Input):
    branch_id: SourceId
    expected_version: Version
    channel_code: str = Field(pattern=r'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$')
    report_reference: Reference
    period_start: CalendarDate
    period_end: CalendarDate
    currency: Literal['KZT']
    complete: Literal[True]
    sales_after_discounts_kzt: Money
    refunds_kzt: Money
    commission_kzt: Money
    other_withholdings_kzt: Money
    compensation_kzt: Money
    bank_match: Literal['unmatched', 'exclusive_complete']
    bank_transfers: list[BankTransfer] = Field(max_length=50)
    correction_reason: Reason | None = None
    _reference = field_validator('report_reference', mode='before')(reference)

    @field_validator('complete', mode='before')
    @classmethod
    def explicit_complete(cls, value):
        if value is not True:
            raise ValueError('Confirm the completeness of the statement.')
        return value

    @field_validator('correction_reason', mode='before')
    @classmethod
    def clean_reason(cls, value):
        return clean_text(value) if value is not None else None


class VoidInput(Input):
    branch_id: SourceId
    expected_version: Version
    reason: Reason
    _reason = field_validator('reason', mode='before')(clean_text)


def latest_revisions(actor, branch):
    table = PlatformSettlementRevision
    scope = (table.organization_id == actor.organization_id, table.branch_id == branch)
    latest = select(table.report_id, func.max(table.version).label('version')).where(*scope).group_by(table.report_id).subquery()
    return select(table).join(latest, and_(table.report_id == latest.c.report_id, table.version == latest.c.version)).where(*scope)


def document(row):
    keys = ('branch_id','channel_code','report_reference','period_start','period_end','currency','version','status','report',
            'recorded_at','correction_reason','data_origin','usage_mode')
    return {'id':row.report_id, **{key:getattr(row, key) for key in keys}}


def check_source(row, source):
    if row is not None and row.source_fingerprint != source:
        reject('SETTLEMENT_SOURCE_CHANGED', 'Источник учёта изменился. Проверьте происхождение отчёта.', 409)


def minor(value):
    return int(Decimal(value) * 100)


def calculation(data, today):
    parts = {key: minor(getattr(data, key)) for key in COMPONENTS}
    expected = (parts['sales_after_discounts_kzt'] - parts['refunds_kzt'] - parts['commission_kzt']
                - parts['other_withholdings_kzt'] + parts['compensation_kzt'])
    confirmed = data.bank_match == 'exclusive_complete'
    if confirmed != bool(data.bank_transfers):
        reject('SETTLEMENT_BANK_INCOMPLETE', 'Подтвердите полный список переводов только по этому отчёту или оставьте его несопоставленным.')
    bank_keys, transfers = set(), []
    actual = 0
    for item in data.bank_transfers:
        calendar_day(item.transfer_date)
        if item.transfer_date > today:
            reject('SETTLEMENT_FUTURE_TRANSFER', 'Банковская операция не может относиться к будущей дате.')
        key = fingerprint(normalized_reference(item.bank_reference))
        if key in bank_keys:
            reject('SETTLEMENT_DUPLICATE_TRANSFER', 'Одна банковская операция указана дважды.')
        bank_keys.add(key)
        amount = minor(item.amount_kzt)
        actual += amount
        transfers.append(dict(bank_reference=item.bank_reference, transfer_date=item.transfer_date, amount_kzt=money(amount)))
    difference = actual - expected if confirmed else None
    state = 'awaiting_transfer' if not confirmed else ('matched' if difference == 0 else 'difference')
    return dict(complete=True, **{k:money(v) for k,v in parts.items()}, bank_match=data.bank_match, bank_transfers=transfers,
                expected_payout_kzt=money(expected), actual_transfer_kzt=money(actual) if confirmed else None,
                discrepancy_kzt=money(difference) if confirmed else None, match_status=state), sorted(bank_keys)


def register_settlement_routes(app, *, current, get_db, roles, branch_access, audit):
    table = PlatformSettlementRevision

    def access(request, actor, db, branch, *, write=False):
        if request.state.auth.kind != 'web':
            reject('WEB_SESSION_REQUIRED', 'Откройте расчёты площадки в веб-кабинете.', 403)
        roles(actor, *(WRITE_ROLES if write else (*WRITE_ROLES, 'analyst')))
        branch_access(db, actor, branch)
        context = source_context(db, actor.organization_id, branch)
        if context['currency'] != 'KZT':
            reject('SETTLEMENT_CURRENCY_UNSUPPORTED', 'Доступны расчёты в тенге.', 409)
        return metadata(context), fingerprint(context)

    def versions(db, actor, branch, identifier):
        return select(table).where(table.organization_id == actor.organization_id, table.branch_id == branch,
                                   table.report_id == identifier).order_by(table.version.desc())

    @app.get('/api/v1/platform-settlements')
    def reports(request: Request, branch_id: SourceId, date_from: CalendarDate, date_to: CalendarDate,
                limit: int = Query(25, ge=1, le=100), cursor: int = Query(0, ge=0),
                actor=Depends(current), db=Depends(get_db)):
        meta, source = access(request, actor, db, branch_id)
        start, end = calendar_day(date_from), calendar_day(date_to)
        if not 0 <= (end - start).days < 366 or date_to > meta['business_today']:
            reject('SETTLEMENT_RANGE_INVALID', 'Выберите от 1 до 366 прошедших дней, включая текущий.')
        query = latest_revisions(actor, branch_id).where(table.period_end.between(date_from,date_to))
        total = db.scalar(select(func.count()).select_from(query.subquery()))
        rows = list(db.scalars(query.order_by(table.period_end.desc(), table.report_id).offset(cursor).limit(limit)))
        for row in rows:
            check_source(row, source)
        return dict(branch_id=branch_id, date_from=date_from, date_to=date_to, **meta, write_allowed=actor.role in WRITE_ROLES,
                    items=[document(r) for r in rows], total=total, next_cursor=cursor+limit if cursor+limit<total else None)

    @app.get('/api/v1/platform-settlements/{report_id}')
    def details(report_id: SourceId, request: Request, branch_id: SourceId, include_history: bool = False,
                actor=Depends(current), db=Depends(get_db)):
        _, source = access(request, actor, db, branch_id)
        query = versions(db, actor, branch_id, report_id)
        rows = list(db.scalars(query if include_history else query.limit(1)))
        if not rows:
            reject('SETTLEMENT_NOT_FOUND', 'Отчёт не найден в филиале.', 404)
        for row in rows:
            check_source(row, source)
        response = document(rows[0])
        if include_history:
            response['history'] = [document(r) for r in rows]
        return response

    def commit_revision(db, actor, key, signature, row, action):
        response = document(row)
        db.add(row)
        db.add(Idempotency(id=uuid.uuid4().hex, organization_id=actor.organization_id, actor_id=actor.id,
                           key=key, payload_hash=signature, response=response))
        audit(db, actor, action, row.report_id, branch=row.branch_id, details=dict(version=row.version, data_origin=row.data_origin))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            reject('SETTLEMENT_WRITE_CONFLICT', 'Сохранение не завершено. Проверьте текущую версию отчёта.', 409)
        return response

    @app.post('/api/v1/platform-settlements')
    def submit(data: SettlementInput, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        meta, source = access(request, actor, db, data.branch_id, write=True)
        start, end = calendar_day(data.period_start), calendar_day(data.period_end)
        if start > end or data.period_end > meta['business_today'] or meta['scenario_date'] and data.period_end != meta['scenario_date']:
            reject('SETTLEMENT_PERIOD_INVALID', 'Проверьте даты отчёта и дату демонстрационного сценария.')
        channel = data.channel_code.upper()
        identifier = fingerprint([actor.organization_id, data.branch_id, channel, normalized_reference(data.report_reference)])
        result, bank_keys = calculation(data, meta['business_today'])
        signature = fingerprint(dict(operation='platform_settlement.submit', source=source, payload=data.model_dump()))
        replay = previous_response(db, actor, key, signature)
        if replay is not None:
            return replay
        prior = db.scalar(versions(db, actor, data.branch_id, identifier).limit(1))
        check_source(prior, source)
        version = prior.version if prior else 0
        if version != data.expected_version:
            reject('SETTLEMENT_VERSION_CONFLICT', 'Отчёт уже существует или был изменён. Откройте текущую версию.', 409)
        if version and not data.correction_reason:
            reject('SETTLEMENT_REASON_REQUIRED', 'Для исправления или восстановления укажите причину.')
        if bank_keys:
            # current() holds the organization write lock until commit. Only the latest revision owns a bank reference.
            claims = latest_revisions(actor, data.branch_id).where(table.status=='reported',table.report_id!=identifier).with_only_columns(table.bank_keys)
            claimed = set(bank_keys)
            if any(claimed.intersection(other) for other in db.scalars(claims)):
                reject('SETTLEMENT_TRANSFER_ALREADY_USED', 'Эта банковская операция уже сопоставлена другому отчёту филиала.', 409)
        row = table(organization_id=actor.organization_id, branch_id=data.branch_id, report_id=identifier, version=version+1,
            channel_code=channel, report_reference=prior.report_reference if prior else data.report_reference,
            period_start=data.period_start, period_end=data.period_end, currency=data.currency, status='reported', report=result,
            bank_keys=bank_keys, correction_reason=data.correction_reason, data_origin=meta['data_origin'],
            usage_mode=meta['usage_mode'], source_fingerprint=source, recorded_at=now(), recorded_by=actor.id)
        return commit_revision(db, actor, key, signature, row, 'platform_settlement.corrected' if prior else 'platform_settlement.reported')

    @app.post('/api/v1/platform-settlements/{report_id}/void')
    def void(report_id: SourceId, data: VoidInput, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        _, source = access(request, actor, db, data.branch_id, write=True)
        signature = fingerprint(dict(operation='platform_settlement.void', source=source, report_id=report_id, payload=data.model_dump()))
        prior = db.scalar(versions(db, actor, data.branch_id, report_id).limit(1))
        if prior is None:
            reject('SETTLEMENT_NOT_FOUND', 'Отчёт не найден в филиале.', 404)
        check_source(prior, source)
        replay = previous_response(db, actor, key, signature)
        if replay is not None:
            return replay
        if prior.version != data.expected_version or prior.status != 'reported':
            reject('SETTLEMENT_VERSION_CONFLICT', 'Версия или состояние отчёта изменились.', 409)
        fields = ('organization_id','branch_id','report_id','channel_code','report_reference','period_start','period_end',
                  'currency','data_origin','usage_mode','source_fingerprint')
        row = table(**{k:getattr(prior,k) for k in fields}, version=prior.version+1, status='voided', report=None, bank_keys=[],
                    correction_reason=data.reason, recorded_at=now(), recorded_by=actor.id)
        return commit_revision(db, actor, key, signature, row, 'platform_settlement.voided')
