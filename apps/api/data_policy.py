"""Exclusive tenant origins, immutable source contracts and explicit business dates.

No real source is inferred from a file, tenant name or current computer date.
Operator attestation references are declarations, not independently verified consent.
"""
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select

from .db import Organization, OrganizationSource, Record

DEMO_ORIGIN = '2025-12-31'
DEMO_TARGET = '2026-01-01'


class DataPolicyError(ValueError):
    def __init__(self, code, message, status=422):
        self.code, self.message, self.status = code, message, status
        super().__init__(message)


def policy_context(db, organization_id):
    org = db.get(Organization, organization_id, populate_existing=True)
    if org is None:
        raise DataPolicyError('TENANT_NOT_FOUND', 'Ұйым табылмады.', 403)
    context = dict(data_policy=org.data_policy, data_origin=None, usage_mode=None,
                   timezone=org.timezone, currency=org.currency, source=None)
    if org.data_policy == 'synthetic_only':
        context.update(data_origin='SYNTHETIC', usage_mode='DEMO')
    elif org.data_policy == 'real_only':
        source = db.get(OrganizationSource, organization_id)
        if (source is None or source.purpose not in {'pilot', 'test_fixture'}
                or source.version != 1 or org.currency != 'KZT' or not org.timezone):
            raise DataPolicyError('REAL_SOURCE_REQUIRED', 'Ұйымның дерек көзін оператор баптауы керек.', 403)
        try:
            ZoneInfo(org.timezone)
        except (ValueError, ZoneInfoNotFoundError):
            raise DataPolicyError('TIMEZONE_INVALID', 'Ұйымның уақыт белдеуін тексеріңіз.', 403) from None
        fields = ('source_id', 'mapping_version', 'branch_id', 'authorization_reference', 'purpose', 'version')
        context.update(data_origin='REAL', usage_mode='TEST' if source.purpose == 'test_fixture' else 'PILOT',
                       source={field: getattr(source, field) for field in fields})
    elif org.data_policy != 'unconfigured':
        raise DataPolicyError('DATA_POLICY_INVALID', 'Деректер режимі жарамсыз.', 403)
    return context


def business_clock(context, instant=None):
    instant = instant or datetime.now(timezone.utc)
    zone = ZoneInfo(context['timezone']) if context.get('timezone') else timezone.utc
    return instant, instant.astimezone(zone).date()


def metadata(db, organization_id):
    context = policy_context(db, organization_id)
    return {'data_origin': context['data_origin'], 'usage_mode': context['usage_mode'],
            'scenario_date': DEMO_TARGET if context['data_origin'] == 'SYNTHETIC' else None}


def ensure_rows(context, rows):
    expected = context['data_origin']
    if expected is None:
        raise DataPolicyError('TENANT_DATA_POLICY_REQUIRED', 'Ұйымның деректер режимін оператор баптауы керек.', 403)
    source = context.get('source')
    for row in rows:
        if not isinstance(row, dict) or row.get('data_origin') != expected:
            raise DataPolicyError('DATA_ORIGIN_MISMATCH', 'Деректердің шығу тегі ұйым режиміне сәйкес емес.', 409)
        if source and row.get('branch_id', source['branch_id']) != source['branch_id']:
            raise DataPolicyError('SOURCE_BRANCH_MISMATCH', 'Дерек көзінің бөлімшесі сәйкес емес.', 409)


