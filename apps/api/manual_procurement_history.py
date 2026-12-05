"""Find saved manual menus and their calculation attempts without starting a job."""
import base64
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import json
import re
from typing import Annotated, Literal

from fastapi import Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import LargeBinary, Text, and_, case, cast, func, literal, or_, select, union
from sqlalchemy.dialects.postgresql import JSONB

from .data_policy import DEMO_TARGET, business_clock
from .db import Audit, Job, ManualProcurementBasis, Plan
from .manual_procurement import ID, _branch_source, verify_saved_basis
from .meal_reservations import ServiceDate, SourceId, reject
from .production import digest


MAX_DOCUMENT_BYTES = 2 * 1024 * 1024
PAGE_BYTES = 6 * 1024 * 1024
SUMMARY_LIMIT = 100
PAGE_ACTIVITY_LIMIT = 400
MAX_PURCHASE_BYTES = 2 * 1024 * 1024
RunState = Literal['queued', 'running', 'failed', 'ready', 'approved', 'rejected']
Limit = Annotated[int, Query(ge=1, le=50)]
Cursor = Annotated[str | None, Query(max_length=512)]


class HistoryContext(BaseModel):
    organization_id: str
    branch_id: str
    data_origin: Literal['REAL','SYNTHETIC']
    usage_mode: Literal['TEST','PILOT','DEMO']
    timezone: str | None
    currency: str
    source: dict | None


class ActivityCounts(BaseModel):
    queued: int = 0
    running: int = 0
    failed: int = 0
    ready: int = 0
    approved: int = 0
    rejected: int = 0
    unknown: int = 0
    complete: bool = True


class SavedMenu(BaseModel):
    id: str
    name: str
    actor_id: str
    created_at: str
    meal_count: int
    total_portions: int
    preview_fingerprint: str
    activity: ActivityCounts


class MenuPage(BaseModel):
    organization_id: str
    branch_id: str
    target_date: str
    public_context: HistoryContext
    items: list[SavedMenu]
    next_cursor: str | None
    partial: bool


class Calculation(BaseModel):
    status: RunState
    run_id: str
    plan_id: str | None
    plan_version: int | None
    budget: str
    created_at: str


class CalculationPage(BaseModel):
    organization_id: str
    branch_id: str
    basis_id: str
    target_date: str
    preview_fingerprint: str
    public_context: HistoryContext
    items: list[Calculation]
    next_cursor: str | None
    partial: bool
    unknown_count: int


def scope_header(org, branch, source):
    return dict(organization_id=org, branch_id=branch, data_origin=source['data_origin'], usage_mode=source['usage_mode'],
                currency=source['currency'], timezone=source['timezone'],
                source={k: source['source'][k] for k in ('source_id','mapping_version','branch_id','purpose','version')}
                    if source['source'] else None)


def bookmark(binding, stamp, identifier):
    # The scope digest includes the full private source identity. No source data is encoded in the cursor.
    raw = json.dumps([stamp, identifier, digest([binding, stamp, identifier])], separators=(',', ':')).encode()
    return base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=')


def after_cursor(token, binding, stamp, identifier):
    if token is None:
        return ()
    try:
        if not token or not re.fullmatch(r'[A-Za-z0-9_-]+',token):
            raise ValueError()
        values = json.loads(base64.b64decode(token + '='*(-len(token)%4), altchars=b'-_', validate=True))
        if (not isinstance(values,list) or len(values)!=3 or
                not all(isinstance(v,str) and 0<len(v)<=64 for v in values)):
            raise ValueError()
        saved_at, record_id = values[:2]
        if bookmark(binding,saved_at,record_id)!=token:
            raise ValueError()
    except (ValueError, TypeError, UnicodeError):
        reject('MANUAL_HISTORY_CURSOR','Страница относится к другому списку либо курсор повреждён.',422)
    return (or_(stamp < saved_at, and_(stamp == saved_at, identifier < record_id)),)


def size_expression(db, column):
    raw = cast(column, Text)
    return func.length(cast(raw, LargeBinary)) if db.get_bind().dialect.name=='sqlite' else func.octet_length(raw)


def menu_source_matches(context, source):
    """Skip records from a prior source before exposing any titles, counters or page markers."""
    checks = [context['data_origin'].as_string()==source['data_origin'], context['usage_mode'].as_string()==source['usage_mode']]
    if source['source'] is None:
        checks.append(context['source'].as_string().is_(None))
    else:
        for key,value in source['source'].items():
            member = context['source'][key]
            checks.append((member.as_integer() if key=='version' else member.as_string())==value)
    return and_(*checks)


