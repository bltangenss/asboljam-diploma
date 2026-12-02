"""Read-only comparison of purchased quantities in a ready plan and existing approvals."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, localcontext
from typing import Annotated, Literal

from fastapi import Depends, Query
from pydantic import BaseModel
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from .data_policy import DEMO_TARGET
from .db import Plan, User
from .meal_reservations import source_context
from .production import SourceId, reject
from .stock import StockError, decimal_text, identifier, quantity
from .stock_order_receipts import check_source

MAX_DATE_KEYS = 4096
MAX_APPROVED_PLANS = 100
MAX_LINES_PER_PLAN = 1500
MAX_TOTAL_LINES = 8000


class PublicSource(BaseModel):
    source_id: str
    mapping_version: str
    branch_id: str
    purpose: str
    version: int


class ApprovedQuantity(BaseModel):
    plan_id: str
    plan_version: int
    approved_qty: str


class OverlapRow(BaseModel):
    ingredient_id: str
    ingredient_name: str | None
    unit: Literal['kg', 'L']
    candidate_qty: str
    approved_qty: str
    possible_overlap_qty: str
    approved_plans: list[ApprovedQuantity]


class Coverage(BaseModel):
    checked_plans: int
    incomplete_plans: int
    limit_reached: bool


class ApprovalOverlap(BaseModel):
    plan_id: str
    plan_version: int
    branch_id: str
    target_date: date | None
    data_origin: str
    usage_mode: str
    source: PublicSource | None
    status: Literal['overlap', 'clear', 'partial', 'unknown']
    reasons: list[
        Literal[
            'candidate_incomplete',
            'candidate_source_unverified',
            'approved_evidence_incomplete',
            'scan_limit',
        ]
    ]
    coverage: Coverage
    rows: list[OverlapRow]


def canonical_date(value):
    if not isinstance(value, str) or len(value) != 10:
        return None
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        return None
    return value if parsed.isoformat() == value else None


def source_state(plan, context):
    """A known different source can be excluded; missing provenance cannot prove exclusion."""
    if not isinstance(plan.result, dict):
        return 'unverified'
    origin = plan.result.get('data_origin')
    if origin not in ('SYNTHETIC', 'REAL'):
        return 'unverified'
    if origin != context['data_origin']:
        return 'different'
    try:
        check_source(plan, context)
    except StockError:
        execution = plan.result.get('execution_context')
        if not isinstance(execution, dict) or not isinstance(execution.get('source'), dict):
            return 'unverified'
        old_source, current_source = execution['source'], context['source']
        if (
            current_source
            and all(key in old_source for key in current_source)
            and old_source != current_source
            and execution.get('organization_id') == plan.organization_id
            and execution.get('branch_id') == plan.branch_id
        ):
            return 'different'
        return 'unverified'
    if origin == 'SYNTHETIC' and plan.result.get('target_date') != DEMO_TARGET:
        return 'unverified'
    return 'matched'


def purchased_quantities(document):
    lines = document.get('lines')
    if (
        document.get('constraints_valid') is not True
        or not isinstance(lines, list)
        or len(lines) > MAX_LINES_PER_PLAN
    ):
        return None
    amounts, units = defaultdict(Decimal), {}
    with localcontext() as ctx:
        ctx.prec = 64
        for line in lines:
            if not isinstance(line, dict):
                return None
            try:
                ingredient = identifier(line.get('ingredient_id'))
                identifier(line.get('supplier_id'))
                pack = quantity(line.get('pack_qty'), positive=True, allow_zero=False)
                declared = quantity(line.get('purchased_qty'), positive=True, allow_zero=False)
            except StockError:
                return None
            unit, packs = line.get('unit'), line.get('packs')
            if (
                unit not in ('kg', 'L')
                or units.setdefault(ingredient, unit) != unit
                or type(packs) is not int
                or not 0 < packs <= 10**21
                or pack * packs != declared
            ):
                return None
            amounts[(ingredient, unit)] += pack * packs
    return amounts


@dataclass
class HistoricalPlan:
    id: str
    version: int
    organization_id: str
    branch_id: str
    result: dict


def approved_history(db, candidate, target, context, coverage):
    scope = (
        Plan.organization_id == candidate.organization_id,
        Plan.branch_id == candidate.branch_id,
        Plan.status == 'approved',
        Plan.id != candidate.id,
    )
    target_field = Plan.result['target_date'].as_string()
    execution_target = Plan.result['execution_context']['target_date'].as_string()
    # Selecting dates separately avoids transferring thousands of unrelated purchase documents.
    # Unclassifiable dates still count toward incomplete coverage, even with no exact match.
    declared = list(
        db.scalars(
            select(target_field).where(*scope).distinct().order_by(target_field).limit(MAX_DATE_KEYS + 1)
        )
    )
    limited = len(declared) > MAX_DATE_KEYS
    malformed = [
        value for value in declared[:MAX_DATE_KEYS] if value is not None and not canonical_date(value)
    ]
    if len(malformed) > MAX_APPROVED_PLANS:
        limited = True
    eligible = or_(
        target_field == target,
        execution_target == target,
        target_field.is_(None),
        target_field.in_(malformed[:MAX_APPROVED_PLANS]),
    )
    lines = Plan.result['lines']
    if db.get_bind().dialect.name == 'sqlite':
        line_count = case(
            (
                func.json_type(Plan.result, '$.lines') == 'array',
                func.json_array_length(Plan.result, '$.lines'),
            )
        )
        constraints_valid = func.json_type(Plan.result, '$.constraints_valid') == 'true'
    else:
        line_count = case((func.json_typeof(lines) == 'array', func.json_array_length(lines)))
        flag = Plan.result['constraints_valid']
        constraints_valid = (func.json_typeof(flag) == 'boolean') & (flag.as_string() == 'true')
    stmt = (
        select(
            Plan.id,
            Plan.version,
            target_field,
            Plan.result['branch_id'].as_string(),
            Plan.result['data_origin'].as_string(),
            Plan.result['execution_context'],
            constraints_valid,
            line_count,
        )
        .where(*scope, eligible)
        .order_by(case((target_field == target, 0), else_=1), Plan.created_at.desc(), Plan.id)
        .limit(MAX_APPROVED_PLANS + 1)
    )
    metadata = list(db.execute(stmt))
    coverage['limit_reached'] = limited or len(metadata) > MAX_APPROVED_PLANS
    plans = {}
    line_budget = MAX_TOTAL_LINES
    for plan_id, version, day, branch, origin, source, valid, size in metadata[:MAX_APPROVED_PLANS]:
        doc = {
            'target_date': day,
            'execution_context': source,
            'constraints_valid': valid,
            'data_origin': origin,
        }
        if branch is not None:
            doc['branch_id'] = branch
        plan = HistoricalPlan(plan_id, version, candidate.organization_id, candidate.branch_id, doc)
        state = source_state(plan, context)
        if state == 'different':
            continue
        if (
            state != 'matched'
            or day != target
            or valid is not True
            or size is None
            or size > MAX_LINES_PER_PLAN
        ):
            coverage['incomplete_plans'] += 1
            continue
        if size > line_budget:
            coverage['limit_reached'] = True
            continue
        line_budget -= size
        plans[plan.id] = plan
    if plans:
        for plan_id, rows in db.execute(select(Plan.id, lines).where(*scope, Plan.id.in_(plans))):
            plans[plan_id].result['lines'] = rows
    return plans.values()


def overlap(db, org, branch, plan_id, expected_version):
    candidate = db.scalar(
        select(Plan).where(Plan.id == plan_id, Plan.branch_id == branch, Plan.organization_id == org)
    )
    if candidate is None:
        reject('NOT_FOUND', 'Закупка не найдена в этом филиале.', 404)
    if candidate.status != 'ready' or candidate.version != expected_version:
        reject('STALE_VERSION', 'Версия или состояние закупки изменились.', 409)
    context = source_context(db, org, branch)
    public = context.get('source')
    document = candidate.result if isinstance(candidate.result, dict) else {}
    target = canonical_date(document.get('target_date'))
    coverage = {'checked_plans': 0, 'incomplete_plans': 0, 'limit_reached': False}
    report = {
        'plan_id': plan_id,
        'plan_version': expected_version,
        'branch_id': branch,
        'target_date': target,
        'data_origin': context['data_origin'],
        'usage_mode': context['usage_mode'],
        'source': {key: public[key] for key in PublicSource.model_fields} if public else None,
        'coverage': coverage,
        'reasons': [],
        'rows': [],
        'status': 'unknown',
    }
    state = source_state(candidate, context)
    if state == 'different':
        reject('OVERLAP_SOURCE_CHANGED', 'Закупка относится к другому источнику данных.', 409)
    if state != 'matched':
        report['reasons'].append('candidate_source_unverified')
    quantities = purchased_quantities(document)
    if target is None or quantities is None:
        report['reasons'].append('candidate_incomplete')
    if report['reasons']:
        return report
    if not quantities:
        report['status'] = 'clear'
        return report

    quantities_by_plan = defaultdict(list)
    candidate_units = {ingredient: unit for ingredient, unit in quantities}
    for plan in approved_history(db, candidate, target, context, coverage):
        approved = purchased_quantities(plan.result)
        if approved is None:
            coverage['incomplete_plans'] += 1
            continue
        if any(
            ingredient in candidate_units and candidate_units[ingredient] != unit
            for ingredient, unit in approved
        ):
            coverage['incomplete_plans'] += 1
            continue
        coverage['checked_plans'] += 1
        for key in quantities.keys() & approved.keys():
            quantities_by_plan[key].append(
                {
                    'plan_id': plan.id,
                    'plan_version': plan.version,
                    'approved_qty': decimal_text(approved[key]),
                }
            )

    requirements = document.get('requirements')
    names = (
        {
            r['ingredient_id']: r['ingredient_name']
            for r in requirements
            if isinstance(r, dict)
            and isinstance(r.get('ingredient_id'), str)
            and isinstance(r.get('ingredient_name'), str)
        }
        if isinstance(requirements, list)
        else {}
    )
    for (ingredient, unit), plans in sorted(quantities_by_plan.items()):
        candidate_qty = quantities[(ingredient, unit)]
        approved_qty = sum(Decimal(plan['approved_qty']) for plan in plans)
        report['rows'].append(
            {
                'ingredient_id': ingredient,
                'ingredient_name': names.get(ingredient),
                'unit': unit,
                'candidate_qty': decimal_text(candidate_qty),
                'approved_qty': decimal_text(approved_qty),
                'possible_overlap_qty': decimal_text(min(candidate_qty, approved_qty)),
                'approved_plans': plans,
            }
        )
    if coverage['incomplete_plans']:
        report['reasons'].append('approved_evidence_incomplete')
    if coverage['limit_reached']:
        report['reasons'].append('scan_limit')
    report['status'] = 'partial' if report['reasons'] else 'overlap' if report['rows'] else 'clear'
    return report


def register_procurement_overlap(app, *, current, get_db, roles, branch_access):
    def read_snapshot(db: Annotated[Session, Depends(get_db)]):
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db

    @app.get('/api/v1/plans/{plan_id}/approval-overlap', response_model=ApprovalOverlap)
    def read(
        plan_id: SourceId,
        branch_id: SourceId,
        expected_version: Annotated[int, Query(ge=1)],
        db: Annotated[Session, Depends(read_snapshot)],
        user: Annotated[User, Depends(current)],
    ):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        return overlap(db, user.organization_id, branch_id, plan_id, expected_version)