def execution_context(db, organization_id, branch_id, origin, *, instant=None, expected_finalization_id=None):
    context = policy_context(db, organization_id)
    if not context['data_origin']:
        raise DataPolicyError('TENANT_DATA_POLICY_REQUIRED', 'Ұйымның деректер режимін оператор баптауы керек.', 403)
    if context['source'] and context['source']['branch_id'] != branch_id:
        raise DataPolicyError('SOURCE_BRANCH_MISMATCH', 'Дерек көзінің бөлімшесі сәйкес емес.', 403)
    if origin is None:
        if context['data_origin'] == 'REAL':
            raise DataPolicyError('ORIGIN_REQUIRED', 'Аяқталған соңғы күнді нақты таңдаңыз.')
        origin = DEMO_ORIGIN
    try:
        day = date.fromisoformat(str(origin))
        if day.isoformat() != str(origin):
            raise ValueError()
        target = day + timedelta(days=1)
    except (ValueError, OverflowError):
        raise DataPolicyError('ORIGIN_INVALID', 'Күн пішімін тексеріңіз.') from None
    instant, today = business_clock(context, instant)
    if context['data_origin'] == 'SYNTHETIC' and origin != DEMO_ORIGIN:
        raise DataPolicyError('DEMO_DATE_FIXED', 'Демоның соңғы күні: 2025-12-31.')
    finalization = None
    if context['data_origin'] == 'REAL':
        if day > today:
            raise DataPolicyError('ORIGIN_NOT_CLOSED', 'Болашақ күннің сатылымын қолдануға болмайды.')
        from .day_finalization import (FinalizationError, current_finalization,
                                       capture_finalization_dependency)
        current = current_finalization(db, organization_id, branch_id, day.isoformat())
        if day == today and current is None:
            raise DataPolicyError('ORIGIN_NOT_CLOSED', 'Бүгінгі қызмет көрсетуді алдымен аяқтап, күнді жабыңыз.')
        if current is not None:
            if day == today and not expected_finalization_id:
                raise DataPolicyError('DAY_FINALIZATION_REQUIRED', 'Күннің ағымдағы жабылуын тексеріп, болжамды қайта бастаңыз.', 409)
            try:
                finalization = capture_finalization_dependency(db, organization_id, branch_id, day.isoformat(),
                    expected_finalization_id=expected_finalization_id,
                    as_of_utc=instant.astimezone(timezone.utc).isoformat())
            except FinalizationError as exc:
                raise DataPolicyError(exc.code, exc.message, exc.status) from None
        elif expected_finalization_id is not None:
            raise DataPolicyError('DAY_FINALIZATION_CHANGED', 'Көрсетілген күннің жабылуы расталмады.', 409)
    elif expected_finalization_id is not None:
        raise DataPolicyError('DAY_FINALIZATION_INVALID', 'Оқу сценарийіне нақты күннің жабылуын қолдануға болмайды.', 422)
    result = {**context, 'version': 'execution-v2' if finalization else 'execution-v1', 'organization_id': organization_id,
            'branch_id': branch_id, 'date_policy': 'synthetic_fixed' if context['data_origin'] == 'SYNTHETIC' else 'explicit_closed_day',
            'as_of_utc': instant.astimezone(timezone.utc).isoformat(), 'as_of_date': today.isoformat(),
            'origin': day.isoformat(), 'target_date': target.isoformat(), 'inventory_snapshot_date': target.isoformat(),
            'horizon_days': 1, 'historical': context['data_origin'] == 'REAL' and target < today}
    if finalization is not None:
        result.update(date_policy='explicit_service_day', finalization=finalization)
    return result


def validate_execution_context(db, organization_id, context):
    if not isinstance(context, dict) or context.get('version') not in {'execution-v1', 'execution-v2'} or context.get('organization_id') != organization_id:
        raise DataPolicyError('EXECUTION_CONTEXT_INVALID', 'Есептің дерек контексті жарамсыз.', 409)
    from .engine import validate_calculation_context
    try:
        validate_calculation_context(context, context.get('branch_id'))
    except ValueError:
        raise DataPolicyError('EXECUTION_CONTEXT_INVALID', 'Есептің дерек контексті жарамсыз.', 409) from None
    current = policy_context(db, organization_id)
    if any(context.get(key) != value for key, value in current.items()):
        raise DataPolicyError('SOURCE_CONTEXT_CHANGED', 'Ұйымның дерек көзі өзгерген. Қайта есептеңіз.', 409)
    if current['source'] and context.get('branch_id') != current['source']['branch_id']:
        raise DataPolicyError('SOURCE_BRANCH_MISMATCH', 'Дерек көзінің бөлімшесі сәйкес емес.', 409)
    if context.get('version') == 'execution-v2':
        dependency = context.get('finalization')
        if (current['data_origin'] != 'REAL' or context.get('date_policy') != 'explicit_service_day'
                or not isinstance(dependency, dict) or dependency.get('business_date') != context.get('origin')):
            raise DataPolicyError('EXECUTION_CONTEXT_INVALID', 'Есептің дерек контексті жарамсыз.', 409)
        from .day_finalization import FinalizationError, validate_finalization_dependency
        try:
            validate_finalization_dependency(db, organization_id, context.get('branch_id'), context.get('finalization'),
                as_of_utc=context.get('as_of_utc'))
        except FinalizationError as exc:
            raise DataPolicyError(exc.code, exc.message, exc.status) from None
    elif current['data_origin'] == 'REAL':
        from .day_finalization import current_finalization
        # A historical v1 result cannot acquire a later human declaration retroactively.
        if current_finalization(db, organization_id, context.get('branch_id'), context.get('origin')) is not None:
            raise DataPolicyError('DAY_FINALIZATION_CHANGED', 'Күннің жабылуы өзгерген. Болжамды қайта есептеңіз.', 409)


