"""Branch address book for manual handoff. Personal contact values are returned only by GET."""
import re
import unicodedata
import uuid
from typing import Annotated, Literal

from fastapi import Depends, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .accounts import lock_user
from .data_policy import DataPolicyError, policy_context
from .db import Audit, Idempotency, Record, RecordRevision, SupplierContact, now
from .importing import natural_key
from .meal_reservations import CommandKey, SourceId
from .procurement_overlap import PublicSource
from .stock import fingerprint
from .tenants import organization_active


FIELDS = ('person', 'phone', 'email', 'note')


class ContactValues(BaseModel):
    model_config = ConfigDict(extra='forbid')
    person: Annotated[str | None, Field(max_length=100)] = None
    phone: Annotated[str | None, Field(max_length=40)] = None
    email: Annotated[str | None, Field(max_length=254)] = None
    note: Annotated[str | None, Field(max_length=400)] = None


class ContactCommand(ContactValues):
    action: Literal['save', 'clear']
    expected_version: Annotated[int, Field(strict=True, ge=0, le=2147483646)]
    expected_basis: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]

    @field_validator(*FIELDS, mode='before')
    @classmethod
    def clean(cls, value, info):
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError('Invalid contact field')
        value = value.strip()
        if info.field_name == 'note':
            value = value.replace('\r\n', '\n')
        if any(unicodedata.category(char).startswith('C') and not (char == '\n' and info.field_name == 'note') for char in value):
            raise ValueError('Invalid contact field')
        return value or None

    @model_validator(mode='after')
    def valid_channels(self):
        if self.action == 'clear':
            if any(getattr(self, f) is not None for f in FIELDS):
                raise ValueError('Clear cannot include contact details')
            return self
        if not self.phone and not self.email:
            raise ValueError('A contact channel is required')
        if self.phone and (not re.fullmatch(r'\+?[0-9 ()-]+', self.phone) or not 7 <= len(re.findall(r'[0-9]', self.phone)) <= 15):
            raise ValueError('Invalid telephone')
        if self.email and not re.fullmatch(r'[^\s@<>,;:"]+@[^\s@<>,;:".]+(?:\.[^\s@<>,;:".]+)+', self.email):
            raise ValueError('Invalid email')
        return self


class ContactView(BaseModel):
    organization_id: str
    branch_id: str
    supplier_id: str
    supplier_name: str
    data_origin: Literal['REAL', 'SYNTHETIC']
    usage_mode: Literal['TEST', 'PILOT', 'DEMO']
    source: PublicSource | None
    basis: str
    version: int
    state: Literal['absent', 'saved', 'cleared', 'binding_changed']
    contact: ContactValues | None
    updated_by: str | None
    updated_at: str | None


class ContactReceipt(BaseModel):
    organization_id: str
    branch_id: str
    supplier_id: str
    basis: str
    version: int
    changed_fields: list[Literal['person', 'phone', 'email', 'note']]


def _fail(code, message, status=409):
    raise DataPolicyError(code, message, status)


def _current(db, org, branch, supplier):
    context = policy_context(db, org)
    if context['data_origin'] is None:
        _fail('TENANT_DATA_POLICY_REQUIRED', 'Ұйымның дерек режимін таңдаңыз.', 403)
    if context['source'] and context['source']['branch_id'] != branch:
        _fail('SOURCE_BRANCH_MISMATCH', 'Бөлімше дерек көзіне сәйкес емес.', 403)
    key = natural_key('suppliers', {'supplier_id': supplier})
    row = db.scalar(select(Record).filter_by(organization_id=org, kind='suppliers', natural_key=key))
    if row is None:
        _fail('SUPPLIER_CONTACT_NOT_FOUND', 'Жеткізуші табылмады.', 404)
    data = row.data
    if (not isinstance(data, dict) or row.branch_id is not None or data.get('branch_id') is not None or
            data.get('supplier_id') != supplier or data.get('data_origin') != context['data_origin'] or
            not isinstance(data.get('supplier_name'), str) or not data['supplier_name'].strip()):
        _fail('SUPPLIER_CONTACT_UNVERIFIED', 'Жеткізуші ағымдағы дерек көзіне сәйкес емес.')
    creation = db.scalar(select(RecordRevision.id).filter_by(organization_id=org, kind='suppliers',
        natural_key=key, record_id=row.id, revision=1))
    supplier_hash = fingerprint([row.id, supplier, data['supplier_name'], creation])
    source_hash = fingerprint({k: context[k] for k in ('data_origin', 'usage_mode', 'source')})
    basis = fingerprint(['supplier.contact.v1', org, branch, supplier, supplier_hash, source_hash])
    card = db.get(SupplierContact, (org, branch, supplier), populate_existing=True)
    matches = card is not None and card.supplier_record_id == row.id and card.source_fingerprint == source_hash and card.supplier_fingerprint == supplier_hash
    state = 'absent' if card is None else 'binding_changed' if not matches else 'saved' if card.phone or card.email else 'cleared'
    public_source = {k: context['source'][k] for k in ('source_id','mapping_version','purpose','version','branch_id')} if context['source'] else None
    view = dict(organization_id=org, branch_id=branch, supplier_id=supplier, supplier_name=data['supplier_name'], source=public_source,
        data_origin=context['data_origin'], usage_mode=context['usage_mode'], basis=basis, version=card.version if card else 0,
        state=state, contact={k: getattr(card, k) for k in FIELDS} if state == 'saved' else None,
        updated_by=card.updated_by if matches else None, updated_at=card.updated_at if matches else None)
    return view, card, row.id, source_hash, supplier_hash


