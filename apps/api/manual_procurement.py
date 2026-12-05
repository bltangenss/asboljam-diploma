"""A manager's immutable, explicitly entered menu for a single purchasing day."""
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import re
from typing import Annotated, Literal
import uuid
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .accounts import lock_user
from .data_policy import DEMO_TARGET, DataPolicyError, business_clock, ensure_rows
from .db import Audit, Idempotency, ManualProcurementBasis, Record
from .importing import natural_key
from .lineage import capture_lineage, input_freshness
from .meal_reservations import CommandKey, ServiceDate, SourceId, clean_text, reject, source_context
from .production import ProductionPortion, digest
from .stock import StockError, recipe_requirements
from .stock_recipes import resolve_recipes
from .tenants import organization_active


SHA = r'^[a-f0-9]{64}$'
ID = r'[A-Za-z0-9_-]{1,64}'


class ManualBasisInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: SourceId
    target_date: ServiceDate
    name: str = Field(min_length=1, max_length=120)
    reason: str = Field(min_length=3, max_length=1000)
    portions: list[ProductionPortion] = Field(min_length=1, max_length=1000)
    _labels = field_validator('name','reason',mode='before')(clean_text)

    @model_validator(mode='after')
    def portions_are_explicit(self):
        if len({row.meal_id for row in self.portions}) != len(self.portions) or not any(row.portions for row in self.portions):
            raise ValueError('Use each meal once and include at least one positive portion count.')
        return self


class ManualBasisSave(ManualBasisInput):
    expected_fingerprint: Annotated[str, Field(pattern=SHA)]


class ManualMenuRow(ProductionPortion):
    meal_name: str


class GrossLine(BaseModel):
    ingredient_id: str
    ingredient_name: str
    unit: Literal['kg','L']
    gross_required: str


class BasisPreview(BaseModel):
    organization_id: str
    branch_id: str
    target_date: str
    name: str
    reason: str
    demand_basis: Literal['manual_portions']
    portions: list[ManualMenuRow]
    requirements: list[GrossLine]
    recipe_evidence: dict
    public_context: dict
    preview_fingerprint: str


class BasisReceipt(BaseModel):
    id: str
    organization_id: str
    branch_id: str
    target_date: str
    demand_basis: Literal['manual_portions']
    preview_fingerprint: str


class BasisView(BasisPreview):
    id: str
    version: Literal['manual-basis-v1']
    actor_id: str
    created_at: str
    input_freshness: Literal['unchanged','changed','unknown']


def validate_manual_context(context, branch_id, *, target_date=None):
    """Validate this context on its own terms; it has no forecast origin or training cutoff."""
    try:
        if (not isinstance(context,dict) or context['version']!='manual-procurement-v1' or
                context['manual_kind']!='manual_portions' or context['date_policy']!='manual_target' or
                context['branch_id']!=branch_id or not re.fullmatch(ID,branch_id) or
                not isinstance(context['organization_id'],str) or not context['organization_id'] or
                context['currency']!='KZT' or any(k in context for k in ('origin','horizon_days','finalization'))):
            raise ValueError()
        target=context['target_date']
        if date.fromisoformat(target).isoformat()!=target or context['inventory_snapshot_date']!=target or target_date is not None and target_date!=target:
            raise ValueError()
        stamp=datetime.fromisoformat(context['as_of_utc'])
        zone=ZoneInfo(context['timezone']) if context['timezone'] else timezone.utc
        if stamp.tzinfo is None or stamp.utcoffset()!=timedelta(0) or stamp.astimezone(zone).date().isoformat()!=context['as_of_date']:
            raise ValueError()
        source=context['source']
        if context['data_origin']=='SYNTHETIC':
            if context['data_policy']!='synthetic_only' or context['usage_mode']!='DEMO' or source is not None or target!=DEMO_TARGET:
                raise ValueError()
        elif context['data_origin']=='REAL':
            if (context['data_policy']!='real_only' or not context['timezone'] or target!=context['as_of_date'] or
                    not isinstance(source,dict) or source['branch_id']!=branch_id or type(source['version']) is not int or source['version']!=1 or
                    (context['usage_mode'],source['purpose']) not in {('TEST','test_fixture'),('PILOT','pilot')} or
                    any(not isinstance(source[k],str) or not source[k].strip() for k in ('source_id','mapping_version','authorization_reference'))):
                raise ValueError()
        else:
            raise ValueError()
    except (KeyError,TypeError,ValueError,OverflowError):
        raise ValueError('Invalid manual procurement context') from None


def _current_date(context):
    return DEMO_TARGET if context['data_origin']=='SYNTHETIC' else business_clock(context)[1].isoformat()