def private_source_verified(row, org, branch, source):
    verify_saved_basis(row,org,branch)
    context=row.document['execution_context']
    return all(context.get(key)==value for key,value in source.items())


def same_json(db, left, right):
    # SQL compares the complete sealed evidence. Transfer only the boolean.
    if db.get_bind().dialect.name == 'sqlite':
        def nodes(document):
            tree = func.json_tree(document).table_valued('fullkey', 'type', 'atom')
            return select(tree.c.fullkey, tree.c.type, tree.c.atom).correlate(Plan, ManualProcurementBasis)

        a, b = nodes(left), nodes(right)
        # Most writes preserve order. A separate calculation process may reorder object members.
        return case((func.json(left) == func.json(right), True),
                    else_=and_(~a.except_(b).exists(), ~b.except_(a).exists()))
    return cast(left, JSONB) == cast(right, JSONB)


def activity_rows(db, org, branch, wanted, *, limit, cursor=None, binding=None):
    """Page lightweight headers before comparing bounded purchase documents."""
    job_basis = Job.payload['manual_basis_id'].as_string()
    audit_basis = Audit.details['manual_basis_id'].as_string()
    jscope = (Job.organization_id == org, Job.branch_id == branch, Job.kind == 'procurement')
    pscope = (Plan.organization_id == org, Plan.branch_id == branch)
    ascope = (Audit.organization_id == org, Audit.branch_id == branch, Audit.action == 'procurement.queued',
              audit_basis.in_(wanted))
    logs = (select(Audit.entity_id.label('run_id'), audit_basis.label('basis_id'), func.count().label('entries'),
                   func.min(Audit.actor_id).label('actor'), func.min(Audit.created_at).label('logged'),
                   func.min(Audit.details['demand_basis'].as_string()).label('kind'))
            .where(*ascope).group_by(Audit.entity_id, audit_basis).cte('menu_logs'))
    heads = union(select(Job.id.label('run_id'), job_basis.label('basis_id')).where(*jscope, job_basis.in_(wanted)),
                  select(Plan.id, Plan.manual_basis_id).where(*pscope, Plan.manual_basis_id.in_(wanted)),
                  select(logs.c.run_id, logs.c.basis_id)).cte('menu_runs')

    def join_witnesses(statement, keys):
        return (statement.select_from(keys)
                .outerjoin(Job, and_(Job.id == keys.c.run_id, *jscope))
                .outerjoin(Plan, and_(Plan.id == keys.c.run_id, *pscope))
                .outerjoin(logs, and_(logs.c.run_id == keys.c.run_id, logs.c.basis_id == keys.c.basis_id)))

    created = func.coalesce(Job.created_at, Plan.created_at, logs.c.logged)
    sort = (created.desc(), heads.c.run_id.desc())
    headers = join_witnesses(select(heads.c.run_id, heads.c.basis_id, created.label('created_at')), heads)
    if binding is not None:
        bounded = (headers.add_columns(literal(0).label('rank')).where(*after_cursor(cursor, binding, created, heads.c.run_id))
                   .order_by(*sort).limit(limit + 1).cte('menu_page'))
    else:
        rank = func.row_number().over(partition_by=heads.c.basis_id, order_by=sort)
        ranked = headers.add_columns(rank.label('rank')).subquery()
        bounded = select(ranked).where(ranked.c.rank <= limit + 1).cte('menu_page')
    basis = ManualProcurementBasis
    verified_plan = case((and_(Plan.id.is_not(None), size_expression(db, Plan.result) <= MAX_PURCHASE_BYTES), and_(
        Plan.result['branch_id'].as_string() == branch,
        Plan.result['demand_basis'].as_string() == 'manual_portions',
        Plan.result['strategy'].as_string() == 'point',
        Plan.result['manual_basis_id'].as_string() == bounded.c.basis_id,
        Plan.result['target_date'].as_string() == basis.target_date,
        Plan.result['data_origin'].as_string() == basis.document['execution_context']['data_origin'].as_string(),
        Plan.result['production_plan_id'].as_string().is_(None),
        Plan.result['production_plan_evidence'].as_string().is_(None),
        same_json(db, Plan.result['execution_context'], basis.document['execution_context']),
        same_json(db, Plan.result['manual_basis_evidence'], basis.document),
    )), else_=False)
    fields = (bounded.c.basis_id, bounded.c.run_id, bounded.c.created_at, bounded.c.rank,
              Job.id.label('job_id'), Job.status.label('job_status'), Job.actor_id.label('job_actor'), Job.result_id,
              job_basis.label('job_basis'), Job.payload['branch_id'].as_string().label('payload_branch'),
              Job.payload['strategy'].as_string().label('strategy'), func.substr(Job.payload['budget'].as_string(), 1, 33).label('budget'),
              Job.payload['forecast_id'].as_string().label('job_forecast'), Job.payload['production_plan_id'].as_string().label('job_production'),
              logs.c.entries, logs.c.actor, logs.c.kind, Plan.id.label('plan_id'), Plan.status.label('plan_status'),
              Plan.version, Plan.forecast_id, Plan.manual_basis_id.label('plan_basis'), verified_plan.label('verified_plan'),
              func.substr(Plan.result['budget'].as_string(), 1, 33).label('plan_budget'))
    statement = (join_witnesses(select(*fields), bounded).join(basis, and_(basis.id == bounded.c.basis_id,
                 basis.organization_id == org, basis.branch_id == branch)))
    if binding is not None:
        statement = statement.order_by(bounded.c.created_at.desc(), bounded.c.run_id.desc())
    return db.execute(statement).mappings()


