"""Immutable shift workload sheets for a manager's saved portions and branch labor norms."""
from datetime import date, timedelta
from decimal import Decimal
from typing import Annotated
import uuid

from fastapi import Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import ForeignKey, Index, JSON, String, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .accounts import lock_user
from .cash_day import Reason, money
from .data_policy import DEMO_TARGET, business_clock
from .db import Base, DayClosure, DayFinalization, Forecast, Idempotency, ProductionPlan, now
from .meal_reservations import CommandKey, SourceId, clean_text, previous_response, source_context
from .production import digest, forecast_context, reject, require_fresh, validate_production_binding
from .tenants import organization_active


class WorkloadSheet(Base):
    __tablename__ = 'production_workload_sheets'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    production_plan_id: Mapped[str] = mapped_column(String(64), ForeignKey('production_plans.id'))
    target_date: Mapped[str] = mapped_column(String(10))
    plan_name: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(16))
    data_origin: Mapped[str] = mapped_column(String(16))
    usage_mode: Mapped[str] = mapped_column(String(16))
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    reason: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[str] = mapped_column(String(64))
    created_by: Mapped[str] = mapped_column(String(64))
    document: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (
        Index('ix_workload_scope', 'organization_id', 'branch_id', 'created_at', 'id'),
        Index('ix_workload_plan', 'organization_id', 'branch_id', 'production_plan_id', 'created_at'),)


Minutes = Annotated[str, Field(strict=True, pattern=r'^(0|[1-9][0-9]{0,4})(\.[0-9]{1,2})?$', max_length=8)]


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')


class MealNorm(Input):
    meal_id: SourceId
    batch_size: Annotated[int, Field(strict=True, ge=1, le=1_000_000_000)]
    minutes_per_batch: Minutes
    setup_minutes: Minutes = '0'


class WorkloadInput(Input):
    branch_id: SourceId
    common_minutes: Minutes
    available_minutes_per_cook: Annotated[int, Field(strict=True, ge=1, le=1440)]
    planned_cooks: Annotated[int, Field(strict=True, ge=0, le=10000)]
    norms: list[MealNorm] = Field(max_length=1000)
    norms_source_sheet_id: SourceId | None = None


class WorkloadSave(WorkloadInput):
    expected_fingerprint: str = Field(pattern=r'^[0-9a-f]{64}$')
    reason: Reason
    _reason = field_validator('reason', mode='before')(clean_text)


def minor(value):
    return int(Decimal(value) * 100)


def sheet_view(row):
    return dict(id=row.id, reason=row.reason, created_at=row.created_at, **row.document)


def sheet_scope(db, actor, branch, sheet_id, origin):
    sheet = db.scalar(select(WorkloadSheet).where(WorkloadSheet.id==sheet_id, WorkloadSheet.organization_id==actor.organization_id,
                                                  WorkloadSheet.branch_id==branch))
    if not sheet:
        reject('WORKLOAD_SHEET_NOT_FOUND','Лист не найден в филиале.',404)
    if sheet.source_fingerprint != origin:
        reject('WORKLOAD_SOURCE_CHANGED','Источник учёта филиала изменился.',409)
    return sheet


def open_day(db, plan, context):
    target = date.fromisoformat(plan.target_date)
    if context['data_origin']=='SYNTHETIC' and plan.target_date != DEMO_TARGET:
        reject('DEMO_DATE_FIXED','Для демонстрационного расчёта используется день сценария.')
    if context['data_origin']=='REAL':
        today=business_clock(context)[1]
        if not today <= target <= today + timedelta(days=1):
            reject('WORKLOAD_DAY_LOCKED','Новый лист можно подготовить на сегодня или завтра.',409)
    day=dict(organization_id=plan.organization_id,branch_id=plan.branch_id,business_date=plan.target_date)
    closed=select(DayClosure.version).filter_by(**day,status='closed').exists()
    finalized=select(DayFinalization.id).filter_by(**day,revoked_at=None).exists()
    if db.scalar(select(or_(closed,finalized))):
        reject('WORKLOAD_DAY_LOCKED','Операционный день уже закрыт.',409)


