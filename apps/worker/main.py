"""Durable database job worker. Run separately: python -m apps.worker.main."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import signal
import sqlite3
import threading
import time
import uuid
from sqlalchemy import case, func, select, update
from sqlalchemy.exc import DBAPIError, OperationalError
from apps.api.accounts import lock_user
from apps.api.db import Audit, Forecast, Job, Organization, Plan, ProductionPlan, Record, User, make_engine, migrate, now, sessions
from apps.api.engine import forecast_for_job as forecast, procurement, validate_calculation_context
from apps.api.observability import emit_event
from apps.worker.calculation_process import (CalculationCancelled, CalculationFailed,
    CalculationTimeout, calculate_snapshot, load_timeout, run_calculation)
from apps.worker.manual_checks import manual_binding, result_matches as manual_result_matches

LEASE_SECONDS = 1800
HEARTBEAT_SECONDS = 30
PLANNING_ROLES = {'admin', 'manager'}
ERROR_MESSAGES = {
    'JOB_ACCESS_REVOKED': 'Есептеуге рұқсат өзгерген. Менеджерге хабарласыңыз.',
    'JOB_SCOPE_INVALID': 'Есептің бөлімшесі немесе дерек көзі сәйкес емес.',
    'JOB_INPUT_INVALID': 'Есептің кіріс деректерін тексеріп, қайта іске қосыңыз.',
    'JOB_CALCULATION_FAILED': 'Есептеу орындалмады. Әкімшіге есеп идентификаторын беріңіз.',
    'JOB_TIMEOUT': 'Есептеу уақыты аяқталды. Әкімшіге есеп идентификаторын беріңіз.',
}


def _emit_event(event, **fields):
    """Observability is best effort and must never undo a committed job change."""
    try:
        emit_event(event, **fields)
    except Exception:
        # The shared emitter suppresses output failures; retain this boundary
        # so an alternate sink cannot change the worker's transaction outcome.
        pass


def sqlite_contention(exc):
    """Retry only SQLite's explicit lock codes, never arbitrary DB failures."""
    original = getattr(exc, 'orig', None)
    code = getattr(original, 'sqlite_errorcode', None)
    return (isinstance(exc, OperationalError) and isinstance(original, sqlite3.Error)
            and isinstance(code, int) and code & 0xff in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED})


class WorkerStopping(Exception):
    """Shutdown requested before another claim could start."""


def retry_sqlite_contention(operation, phase, stop_event=None):
    delay, reported = 0.25, False
    while True:
        if stop_event is not None and stop_event.is_set():
            raise WorkerStopping()
        try:
            return operation()
        except OperationalError as exc:
            if not sqlite_contention(exc):
                raise
            if not reported:
                # Do not emit exception text: it can contain SQL and bound secrets.
                print(f'Worker database contention; retrying {phase}.', flush=True)
                reported = True
            if stop_event is None:
                time.sleep(delay)
            else:
                stop_event.wait(delay)
            delay = min(delay * 2, 2.0)


def renew_lease(factory, job_id, claim_time, *, timestamp=None):
    """Renew only this running claim; never move its publication fence."""
    timestamp = time.time() if timestamp is None else timestamp
    with factory() as db:
        renewed = db.execute(update(Job).where(
            Job.id == job_id, Job.status == 'running', Job.started_at == claim_time
        ).values(heartbeat_at=case((Job.heartbeat_at > timestamp, Job.heartbeat_at), else_=timestamp))).rowcount
        db.commit()
        return bool(renewed)


@contextmanager
def keep_lease(factory, job_id, claim_time):
    """A separate short transaction renews while CPU work/publication is pending.

    A missed heartbeat does not grant permission to publish. If the lease is
    reclaimed, the original started_at fence still discards this worker's result.
    """
    stopped = threading.Event()

    def pulse():
        reported = False
        while not stopped.wait(HEARTBEAT_SECONDS):
            try:
                if not renew_lease(factory, job_id, claim_time):
                    return
                reported = False
            except DBAPIError:
                # No SQL, bound values or connection strings in background logs.
                if not reported:
                    print('Worker heartbeat unavailable (DATABASE_ERROR); retrying.', flush=True)
                    reported = True

    thread = threading.Thread(target=pulse, name='asboljam-job-heartbeat', daemon=True)
    thread.start()
    try:
        yield
    finally:
        stopped.set()
        # A failing DB connection must not indefinitely block foreground shutdown.
        thread.join(timeout=5)


