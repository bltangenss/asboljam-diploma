"""Evidence for a completed REAL service day, independent of calendar midnight.

An internal permit is scoped to the transaction, actor, source, closure version
and exact generated rows. It is never accepted from HTTP. Callers hold the common
Organization -> User mutation locks and own commit/rollback. Stored attestations
are immutable; revocation and pending-job cancellation share the same transaction.
"""
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
import hashlib
import json
import uuid

from sqlalchemy import func, select, update

from .db import Audit, DayClosure, DayFinalization, Job, Organization, Record, User, now


VERSION = 'service-day-v1'
_TOKEN = object()
_EVIDENCE_FIELDS = ('id', 'organization_id', 'branch_id', 'business_date', 'closure_version',
                    'mode', 'declared_by', 'declared_at_utc', 'timezone', 'reason',
                    'sales_sha256', 'closure_sha256', 'source_context')


class FinalizationError(ValueError):
    def __init__(self, code, message, status=409, details=None):
        self.code, self.message, self.status, self.details = code, message, status, details
        super().__init__(message)


def _invalid(code='DAY_FINALIZATION_INVALID', status=409):
    raise FinalizationError(code, 'Күннің аяқталғанын растау жарамсыз. Күнді қайта тексеріңіз.', status)


def _instant(value):
    if not isinstance(value, str):
        _invalid()
    try:
        instant = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if instant.tzinfo is None:
            raise ValueError()
        return instant.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        _invalid()


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def sales_digest(rows):
    """Exact canonical sales collection; order/decimal spelling do not change it."""
    from .importing import natural_key
    from .lineage import row_digest
    keys = [(natural_key('daily_sales', row), row_digest(row)) for row in rows]
    if len({key for key, _ in keys}) != len(keys):
        _invalid()
    return _digest(sorted(keys))


def _closure_document(closure, version=None):
    return dict(organization_id=closure.organization_id, branch_id=closure.branch_id,
                business_date=closure.business_date, closure_version=version or closure.version,
                is_open=closure.is_open, lines=deepcopy(closure.lines), data_origin=closure.data_origin)


def _sales(db, organization_id, branch_id, day):
    return list(db.scalars(select(Record.data).where(
        Record.organization_id == organization_id, Record.kind == 'daily_sales',
        Record.branch_id == branch_id, Record.data['date'].as_string() == day)))


def _metadata(record):
    return {**{key: deepcopy(getattr(record, key)) for key in _EVIDENCE_FIELDS},
            'revoked_at': record.revoked_at, 'revoked_by': record.revoked_by,
            'revoked_reason': record.revoked_reason, 'active': record.revoked_at is None}


def _dependency(record):
    return {'version': VERSION, **{key: deepcopy(getattr(record, key)) for key in _EVIDENCE_FIELDS}}


def _latest(db, organization_id, branch_id, day):
    return db.scalar(select(DayFinalization).where(
        DayFinalization.organization_id == organization_id, DayFinalization.branch_id == branch_id,
        DayFinalization.business_date == day).order_by(DayFinalization.closure_version.desc())
        .execution_options(populate_existing=True).limit(1))


def current_finalization(db, organization_id, branch_id, day):
    """Return latest evidence INCLUDING revoked; callers must not fall back after revocation."""
    record = _latest(db, organization_id, branch_id, str(day))
    return _metadata(record) if record else None


def latest_seals(db, org, branch, days):
    """Load the newest evidence per business day, whether active or revoked."""
    latest = (
        select(DayFinalization.business_date, func.max(DayFinalization.closure_version).label('version'))
        .where(DayFinalization.organization_id == org, DayFinalization.branch_id == branch,
               DayFinalization.business_date.in_(days))
        .group_by(DayFinalization.business_date).subquery()
    )
    query = (
        select(DayFinalization)
        .join(latest, (DayFinalization.business_date == latest.c.business_date)
              & (DayFinalization.closure_version == latest.c.version))
        .where(DayFinalization.organization_id == org, DayFinalization.branch_id == branch)
    )
    return {seal.business_date: seal for seal in db.scalars(query.execution_options(populate_existing=True))}


