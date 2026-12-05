"""Read committed supplier quotations for one catalogue key in a pinned database snapshot."""
from datetime import datetime
from typing import Literal

from fastapi import Depends, Query
from pydantic import BaseModel
from sqlalchemy import and_, or_, select

from .data_policy import DataPolicyError, policy_context
from .db import ImportBatch, ImportEvidence, Record, RecordRevision
from .importing import natural_key
from .lineage import canonical_row, row_digest
from .procurement_overlap import PublicSource
from .stock import StockError, decimal_text, quantity
from .stock_api import SourceId


class OfferHistoryContext(BaseModel):
    organization_id: str
    branch_id: str
    data_origin: Literal['SYNTHETIC', 'REAL']
    usage_mode: Literal['DEMO', 'TEST', 'PILOT']
    source: PublicSource | None


class OfferPriceEvent(BaseModel):
    revision: int
    kind: Literal['created', 'price_changed']
    previous_unit_cost_kzt: str | None
    unit_cost_kzt: str
    recorded_at: str
    actor_id: str
    reason: str | None


class OfferHistoryReport(BaseModel):
    branch_id: str
    supplier_id: str
    ingredient_id: str
    unit: Literal['kg', 'L'] | None
    current_unit_cost_kzt: str | None
    head_revision: int | None
    history_start: Literal['recorded_creation', 'previous_price_undated', 'no_recorded_revision', 'unverified']
    public_context: OfferHistoryContext
    items: list[OfferPriceEvent]
    next_before_revision: int | None


def _unverified():
    raise DataPolicyError('OFFER_HISTORY_UNVERIFIED', 'Ұсыныстың баға тарихы расталмады.', 409)


def _revisions(org, kind, key):
    v, e, b = RecordRevision, ImportEvidence, ImportBatch
    # Inspect only provenance, never the imported batch's rows, summary, or original file.
    return (select(v, e.source, e.mode, e.reason.label('import_reason'), e.actor_id.label('import_actor'),
                   e.committed_at, b.status, b.actor_id.label('batch_actor'))
            .outerjoin(e, and_(e.batch_id == v.batch_id, e.organization_id == org, e.kind == kind))
            .outerjoin(b, and_(b.id == v.batch_id, b.organization_id == org, b.kind == kind))
            .where(v.organization_id == org, v.kind == kind, v.natural_key == key))


def _attested(result, record, context):
    revision = result.RecordRevision
    source = result.source
    if (revision.record_id != record.id or revision.branch_id is not None or
            not revision.actor_id or revision.actor_id != result.import_actor or revision.actor_id != result.batch_actor or
            result.status != 'committed' or not result.committed_at or revision.reason != result.import_reason or
            not isinstance(source, dict) or 'source_contract' not in source or source['source_contract'] != context['source'] or
            any(source.get(k) != context[k] for k in ('data_origin', 'usage_mode', 'timezone', 'currency'))):
        _unverified()
    if context['source'] and any(source.get(k) != context['source'][k] for k in ('source_id', 'mapping_version')):
        _unverified()
    pairs = [(revision.after_data, revision.after_sha256)]
    if revision.before_data is not None or revision.before_sha256 is not None:
        pairs.append((revision.before_data, revision.before_sha256))
    for row, digest in pairs:
        try:
            matches = (row['data_origin'] == context['data_origin'] and row.get('branch_id') is None and
                       all(row[field] == record.data[field] for field in ('ingredient_id', 'supplier_id') if field in record.data) and
                       natural_key(record.kind, row) == record.natural_key and row_digest(row) == digest)
        except (KeyError, TypeError, ValueError):
            matches = False
        if not matches:
            _unverified()
    return revision


def _price(row):
    try:
        return decimal_text(quantity(row['unit_cost_kzt'], positive=True))
    except (StockError, KeyError, TypeError):
        _unverified()


def _check_current(record, revision):
    try:
        digest = row_digest(record.data)
    except (ValueError, TypeError):
        _unverified()
    if revision.after_sha256 != digest:
        _unverified()


def _entry(result, record, context):
    v = _attested(result, record, context)
    try:
        offset = datetime.fromisoformat(v.recorded_at).utcoffset()
    except (ValueError, TypeError):
        offset = None
    if offset is None:
        _unverified()
    price = _price(v.after_data)
    if v.before_data is None:
        if v.revision != 1 or result.mode != 'append' or v.reason is not None:
            _unverified()
        previous = None
    else:
        previous = _price(v.before_data)
        old, new = canonical_row(v.before_data), canonical_row(v.after_data)
        old.pop('unit_cost_kzt')
        new.pop('unit_cost_kzt')
        if (old != new or previous == price or result.mode != 'correction' or
                not isinstance(v.reason, str) or not 3 <= len(v.reason.strip()) <= 1000):
            _unverified()
    return dict(revision=v.revision, kind='created' if previous is None else 'price_changed',
                previous_unit_cost_kzt=previous, unit_cost_kzt=price, recorded_at=v.recorded_at,
                actor_id=v.actor_id, reason=v.reason)