def access_error(db, job, actor):
    organization=db.get(Organization,job.organization_id,populate_existing=True)
    if (organization is None or organization.status!='active'
            or organization.data_policy not in {'synthetic_only', 'real_only'}):
        return 'JOB_ACCESS_REVOKED'
    if (actor is None or not actor.active or actor.organization_id != job.organization_id
            or actor.role not in PLANNING_ROLES or job.branch_id not in actor.branch_ids):
        return 'JOB_ACCESS_REVOKED'
    if not isinstance(job.payload, dict) or not isinstance(job.snapshot, dict):
        return 'JOB_INPUT_INVALID'
    manual = job.kind == 'procurement' and job.payload.get('manual_basis_id') is not None
    if not manual and (job.payload.get('manual_basis_id') is not None or 'manual_basis_evidence' in job.snapshot):
        return 'JOB_INPUT_INVALID'
    context = job.snapshot.get('execution_context')
    if context is None:
        if organization.data_policy != 'synthetic_only':
            return 'JOB_INPUT_INVALID'
        expected_origin = 'SYNTHETIC'
    else:
        if not isinstance(context, dict):
            return 'JOB_INPUT_INVALID'
        if context.get('organization_id') != job.organization_id or context.get('branch_id') != job.branch_id:
            return 'JOB_SCOPE_INVALID'
        try:
            captured = datetime.fromisoformat(context['as_of_utc'].replace('Z', '+00:00'))
            created = datetime.fromisoformat(job.created_at.replace('Z', '+00:00'))
            if captured > created or captured > datetime.now(timezone.utc):
                return 'JOB_INPUT_INVALID'
        except (KeyError, TypeError, ValueError, AttributeError):
            return 'JOB_INPUT_INVALID'
        from fastapi import HTTPException
        from apps.api.data_policy import validate_execution_context
        try:
            if manual:
                from apps.api.manual_procurement import require_same_current_source
                require_same_current_source(db, job.organization_id, job.branch_id, context, current_day=True)
            else:
                validate_execution_context(db, job.organization_id, context)
        except (HTTPException, ValueError):
            return 'JOB_ACCESS_REVOKED'
        expected_origin = context.get('data_origin')
        lineage = job.snapshot.get('input_lineage')
        if not manual and expected_origin == 'REAL' and (lineage is not None or context.get('version') == 'execution-v2'):
            from apps.api.lineage import service_day_freshness
            if service_day_freshness(db, job.organization_id, lineage) != 'unchanged':
                return 'JOB_ACCESS_REVOKED'
            if context.get('version') == 'execution-v2':
                from apps.api.lineage import input_freshness
                if input_freshness(db, job.organization_id, lineage) != 'unchanged':
                    return 'JOB_INPUT_INVALID'
            from apps.api.day_finalization import FinalizationError, validate_finalization_dependency
            try:
                for dependency in lineage.get('day_finalizations', []):
                    validate_finalization_dependency(db, job.organization_id, job.branch_id, dependency,
                        as_of_utc=context.get('as_of_utc'))
            except (FinalizationError, TypeError, ValueError):
                return 'JOB_INPUT_INVALID'
    branch = db.scalar(select(Record).where(
        Record.organization_id == job.organization_id, Record.kind == 'branches',
        Record.branch_id == job.branch_id).limit(1))
    if (branch is None or job.payload.get('branch_id') != job.branch_id
            or branch.data.get('data_origin') != expected_origin):
        return 'JOB_SCOPE_INVALID'
    if job.kind == 'procurement':
        if manual:
            from fastapi import HTTPException
            from apps.api.manual_procurement import checked_manual_basis
            from apps.api.stock_dependencies import manual_snapshot_current
            try:
                manual_binding(job.payload, job.snapshot, job.branch_id)
                basis = checked_manual_basis(db, job.organization_id, job.branch_id,
                                             job.payload['manual_basis_id'], current_day=True)
                if not manual_snapshot_current(db, actor, job.snapshot, basis):
                    return 'JOB_INPUT_INVALID'
            except (HTTPException, KeyError, TypeError, ValueError):
                return 'JOB_INPUT_INVALID'
            return None
        forecast_id = job.payload.get('forecast_id')
        if not isinstance(forecast_id, str) or not forecast_id:
            return 'JOB_INPUT_INVALID'
        source = db.get(Forecast, forecast_id)
        if (source is None or source.organization_id != job.organization_id
                or source.branch_id != job.branch_id
                or source.result != job.snapshot.get('forecast_result')):
            return 'JOB_SCOPE_INVALID'
        production_id = job.payload.get('production_plan_id')
        if production_id is not None:
            from fastapi import HTTPException
            from apps.api.lineage import input_freshness
            from apps.api.production import validate_production_binding
            production = db.get(ProductionPlan, production_id) if isinstance(production_id, str) else None
            if (production is None or production.organization_id != job.organization_id
                    or production.document != job.snapshot.get('production_plan_evidence')):
                return 'JOB_SCOPE_INVALID'
            try:
                validate_production_binding(production, source, job.branch_id)
            except (HTTPException, TypeError, ValueError):
                return 'JOB_INPUT_INVALID'
            if input_freshness(db, job.organization_id, production.input_lineage) != 'unchanged':
                return 'JOB_INPUT_INVALID'
        elif job.snapshot.get('production_plan_evidence') is not None:
            return 'JOB_INPUT_INVALID'
    elif job.kind != 'forecast':
        return 'JOB_INPUT_INVALID'
    return None