def current_finalizations(db, organization_id, scoped_dates):
    """One tenant-scoped read for all selected history dates, including revoked evidence."""
    requested = {(str(branch), str(day)) for branch, day in scoped_dates}
    if not requested:
        return {}
    branches = {branch for branch, _ in requested}
    days = {day for _, day in requested}
    records = db.scalars(select(DayFinalization).where(
        DayFinalization.organization_id == organization_id, DayFinalization.branch_id.in_(branches),
        DayFinalization.business_date >= min(days), DayFinalization.business_date <= max(days))
        .order_by(DayFinalization.closure_version.desc()).execution_options(populate_existing=True))
    result = {}
    for record in records:
        key = (record.branch_id, record.business_date)
        if key in requested and key not in result:
            result[key] = _metadata(record)
    return result


def _matching_record(db, organization_id, branch_id, dependency):
    if not isinstance(dependency, dict) or dependency.get('version') != VERSION:
        _invalid()
    if dependency.get('organization_id') != organization_id or dependency.get('branch_id') != branch_id:
        _invalid()
    record = db.get(DayFinalization, dependency.get('id'), populate_existing=True)
    if record is None or _dependency(record) != dependency:
        _invalid('DAY_FINALIZATION_CHANGED')
    # A materialized evidence row is checked as well as the supplied hash.
    if not _frozen_rows_match(record):
        _invalid()
    return record


def _frozen_rows_match(record):
    return (sales_digest(record.sealed_sales) == record.sales_sha256
            and _digest(record.sealed_closure) == record.closure_sha256)


def _current_closure_matches(record, closure):
    return (closure is not None and closure.status == 'closed' and closure.version == record.closure_version
            and _digest(_closure_document(closure)) == record.closure_sha256)


def report_seal_is_current(record, closure, sales, context):
    """Check the newest row and its evidence loaded together in a report's read snapshot."""
    try:
        return (_frozen_rows_match(record) and _instant(record.declared_at_utc) <= _instant(now())
                and record.revoked_at is None and _current_closure_matches(record, closure)
                and sales_digest(sales) == record.sales_sha256 and context == record.source_context)
    except (FinalizationError, KeyError, TypeError, ValueError):
        return False


def validate_finalization_dependency(db, organization_id, branch_id, dependency, *, as_of_utc=None, require_current=True):
    """Validate persisted evidence and, normally, current source/closure/sales state."""
    record = _matching_record(db, organization_id, branch_id, dependency)
    if as_of_utc is not None and _instant(record.declared_at_utc) > _instant(as_of_utc):
        _invalid()
    if require_current:
        from .data_policy import policy_context
        if record.revoked_at is not None:
            _invalid('DAY_FINALIZATION_REVOKED')
        latest = _latest(db, organization_id, branch_id, record.business_date)
        closure = db.get(DayClosure, (organization_id, branch_id, record.business_date), populate_existing=True)
        if (latest is None or latest.id != record.id or not _current_closure_matches(record, closure)
                or sales_digest(_sales(db, organization_id, branch_id, record.business_date)) != record.sales_sha256
                or policy_context(db, organization_id) != record.source_context):
            _invalid('DAY_FINALIZATION_CHANGED')
    return _metadata(record)


def capture_finalization_dependency(db, organization_id, branch_id, day, *, expected_finalization_id=None, as_of_utc=None):
    record = _latest(db, organization_id, branch_id, str(day))
    if record is None:
        _invalid('DAY_FINALIZATION_REQUIRED')
    if expected_finalization_id is not None and record.id != expected_finalization_id:
        _invalid('DAY_FINALIZATION_CHANGED')
    dependency = _dependency(record)
    validate_finalization_dependency(db, organization_id, branch_id, dependency, as_of_utc=as_of_utc or now())
    return dependency


def finalization_freshness(db, organization_id, dependency):
    try:
        if not isinstance(dependency, dict):
            return 'unknown'
        validate_finalization_dependency(db, organization_id, dependency.get('branch_id'), dependency)
        return 'unchanged'
    except FinalizationError as exc:
        return 'changed' if exc.code in {'DAY_FINALIZATION_REVOKED', 'DAY_FINALIZATION_CHANGED'} else 'unknown'
    except (KeyError, TypeError, ValueError):
        return 'unknown'


