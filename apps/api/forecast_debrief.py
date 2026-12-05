"""Human post-shift observations and hypotheses, outside all forecasting inputs."""
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal
import uuid
from zoneinfo import ZoneInfo

from fastapi import Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import Index, JSON, String, UniqueConstraint, and_, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from .data_policy import DEMO_TARGET, business_clock
from .db import Base, Forecast, Idempotency, now
from .forecast_review import reconcile_day
from .meal_reservations import CommandKey, SourceId, clean_text, previous_response, source_context
from .production import digest, reject


class DebriefNote(Base):
    __tablename__ = 'forecast_debrief_notes'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    business_date: Mapped[str] = mapped_column(String(10))
    meal_id: Mapped[str] = mapped_column(String(64))
    classification: Mapped[str] = mapped_column(String(16))
    version: Mapped[int]
    category: Mapped[str] = mapped_column(String(32))
    note: Mapped[str] = mapped_column(String(500))
    revision_reason: Mapped[str | None] = mapped_column(String(500))
    actor_id: Mapped[str] = mapped_column(String(64))
    recorded_at: Mapped[str] = mapped_column(String(64), default=now)
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    evidence: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (
        UniqueConstraint('organization_id','branch_id','business_date','meal_id','classification','source_fingerprint','version',name='uq_forecast_debrief_revision'),
        Index('ix_forecast_debrief_meal','organization_id','branch_id','meal_id','business_date','classification','version'),
    )


class DebriefInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: SourceId
    business_date: date
    meal_id: SourceId
    classification: Literal['observation','hypothesis']
    category: Literal['late_delivery','queue','sold_out','service_interruption','event','other']
    text: Annotated[str, Field(min_length=3,max_length=500)]
    expected_evidence_fingerprint: Annotated[str, Field(pattern=r'^[0-9a-f]{64}$')]
    expected_version: Annotated[int, Field(strict=True,ge=0)]
    revision_reason: Annotated[str, Field(min_length=3,max_length=500)] | None = None
    @field_validator('text','revision_reason',mode='before')
    @classmethod
    def trim(cls, value):
        return None if value is None else clean_text(value)


def current_evidence(db, org, branch, day, meal, context):
    review = reconcile_day(db,org,branch,day,context=context)
    row = next((r for r in review['rows'] if r['meal_id']==meal), {})
    confirmed = row.get('fact_status')=='closed'
    observation = row.get('stockout_observation') if confirmed else None
    source_status='scenario'
    if context['data_origin']=='REAL':
        forecast=db.get(Forecast,review['forecast_id']) if review['forecast_id'] else None
        snapshot=(forecast.result.get('execution_context') or {}).get('source') if forecast else None
        source_status='unverified' if not snapshot else 'matched' if snapshot==context['source'] else 'changed'
    return dict(business_date=day, meal_id=meal, meal_name=row.get('meal_name') or meal,
                forecast_id=review['forecast_id'], forecast_kind=review['forecast_kind'], forecast_point=row.get('forecast_point'),
                forecast_source_status=source_status,
                actual_units=row.get('actual_units') if confirmed else None, delta=row.get('delta'), fact_status=row.get('fact_status','missing'),
                fact_identity=row.get('fact_identity'), stockout=row.get('stockout') if confirmed else None,
                stockout_observation=observation,
                stockout_time=observation.get('stockout_time') if observation else None,
                replenished_time=observation.get('replenished_time') if observation else None, closure_status=review['closure_status'],
                closure_version=review['closure_version'], data_origin=context['data_origin'], usage_mode=context['usage_mode'])


def eligibility(evidence, today):
    if evidence['business_date'] > today:
        return 'future_day'
    if evidence['closure_status'] != 'closed' or evidence['fact_status'] != 'closed' or evidence['fact_identity'] is None:
        return 'fact_unconfirmed'
    if evidence['forecast_kind'] not in ('prospective','synthetic_demo') or evidence['forecast_id'] is None or evidence['delta'] is None:
        return 'no_prior_forecast'
    if evidence['forecast_source_status'] not in ('matched','scenario'):
        return 'forecast_source_unverified'
    return None