def snapshot_error(job):
    """The API builds immutable scoped snapshots; reject mismatched branch/origin."""
    context = job.snapshot.get('execution_context')
    manual = job.kind == 'procurement' and job.payload.get('manual_basis_id') is not None
    if context is not None:
        try:
            if manual:
                from apps.api.manual_procurement import validate_manual_context
                validate_manual_context(context, job.branch_id)
            else:
                validate_calculation_context(context, job.branch_id,
                    origin=job.payload.get('origin') if job.kind == 'forecast' else None)
        except ValueError:
            return 'JOB_INPUT_INVALID'
    expected_origin = context['data_origin'] if context is not None else 'SYNTHETIC'
    lineage=job.snapshot.get('input_lineage')
    if lineage is not None:
        if not isinstance(lineage,dict):
            return 'JOB_INPUT_INVALID'
        if lineage.get('organization_id')!=job.organization_id:
            return 'JOB_SCOPE_INVALID'
    if context is not None and context.get('version') == 'execution-v2':
        if (not isinstance(lineage, dict) or lineage.get('day_finalization') != context['finalization']
                or not isinstance(lineage.get('day_finalizations'), list)
                or context['finalization'] not in lineage.get('day_finalizations', [])):
            return 'JOB_INPUT_INVALID'
        if job.kind == 'forecast':
            from apps.api.importing import natural_key
            from apps.api.lineage import row_digest
            try:
                expected = {entry['natural_key']: entry['row_sha256'] for entry in lineage['records']
                            if entry['kind'] == 'daily_sales'}
                actual = {natural_key('daily_sales', row): row_digest(row) for row in job.snapshot['sales']}
                if actual != expected or len(actual) != len(job.snapshot['sales']):
                    return 'JOB_INPUT_INVALID'
            except (KeyError, TypeError, ValueError):
                return 'JOB_INPUT_INVALID'
    if isinstance(lineage, dict) and 'day_finalizations' in lineage:
        dependencies = lineage['day_finalizations']
        if not isinstance(dependencies, list):
            return 'JOB_INPUT_INVALID'
        if job.kind == 'forecast':
            from apps.api.day_finalization import FinalizationError, validate_finalization_snapshot
            try:
                for dependency in dependencies:
                    if (not isinstance(dependency, dict) or dependency.get('organization_id') != job.organization_id
                            or dependency.get('branch_id') != job.branch_id):
                        return 'JOB_SCOPE_INVALID'
                    validate_finalization_snapshot(dependency, job.snapshot.get('sales'))
            except (FinalizationError, TypeError, ValueError, AttributeError):
                return 'JOB_INPUT_INVALID'
    kinds = ('sales', 'meals') if job.kind == 'forecast' else (
        'ingredients', 'recipes', 'inventory_lots', 'supplier_offers', 'suppliers')
    for kind in kinds:
        rows = job.snapshot.get(kind)
        if not isinstance(rows, list):
            return 'JOB_INPUT_INVALID'
        for row in rows:
            if not isinstance(row, dict) or row.get('data_origin') != expected_origin:
                return 'JOB_INPUT_INVALID'
            if kind in {'sales', 'inventory_lots'} and row.get('branch_id') != job.branch_id:
                return 'JOB_SCOPE_INVALID'
            if context is not None:
                if kind == 'sales' and (not isinstance(row.get('date'), str) or row['date'] > context['origin']):
                    return 'JOB_INPUT_INVALID'
                if kind == 'inventory_lots' and row.get('snapshot_date') != context['inventory_snapshot_date']:
                    return 'JOB_INPUT_INVALID'
    if job.kind == 'procurement':
        if manual:
            try:
                manual_binding(job.payload, job.snapshot, job.branch_id)
            except (KeyError, TypeError, ValueError):
                return 'JOB_INPUT_INVALID'
            return None
        source = job.snapshot.get('forecast_result', {})
        if not isinstance(source, dict):
            return 'JOB_INPUT_INVALID'
        if source.get('data_origin') != expected_origin or source.get('branch_id') != job.branch_id:
            return 'JOB_SCOPE_INVALID'
        if context is not None and (source.get('target_date') != context['target_date']
                or (source.get('execution_context') != context
                    and not (expected_origin == 'SYNTHETIC' and source.get('execution_context') is None))):
            return 'JOB_SCOPE_INVALID'
        production = job.snapshot.get('production_plan_evidence')
        if production is not None:
            from fastapi import HTTPException
            from apps.api.production import validate_portions
            if not isinstance(production, dict):
                return 'JOB_INPUT_INVALID'
            if (job.payload.get('strategy') != 'point' or production.get('basis') != 'manual_portions'
                    or production.get('id') != job.payload.get('production_plan_id')
                    or production.get('forecast_id') != job.payload.get('forecast_id')
                    or production.get('branch_id') != job.branch_id
                    or production.get('target_date') != source.get('target_date')):
                return 'JOB_SCOPE_INVALID'
            try:
                validate_portions(production.get('portions'), source.get('predictions'))
            except (HTTPException, TypeError, ValueError):
                return 'JOB_INPUT_INVALID'
        elif job.payload.get('production_plan_id') is not None:
            return 'JOB_INPUT_INVALID'
    return None