def _branch_source(db, organization_id, branch_id):
    source = source_context(db, organization_id, branch_id)
    key = natural_key('branches', {'branch_id': branch_id})
    branch = db.scalar(select(Record).filter_by(organization_id=organization_id, kind='branches',
                                                branch_id=branch_id, natural_key=key))
    if branch is None or not isinstance(branch.data, dict) or branch.data.get('branch_id') != branch_id:
        reject('BRANCH_NOT_FOUND','Не удалось подтвердить филиал для этого источника.',404)
    ensure_rows(source, [branch.data])
    return source


def _public_context(context):
    public = {key: context[key] for key in ('organization_id', 'branch_id', 'data_origin', 'usage_mode',
        'timezone', 'currency', 'version', 'manual_kind', 'date_policy', 'as_of_utc', 'as_of_date',
        'target_date', 'inventory_snapshot_date')}
    source = context['source']
    public['source'] = {key: source[key] for key in ('source_id','mapping_version','branch_id','purpose','version')} if source else None
    return public


def require_same_current_source(db, organization_id, branch_id, context, *, current_day=False):
    try:
        validate_manual_context(context,branch_id)
    except ValueError:
        raise DataPolicyError('EXECUTION_CONTEXT_INVALID','Не удалось проверить основание ручной закупки.',409) from None
    source=_branch_source(db,organization_id,branch_id)
    if context['organization_id']!=organization_id or any(context.get(k)!=v for k,v in source.items()):
        raise DataPolicyError('SOURCE_CONTEXT_CHANGED','Источник ручного расчёта изменился.',409)
    if current_day and context['target_date']!=_current_date(source):
        reject('MANUAL_PROCUREMENT_DAY','Ручная закупка доступна на текущую рабочую дату филиала.',409)


def _context(db, organization_id, branch_id, target):
    source=_branch_source(db,organization_id,branch_id)
    stamp,local=business_clock(source)
    if target!=(DEMO_TARGET if source['data_origin']=='SYNTHETIC' else local.isoformat()):
        reject('MANUAL_PROCUREMENT_DAY','Выберите текущую рабочую дату филиала.',422)
    context=dict(source,version='manual-procurement-v1',manual_kind='manual_portions',date_policy='manual_target',
                 organization_id=organization_id,branch_id=branch_id,as_of_utc=stamp.astimezone(timezone.utc).isoformat(),
                 as_of_date=local.isoformat(),target_date=target,inventory_snapshot_date=target)
    validate_manual_context(context,branch_id,target_date=target)
    return context


def validate_manual_evidence(document, basis_id, branch_id, *, context):
    """Return only the positive explicit cooking demand. A saved zero stays visible in the document."""
    try:
        if (not isinstance(document,dict) or document['version']!='manual-basis-v1' or document['demand_basis']!='manual_portions' or
                not isinstance(basis_id,str) or not re.fullmatch(ID,basis_id) or document['id']!=basis_id or
                document['organization_id']!=context['organization_id'] or document['branch_id']!=branch_id or
                document['execution_context']!=context or document['public_context']!=_public_context(context) or
                not isinstance(document['actor_id'],str) or not document['actor_id'] or document['created_at']!=context['as_of_utc'] or
                not isinstance(document['name'],str) or not 1<=len(document['name'].strip())<=120 or
                not isinstance(document['reason'],str) or not 3<=len(document['reason'].strip())<=1000 or
                not re.fullmatch(SHA,document['lineage_sha256']) or not re.fullmatch(SHA,document['preview_fingerprint']) or
                not isinstance(document['requirements'],list) or not document['requirements'] or not isinstance(document['recipe_evidence'],dict)):
            raise ValueError()
        validate_manual_context(context,branch_id,target_date=document['target_date'])
        rows=document['portions']
        if not isinstance(rows,list) or not 1<=len(rows)<=1000:
            raise ValueError()
        values={}
        for row in rows:
            meal=row['meal_id']
            if (not isinstance(meal,str) or not re.fullmatch(ID,meal) or meal in values or not isinstance(row['meal_name'],str) or
                    not row['meal_name'].strip() or type(row['portions']) is not int or not 0<=row['portions']<=1_000_000_000):
                raise ValueError()
            values[meal]=row['portions']
        if not any(values.values()):
            raise ValueError()
        return {meal:n for meal,n in values.items() if n}
    except (KeyError,TypeError,ValueError):
        raise ValueError('Invalid immutable manual procurement basis') from None


