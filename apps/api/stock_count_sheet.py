"""A single-date list of known lot identities for a physical count, without book quantities."""
from typing import Literal

from fastapi import Depends, Request
from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select

from .data_policy import DataPolicyError, policy_context
from .db import ImportBatch, ImportEvidence, Record, RecordRevision
from .importing import natural_key
from .lineage import row_digest
from .procurement_overlap import PublicSource
from .stock import StockError, day, identifier
from .stock_api import BusinessDate, SourceId


MAX_SHEET_LOTS = 1000


class CountSheetLot(BaseModel):
    ingredient_id: str
    ingredient_name: str
    lot_id: str
    expiry_date: str
    unit: Literal['kg', 'L']


class SheetContext(BaseModel):
    organization_id: str
    branch_id: str
    data_origin: Literal['REAL', 'SYNTHETIC']
    usage_mode: Literal['TEST', 'PILOT', 'DEMO']
    source: PublicSource | None


class StockCountSheet(BaseModel):
    branch_id: str
    snapshot_date: str
    public_context: SheetContext
    total: int
    items: list[CountSheetLot]


def _unverified():
    raise DataPolicyError('STOCK_COUNT_SHEET_UNVERIFIED', 'Партияның, ингредиенттің немесе дерек көзінің мәліметі расталмады.', 409)


def _verify_real_records(db, org, kind, records, context):
    """Verify creation and head in batches, including the private registered source and current row digest."""
    v, e, b = RecordRevision, ImportEvidence, ImportBatch
    for start in range(0, len(records), 350):
        chunk = {r.natural_key: r for r in records[start:start + 350]}
        heads = (select(v.natural_key, func.max(v.revision).label('head'))
                 .where(v.organization_id == org, v.kind == kind, v.natural_key.in_(tuple(chunk)))
                 .group_by(v.natural_key).subquery())
        q = (select(v, heads.c.head, e.source, e.mode, e.actor_id.label('e_actor'), e.committed_at,
                    b.status, b.actor_id.label('b_actor'))
             .join(heads, and_(heads.c.natural_key == v.natural_key, or_(v.revision == 1, v.revision == heads.c.head)))
             .outerjoin(e, and_(e.batch_id == v.batch_id, e.organization_id == org, e.kind == kind))
             .outerjoin(b, and_(b.id == v.batch_id, b.organization_id == org, b.kind == kind))
             .where(v.organization_id == org, v.kind == kind))
        created, current = set(), set()
        for row in db.execute(q):
            rev, src = row.RecordRevision, row.source
            record = chunk[rev.natural_key]
            if (rev.record_id != record.id or rev.branch_id != record.branch_id or not rev.actor_id
                    or rev.actor_id != row.e_actor or rev.actor_id != row.b_actor or row.status != 'committed'
                    or not row.committed_at or not isinstance(src, dict) or src.get('source_contract') != context['source']
                    or any(src.get(k) != context[k] for k in ('data_origin', 'usage_mode', 'timezone', 'currency'))
                    or any(src.get(k) != context['source'][k] for k in ('source_id', 'mapping_version'))):
                _unverified()
            try:
                valid = (natural_key(kind, rev.after_data) == record.natural_key and rev.after_data['data_origin'] == 'REAL'
                         and row_digest(rev.after_data) == rev.after_sha256)
                current_hash = row_digest(record.data) if rev.revision == row.head else None
            except (TypeError, KeyError, ValueError):
                _unverified()
            if not valid:
                _unverified()
            if rev.revision == 1:
                if row.mode != 'append' or rev.before_data is not None or rev.before_sha256 is not None:
                    _unverified()
                created.add(rev.natural_key)
            if rev.revision == row.head:
                if current_hash != rev.after_sha256:
                    _unverified()
                current.add(rev.natural_key)
        if current != chunk.keys() or created != chunk.keys():
            _unverified()


def count_sheet(db, org, branch, snapshot_date):
    day(snapshot_date)
    context = policy_context(db, org)
    if not context['data_origin']:
        raise DataPolicyError('TENANT_DATA_POLICY_REQUIRED', 'Ұйымның деректер режимін таңдаңыз.', 403)
    source = context['source']
    if source and source['branch_id'] != branch:
        raise DataPolicyError('SOURCE_BRANCH_MISMATCH', 'Бөлімше мен дерек көзі сәйкес емес.', 403)
    public = {key: source[key] for key in PublicSource.model_fields} if source else None
    scope = dict(organization_id=org, branch_id=branch, source=public,
                 data_origin=context['data_origin'], usage_mode=context['usage_mode'])
    lots = list(db.scalars(select(Record).where(Record.organization_id == org, Record.kind == 'inventory_lots',
        Record.branch_id == branch, Record.data['snapshot_date'].as_string() == snapshot_date)
        .order_by(Record.natural_key).limit(MAX_SHEET_LOTS + 1)))
    if len(lots) > MAX_SHEET_LOTS:
        raise DataPolicyError('STOCK_COUNT_SHEET_TOO_LARGE', 'Санақ парағына 1000 партиядан артық сыймайды.', 422)
    items = []
    by_ingredient = {}
    for rec in lots:
        r = rec.data
        try:
            if (r['branch_id'] != branch or r['data_origin'] != context['data_origin']
                    or r['snapshot_date'] != snapshot_date or natural_key(rec.kind, r) != rec.natural_key
                    or r['unit'] not in ('kg', 'L')):
                _unverified()
            ingredient, lot, expiry = identifier(r['ingredient_id']), identifier(r['lot_id']), day(r['expiry_date'])
        except (KeyError, TypeError, StockError):
            _unverified()
        item = dict(ingredient_id=ingredient, lot_id=lot, expiry_date=expiry, unit=r['unit'])
        items.append(item)
        by_ingredient.setdefault(ingredient, []).append(item)
    catalog = []
    keys = [natural_key('ingredients', {'ingredient_id': i}) for i in by_ingredient]
    for start in range(0, len(keys), 350):
        catalog.extend(db.scalars(select(Record).where(Record.organization_id == org, Record.kind == 'ingredients',
                                                       Record.natural_key.in_(keys[start:start + 350]))))
    if len(catalog) != len(keys):
        _unverified()
    for rec in catalog:
        material = rec.data
        if (not isinstance(material, dict) or rec.branch_id is not None or material.get('branch_id') is not None
                or material.get('ingredient_id') not in by_ingredient or natural_key(rec.kind, material) != rec.natural_key
                or material.get('data_origin') != context['data_origin'] or not isinstance(material.get('ingredient_name'), str)
                or not material['ingredient_name'].strip()):
            _unverified()
        for item in by_ingredient[material['ingredient_id']]:
            if item['unit'] != material.get('unit'):
                _unverified()
            item['ingredient_name'] = material['ingredient_name']
    if source:
        _verify_real_records(db, org, 'inventory_lots', lots, context)
        _verify_real_records(db, org, 'ingredients', catalog, context)
    return dict(branch_id=branch, snapshot_date=snapshot_date, public_context=scope, total=len(items),
                items=sorted(items, key=lambda r: (r['ingredient_name'].casefold(), r['ingredient_id'], r['expiry_date'], r['lot_id'])))


def register_count_sheet(app, *, current, snapshot, access):
    @app.get('/api/v1/stock/count-sheet', response_model=StockCountSheet)
    def get_count_sheet(request: Request, branch_id: SourceId, snapshot_date: BusinessDate,
                        db=Depends(snapshot), user=Depends(current)):
        access(request, db, user, branch_id)
        return count_sheet(db, user.organization_id, branch_id, snapshot_date)