def result_error(job, result):
    if not isinstance(result, dict):
        return 'JOB_INPUT_INVALID'
    context = job.snapshot.get('execution_context')
    expected_origin = context['data_origin'] if context is not None else 'SYNTHETIC'
    if result.get('branch_id') != job.branch_id or result.get('data_origin') != expected_origin:
        return 'JOB_SCOPE_INVALID'
    if context is not None:
        if result.get('execution_context') != context or result.get('target_date') != context['target_date']:
            return 'JOB_SCOPE_INVALID'
        if job.kind == 'forecast' and result.get('origin', context['origin'] if expected_origin == 'SYNTHETIC' else None) != context['origin']:
            return 'JOB_SCOPE_INVALID'
    elif result.get('execution_context') is not None:
        return 'JOB_SCOPE_INVALID'
    if job.kind == 'procurement':
        if job.payload.get('manual_basis_id') is not None:
            return None if manual_result_matches(job, result) else 'JOB_INPUT_INVALID'
        if any(key in result for key in ('manual_basis_id', 'manual_basis_evidence')):
            return 'JOB_INPUT_INVALID'
        production = job.snapshot.get('production_plan_evidence')
        if production is not None:
            if (result.get('production_plan_evidence') != production
                    or result.get('production_plan_id') != production['id']
                    or result.get('demand_basis') != 'production_plan' or result.get('strategy') != 'point'):
                return 'JOB_INPUT_INVALID'
        elif any(result.get(key) is not None for key in ('production_plan_id', 'production_plan_evidence', 'demand_basis')):
            return 'JOB_INPUT_INVALID'
    return None


def finish(factory, job_id, claim_time, result=None, error=None):
    """Report publication faults without claiming an uncommitted terminal state."""
    try:
        return _finish(factory, job_id, claim_time, result=result, error=error)
    except DBAPIError:
        _emit_event('job.publication_error', job_id=job_id, claim_time=claim_time, code='DATABASE_ERROR')
        raise
    except Exception:
        _emit_event('job.publication_error', job_id=job_id, claim_time=claim_time, code='PUBLICATION_ERROR')
        raise