def _recipes(db, org, branch, day, menu):
    resolved=resolve_recipes(db,org,branch,day,list(menu))
    positive={meal:count for meal,count in menu.items() if count}
    requirements,arithmetic=recipe_requirements(resolved['recipes'],resolved['ingredients'],positive,
        {meal:resolved['versions'][meal] for meal in positive})
    for row in requirements:
        row['ingredient_name']=resolved['ingredients'][row['ingredient_id']]['ingredient_name']
    # All selected versions (including explicit zeros) belong to the evidence.
    stable=dict(versions=resolved['versions'],dated_fingerprint=resolved['fingerprint'],**arithmetic)
    return requirements,stable


def _preview(db, org, data):
    context=_context(db,org,data.branch_id,data.target_date)
    pairs={row.meal_id:row.portions for row in sorted(data.portions,key=lambda r:r.meal_id)}
    keys=[natural_key('meals',dict(meal_id=m)) for m in pairs]
    records=list(db.scalars(select(Record).filter_by(organization_id=org,kind='meals').where(Record.natural_key.in_(keys))))
    menus={}
    for row in records:
        saved=row.data
        if (row.branch_id is not None or not isinstance(saved,dict) or saved.get('branch_id') is not None or saved.get('meal_id') not in pairs or
                natural_key('meals',saved)!=row.natural_key or not isinstance(saved.get('meal_name'),str) or not saved['meal_name'].strip()):
            reject('MANUAL_PROCUREMENT_MENU','Выбранное блюдо не удалось проверить.',409)
        menus[saved['meal_id']]=saved
    if menus.keys()!=pairs.keys():
        reject('MANUAL_PROCUREMENT_MENU','Выбранное блюдо отсутствует в каталоге филиала.',409)
    ensure_rows(context,menus.values())
    requirements,recipe_evidence=_recipes(db,org,data.branch_id,data.target_date,pairs)
    lineage=capture_lineage(db,org,[dict(kind='meals',rows=list(menus.values()),exact_keys=keys)])
    menu=[dict(meal_id=m,meal_name=menus[m]['meal_name'],portions=n) for m,n in pairs.items()]
    view=dict(organization_id=org,branch_id=data.branch_id,target_date=data.target_date,demand_basis='manual_portions',
              name=data.name,reason=data.reason,portions=menu,requirements=requirements,recipe_evidence=recipe_evidence,
              public_context={k:v for k,v in _public_context(context).items() if k not in ('as_of_utc','as_of_date')})
    seal=digest(dict(view=view,lineage=lineage,private_source=context['source']))
    return dict(view,preview_fingerprint=seal),lineage,context


def public_manual_document(doc):
    fields=('id','version','organization_id','branch_id','target_date','actor_id','created_at','name','reason','demand_basis',
            'portions','requirements','recipe_evidence','public_context','preview_fingerprint')
    try:
        validate_manual_evidence(doc,doc['id'],doc['branch_id'],context=doc['execution_context'])
        return {key:deepcopy(doc[key]) for key in fields}
    except (KeyError,TypeError,ValueError):
        return None


def sealed_manual_basis(db,org,branch,basis_id):
    """Verify a saved historical document; callers separately authorize its presentation."""
    row=db.scalar(select(ManualProcurementBasis).filter_by(id=basis_id,organization_id=org,branch_id=branch))
    if row is None:
        reject('MANUAL_PROCUREMENT_NOT_FOUND','Основание ручной закупки не найдено.',404)
    return verify_saved_basis(row,org,branch)


def verify_saved_basis(row,org,branch):
    """Verify one already loaded row without touching other records or current recipes."""
    doc=row.document
    try:
        validate_manual_evidence(doc,row.id,branch,context=doc['execution_context'])
        if (row.organization_id!=org or row.branch_id!=branch or doc['organization_id']!=org or
                doc['target_date']!=row.target_date or doc['actor_id']!=row.actor_id or
                doc['created_at']!=row.created_at or digest(doc)!=row.document_sha256 or digest(row.input_lineage)!=doc['lineage_sha256']):
            raise ValueError()
    except (KeyError,TypeError,ValueError):
        reject('INPUTS_UNVERIFIED','Не удалось проверить сохранённое ручное основание.',409)
    return row


def _freshness(db,row):
    state=input_freshness(db,row.organization_id,row.input_lineage)
    if state!='unchanged':
        return state
    try:
        demand={r['meal_id']:r['portions'] for r in row.document['portions']}
        gross,recipes=_recipes(db,row.organization_id,row.branch_id,row.target_date,demand)
        return 'unchanged' if recipes==row.document['recipe_evidence'] and gross==row.document['requirements'] else 'changed'
    except (StockError,DataPolicyError,ValueError,KeyError,TypeError):
        return 'unknown'