def checked_calculation(row, basis):
    try:
        if (row.job_id!=row.run_id or not re.fullmatch(ID,row.run_id) or row.entries!=1 or row.actor!=row.job_actor or
                row.kind!='manual_portions' or row.job_basis!=basis.id or row.payload_branch!=basis.branch_id or
                row.strategy!='point' or row.job_forecast is not None or row.job_production is not None):
            return None
        if not isinstance(row.budget,str) or len(row.budget)>32:
            return None
        amount=Decimal(row.budget)
        if (not amount.is_finite() or not 0<=amount<=1_000_000_000 or amount!=amount.quantize(Decimal('0.01')) or
                datetime.fromisoformat(row.created_at).utcoffset() is None):
            return None
        if row.job_status in ('queued','running','failed'):
            if row.result_id is not None or row.plan_id is not None:
                return None
            status=row.job_status
        elif (row.job_status=='succeeded' and row.result_id==row.run_id==row.plan_id and row.plan_basis==basis.id and
              row.forecast_id is None and row.verified_plan and isinstance(row.plan_budget,str) and
              len(row.plan_budget)<=32 and Decimal(row.plan_budget)==amount and type(row.version) is int and
              (row.plan_status=='ready' and row.version==1 or row.plan_status in ('approved','rejected') and row.version>=2)):
            status=row.plan_status
        else:
            return None
        return Calculation(status=status,run_id=row.run_id,plan_id=row.plan_id,plan_version=row.version,
                           budget=format(amount.quantize(Decimal('0.01')),'f'),created_at=row.created_at)
    except (TypeError,ValueError,InvalidOperation,OverflowError):
        return None