def validate_finalization_snapshot(dependency, sales):
    """Check origin-day facts against the seal, including zero rows and omissions."""
    try:
        if not isinstance(dependency, dict) or dependency.get('version') != VERSION or not isinstance(sales, list):
            _invalid()
        day, branch = dependency['business_date'], dependency['branch_id']
        origin_rows = [row for row in sales if row.get('date') == day]
        if (any(row.get('branch_id') != branch or row.get('data_origin') != 'REAL' for row in origin_rows)
                or sales_digest(origin_rows) != dependency['sales_sha256']):
            _invalid()
    except (KeyError, TypeError, ValueError) as exc:
        if isinstance(exc, FinalizationError):
            raise
        _invalid()


def finalization_was_valid_at(db, organization_id, branch_id, dependency, cutoff_utc):
    """Historical eligibility survives later corrections; cutoff is strict local midnight in UTC."""
    try:
        record = _matching_record(db, organization_id, branch_id, dependency)
        cutoff = _instant(cutoff_utc)
        return (_instant(record.declared_at_utc) < cutoff and
                (record.revoked_at is None or _instant(record.revoked_at) >= cutoff))
    except (FinalizationError, TypeError, ValueError):
        return False


@dataclass(frozen=True)
class _PreparedFinalization:
    token: object = field(repr=False)
    session: object = field(repr=False)
    transaction: object = field(repr=False)
    id: str
    actor_id: str
    organization_id: str
    branch_id: str
    business_date: str
    expected_version: int
    mode: str
    reason: str | None
    declared_at_utc: str
    source_context: dict
    sealed_sales: list
    sealed_closure: dict


@dataclass(frozen=True)
class _DayCloseImportPermit:
    token: object = field(repr=False)
    prepared: _PreparedFinalization = field(repr=False)
    mode: str
    rows_sha256: str


def _actor(db, user, branch_id):
    actor = db.get(User, user.id, populate_existing=True)
    org = db.get(Organization, user.organization_id, populate_existing=True)
    if (actor is None or not actor.active or actor.organization_id != user.organization_id
            or actor.role not in {'admin', 'manager'} or branch_id not in actor.branch_ids
            or org is None or org.status != 'active'):
        _invalid('DAY_IMPORT_PERMIT_INVALID', 403)


def prepare_finalization(db, user, closure, *, canonical_rows, service_end=None):
    """Prepare a REAL closure attestation without persisting it before all rows succeed."""
    from .data_policy import business_clock, ensure_rows, policy_context
    _actor(db, user, closure.branch_id)
    context = policy_context(db, user.organization_id)
    if context['data_origin'] != 'REAL' or closure.organization_id != user.organization_id:
        _invalid()
    instant, today = business_clock(context)
    day = date.fromisoformat(closure.business_date)
    if day > today or closure.status != 'draft' or closure.data_origin != 'REAL':
        _invalid()
    if service_end is not None:
        if (not isinstance(service_end, dict) or set(service_end) != {'acknowledge_service_finished', 'reason'}
                or service_end['acknowledge_service_finished'] is not True
                or not isinstance(service_end['reason'], str) or not 3 <= len(service_end['reason'].strip()) <= 1000):
            _invalid('SERVICE_END_INVALID', 422)
    if day == today and service_end is None:
        _invalid('SERVICE_END_REQUIRED', 422)
    ensure_rows(context, canonical_rows)
    if any(row.get('date') != closure.business_date or row.get('branch_id') != closure.branch_id for row in canonical_rows):
        _invalid()
    # Reconstruct from the saved draft, never trust an arbitrary caller-provided collection.
    from .day_close import _menu, completeness, csv_text, sales_rows
    from .importing import parse_csv
    menu = _menu(db, user.organization_id)
    generated, errors = parse_csv('daily_sales', csv_text(sales_rows(closure, menu, 'REAL')), expected_origin='REAL')
    if not completeness(closure, menu)['complete'] or errors or sales_digest(generated) != sales_digest(canonical_rows):
        _invalid()
    latest = _latest(db, user.organization_id, closure.branch_id, closure.business_date)
    if latest is not None and latest.revoked_at is None:
        _invalid('DAY_FINALIZATION_CHANGED')
    return _PreparedFinalization(_TOKEN, db, db.get_transaction(), uuid.uuid4().hex, user.id, user.organization_id,
        closure.branch_id, closure.business_date, closure.version,
        'service_end_declared' if day == today else 'calendar_elapsed',
        service_end['reason'].strip() if service_end else None,
        instant.astimezone(timezone.utc).isoformat(), deepcopy(context), deepcopy(canonical_rows),
        _closure_document(closure, closure.version + 1))