def offer_price_history(db, org, branch, supplier, ingredient, *, limit=20, before_revision=None, head_revision=None):
    """The route supplies an authorized branch and a repeatable-read transaction."""
    if (type(limit) is not int or not 1 <= limit <= 50 or
            (before_revision is None) != (head_revision is None) or
            before_revision is not None and (type(before_revision) is not int or type(head_revision) is not int or
                                             not 1 < before_revision <= head_revision)):
        raise DataPolicyError('OFFER_HISTORY_CURSOR_INVALID', 'Баға тарихының бет көрсеткіші жарамсыз.', 422)
    context = policy_context(db, org)
    source = context['source']
    if context['data_origin'] is None:
        raise DataPolicyError('TENANT_DATA_POLICY_REQUIRED', 'Деректер режимі көрсетілмеді.', 403)
    if source and source['branch_id'] != branch:
        raise DataPolicyError('SOURCE_BRANCH_MISMATCH', 'Бөлімше мен дерек көзі сәйкес емес.', 403)
    offer_key = natural_key('supplier_offers', {'supplier_id': supplier, 'ingredient_id': ingredient})
    ingredient_key = natural_key('ingredients', {'ingredient_id': ingredient})
    query = select(Record).where(Record.organization_id == org, or_(
        and_(Record.kind == 'supplier_offers', Record.natural_key == offer_key),
        and_(Record.kind == 'ingredients', Record.natural_key == ingredient_key)))
    records = {r.kind: r for r in db.scalars(query)}
    offer, material = records.get('supplier_offers'), records.get('ingredients')
    if offer is None:
        raise DataPolicyError('OFFER_NOT_FOUND', 'Ұсыныс табылмады.', 404)
    if (material is None or any(r.branch_id is not None or not isinstance(r.data, dict) or
            r.data.get('data_origin') != context['data_origin'] or r.data.get('branch_id') is not None for r in (offer, material)) or
            offer.data.get('supplier_id') != supplier or offer.data.get('ingredient_id') != ingredient or
            material.data.get('ingredient_id') != ingredient or material.data.get('unit') not in ('kg', 'L') or
            offer.data.get('unit', material.data['unit']) != material.data['unit']):
        _unverified()
    public_source = {k: source[k] for k in ('branch_id', 'source_id', 'mapping_version', 'version', 'purpose')} if source else None
    report = dict(branch_id=branch, supplier_id=supplier, ingredient_id=ingredient, unit=None, current_unit_cost_kzt=None,
                  head_revision=None, history_start='unverified', items=[], next_before_revision=None,
                  public_context=dict(organization_id=org, branch_id=branch, data_origin=context['data_origin'],
                                      usage_mode=context['usage_mode'], source=public_source))
    revisions = _revisions(org, 'supplier_offers', offer_key)
    v = RecordRevision
    head = db.execute(revisions.order_by(v.revision.desc()).limit(1)).first()
    current_revision = head.RecordRevision.revision if head else 0
    if head_revision is not None and head_revision != current_revision:
        raise DataPolicyError('OFFER_HISTORY_CHANGED', 'Баға өзгерді. Тарихты қайта жүктеңіз.', 409)
    if context['data_origin'] == 'REAL':
        latest_material = db.execute(_revisions(org, 'ingredients', ingredient_key).order_by(v.revision.desc()).limit(1)).first()
        if latest_material is None or head is None:
            return report  # No evidence binding a legacy REAL price and unit to this source.
        _check_current(material, _attested(latest_material, material, context))
    report.update(unit=material.data['unit'], current_unit_cost_kzt=_price(offer.data), head_revision=current_revision)
    if head is None:
        return {**report, 'history_start': 'no_recorded_revision'}
    _entry(head, offer, context)
    _check_current(offer, head.RecordRevision)
    oldest = head if current_revision == 1 else db.execute(revisions.where(v.revision == 1)).first()
    if oldest is None:
        _unverified()
    report['history_start'] = 'recorded_creation' if _entry(oldest, offer, context)['kind'] == 'created' else 'previous_price_undated'
    # Include the previous page's anchor and one lookahead to verify both page boundaries.
    start = before_revision or current_revision
    skip = int(before_revision is not None)
    window = db.execute(revisions.where(v.revision <= start).order_by(v.revision.desc()).limit(limit + skip + 1)).all()
    previous = None
    entries = []
    for index, result in enumerate(window):
        entry = _entry(result, offer, context)
        rev = result.RecordRevision
        if rev.revision != start - index or previous is not None and previous.before_sha256 != rev.after_sha256:
            _unverified()
        previous = rev
        entries.append(entry)
    if len(window) != min(start, limit + skip + 1):
        _unverified()
    report['items'] = entries[skip:skip + limit]
    if len(entries) > skip + limit:
        report['next_before_revision'] = report['items'][-1]['revision']
    return report


def register_offer_price_history(app, *, current, snapshot, roles, branch_access):
    @app.get('/api/v1/supplier_offers/price-history', response_model=OfferHistoryReport)
    def supplier_offer_history(branch_id: SourceId, supplier_id: SourceId, ingredient_id: SourceId,
                             limit: int = Query(20, ge=1, le=50), before_revision: int | None = Query(None, ge=2, le=2147483647),
                             head_revision: int | None = Query(None, ge=1, le=2147483647),
                             db=Depends(snapshot), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        return offer_price_history(db, user.organization_id, branch_id, supplier_id, ingredient_id,
                                   limit=limit, before_revision=before_revision, head_revision=head_revision)