def public_note(note, current):
    saved = note.evidence
    if current['fact_identity'] and current['fact_identity'] != saved['fact_identity']:
        fact_state = 'changed'
    elif current['fact_status'] != 'closed' or current['fact_identity'] is None:
        fact_state = 'unverified'
    else:
        fact_state = 'unchanged'
        if any(current[key] != saved[key] for key in ('actual_units', 'stockout')):
            fact_state = 'changed'
        elif 'stockout_observation' in saved:
            if saved['stockout_observation'] is not None and current['stockout_observation'] is None:
                fact_state = 'unverified'
            elif saved['stockout_observation'] != current['stockout_observation']:
                fact_state = 'changed'
        elif saved.get('stockout'):
            # Older versions recorded only clocks. They cannot prove that the
            # unserved count changed, even when today's count is explicit zero.
            times = ('stockout_time', 'replenished_time')
            if current['stockout_observation'] is None and any(saved.get(k) is not None for k in times):
                fact_state = 'unverified'
            elif any(saved.get(k) != current[k] for k in times):
                fact_state = 'changed'
    return dict(id=note.id, business_date=note.business_date, meal_id=note.meal_id, version=note.version,
                classification=note.classification, category=note.category, text=note.note, recorded_at=note.recorded_at,
                revision_reason=note.revision_reason, actor_id=note.actor_id, evidence=saved, fact_state=fact_state,
                forecast_changed=any(current[k]!=saved[k] for k in ('forecast_id','forecast_kind','forecast_point','forecast_source_status')),
                closure_changed=current['closure_version']!=saved['closure_version'])


def source_signature(org, branch, context, evidence):
    return digest(dict(organization_id=org, branch_id=branch, policy=context, evidence=evidence))


def previous_notes(db, filters, target, timezone_name, context, org, branch, meal):
    days = [(target-timedelta(weeks=n)).isoformat() for n in range(1,9) if target.toordinal()>n*7]
    cutoff = datetime.combine(target,datetime.min.time(),ZoneInfo(timezone_name)).astimezone(timezone.utc).isoformat()
    # Distinguish the latest interpretation from the revision that actually existed at day start.
    def latest(before=None):
        scope = [*filters,DebriefNote.business_date.in_(days)]
        if before:
            scope.append(DebriefNote.recorded_at<before)
        group = select(DebriefNote.business_date,DebriefNote.classification,func.max(DebriefNote.version).label('v')).where(*scope)
        group = group.group_by(DebriefNote.business_date,DebriefNote.classification).subquery()
        stmt = select(DebriefNote).join(group,and_(DebriefNote.business_date==group.c.business_date,
            DebriefNote.classification==group.c.classification,DebriefNote.version==group.c.v)).where(*filters)
        return {(n.business_date,n.classification):n for n in db.scalars(stmt)}
    newest, known = latest(), latest(cutoff)
    sources, result = {}, []
    for key in sorted(newest,reverse=True):
        current = newest[key]
        if current.business_date not in sources:
            sources[current.business_date] = current_evidence(db,org,branch,current.business_date,meal,context)
        evidence = sources[current.business_date]
        prior = known.get(key)
        result.append(dict(latest=public_note(current,evidence),
                           known_before_target=public_note(prior,evidence) if prior else None))
    return result


