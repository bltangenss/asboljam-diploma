"""Shared progress on explicitly selected cooking plans. Events never post portions or stock."""
from datetime import date
from typing import Annotated, Literal
import uuid

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator
from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String, Text, UniqueConstraint, and_, event, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .data_policy import DEMO_TARGET, DataPolicyError, business_clock
from .db import Base, DayClosure, DayFinalization, Forecast, Idempotency, ProductionPlan, WorkingPlanSelection, now
from .meal_reservations import CommandKey, clean_text, source_context
from .production import SourceId, digest, forecast_context, reject, validate_production_binding
from .lineage import input_freshness

WRITE_ROLES = ('admin', 'manager')
READ_ROLES = (*WRITE_ROLES, 'warehouse', 'analyst')

class KitchenTaskEvent(Base):
    __tablename__ = 'kitchen_task_events'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    target_date: Mapped[str] = mapped_column(String(10))
    selection_id: Mapped[str] = mapped_column(ForeignKey('working_plan_selections.id'))
    meal_id: Mapped[str] = mapped_column(String(64))
    meal_name: Mapped[str] = mapped_column(Text)
    planned_portions: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    previous_state: Mapped[str] = mapped_column(String(16))
    state: Mapped[str] = mapped_column(String(16))
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    acknowledge_previous: Mapped[bool]
    actor_id: Mapped[str] = mapped_column(String(64))
    recorded_at: Mapped[str] = mapped_column(String(64))
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    __table_args__ = (
        UniqueConstraint('selection_id','meal_id','revision',name='uq_kitchen_task_revision'),
        Index('ix_kitchen_task_day','organization_id','branch_id','target_date'),
        CheckConstraint('revision > 0 AND planned_portions > 0 AND planned_portions <= 1000000000',name='ck_kitchen_task_counts'),
        CheckConstraint("(previous_state='waiting' AND state='in_progress') OR "
                        "(previous_state='in_progress' AND state IN ('waiting','ready')) OR "
                        "(previous_state='ready' AND state='in_progress')",name='ck_kitchen_task_transition'),
    )


@event.listens_for(KitchenTaskEvent, 'before_update')
@event.listens_for(KitchenTaskEvent, 'before_delete')
def _retain_event(_mapper, _connection, _row):
    raise ValueError('Kitchen progress events are immutable. Record a correction instead.')