def _counts(db,org,branch,rows):
    counts={row.id:ActivityCounts() for row in rows}
    if not counts:
        return counts
    bases={row.id:row for row in rows}
    limit=min(SUMMARY_LIMIT,max(1,PAGE_ACTIVITY_LIMIT//len(counts)))
    for item in activity_rows(db,org,branch,list(counts),limit=limit):
        state=counts[item.basis_id]
        if item.rank>limit:
            state.complete=False
            continue
        seen=checked_calculation(item,bases[item.basis_id])
        key=seen.status if seen else 'unknown'
        setattr(state,key,getattr(state,key)+1)
    return counts


def register_history(app,path,*,current,snapshot,access):
    @app.get(path,response_model=MenuPage)
    def saved_menus(branch_id:SourceId,target_date:ServiceDate,request:Request,limit:Limit=20,cursor:Cursor=None,
                    db=Depends(snapshot),user=Depends(current)):
        access(db,user,branch_id,request)
        org=user.organization_id
        source=_branch_source(db,org,branch_id)
        try:
            day=date.fromisoformat(target_date)
            if day.isoformat()!=target_date or (source['data_origin']=='SYNTHETIC' and target_date!=DEMO_TARGET or
                                                source['data_origin']=='REAL' and day>business_clock(source)[1]):
                raise ValueError()
        except ValueError:
            reject('MANUAL_HISTORY_DAY','Выберите допустимую дату истории этого филиала.',422)
        binding=digest(['manual-menus-v1',org,branch_id,target_date,source])
        menu=ManualProcurementBasis
        condition=(menu.organization_id==org,menu.branch_id==branch_id,menu.target_date==target_date,
                   menu_source_matches(menu.document['execution_context'],source))
        candidates=db.execute(select(menu.id,menu.created_at,
            (size_expression(db,menu.document)+size_expression(db,menu.input_lineage)).label('size'))
            .where(*condition,*after_cursor(cursor,binding,menu.created_at,menu.id))
            .order_by(menu.created_at.desc(),menu.id.desc()).limit(limit+1)).all()
        take=[]; scanned=[]; volume=0; partial=False
        for entry in candidates[:limit]:
            if entry.size>MAX_DOCUMENT_BYTES:
                partial=True;scanned.append(entry);continue
            if volume+entry.size>PAGE_BYTES:
                partial=True;break
            volume+=entry.size;scanned.append(entry);take.append(entry.id)
        documents={row.id:row for row in db.scalars(select(menu).where(*condition,menu.id.in_(take)))} if take else {}
        verified=[]
        for identifier in take:
            item=documents.get(identifier)
            try:
                if item is None or not private_source_verified(item,org,branch_id,source):
                    partial=True
                    continue
                verified.append(item)
            except (HTTPException,KeyError,TypeError,ValueError):
                partial=True
        summaries=_counts(db,org,branch_id,verified)
        items=[SavedMenu(id=r.id,name=r.document['name'],actor_id=r.actor_id,created_at=r.created_at,
                         meal_count=len(r.document['portions']),total_portions=sum(v['portions'] for v in r.document['portions']),
                         preview_fingerprint=r.document['preview_fingerprint'],activity=summaries[r.id]) for r in verified]
        more=bookmark(binding,scanned[-1].created_at,scanned[-1].id) if scanned and len(scanned)<len(candidates) else None
        return dict(organization_id=org,branch_id=branch_id,target_date=target_date,public_context=scope_header(org,branch_id,source),
                    items=items,next_cursor=more,partial=partial or any(s.unknown or not s.complete for s in summaries.values()))

    @app.get(path+'/{basis_id}/activity',response_model=CalculationPage)
    def saved_menu_activity(basis_id:SourceId,branch_id:SourceId,request:Request,limit:Limit=20,cursor:Cursor=None,
                            db=Depends(snapshot),user=Depends(current)):
        access(db,user,branch_id,request)
        org=user.organization_id;source=_branch_source(db,org,branch_id)
        menu=ManualProcurementBasis
        scope=(menu.id==basis_id,menu.organization_id==org,menu.branch_id==branch_id,menu_source_matches(menu.document['execution_context'],source))
        size=db.scalar(select(size_expression(db,menu.document)+size_expression(db,menu.input_lineage)).where(*scope))
        if size is None:
            reject('MANUAL_PROCUREMENT_NOT_FOUND','Сохранённое меню не найдено.',404)
        if size>MAX_DOCUMENT_BYTES:
            reject('MANUAL_HISTORY_LIMIT','Для перечня расчётов размер сохранённого меню слишком велик.',409)
        basis=db.scalar(select(menu).where(*scope))
        if not private_source_verified(basis,org,branch_id,source):
            reject('SOURCE_CONTEXT_CHANGED','Источник сохранённого меню изменился.',409)
        binding=digest(['manual-calculations-v1',org,branch_id,basis_id,basis.target_date,source])
        matches=activity_rows(db,org,branch_id,[basis_id],limit=limit,cursor=cursor,binding=binding).all()
        page=matches[:limit]
        items=[calculation for row in page if (calculation:=checked_calculation(row,basis)) is not None]
        unknown=len(page)-len(items)
        more=bookmark(binding,page[-1].created_at,page[-1].run_id) if len(matches)>limit else None
        return dict(organization_id=org,branch_id=branch_id,basis_id=basis.id,target_date=basis.target_date,
                    preview_fingerprint=basis.document['preview_fingerprint'],public_context=scope_header(org,branch_id,source),
                    items=items,next_cursor=more,partial=bool(unknown),unknown_count=unknown)