def _finish(factory, job_id, claim_time, result=None, error=None):
    with factory() as db:
        job = db.get(Job, job_id)
        if job is None:
            _emit_event('job.discarded', job_id=job_id, claim_time=claim_time, code='JOB_MISSING')
            return
        kind = job.kind
        # Tenant suspension, credential changes and publication share this lock order.
        actor = lock_user(db,job.actor_id,job.organization_id)
        if result is not None:
            error = access_error(db, job, actor) or snapshot_error(job) or result_error(job, result)
        values = {'status': 'failed' if error else 'succeeded', 'finished_at': now(),
                  'error': f'{error}: {ERROR_MESSAGES[error]}' if error else None,
                  'result_id': None if error else job_id}
        # Fence stale workers atomically; checking ORM state before INSERT is not enough.
        changed = db.execute(update(Job).where(
            Job.id == job_id, Job.status == 'running', Job.started_at == claim_time
        ).values(**values)).rowcount
        if not changed:
            db.rollback()
            _emit_event('job.discarded', job_id=job_id, kind=kind, claim_time=claim_time, code='CLAIM_LOST')
            return
        if not error:
            if job.kind == 'forecast':
                from apps.api.portion_adjustment import ForecastPortionEvidence
                result = result.copy()
                portion_evidence = result.pop('_portion_evidence', None)
                db.add(Forecast(id=job_id, organization_id=job.organization_id,
                                branch_id=job.branch_id, result=result))
                if portion_evidence is not None:
                    db.flush()
                    db.add(ForecastPortionEvidence(forecast_id=job_id, document=portion_evidence))
            else:
                db.add(Plan(id=job_id, organization_id=job.organization_id,
                            branch_id=job.branch_id, forecast_id=job.payload.get('forecast_id'),
                            manual_basis_id=job.payload.get('manual_basis_id'),
                            version=1, status='ready', result=result))
        db.add(Audit(id=uuid.uuid4().hex, organization_id=job.organization_id,
                     branch_id=job.branch_id, actor_id=job.actor_id,
                     action=job.kind + ('.failed' if error else '.succeeded'), entity_id=job_id,
                     details={'code': error} if error else
                     {'input_snapshot_sha256': result['input_snapshot_sha256']}))
        db.commit()
        _emit_event('job.finished', job_id=job_id, kind=kind, claim_time=claim_time,
                    status=values['status'], **({'code': error} if error else {}))


def claim(factory):
    claim_time = time.time()
    with factory() as db:
        # RETURNING lists exactly the rows this statement requeued. It yields new
        # values, so the expired claim time is not available here and is not invented.
        expired = db.scalars(update(Job).where(Job.status == 'running',
                   func.coalesce(Job.heartbeat_at, Job.started_at) < claim_time - LEASE_SECONDS)
                   .values(status='queued', started_at=None, heartbeat_at=None)
                   .returning(Job.id)).all()
        db.commit()
        for expired_id in expired:
            _emit_event('job.lease_expired', job_id=expired_id)
        job = db.scalar(select(Job).where(Job.status == 'queued').order_by(Job.created_at).limit(1))
        if job is None:
            return None
        job_id = job.id
        # Read/validate before committing the claim. A lock failure must not leave
        # a newly running job behind when this entire short operation is retried.
        error = access_error(db, job, db.get(User, job.actor_id)) or snapshot_error(job)
        payload, snapshot, kind = job.payload, job.snapshot, job.kind
        claimed = db.execute(update(Job).where(Job.id == job_id, Job.status == 'queued')
                             .values(status='running', started_at=claim_time, heartbeat_at=claim_time)).rowcount
        if not claimed:
            db.rollback()
            _emit_event('job.discarded', job_id=job_id, kind=kind, claim_time=claim_time, code='CLAIM_LOST')
            return ()
        db.commit()
        _emit_event('job.claimed', job_id=job_id, kind=kind, claim_time=claim_time)
        return job_id, claim_time, error, payload, snapshot, kind


def release_unstarted_claim(factory, job_id, claim_time):
    with factory() as db:
        changed = db.execute(update(Job).where(Job.id == job_id, Job.status == 'running',
                   Job.started_at == claim_time).values(status='queued', started_at=None, heartbeat_at=None))
        if not changed.rowcount:
            db.rollback()
            _emit_event('job.discarded', job_id=job_id, claim_time=claim_time, code='CLAIM_LOST')
            return
        db.commit()
        _emit_event('job.released', job_id=job_id, claim_time=claim_time)


def run_once(factory, stop_event=None, *, calculator=None, timeout_seconds=None):
    try:
        claimed = retry_sqlite_contention(lambda: claim(factory), 'claim', stop_event)
    except WorkerStopping:
        return False
    if claimed is None:
        return False
    if not claimed:
        return True
    if stop_event is not None and stop_event.is_set():
        # Shutdown may arrive while claim is committing. Do not start fresh CPU work.
        retry_sqlite_contention(lambda: release_unstarted_claim(factory, claimed[0], claimed[1]), 'release')
        return False
    with keep_lease(factory, claimed[0], claimed[1]):
        return execute_claim(factory, claimed, calculator=calculator, timeout_seconds=timeout_seconds)


