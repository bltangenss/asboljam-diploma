"""Count physical KZT in all tills of one branch over one local business day."""
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import CheckConstraint, JSON, String, UniqueConstraint, and_, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .cash_day import CalendarDate, CashCommand, Money, Reason, WRITE_ROLES, calendar_day, check_day, metadata, money, reject
from .db import Base, Idempotency, now
from .meal_reservations import CommandKey, SourceId, clean_text, previous_response, source_context
from .platform_settlements import Reference, minor, reference
from .stock import fingerprint


SCOPE = 'all_branch_till_drawers'
Token = Annotated[str, Field(strict=True, pattern=r'^[0-9a-f]{64}$')]


class CashDrawerRevision(Base):
    __tablename__ = 'cash_drawer_revisions'
    organization_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    branch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    business_date: Mapped[str] = mapped_column(String(10), primary_key=True)
    source_fingerprint: Mapped[str] = mapped_column(String(64), primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    archive_id: Mapped[str] = mapped_column(String(64))
    source_context: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(16))
    report: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    reason: Mapped[str | None] = mapped_column(String(500))
    recorded_at: Mapped[str] = mapped_column(String(64))
    recorded_by: Mapped[str] = mapped_column(String(64))
    __table_args__ = (
        UniqueConstraint('organization_id','branch_id','business_date','archive_id','version',name='uq_cash_drawer_archive_version'),
        CheckConstraint('version>0 AND (version=1 OR reason IS NOT NULL)',name='ck_cash_drawer_revision'),
        CheckConstraint("(status IN ('incomplete','reconciled') AND report IS NOT NULL) OR "
                        "(status='voided' AND version>1 AND report IS NULL)",name='ck_cash_drawer_status'),
    )


class ReferencedGroup(BaseModel):
    model_config = ConfigDict(extra='forbid')
    reference: Reference
    _clean_reference = field_validator('reference',mode='before')(reference)


class Count(ReferencedGroup):
    amount_kzt: Money


class CashTender(ReferencedGroup):
    source_kind: Literal['cash_tender_report','cash_register_journal']
    sales_before_refunds_kzt: Money | None
    refunds_kzt: Money | None


class Movements(ReferencedGroup):
    paid_in_kzt: Money | None
    paid_out_excluding_collection_kzt: Money | None
    collected_kzt: Money | None


class DrawerInput(CashCommand):
    expected_scope_token: Token
    scope: Literal['all_branch_till_drawers']
    currency: Literal['KZT']
    opening: Count | None
    cash_tender: CashTender | None
    movements: Movements | None
    counted: Count | None
    reason: Reason | None = None

    @field_validator('reason',mode='before')
    @classmethod
    def clean_reason(cls,value):
        return None if value is None else clean_text(value)


class DrawerVoid(CashCommand):
    expected_scope_token: Token
    reason: Reason
    _reason = field_validator('reason',mode='before')(clean_text)


def calculation(data):
    fields = {
        'opening': {'amount_kzt':'opening_kzt'},
        'cash_tender': {'sales_before_refunds_kzt':'sales_before_refunds_kzt','refunds_kzt':'refunds_kzt'},
        'movements': {'paid_in_kzt':'paid_in_kzt','paid_out_excluding_collection_kzt':'paid_out_excluding_collection_kzt',
                      'collected_kzt':'collected_kzt'},
        'counted': {'amount_kzt':'counted_kzt'},
    }
    result, amounts, missing = {}, {}, []
    for group, names in fields.items():
        values = getattr(data,group)
        content = values.model_dump() if values else None
        if values and all(content[key] is None for key in names):
            reject('DRAWER_EMPTY_GROUP','Для указанного источника введите хотя бы одну известную сумму.')
        result[group] = content
        for key, label in names.items():
            value = None if content is None else content[key]
            if value is None:
                missing.append(label)
            else:
                amounts[label] = minor(value)
                content[key] = money(amounts[label])
    if not amounts:
        reject('DRAWER_EMPTY_REPORT','Введите хотя бы одну подтверждённую сумму.')
    expected = None
    if all(key=='counted_kzt' for key in missing):
        expected = (amounts['opening_kzt']+amounts['sales_before_refunds_kzt']-amounts['refunds_kzt']+
                    amounts['paid_in_kzt']-amounts['paid_out_excluding_collection_kzt']-amounts['collected_kzt'])
    difference = amounts['counted_kzt']-expected if expected is not None and 'counted_kzt' in amounts else None
    return dict(**result, expected_kzt=money(expected) if expected is not None else None,
                difference_kzt=money(difference) if difference is not None else None, missing_fields=missing)


def public_context(context):
    source = context['source']
    return dict(data_origin=context['data_origin'],usage_mode=context['usage_mode'],timezone=context['timezone'] or 'UTC',
                source={key:source[key] for key in ('source_id','mapping_version','branch_id','purpose','version')} if source else None)


def revision(row):
    if row is None:
        return dict(status='missing', version=0, report=None, reason=None, recorded_at=None)
    return {key:getattr(row,key) for key in ('status','version','report','reason','recorded_at')}