def make_day_close_import_permit(prepared, *, mode, canonical_rows):
    from .importing import natural_key
    from .lineage import row_digest
    if type(prepared) is not _PreparedFinalization or prepared.token is not _TOKEN or mode not in {'append', 'correction'}:
        _invalid('DAY_IMPORT_PERMIT_INVALID')
    allowed = {natural_key('daily_sales', row): row_digest(row) for row in prepared.sealed_sales}
    if not canonical_rows or any(allowed.get(natural_key('daily_sales', row)) != row_digest(row) for row in canonical_rows):
        _invalid('DAY_IMPORT_PERMIT_INVALID')
    return _DayCloseImportPermit(_TOKEN, prepared, mode, sales_digest(canonical_rows))


def validate_day_close_import_permit(db, user, permit, *, kind, rows, mode, source):
    """Both preview and commit call this; a JSON lookalike or another transaction fails."""
    from .data_policy import business_clock, policy_context
    if type(permit) is not _DayCloseImportPermit or permit.token is not _TOKEN:
        _invalid('DAY_IMPORT_PERMIT_INVALID')
    prepared = permit.prepared
    if (prepared.session is not db or prepared.transaction is not db.get_transaction()
            or not prepared.transaction.is_active or prepared.actor_id != user.id or prepared.organization_id != user.organization_id
            or kind != 'daily_sales' or mode != permit.mode or sales_digest(rows) != permit.rows_sha256):
        _invalid('DAY_IMPORT_PERMIT_INVALID')
    _actor(db, user, prepared.branch_id)
    context = policy_context(db, user.organization_id)
    closure = db.get(DayClosure, (user.organization_id, prepared.branch_id, prepared.business_date), populate_existing=True)
    if (context != prepared.source_context or closure is None or closure.status != 'draft'
            or closure.version != prepared.expected_version
            or _closure_document(closure, closure.version + 1) != prepared.sealed_closure
            or prepared.business_date > business_clock(context)[1].isoformat()
            or source.get('channel') != 'day_close'
            or any(source.get(key) != context['source'][key] for key in ('source_id', 'mapping_version'))):
        _invalid('DAY_IMPORT_PERMIT_INVALID')
    return {'version': VERSION, 'finalization_id': prepared.id, 'closure_version': prepared.expected_version,
            'organization_id': prepared.organization_id, 'actor_id': prepared.actor_id,
            'branch_id': prepared.branch_id, 'business_date': prepared.business_date,
            'mode': permit.mode, 'rows_sha256': permit.rows_sha256}


def finish_finalization(db, user, prepared):
    if (type(prepared) is not _PreparedFinalization or prepared.token is not _TOKEN or prepared.session is not db
            or prepared.transaction is not db.get_transaction() or not prepared.transaction.is_active
            or prepared.actor_id != user.id or prepared.organization_id != user.organization_id):
        _invalid()
    _actor(db, user, prepared.branch_id)
    from .data_policy import policy_context
    closure = db.get(DayClosure, (prepared.organization_id, prepared.branch_id, prepared.business_date), populate_existing=True)
    recorded = _sales(db, prepared.organization_id, prepared.branch_id, prepared.business_date)
    if (closure is None or closure.status != 'closed' or closure.version != prepared.expected_version + 1
            or _closure_document(closure) != prepared.sealed_closure
            or policy_context(db, user.organization_id) != prepared.source_context
            or sales_digest(recorded) != sales_digest(prepared.sealed_sales)):
        _invalid('DAY_FINALIZATION_CHANGED')
    evidence = DayFinalization(id=prepared.id, organization_id=prepared.organization_id,
        branch_id=prepared.branch_id, business_date=prepared.business_date, closure_version=closure.version,
        mode=prepared.mode, declared_by=user.id, declared_at_utc=prepared.declared_at_utc,
        timezone=prepared.source_context['timezone'], reason=prepared.reason,
        source_context=deepcopy(prepared.source_context), sealed_sales=deepcopy(recorded),
        sealed_closure=deepcopy(prepared.sealed_closure), sales_sha256=sales_digest(recorded),
        closure_sha256=_digest(prepared.sealed_closure))
    db.add(evidence)
    db.add(Audit(id=uuid.uuid4().hex, organization_id=prepared.organization_id, branch_id=prepared.branch_id,
        actor_id=user.id, action='day_close.finalized', entity_id=evidence.id,
        details={'business_date': prepared.business_date, 'closure_version': closure.version, 'mode': prepared.mode,
                 'reason': prepared.reason, 'sales_sha256': evidence.sales_sha256, 'closure_sha256': evidence.closure_sha256}))
    db.flush()
    return _metadata(evidence)