def calculate(plan, data, context, source):
    raw = plan.document['portions']
    norms = {r.meal_id:dict(batch_size=r.batch_size,minutes_per_batch=money(minor(r.minutes_per_batch)),
                            setup_minutes=money(minor(r.setup_minutes))) for r in data.norms}
    if len(norms)!=len(data.norms) or not set(norms)<=set(r['meal_id'] for r in raw):
        reject('WORKLOAD_NORMS_INVALID','Каждое блюдо из плана можно указать в нормах один раз.')
    copied, source_info = {}, None
    if source is not None:
        if source.target_date>plan.target_date:
            reject('WORKLOAD_NORMS_FUTURE','Выберите нормы этого или предшествующего дня.')
        copied={row['meal_id']:row['norm'] for row in source.document['rows'] if row['norm'] is not None}
        source_info=dict(sheet_id=source.id,production_plan_id=source.production_plan_id,branch_id=source.branch_id,target_date=source.target_date)
    rows, missing = [], []
    known=minor(data.common_minutes)
    for row in sorted(raw,key=lambda r:r['meal_id']):
        meal, portions=row['meal_id'],row['portions']
        norm=norms.get(meal)
        minutes,batches=0,0
        if portions and norm is None:
            missing.append(meal)
            minutes,batches=None,None
        elif portions:
            batches=(portions + norm['batch_size'] - 1)//norm['batch_size']
            minutes=batches*minor(norm['minutes_per_batch'])+minor(norm['setup_minutes'])
            known+=minutes
        origin = None if norm is None else ('copied' if copied.get(meal)==norm else 'manual')
        rows.append(dict(meal_id=meal,meal_name=row.get('meal_name') or meal,portions=portions,norm=norm,
                         norm_source=origin,batches=batches,person_minutes=money(minutes) if minutes is not None else None))
    per_cook=data.available_minutes_per_cook*100
    capacity=per_cook*data.planned_cooks
    settings=dict(common_minutes=money(minor(data.common_minutes)), available_minutes_per_cook=data.available_minutes_per_cook,
                  planned_cooks=data.planned_cooks)
    report=dict(production_plan_id=plan.id,plan_name=plan.document['name'],branch_id=plan.branch_id,target_date=plan.target_date,
        data_origin=context['data_origin'],usage_mode=context['usage_mode'],source_plan_sha256=digest(plan.document),
        status='incomplete' if missing else 'complete',settings=settings,norms_source=source_info,rows=rows,missing_meal_ids=missing,
        known_person_minutes=money(known),total_person_minutes=None if missing else money(known),
        available_person_minutes=money(capacity),minimum_cooks=None if missing else (known+per_cook-1)//per_cook,
        shortage_minutes=None if missing else money(max(0,known-capacity)),spare_minutes=None if missing else money(max(0,capacity-known)))
    return report | {'preview_fingerprint':digest(dict(organization_id=plan.organization_id,source=digest(context),report=report))}