def workspace_context(db, organization_id, branch_id=None):
    context = policy_context(db, organization_id)
    source = context['source']
    instant, today = business_clock(context)
    result = dict(version=1, mode={'SYNTHETIC': 'synthetic_fixed', 'REAL': 'real_business'}.get(context['data_origin'], 'unconfigured'),
                  data_origin=context['data_origin'], usage_mode=context['usage_mode'], timezone=context['timezone'],
                  currency=context['currency'], branch_id=branch_id, history_start=None, history_end=None,
                  forecast_origin=None, target_date=None, inventory_date=None, inventory_dates=[],
                  dates_editable=context['data_origin'] == 'REAL', operations_enabled=bool(context['data_origin']),
                  business_date=today.isoformat() if context['data_origin'] == 'REAL' else None,
                  max_forecast_origin=DEMO_ORIGIN if context['data_origin'] == 'SYNTHETIC' else (today - timedelta(days=1)).isoformat() if context['data_origin'] == 'REAL' else None,
                  current_finalization=None, today_forecast_unavailable_reason=None,
                  source={key: value for key, value in source.items() if key != 'authorization_reference'} if source else None)
    if branch_id is None or context['data_origin'] is None:
        return result
    if source and branch_id != source['branch_id']:
        raise DataPolicyError('SOURCE_BRANCH_MISMATCH', 'Дерек көзінің бөлімшесі сәйкес емес.', 403)
    rows = list(db.scalars(select(Record.data).where(Record.organization_id == organization_id,
            Record.branch_id == branch_id, Record.kind.in_(['daily_sales', 'inventory_lots']))))
    ensure_rows(context, rows)
    days = sorted({row['date'] for row in rows if 'date' in row})
    snapshots = sorted({row['snapshot_date'] for row in rows if 'snapshot_date' in row})
    result.update(history_start=days[0] if days else None, history_end=days[-1] if days else None, inventory_dates=snapshots)
    if context['data_origin'] == 'SYNTHETIC':
        result.update(forecast_origin=DEMO_ORIGIN, target_date=DEMO_TARGET, inventory_date=DEMO_TARGET)
    else:
        closed = [day for day in days if day < result['business_date']]
        from .day_finalization import (FinalizationError, current_finalization,
                                      capture_finalization_dependency)
        final = current_finalization(db, organization_id, branch_id, today.isoformat())
        result['today_forecast_unavailable_reason'] = 'DAY_FINALIZATION_REQUIRED'
        if final is not None:
            try:
                dependency = capture_finalization_dependency(db, organization_id, branch_id, today.isoformat(),
                    expected_finalization_id=final['id'], as_of_utc=instant.astimezone(timezone.utc).isoformat())
                result.update(max_forecast_origin=today.isoformat(), today_forecast_unavailable_reason=None,
                              current_finalization={key: dependency[key] for key in
                                  ('id', 'business_date', 'closure_version', 'mode', 'declared_at_utc')})
                if today.isoformat() in days:
                    closed.append(today.isoformat())
            except FinalizationError as exc:
                result['today_forecast_unavailable_reason'] = exc.code
        origin = closed[-1] if closed else None
        target = (date.fromisoformat(origin) + timedelta(days=1)).isoformat() if origin else None
        result.update(forecast_origin=origin, target_date=target,
                      inventory_date=target if target in snapshots else snapshots[-1] if snapshots else None)
    return result