def register_forecast_debrief(app, *, current, get_db, roles, branch_access, audit):
    def scope(request,db,actor,branch,write=False):
        if request.state.auth.kind!='web':
            reject('WEB_SESSION_REQUIRED','Откройте разбор в веб-кабинете.',403)
        roles(actor,*(['admin','manager'] if write else ['admin','manager','analyst']))
        branch_access(db,actor,branch)
        context = source_context(db,actor.organization_id,branch)
        today = DEMO_TARGET if context['data_origin']=='SYNTHETIC' else business_clock(context)[1].isoformat()
        return context, today

    def filters(actor,branch,meal,context):
        return [DebriefNote.organization_id==actor.organization_id,DebriefNote.branch_id==branch,
                DebriefNote.meal_id==meal,DebriefNote.source_fingerprint==digest(context)]

    def read_snapshot(db=Depends(get_db)):
        # Compare every frozen revision with the same observed facts, even during a correction.
        if db.get_bind().dialect.name=='sqlite':
            connection=db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level':'REPEATABLE READ'})
        return db

    @app.get('/api/v1/forecast-debrief')
    def read(request: Request, branch_id: SourceId, business_date: date, meal_id: SourceId,
             limit: int=Query(12,ge=1,le=50), cursor: int=Query(0,ge=0), db=Depends(read_snapshot), actor=Depends(current)):
        context,today = scope(request,db,actor,branch_id)
        target,org=business_date.isoformat(),actor.organization_id
        evidence=current_evidence(db,org,branch_id,target,meal_id,context)
        group=filters(actor,branch_id,meal_id,context)
        specific=[*group,DebriefNote.business_date==target]
        notes=list(db.scalars(select(DebriefNote).where(*specific).order_by(DebriefNote.recorded_at.desc(),DebriefNote.id.desc())
                              .offset(cursor).limit(limit+1)))
        versions=dict(db.execute(select(DebriefNote.classification,func.max(DebriefNote.version)).where(*specific)
                                     .group_by(DebriefNote.classification)).all())
        reason=eligibility(evidence,today)
        return dict(branch_id=branch_id,business_date=target,meal_id=meal_id,business_today=today,timezone=context['timezone'] or 'UTC',
                    data_origin=context['data_origin'],usage_mode=context['usage_mode'],evidence=evidence,
                    evidence_fingerprint=source_signature(org,branch_id,context,evidence),
                    can_record=actor.role in ('admin','manager') and reason is None, unavailable_reason=reason,
                    notes=[public_note(n,evidence) for n in notes[:limit]],versions=versions,
                    next_cursor=cursor+limit if len(notes)>limit else None,
                    previous=previous_notes(db,group,business_date,context['timezone'] or 'UTC',context,org,branch_id,meal_id))

    @app.post('/api/v1/forecast-debrief',status_code=201)
    def save(data: DebriefInput, request: Request, key: CommandKey, actor=Depends(current), db=Depends(get_db)):
        context,today=scope(request,db,actor,data.branch_id,True)
        target=data.business_date.isoformat()
        signature=digest(dict(action='forecast_debrief.record',source=digest(context),body=data.model_dump(mode='json')))
        old=previous_response(db,actor,key,signature)
        if old is not None:
            return old
        evidence=current_evidence(db,actor.organization_id,data.branch_id,target,data.meal_id,context)
        if eligibility(evidence,today) or data.expected_evidence_fingerprint!=source_signature(actor.organization_id,data.branch_id,context,evidence):
            reject('DEBRIEF_EVIDENCE_CHANGED','Сверка изменилась либо ещё не подтверждена. Проверьте данные.',409)
        group=filters(actor,data.branch_id,data.meal_id,context)
        version=db.scalar(select(func.max(DebriefNote.version)).where(*group,DebriefNote.business_date==target,
                            DebriefNote.classification==data.classification)) or 0
        if data.expected_version!=version:
            reject('DEBRIEF_VERSION_CONFLICT','Другой пользователь изменил запись. Откройте актуальную версию.',409)
        if (version>0)!=(data.revision_reason is not None):
            reject('DEBRIEF_REVISION_REASON','Для исправления укажите причину изменения.')
        note=DebriefNote(id=uuid.uuid4().hex,organization_id=actor.organization_id,branch_id=data.branch_id,business_date=target,
            meal_id=data.meal_id,classification=data.classification,version=version+1,category=data.category,note=data.text,
            revision_reason=data.revision_reason,actor_id=actor.id,recorded_at=now(),source_fingerprint=digest(context),evidence=evidence)
        response=dict(branch_id=data.branch_id,note=public_note(note,evidence))
        db.add(note)
        db.add(Idempotency(id=uuid.uuid4().hex,organization_id=actor.organization_id,actor_id=actor.id,key=key,payload_hash=signature,response=response))
        audit(db,actor,'forecast_debrief.recorded',note.id,branch=data.branch_id,
              details=dict(business_date=target,meal_id=data.meal_id,classification=data.classification,version=version+1))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            reject('DEBRIEF_CONCURRENT_RETRY','Откройте актуальную запись и повторите запрос.',409)
        return response