def register_cash_drawer(app, *, current, get_db, roles, branch_access, audit):
    table = CashDrawerRevision

    def access(request, db, actor, branch, write=False):
        if request.state.auth.kind!='web':
            reject('WEB_SESSION_REQUIRED','Откройте сверку кассовых ящиков в веб-кабинете.',403)
        roles(actor, *(WRITE_ROLES if write else (*WRITE_ROLES,'analyst')))
        branch_access(db,actor,branch)
        context = source_context(db,actor.organization_id,branch)
        if context['currency']!='KZT':
            reject('CASH_CURRENCY_UNSUPPORTED','Сверка наличных поддерживает тенге.',409)
        return context

    def latest(db, actor, branch, day):
        query = select(table).where(table.organization_id==actor.organization_id,table.branch_id==branch,table.business_date==day)
        heads = query.with_only_columns(table.source_fingerprint,func.max(table.version).label('v')).group_by(table.source_fingerprint).subquery()
        rows = db.scalars(query.join(heads,and_(table.source_fingerprint==heads.c.source_fingerprint,table.version==heads.c.v)))
        return query, {row.source_fingerprint:row for row in rows}

    def scope_token(actor,branch,day,source):
        return fingerprint(['cash-drawer-day',actor.organization_id,branch,day,source])

    def view(actor, branch, day, active_source, context, heads, archive=None):
        current_view = archive is None
        row = heads.get(active_source) if current_view else archive
        origin = row.source_context if row else public_context(context)
        meta = metadata(origin)
        allowed = current_view and actor.role in WRITE_ROLES and day<=meta['business_today'] and (
            not meta['scenario_date'] or day==meta['scenario_date'])
        archives = [dict(archive_id=saved.archive_id,last_recorded_at=saved.recorded_at,**saved.source_context)
                    for key,saved in sorted(heads.items(),key=lambda item:item[1].recorded_at,reverse=True) if key!=active_source]
        return dict(branch_id=branch,business_date=day,currency='KZT',scope=SCOPE,current_source=current_view,
                    scope_token=scope_token(actor,branch,day,active_source) if allowed else None,
                    archive_id=row.archive_id if row else None, archived_sources=archives,write_allowed=allowed,
                    **meta,timezone=origin['timezone'],source=origin['source'],**revision(row))

    def read_snapshot(db=Depends(get_db)):
        if db.get_bind().dialect.name=='sqlite':
            connection=db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level':'REPEATABLE READ'})
        return db

    @app.get('/api/v1/cash-drawer-day')
    def read(request:Request,branch_id:SourceId,business_date:CalendarDate,include_history:bool=False,
             archive_id:SourceId | None=None,db=Depends(read_snapshot),actor=Depends(current)):
        context = access(request,db,actor,branch_id)
        calendar_day(business_date)
        source = fingerprint(context)
        query, heads = latest(db,actor,branch_id,business_date)
        archive = None
        if archive_id:
            archive = next((r for key,r in heads.items() if key!=source and r.archive_id==archive_id),None)
            if archive is None:
                reject('DRAWER_ARCHIVE_NOT_FOUND','Архив сверки не найден в этом филиале на выбранную дату.',404)
        elif not any(key!=source for key in heads):
            check_day(business_date,metadata(context))
        result = view(actor,branch_id,business_date,source,context,heads,archive)
        if include_history:
            # A concurrent commit cannot add a revision newer than the head captured above.
            history = query.where(table.archive_id==result['archive_id'],table.version<=result['version']).order_by(table.version.desc())
            result['history'] = [revision(r) for r in db.scalars(history)] if result['archive_id'] else []
        return result

    def save(data, request, key, actor, db, *, void):
        branch,day = data.branch_id,data.business_date
        context = access(request,db,actor,branch,write=True)
        source = fingerprint(context)
        if data.expected_scope_token!=scope_token(actor,branch,day,source):
            reject('DRAWER_SOURCE_CHANGED','Источник или дата сверки изменились. Откройте актуальную карточку.',409)
        check_day(day,metadata(context))
        action = 'cash_drawer.voided' if void else 'cash_drawer.corrected' if data.expected_version else 'cash_drawer.recorded'
        signature = fingerprint(dict(action=action,source=source,payload=data.model_dump()))
        replay = previous_response(db,actor,key,signature)
        if replay is not None:
            return replay
        _, heads = latest(db,actor,branch,day)
        previous = heads.get(source)
        version = previous.version if previous else 0
        if data.expected_version!=version:
            reject('DRAWER_VERSION_CONFLICT','Сверка изменилась. Проверьте последнюю версию.',409)
        if version and not data.reason:
            reject('DRAWER_REASON_REQUIRED','Для исправления укажите причину.')
        if void and (previous is None or previous.status=='voided'):
            reject('DRAWER_NOT_ACTIVE','Нет действующей сверки для аннулирования.',409)
        report = None if void else calculation(data)
        status = 'voided' if void else 'incomplete' if report['missing_fields'] else 'reconciled'
        row = table(organization_id=actor.organization_id,branch_id=branch,business_date=day,source_fingerprint=source,
                    archive_id=previous.archive_id if previous else uuid4().hex,version=version+1,status=status,report=report,
                    source_context=public_context(context),reason=data.reason,recorded_at=now(),recorded_by=actor.id)
        heads[source] = row
        receipt = view(actor,branch,day,source,context,heads)
        audit(db,actor,action,row.archive_id,branch=branch,details=dict(business_date=day,version=row.version,status=status))
        db.add(row)
        db.add(Idempotency(id=uuid4().hex,organization_id=actor.organization_id,actor_id=actor.id,
                           key=key,payload_hash=signature,response=receipt))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            replay = previous_response(db,actor,key,signature)
            if replay is not None:
                return replay
            reject('DRAWER_VERSION_CONFLICT','Сверка изменилась. Проверьте последнюю версию.',409)
        return receipt

    @app.post('/api/v1/cash-drawer-day')
    def submit(data:DrawerInput,request:Request,key:CommandKey,actor=Depends(current),db=Depends(get_db)):
        return save(data,request,key,actor,db,void=False)

    @app.post('/api/v1/cash-drawer-day/void')
    def void_report(data:DrawerVoid,request:Request,key:CommandKey,actor=Depends(current),db=Depends(get_db)):
        return save(data,request,key,actor,db,void=True)
