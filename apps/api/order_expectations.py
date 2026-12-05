"""Manager decisions about the rest of a supplier delivery, independent of physical receipts."""
from decimal import Decimal
from typing import Literal
import uuid

from pydantic import BaseModel
from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String, Text, UniqueConstraint, and_, event, func, select, tuple_
from sqlalchemy.orm import Mapped, mapped_column

from .data_policy import DEMO_TARGET, business_clock
from .db import Audit, Base, Idempotency
from .stock import day, fingerprint, reject
from .stock_service import _actor


class OrderExpectation(Base):
    __tablename__ = 'stock_order_expectations'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    plan_id: Mapped[str] = mapped_column(ForeignKey('plans.id'))
    plan_version: Mapped[int] = mapped_column(Integer)
    supplier_id: Mapped[str] = mapped_column(String(64))
    version: Mapped[int] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(String(16))
    reason: Mapped[str] = mapped_column(Text)
    actor_id: Mapped[str] = mapped_column(String(64))
    business_date: Mapped[str] = mapped_column(String(10))
    recorded_at: Mapped[str] = mapped_column(String(64))
    order_fingerprint: Mapped[str] = mapped_column(String(64))
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    basis: Mapped[str] = mapped_column(String(64))
    __table_args__ = (
        UniqueConstraint('organization_id', 'branch_id', 'plan_id', 'plan_version', 'supplier_id', 'version',
                         name='uq_stock_expectation_version'),
        Index('ix_stock_expectation_scope_date', 'organization_id', 'branch_id', 'business_date'),
        CheckConstraint("state IN ('stopped','resumed') AND version > 0 AND plan_version > 0 "
                        "AND length(reason) BETWEEN 3 AND 1000", name='ck_stock_expectation_event'),
    )


@event.listens_for(OrderExpectation, 'before_update')
@event.listens_for(OrderExpectation, 'before_delete')
def _retain_decision(_mapper, _connection, _row):
    raise ValueError('Supplier expectation decisions are immutable. Record another decision instead.')


class ExpectationView(BaseModel):
    state: Literal['unmarked', 'stopped', 'resumed']
    version: int
    reason: str | None
    actor_id: str | None
    recorded_at: str | None
    business_date: str | None


def view(decision):
    if decision is None:
        return dict(state='unmarked', version=0, reason=None, actor_id=None, recorded_at=None, business_date=None)
    return {key: getattr(decision, key) for key in ('state', 'version', 'reason', 'actor_id', 'recorded_at', 'business_date')}


def key_of(order):
    return order['plan_id'], order['plan_version'], order['supplier_id']


def latest_decisions(db, organization, branch, as_of, keys):
    """One query for the whole register; later business days stay out of historical reads."""
    if not keys:
        return {}
    d = OrderExpectation
    identity = (d.plan_id, d.plan_version, d.supplier_id)
    scope = (d.organization_id == organization, d.branch_id == branch)
    last = select(*identity, func.max(d.version).label('version')).where(
        *scope, d.business_date <= as_of, tuple_(*identity).in_(list(keys))
    ).group_by(*identity).subquery()
    query = select(d).join(last, and_(d.plan_id == last.c.plan_id, d.plan_version == last.c.plan_version,
                                      d.supplier_id == last.c.supplier_id, d.version == last.c.version)).where(*scope)
    return {(r.plan_id, r.plan_version, r.supplier_id): r for r in db.scalars(query)}


def matches_order(decision, source_hash, order_hash):
    return decision is None or (decision.source_fingerprint == source_hash and decision.order_fingerprint == order_hash)


def today(context, local_day):
    return DEMO_TARGET if context['data_origin'] == 'SYNTHETIC' else local_day.isoformat()


def remaining(report):
    return any(Decimal(row['short_qty']) > 0 for row in report['rows'])