def claim_is_active(factory, job_id, claim_time, execution_context=None):
    with factory() as db:
        # Keep the exact lease fence in SQL, as in heartbeat/publication. Some
        # PostgreSQL hosts return rounded float text (extra_float_digits=0), so
        # comparing a fetched timestamp in Python can cancel a valid claim.
        row = db.execute(select(Job.actor_id, Job.organization_id, Job.branch_id).where(
            Job.id == job_id, Job.status == 'running', Job.started_at == claim_time
        )).one_or_none()
        if row is None:
            return False
        organization = db.get(Organization, row.organization_id)
        actor = db.get(User, row.actor_id)
        if (organization is None or organization.status != 'active'
                or actor is None or not actor.active or actor.organization_id != row.organization_id
                or actor.role not in PLANNING_ROLES or row.branch_id not in actor.branch_ids):
            return False
        if execution_context is None:
            return organization.data_policy == 'synthetic_only'
        from fastapi import HTTPException
        from apps.api.data_policy import validate_execution_context
        try:
            if isinstance(execution_context, dict) and execution_context.get('version') == 'manual-procurement-v1':
                from apps.api.manual_procurement import require_same_current_source
                require_same_current_source(db, row.organization_id, row.branch_id, execution_context, current_day=True)
            else:
                validate_execution_context(db, row.organization_id, execution_context)
        except (HTTPException, ValueError):
            return False
        return execution_context.get('branch_id') == row.branch_id


def inline_calculation(payload, snapshot, kind):
    """Explicit injection for transaction tests; production always uses a child."""
    return calculate_snapshot(payload, snapshot, kind, forecast_fn=forecast, procurement_fn=procurement)


def execute_claim(factory, claimed, *, calculator=None, timeout_seconds=None):
    job_id, claim_time, error, payload, snapshot, kind = claimed
    if error:
        retry_sqlite_contention(lambda: finish(factory, job_id, claim_time, error=error), 'publication')
        return True
    result, calculation_error = None, None
    try:
        if calculator is None:
            result = run_calculation(payload, snapshot, kind,
                claim_active=lambda: claim_is_active(factory, job_id, claim_time, snapshot.get('execution_context')),
                timeout_seconds=timeout_seconds)
        else:
            result = calculator(payload, snapshot, kind)
    except DBAPIError:
        # Claim observation is a DB operation, not a model failure; child is reaped.
        raise
    except CalculationTimeout:
        calculation_error = 'JOB_TIMEOUT'
    except CalculationCancelled:
        calculation_error = 'JOB_ACCESS_REVOKED'
    except CalculationFailed as exc:
        calculation_error = exc.code
    except Exception as exc:
        calculation_error = 'JOB_INPUT_INVALID' if isinstance(exc, ValueError) else 'JOB_CALCULATION_FAILED'
        result = None
    # Publication has a fresh transaction on each retry and retains the original
    # claim-time fence. SQLite contention must not discard or recompute a result.
    retry_sqlite_contention(lambda: finish(factory, job_id, claim_time,
                                          result=result, error=calculation_error), 'publication')
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true', help='Process at most one job and exit')
    args = parser.parse_args()
    from apps.api.config import load_settings
    settings = load_settings()
    try:
        timeout = load_timeout()
    except ValueError as exc:
        raise SystemExit(str(exc)) from None
    engine = make_engine(settings.database_url)
    stopping = threading.Event()
    previous_handlers = {}

    def request_stop(signum, frame):
        if stopping.is_set():
            raise KeyboardInterrupt()
        stopping.set()
        print('Worker stopping after the current job; no new jobs will start.', flush=True)

    try:
        for signum in (signal.SIGINT, signal.SIGTERM):
            previous_handlers[signum] = signal.signal(signum, request_stop)
        migrate(engine)
        factory = sessions(engine)
        print('AsBoljam worker ready; durable database queue', flush=True)
        if args.once:
            run_once(factory, stop_event=stopping, timeout_seconds=timeout)
            return
        while not stopping.is_set():
            if not run_once(factory, stop_event=stopping, timeout_seconds=timeout):
                stopping.wait(1)
    except KeyboardInterrupt:
        pass
    except DBAPIError:
        # Fatal database faults stay visible without leaking connection/row data.
        raise SystemExit('AsBoljam worker stopped (DATABASE_ERROR).') from None
    finally:
        for signum, handler in previous_handlers.items():
            signal.signal(signum, handler)
        engine.dispose()


if __name__ == '__main__':
    main()