def _job_depends(job, evidence):
    documents = [job.snapshot, job.payload]
    if isinstance(job.snapshot, dict):
        documents.extend(job.snapshot.get(key) for key in ('forecast_result', 'production_plan_evidence'))
    for document in documents:
        if not isinstance(document, dict):
            continue
        context = document.get('execution_context') or document.get('context') or {}
        lineage = document.get('input_lineage') or document.get('lineage') or {}
        dependencies = [context.get('finalization'), lineage.get('day_finalization')]
        dependencies.extend(lineage.get('day_finalizations') or [])
        if any(isinstance(item, dict) and item.get('id') == evidence.id for item in dependencies):
            return True
        # Legacy snapshots may predate the evidence extension. A reopened day
        # that they consumed still invalidates their claim to completed facts.
        if any(isinstance(row, dict) and row.get('date') == evidence.business_date
               and row.get('branch_id') == evidence.branch_id for row in document.get('sales', [])):
            return True
        # Procurement snapshots inherit canonical sales lineage but do not copy
        # the raw history. Retain this fallback for jobs created before v0013.
        for entry in lineage.get('records', []):
            if not isinstance(entry, dict) or entry.get('kind') != 'daily_sales':
                continue
            try:
                key = json.loads(entry.get('natural_key', ''))
            except (ValueError, TypeError):
                continue
            if isinstance(key, list) and len(key) == 3 and key[:2] == [evidence.business_date, evidence.branch_id]:
                return True
    return False


def revoke_finalization(db, organization_id, branch_id, day, *, actor_id, reason):
    """Monotonic, atomic with the triggering reopen/import; no terminal result is rewritten."""
    record = _latest(db, organization_id, branch_id, str(day))
    if record is None or record.revoked_at is not None:
        return False
    reason = reason.strip() if isinstance(reason, str) else ''
    if not 3 <= len(reason) <= 1000:
        _invalid()
    instant = now()
    if _instant(instant) < _instant(record.declared_at_utc):
        _invalid()
    changed = db.execute(update(DayFinalization).where(DayFinalization.id == record.id,
        DayFinalization.revoked_at.is_(None)).values(revoked_at=instant, revoked_by=actor_id,
        revoked_reason=reason)).rowcount
    if not changed:
        return False
    jobs = db.scalars(select(Job).where(Job.organization_id == organization_id, Job.branch_id == branch_id,
                                       Job.status.in_(['queued', 'running'])))
    for job in jobs:
        if not _job_depends(job, record):
            continue
        cancelled = db.execute(update(Job).where(Job.id == job.id, Job.status.in_(['queued', 'running']))
            .values(status='failed', result_id=None, finished_at=instant,
                    error='DAY_FINALIZATION_REVOKED: Күн қайта ашылған немесе сатылым өзгерген. Қайта есептеңіз.')).rowcount
        if cancelled:
            db.add(Audit(id=uuid.uuid4().hex, organization_id=organization_id, branch_id=branch_id,
                actor_id=actor_id, action='job.cancelled', entity_id=job.id,
                details={'code': 'DAY_FINALIZATION_REVOKED', 'finalization_id': record.id}))
    db.add(Audit(id=uuid.uuid4().hex, organization_id=organization_id, branch_id=branch_id,
        actor_id=actor_id, action='day_close.finalization_revoked', entity_id=record.id,
        details={'business_date': str(day), 'closure_version': record.closure_version, 'reason': reason}))
    db.flush()
    return True