def _save(db, user, branch, supplier, cmd, key, branch_access):
    # Organization then User, shared with imports and role/source changes; initial
    # insert, stale edit and same-key replay are serialized across SQL workers.
    actor = lock_user(db, user.id, user.organization_id)
    if not actor or not actor.active or not organization_active(db, actor.organization_id):
        _fail('AUTH_REQUIRED', 'Сессияны жаңартыңыз.', 401)
    if actor.role != 'admin':
        _fail('ROLE_FORBIDDEN', 'Бұл әрекетке рұқсат жоқ.', 403)
    branch_access(db, actor, branch)
    org = actor.organization_id
    view, card, record_id, source_hash, supplier_hash = _current(db, org, branch, supplier)
    if cmd.expected_basis != view['basis']:
        _fail('SUPPLIER_CONTACT_BASIS_CHANGED', 'Бөлімше, жеткізуші немесе дерек көзі өзгерді.')
    signature = fingerprint(dict(action='supplier.contact.v1', org=org, branch=branch, supplier=supplier, command=cmd.model_dump()))
    old = db.scalar(select(Idempotency).filter_by(organization_id=org, actor_id=actor.id, key=key))
    if old:
        if old.payload_hash != signature:
            _fail('IDEMPOTENCY_CONFLICT', 'Бұл кілт басқа сұрауға қолданылған.')
        return old.response
    if cmd.expected_version != view['version']:
        _fail('SUPPLIER_CONTACT_VERSION', 'Басқа қызметкер контактіні өзгертті. Карточканы жаңартыңыз.')
    if cmd.action == 'clear' and view['state'] != 'saved':
        _fail('SUPPLIER_CONTACT_CLEAR_INVALID', 'Тек ағымдағы сақталған контактіні тазартуға болады.')
    values = {k:getattr(cmd,k) for k in FIELDS}
    before = view['contact'] or {}
    changed = [k for k in FIELDS if before.get(k) != values[k]]
    if changed:
        if card is None:
            card = SupplierContact(organization_id=org, branch_id=branch, supplier_id=supplier)
            db.add(card)
        card.version = view['version'] + 1
        card.supplier_record_id, card.source_fingerprint, card.supplier_fingerprint = record_id, source_hash, supplier_hash
        card.updated_at, card.updated_by = now(), actor.id
        for k, value in values.items():
            setattr(card, k, value)
        db.add(Audit(id=uuid.uuid4().hex, organization_id=org, branch_id=branch, actor_id=actor.id,
            action='supplier_contact.cleared' if cmd.action=='clear' else 'supplier_contact.updated', entity_id=supplier,
            details=dict(previous_version=view['version'], version=card.version, changed_fields=changed)))
    receipt = dict(organization_id=org, branch_id=branch, supplier_id=supplier, basis=view['basis'],
                   version=card.version, changed_fields=changed)
    db.add(Idempotency(id=uuid.uuid4().hex, organization_id=org, actor_id=actor.id, key=key, payload_hash=signature, response=receipt))
    return receipt


def register_supplier_contacts(app, *, current, get_db, snapshot, roles, branch_access):
    path = '/api/v1/suppliers/{supplier_id}/contact'

    def web(request):
        if request.state.auth.kind != 'web':
            _fail('ROLE_FORBIDDEN', 'Веб-нұсқаны пайдаланыңыз.', 403)

    @app.get(path, response_model=ContactView)
    def get_supplier_contact(supplier_id:SourceId, branch_id:SourceId, request:Request, db=Depends(snapshot), user=Depends(current)):
        web(request)
        roles(user, 'admin', 'manager')
        branch_access(db, user, branch_id)
        return _current(db, user.organization_id, branch_id, supplier_id)[0]

    @app.put(path, response_model=ContactReceipt)
    def change_supplier_contact(supplier_id:SourceId, branch_id:SourceId, body:ContactCommand, request:Request,
                               key:CommandKey, user=Depends(current), db=Depends(get_db)):
        web(request)
        roles(user, 'admin')
        try:
            receipt = _save(db, user, branch_id, supplier_id, body, key, branch_access)
            db.commit()
            return receipt
        except IntegrityError:
            db.rollback()
            _fail('SUPPLIER_CONTACT_VERSION', 'Контакт өзгерді. Жаңа нұсқасын тексеріңіз.')