def detail_fields(db, actor, context, plan, order_hash, report):
    from .stock_order_register import approvals

    order, branch, as_of = report['order'], report['branch_id'], report['as_of']
    key = key_of(order)
    decision = latest_decisions(db, actor.organization_id, branch, as_of, [key]).get(key)
    source_hash = fingerprint(context)
    if not matches_order(decision, source_hash, order_hash):
        return dict(expectation=None, expectation_action=dict(can_change=False, basis=None))
    action = dict(can_change=False, basis=None)
    if (actor.role in ('admin', 'manager') and as_of == today(context, business_clock(context)[1]) and remaining(report)):
        # A REAL order must have been approved by this service date and version.
        coverage = dict(unverified_plans=0, limit_reached=False)
        if approvals(db, {plan.id: plan}, actor.organization_id, branch, as_of, context, coverage):
            amounts = [(r['ingredient_id'], r['unit'], r['ordered_qty'], r['received_qty'], r['short_qty'])
                       for r in report['rows']]
            linked = [(r['movement_id'], r['status'], r['reversal_id']) for r in report['receipts']]
            action = dict(can_change=True, basis=fingerprint(dict(order=order_hash, source=source_hash,
                          branch=branch, as_of=as_of, amounts=amounts, receipts=linked)))
    return dict(expectation=view(decision), expectation_action=action)


def record_expectation(db, user, *, branch_id, as_of, plan_id, plan_version, supplier_id, expected_version,
                       expected_basis, state, reason, idempotency_key):
    from .stock_order_receipts import load_order, reconcile_loaded_order

    actor, context = _actor(db, user, branch_id)
    if actor.role not in ('admin', 'manager'):
        reject('ROLE_FORBIDDEN', 'Решение по поставке доступно управляющему.', 403)
    recorded, local_day = business_clock(context)
    as_of = day(as_of)
    link = dict(plan_id=plan_id, plan_version=plan_version, supplier_id=supplier_id)
    # Authorize and verify the exact immutable order/source again, including replays.
    loaded = load_order(db, actor, branch_id, context, link, as_of)
    order, _, order_hash, _plan = loaded
    source_hash = fingerprint(context)
    signature = fingerprint(dict(action='stock.order_expectation.v1', branch=branch_id, as_of=as_of,
        order=order_hash, source=source_hash, expected_version=expected_version, expected_basis=expected_basis,
        state=state, reason=reason))
    old = db.scalar(select(Idempotency).filter_by(organization_id=actor.organization_id,actor_id=actor.id,key=idempotency_key))
    if old:
        if old.payload_hash != signature:
            reject('IDEMPOTENCY_CONFLICT', 'Этот ключ уже использован для другого решения.', 409)
        return old.response
    if as_of != today(context, local_day):
        reject('STOCK_EXPECTATION_DAY_LOCKED', 'Изменить решение можно только на текущую операционную дату.', 409)
    report = reconcile_loaded_order(db, actor, context, branch_id, as_of, loaded)
    prior = report['expectation']
    if prior is None:
        reject('STOCK_EXPECTATION_SOURCE_CHANGED', 'Источник или основание решения по поставке изменилось.', 409)
    if prior['version'] != expected_version:
        reject('STOCK_EXPECTATION_VERSION', 'Другой сотрудник уже изменил решение по этой поставке.', 409)
    if not remaining(report):
        reject('STOCK_EXPECTATION_COVERED', 'По этой заявке не осталось недопоставленных позиций.', 409)
    if not report['expectation_action']['can_change'] or report['expectation_action']['basis'] != expected_basis:
        reject('STOCK_EXPECTATION_BASIS_CHANGED', 'Сверка изменилась. Проверьте актуальные количества и накладные.', 409)
    if (state == 'resumed') != (prior['state'] == 'stopped'):
        reject('STOCK_EXPECTATION_TRANSITION', 'Выберите доступное изменение ожидания поставки.')
    decision = OrderExpectation(id=uuid.uuid4().hex, organization_id=actor.organization_id, branch_id=branch_id,
        plan_id=plan_id, plan_version=plan_version, supplier_id=supplier_id, version=expected_version+1,
        state=state, reason=reason, actor_id=actor.id, business_date=as_of, recorded_at=recorded.isoformat(),
        order_fingerprint=order_hash, source_fingerprint=source_hash, basis=expected_basis)
    receipt = dict(branch_id=branch_id, order=order, expectation=view(decision))
    db.add(decision)
    db.add(Idempotency(id=uuid.uuid4().hex,organization_id=actor.organization_id,actor_id=actor.id,
                       key=idempotency_key,payload_hash=signature,response=receipt))
    db.add(Audit(id=uuid.uuid4().hex,organization_id=actor.organization_id,branch_id=branch_id,actor_id=actor.id,
                 action='stock.order_expectation',entity_id=decision.id,
                 details=dict(**link, previous_state=prior['state'], basis=expected_basis, **view(decision))))
    return receipt