def register_workload_routes(app, *, current, get_db, roles, branch_access, audit):
    def access(request,db,actor,branch,write=False):
        if request.state.auth.kind!='web':
            reject('WEB_SESSION_REQUIRED','Откройте лист загрузки в веб-кабинете.',403)
        roles(actor,*(['admin','manager'] if write else ['admin','manager','warehouse','analyst']))
        branch_access(db,actor,branch)
        return source_context(db,actor.organization_id,branch)

    def scoped_plan(db,actor,branch,plan_id):
        plan=db.scalar(select(ProductionPlan).where(ProductionPlan.id==plan_id,ProductionPlan.organization_id==actor.organization_id,
                                                   ProductionPlan.branch_id==branch))
        if plan is None:
            reject('WORKLOAD_PLAN_NOT_FOUND','План не найден в филиале.',404)
        return plan

    def preview(db,actor,plan,data,context):
        forecast=db.get(Forecast,plan.forecast_id)
        if not forecast:
            reject('WORKLOAD_PLAN_NOT_FOUND','У плана отсутствует исходный прогноз.',409)
        validate_production_binding(plan,forecast,plan.branch_id)
        forecast_context(db,actor.organization_id,forecast)
        saved_context=plan.document.get('execution_context')
        if (not isinstance(saved_context,dict) or any(saved_context.get(k)!=v for k,v in context.items())
                or saved_context.get('organization_id')!=plan.organization_id or saved_context.get('branch_id')!=plan.branch_id
                or saved_context.get('target_date')!=plan.target_date):
            reject('WORKLOAD_SOURCE_CHANGED','Происхождение сохранённого плана не соответствует филиалу.',409)
        require_fresh(db,actor.organization_id,plan.input_lineage)
        open_day(db,plan,context)
        source = sheet_scope(db,actor,plan.branch_id,data.norms_source_sheet_id,digest(context)) if data.norms_source_sheet_id else None
        return calculate(plan,data,context,source)

    @app.post('/api/v1/production-plans/{plan_id}/workload/preview')
    def estimate(plan_id: SourceId, data: WorkloadInput, request: Request, actor=Depends(current), db=Depends(get_db)):
        context=access(request,db,actor,data.branch_id,True)
        return preview(db,actor,scoped_plan(db,actor,data.branch_id,plan_id),data,context)

    @app.post('/api/v1/production-plans/{plan_id}/workload', status_code=201)
    def save(plan_id: SourceId, data: WorkloadSave, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        context=access(request,db,actor,data.branch_id,True)
        plan=scoped_plan(db,actor,data.branch_id,plan_id)
        payload=data.model_dump()
        payload['norms']=sorted(payload['norms'],key=lambda r:r['meal_id'])
        signature=digest(dict(operation='production_workload.save',plan_id=plan_id,source=digest(context),payload=payload))
        old=previous_response(db,actor,key,signature)
        if old is not None:
            return old
        doc=preview(db,actor,plan,data,context)
        if doc['preview_fingerprint']!=data.expected_fingerprint:
            reject('WORKLOAD_PREVIEW_CHANGED','План или введённые нормы изменились. Проверьте новый расчёт.',409)
        row=WorkloadSheet(id=uuid.uuid4().hex,organization_id=actor.organization_id,branch_id=data.branch_id,production_plan_id=plan.id,
            target_date=plan.target_date,plan_name=doc['plan_name'],status=doc['status'],data_origin=context['data_origin'],
            usage_mode=context['usage_mode'],source_fingerprint=digest(context),reason=data.reason,created_at=now(),created_by=actor.id,document=doc)
        response=sheet_view(row)
        db.add(row)
        db.add(Idempotency(id=uuid.uuid4().hex,organization_id=actor.organization_id,actor_id=actor.id,key=key,
                           payload_hash=signature,response=response))
        audit(db,actor,'production_workload.saved',row.id,branch=data.branch_id,details=dict(production_plan_id=plan.id,
            target_date=plan.target_date,status=row.status,preview_fingerprint=doc['preview_fingerprint']))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            rechecked=lock_user(db,actor.id,actor.organization_id)
            if rechecked is None or not rechecked.active or not organization_active(db,rechecked.organization_id):
                reject('AUTH_REQUIRED','Доступ к листу изменился.',401)
            refreshed=access(request,db,rechecked,data.branch_id,True)
            if digest(refreshed)!=digest(context):
                reject('WORKLOAD_SOURCE_CHANGED','Источник учёта филиала изменился.',409)
            replay=previous_response(db,rechecked,key,signature)
            if replay is not None:
                return replay
            reject('WORKLOAD_WRITE_CONFLICT','Сохранение не завершилось. Проверьте список листов.',409)
        return response

    @app.get('/api/v1/workload-sheets')
    def listing(request: Request, branch_id: SourceId, production_plan_id: SourceId | None=None,
                limit: int=Query(25,ge=1,le=100), cursor: int=Query(0,ge=0), actor=Depends(current), db=Depends(get_db)):
        context=access(request,db,actor,branch_id)
        scope=[WorkloadSheet.organization_id==actor.organization_id,WorkloadSheet.branch_id==branch_id]
        if production_plan_id is not None:
            scoped_plan(db,actor,branch_id,production_plan_id)
            scope.append(WorkloadSheet.production_plan_id==production_plan_id)
        keys=('id','production_plan_id','plan_name','branch_id','target_date','status','created_at','reason','data_origin','usage_mode')
        if db.scalar(select(WorkloadSheet.id).where(*scope,WorkloadSheet.source_fingerprint!=digest(context)).limit(1)):
            reject('WORKLOAD_SOURCE_CHANGED','Источник учёта филиала изменился.',409)
        total=db.scalar(select(func.count()).select_from(WorkloadSheet).where(*scope))
        rows=db.execute(select(*(getattr(WorkloadSheet,k) for k in keys)).where(*scope)
                     .order_by(WorkloadSheet.created_at.desc(),WorkloadSheet.id.desc()).offset(cursor).limit(limit)).mappings()
        return dict(items=[dict(r) for r in rows],total=total,next_cursor=cursor+limit if cursor+limit<total else None,
                    branch_id=branch_id,data_origin=context['data_origin'],usage_mode=context['usage_mode'])

    @app.get('/api/v1/workload-sheets/{sheet_id}')
    def details(sheet_id: SourceId, branch_id: SourceId, request: Request, actor=Depends(current), db=Depends(get_db)):
        context=access(request,db,actor,branch_id)
        return sheet_view(sheet_scope(db,actor,branch_id,sheet_id,digest(context)))