class CookingTransition(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: SourceId
    target_date: date
    selection_id: SourceId
    expected_working_version: Annotated[int, Field(strict=True, ge=1)]
    meal_id: SourceId
    expected_revision: Annotated[int, Field(strict=True, ge=0)]
    state: Literal['waiting','in_progress','ready']
    reason: str | None = Field(default=None,max_length=1000)
    acknowledge_previous: StrictBool = False

    @field_validator('reason',mode='before')
    @classmethod
    def reason_text(cls,value):
        return None if value is None else clean_text(value) or None


def latest_events(db, org, branch, day, selection_id, source):
    """Keep only the latest event per version and dish, including explicit corrections to waiting."""
    event = KitchenTaskEvent
    latest = select(event.selection_id,event.meal_id,func.max(event.revision).label('revision')).where(
        event.organization_id==org,event.branch_id==branch,event.target_date==day
    ).group_by(event.selection_id,event.meal_id).subquery()
    query = select(event,WorkingPlanSelection).join(latest,and_(
        event.selection_id==latest.c.selection_id,event.meal_id==latest.c.meal_id,event.revision==latest.c.revision
    )).join(WorkingPlanSelection,WorkingPlanSelection.id==event.selection_id).where(
        WorkingPlanSelection.organization_id==org,WorkingPlanSelection.branch_id==branch,WorkingPlanSelection.target_date==day
    ).order_by(WorkingPlanSelection.version.desc(),event.meal_id)
    current, previous = {}, []
    for row,selection in db.execute(query):
        if row.source_fingerprint!=source:
            reject('COOKING_SOURCE_CHANGED','Источник журнала готовки изменился.',409)
        entry = dict(meal_id=row.meal_id,meal_name=row.meal_name,planned_portions=row.planned_portions,
                     state=row.state,revision=row.revision,actor_id=row.actor_id,recorded_at=row.recorded_at)
        if selection.id==selection_id:
            current[row.meal_id]=entry
        elif row.state!='waiting':
            previous.append(dict(entry,selection_id=selection.id,selection_version=selection.version,
                                 production_plan_id=selection.production_plan_id))
    return current,previous


def plan_rows(db, selection, plan):
    if plan is None or plan.forecast_id!=selection.forecast_id or plan.target_date!=selection.target_date:
        return None,'unknown'
    forecast = db.get(Forecast,selection.forecast_id)
    if forecast is None or forecast.branch_id!=selection.branch_id:
        return None,'unknown'
    try:
        validate_production_binding(plan,forecast,selection.branch_id)
        context = forecast_context(db,selection.organization_id,forecast)
        if (plan.document.get('execution_context')!=context or selection.data_origin!=context['data_origin']
                or selection.usage_mode!=context['usage_mode']):
            return None,'unknown'
    except (HTTPException,DataPolicyError,ValueError,KeyError,TypeError,AttributeError):
        return None,'unknown'
    cache = {}
    states = {input_freshness(db,selection.organization_id,lineage,state_cache=cache)
              for lineage in (forecast.result.get('input_lineage'),plan.input_lineage)}
    freshness = 'changed' if 'changed' in states else 'unchanged' if states=={'unchanged'} else 'unknown'
    return [line for line in plan.document['portions'] if line['portions']>0],freshness


def board(db, actor, branch, day, context):
    org = actor.organization_id
    today = DEMO_TARGET if context['data_origin']=='SYNTHETIC' else business_clock(context)[1].isoformat()
    selection = db.scalar(select(WorkingPlanSelection).filter_by(organization_id=org,branch_id=branch,target_date=day)
                          .order_by(WorkingPlanSelection.version.desc()).limit(1))
    result = dict(branch_id=branch,target_date=day,business_today=today,data_origin=context['data_origin'],
                  usage_mode=context['usage_mode'],timezone=context['timezone'] or 'UTC',selection=None,
                  plan_freshness='unknown',write_allowed=False,blocked_reason='no_working_plan',rows=[],previous_rows=[])
    if selection is None:
        return result
    plan = db.scalar(select(ProductionPlan).filter_by(organization_id=org,branch_id=branch,id=selection.production_plan_id))
    lines,freshness = plan_rows(db,selection,plan)
    current,previous = latest_events(db,org,branch,day,selection.id,digest(context))
    result['selection'] = dict(id=selection.id,version=selection.version,production_plan_id=selection.production_plan_id,
                               plan_name=(plan.document.get('name') if lines is not None else None) or selection.production_plan_id)
    result['previous_rows']=previous
    for line in lines or []:
        meal=line['meal_id']
        saved = current.get(meal)
        if saved and saved['planned_portions'] != line['portions']:
            freshness = 'changed'
        result['rows'].append(saved or dict(meal_id=meal,meal_name=line.get('meal_name') or meal,
            planned_portions=line['portions'],state='waiting',revision=0,actor_id=None,recorded_at=None))
    result['plan_freshness']=freshness
    date_scope=dict(organization_id=org,branch_id=branch,business_date=day)
    closed=db.scalar(select(or_(select(DayClosure.version).filter_by(**date_scope,status='closed').exists(),
                                select(DayFinalization.id).filter_by(**date_scope,revoked_at=None).exists())))
    if day!=today:
        result['blocked_reason']='outside_business_day'
    elif closed:
        result['blocked_reason']='day_closed'
    elif freshness!='unchanged':
        result['blocked_reason']='plan_changed'
    elif actor.role not in WRITE_ROLES:
        result['blocked_reason']='read_only'
    else:
        result.update(blocked_reason=None,write_allowed=True)
    return result


def register_cooking_queue(app, *, current, get_db, roles, branch_access, audit):
    def access(request,db,actor,branch,write=False):
        if request.state.auth.kind!='web':
            reject('WEB_SESSION_REQUIRED','Откройте журнал готовки в веб-кабинете.',403)
        roles(actor, *(WRITE_ROLES if write else READ_ROLES))
        branch_access(db,actor,branch)
        return source_context(db,actor.organization_id,branch)

    def read_snapshot(db=Depends(get_db)):
        if db.get_bind().dialect.name=='sqlite':
            connection=db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level':'REPEATABLE READ'})
        return db

    @app.get('/api/v1/cooking-queue')
    def read(request:Request,branch_id:SourceId,target_date:date,db=Depends(read_snapshot),actor=Depends(current)):
        context=access(request,db,actor,branch_id)
        return board(db,actor,branch_id,target_date.isoformat(),context)

    @app.post('/api/v1/cooking-queue/transitions',status_code=201)
    def change(data:CookingTransition,request:Request,key:CommandKey,actor=Depends(current),db=Depends(get_db)):
        org,branch,day=actor.organization_id,data.branch_id,data.target_date.isoformat()
        context=access(request,db,actor,branch,write=True)
        signature=digest(dict(action='cooking_queue.transition.v1',source=context,payload=data.model_dump(mode='json')))
        old=db.scalar(select(Idempotency).filter_by(organization_id=org,actor_id=actor.id,key=key))
        if old:
            if old.payload_hash!=signature:
                reject('IDEMPOTENCY_CONFLICT','Этот ключ уже использован для другой команды.',409)
            return old.response
        # current() holds the common Organization -> User write lock throughout this transaction.
        report=board(db,actor,branch,day,context)
        selection=report['selection']
        if not selection or selection['id']!=data.selection_id or selection['version']!=data.expected_working_version:
            reject('COOKING_SELECTION_CHANGED','Рабочий вариант изменился. Обновите журнал.',409)
        if report['blocked_reason'] in ('outside_business_day','day_closed'):
            reject('COOKING_DAY_LOCKED','Отметки доступны только в открытый операционный день.',409)
        if not report['write_allowed']:
            reject('COOKING_PLAN_CHANGED','Основание рабочего плана изменилось.',409)
        row=next((item for item in report['rows'] if item['meal_id']==data.meal_id),None)
        if row is None:
            reject('COOKING_MEAL_NOT_PLANNED','Блюдо не входит в приготовление по этой версии.')
        if row['revision']!=data.expected_revision:
            reject('COOKING_REVISION_CONFLICT','Другой сотрудник уже изменил статус блюда.',409)
        before=row['state']
        allowed={'waiting':('in_progress',),'in_progress':('ready','waiting'),'ready':('in_progress',)}
        if data.state not in allowed[before]:
            reject('COOKING_STATE_INVALID','Этот переход недоступен из текущего состояния.')
        repeat_risk=before=='waiting' and any(item['meal_id']==data.meal_id for item in report['previous_rows'])
        if repeat_risk and not data.acknowledge_previous:
            reject('COOKING_PREVIOUS_ACK_REQUIRED','Сверьте готовку по предыдущему рабочему плану.')
        if data.acknowledge_previous and not repeat_risk:
            reject('COOKING_ACK_UNEXPECTED','Для этого перехода нет подтверждаемых прошлых отметок.')
        if (repeat_risk or before=='ready' or data.state=='waiting') and len(data.reason or '')<3:
            reject('COOKING_REASON_REQUIRED','Укажите причину решения.')
        event=KitchenTaskEvent(id=uuid.uuid4().hex,organization_id=org,branch_id=branch,target_date=day,
            selection_id=selection['id'],meal_id=data.meal_id,meal_name=row['meal_name'],planned_portions=row['planned_portions'],
            revision=row['revision']+1,previous_state=before,state=data.state,actor_id=actor.id,recorded_at=now(),
            acknowledge_previous=data.acknowledge_previous,reason=data.reason,source_fingerprint=digest(context))
        receipt={name:getattr(event,name) for name in ('branch_id','target_date','selection_id','meal_id','previous_state',
                  'state','revision','actor_id','recorded_at','reason','acknowledge_previous')}
        receipt.update(selection_version=selection['version'],production_plan_id=selection['production_plan_id'])
        db.add(event)
        db.add(Idempotency(id=uuid.uuid4().hex,organization_id=org,actor_id=actor.id,key=key,payload_hash=signature,response=receipt))
        audit(db,actor,'cooking_queue.transition',event.id,branch=branch,details=receipt)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            reject('COOKING_REVISION_CONFLICT','Обновите статус блюда и проверьте результат.',409)
        return receipt