def checked_manual_basis(db, organization_id, branch_id, basis_id, *, current_day=False, fresh=True):
    row=sealed_manual_basis(db,organization_id,branch_id,basis_id)
    require_same_current_source(db,organization_id,branch_id,row.document['execution_context'],current_day=current_day)
    if fresh:
        state=_freshness(db,row)
        if state!='unchanged':
            reject('INPUTS_CHANGED' if state=='changed' else 'INPUTS_UNVERIFIED','Проверьте блюда и рецептуры и сохраните новое основание.',409)
    return row


def manual_basis_freshness(db, organization_id, branch_id, basis_id):
    """A read-only status for purchase history; a changed source reveals no new values."""
    try:
        row=checked_manual_basis(db,organization_id,branch_id,basis_id,fresh=False)
        return _freshness(db,row)
    except DataPolicyError as exc:
        return 'changed' if exc.code=='SOURCE_CONTEXT_CHANGED' else 'unknown'
    except (HTTPException,StockError,TypeError,ValueError):
        return 'unknown'


def register_manual_procurement(app, *, current, get_db, snapshot, roles, branch_access):
    path='/api/v1/procurement/manual-bases'

    def access(db,user,branch,request,*,write=False):
        if request.state.auth.kind!='web':
            reject('ROLE_FORBIDDEN','Используйте веб-версию.',403)
        roles(user,*(['admin','manager'] if write else ['admin','manager','analyst']))
        branch_access(db,user,branch)

    from .manual_procurement_history import register_history
    register_history(app, path, current=current, snapshot=snapshot, access=access)

    @app.post(path+'/preview',response_model=BasisPreview)
    def preview_manual_basis(data:ManualBasisInput, request:Request, db=Depends(snapshot), user=Depends(current)):
        access(db,user,data.branch_id,request,write=True)
        return _preview(db,user.organization_id,data)[0]

    @app.post(path,status_code=201,response_model=BasisReceipt)
    def create_manual_basis(data:ManualBasisSave, request:Request, key:CommandKey, user=Depends(current), db=Depends(get_db)):
        actor=lock_user(db,user.id,user.organization_id)
        if actor is None or not actor.active or not organization_active(db,user.organization_id):
            reject('AUTH_REQUIRED','Войдите снова.',401)
        org=actor.organization_id
        access(db,actor,data.branch_id,request,write=True)
        signature=digest(dict(operation='manual-procurement-basis-v1',org=org,command=data.model_dump()))
        old=db.scalar(select(Idempotency).filter_by(organization_id=org,actor_id=actor.id,key=key))
        if old:
            if old.payload_hash!=signature:
                reject('IDEMPOTENCY_CONFLICT','Ключ уже использовался для другого запроса.',409)
            row=sealed_manual_basis(db,org,data.branch_id,old.response['id'])
            require_same_current_source(db,org,data.branch_id,row.document['execution_context'])
            return old.response
        preview,lineage,context=_preview(db,org,data)
        if data.expected_fingerprint!=preview['preview_fingerprint']:
            reject('MANUAL_PROCUREMENT_PREVIEW_CHANGED','Меню, рецептура или источник изменились. Проверьте состав ещё раз.',409)
        basis_id=uuid.uuid4().hex
        doc=dict(preview,id=basis_id,version='manual-basis-v1',actor_id=actor.id,created_at=context['as_of_utc'],
                 public_context=_public_context(context),execution_context=context,lineage_sha256=digest(lineage))
        validate_manual_evidence(doc,basis_id,data.branch_id,context=context)
        db.add(ManualProcurementBasis(id=basis_id,organization_id=org,branch_id=data.branch_id,target_date=data.target_date,
            actor_id=actor.id,created_at=doc['created_at'],document=doc,document_sha256=digest(doc),input_lineage=lineage))
        receipt=BasisReceipt.model_validate(doc).model_dump()
        db.add(Idempotency(id=uuid.uuid4().hex,organization_id=org,actor_id=actor.id,key=key,payload_hash=signature,response=receipt))
        db.add(Audit(id=uuid.uuid4().hex,organization_id=org,branch_id=data.branch_id,actor_id=actor.id,entity_id=basis_id,
            action='procurement.manual_basis.saved',details=dict(target_date=data.target_date,meal_count=len(doc['portions']),document_sha256=digest(doc))))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            reject('MANUAL_PROCUREMENT_CONCURRENT_RETRY','Проверьте результат повтором того же запроса.',409)
        return receipt

    @app.get(path+'/{basis_id}',response_model=BasisView)
    def get_manual_basis(basis_id:SourceId,branch_id:SourceId,request:Request,db=Depends(snapshot),user=Depends(current)):
        access(db,user,branch_id,request)
        row=sealed_manual_basis(db,user.organization_id,branch_id,basis_id)
        require_same_current_source(db,user.organization_id,branch_id,row.document['execution_context'])
        return dict(public_manual_document(row.document),input_freshness=_freshness(db,row))
