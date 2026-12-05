"""Business-date reconciliation of the supplier requests approved in one branch."""
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, localcontext
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import Text, and_, cast, func, or_, select, tuple_
from sqlalchemy.orm import aliased

from .db import Audit, Plan, StockMovement, StockReceiptPrice
from .order_expectations import ExpectationView, latest_decisions, matches_order, view as expectation_view
from .forecast_review import _instant
from .procurement_overlap import MAX_DATE_KEYS, HistoricalPlan, PublicSource, canonical_date, source_state
from .stock import MAX_LINES, StockError, decimal_text, fingerprint, identifier, quantity, reject
from .stock_order_model import StockReceiptOrder
from .stock_order_receipts import order_lines, receipt_date
from .stock_service import _actor, _ledger, public_context


MAX_PLANS = 100
MAX_ORDERS = 200
MAX_PLAN_LINES = 1500
MAX_RECEIPTS = 1000
MAX_GROUP_CHARS = 1_000_000
MAX_TOTAL_CHARS = 8_000_000


class RegisterContext(BaseModel):
    data_policy: str
    data_origin: Literal['SYNTHETIC', 'REAL']
    usage_mode: Literal['DEMO', 'TEST', 'PILOT']
    timezone: str | None
    currency: str
    source: PublicSource | None


class RemainingUnits(BaseModel):
    kg: str
    L: str


class OrderRegisterItem(BaseModel):
    plan_id: str
    plan_version: int
    supplier_id: str
    supplier_name: str
    target_date: date
    status: Literal['no_linked_receipts', 'partial', 'covered']
    active_receipt_count: int
    reversed_receipt_count: int
    ordered_line_count: int
    open_line_count: int
    extra_line_count: int
    remaining: RemainingUnits
    expectation: ExpectationView | None


class RegisterCoverage(BaseModel):
    complete: bool
    limit_reached: bool
    unverified_plans: int
    unverified_orders: int


class OrderReceiptRegister(BaseModel):
    branch_id: str
    as_of: date
    date_from: date
    days: int
    public_context: RegisterContext
    coverage: RegisterCoverage
    items: list[OrderRegisterItem]


@dataclass
class OrderBalance:
    descriptor: dict
    ordered: dict
    digest: str
    received: dict = field(default_factory=lambda: defaultdict(Decimal))
    active: int = 0
    reversed: int = 0
    verified: bool = True

    def apply(self, link, movement_date, entries, basis, supplier, reversed_receipt):
        """Only quantities from authenticated documents with the exact signed order count."""
        if (link.descriptor() != self.descriptor or link.order_fingerprint != self.digest
                or basis != 'external_invoice' or supplier != self.descriptor['supplier_name']
                or movement_date < self.descriptor['target_date']):
            self.verified = False
            return
        if reversed_receipt:
            self.reversed += 1
            return
        if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_LINES:
            self.verified = False
            return
        matched = False
        lots = set()
        for entry in entries:
            if not isinstance(entry, dict):
                self.verified = False
                return
            try:
                ingredient = identifier(entry.get('ingredient_id'))
                lot = identifier(entry.get('lot_id'))
                units = quantity(entry.get('quantity_delta'), positive=True, allow_zero=False)
            except StockError:
                self.verified = False
                return
            unit = entry.get('unit')
            if (unit not in ('kg', 'L') or (ingredient, lot) in lots or
                    (ingredient in self.ordered and self.ordered[ingredient]['unit'] != unit)):
                self.verified = False
                return
            lots.add((ingredient, lot))
            self.received[ingredient, unit] += units
            matched |= ingredient in self.ordered
        self.verified = self.verified and matched
        self.active += 1

    def view(self):
        remaining = {'kg': Decimal(0), 'L': Decimal(0)}
        open_lines = 0
        for ingredient, row in self.ordered.items():
            missing = max(Decimal(0), row['qty'] - self.received.get((ingredient, row['unit']), 0))
            remaining[row['unit']] += missing
            open_lines += int(missing > 0)
        status = 'covered' if not open_lines else 'partial' if self.active else 'no_linked_receipts'
        return dict(self.descriptor, status=status, active_receipt_count=self.active,
                    reversed_receipt_count=self.reversed, ordered_line_count=len(self.ordered),
                    open_line_count=open_lines, extra_line_count=sum(key not in self.ordered for key, _ in self.received),
                    remaining={unit: decimal_text(amount) for unit, amount in remaining.items()})


def approvals(db, plans, organization, branch, as_of, context, coverage):
    # Historical REAL views must not include a procurement decision taken after the
    # selected day. The audit stores the version saved in the atomic approval.
    if context['data_origin'] == 'SYNTHETIC' or not plans:
        return plans
    cutoff = datetime.combine(date.fromisoformat(as_of) + timedelta(days=1), time(), ZoneInfo(context['timezone']))
    cutoff = cutoff.astimezone(timezone.utc)
    stamps = defaultdict(list)
    query = select(Audit.entity_id, Audit.created_at, Audit.details['version']).where(
        Audit.organization_id == organization, Audit.branch_id == branch, Audit.action == 'plan.approved',
        Audit.entity_id.in_(plans)).limit(2 * MAX_PLANS + 1)
    rows = list(db.execute(query))
    if len(rows) > 2 * MAX_PLANS:
        coverage['limit_reached'] = True
        coverage['unverified_plans'] += len(plans)
        return {}
    for plan_id, stamp, version in rows:
        if type(version) is int and version == plans[plan_id].version:
            stamps[plan_id].append(_instant(stamp))
    eligible = {}
    for key, plan in plans.items():
        evidence = stamps[key]
        if len(evidence) != 1 or evidence[0] is None:
            coverage['unverified_plans'] += 1
        elif evidence[0] < cutoff:
            eligible[key] = plan
    return eligible


def select_orders(db, organization, branch, start, end, context, coverage):
    target = Plan.result['target_date'].as_string()
    fallback = Plan.result['execution_context']['target_date'].as_string()
    raw_lines = Plan.result['lines']
    flag = Plan.result['constraints_valid']
    scope = (Plan.organization_id == organization, Plan.branch_id == branch, Plan.status == 'approved')
    # A missing or damaged target date cannot prove the plan was outside this period.
    dates = list(db.scalars(select(target).where(*scope).distinct().order_by(target).limit(MAX_DATE_KEYS + 1)))
    malformed = [value for value in dates[:MAX_DATE_KEYS] if value is not None and not canonical_date(value)]
    coverage['limit_reached'] |= len(dates) > MAX_DATE_KEYS or len(malformed) > MAX_PLANS
    if db.get_bind().dialect.name == 'sqlite':
        valid = func.json_type(Plan.result, '$.constraints_valid') == 'true'
    else:
        valid = (func.json_typeof(flag) == 'boolean') & (flag.as_string() == 'true')
    query = (select(Plan.id, Plan.version, target, Plan.result['branch_id'].as_string(),
                    Plan.result['data_origin'].as_string(), Plan.result['execution_context'], valid,
                    func.length(cast(raw_lines, Text)))
             .where(*scope,
                    or_(target.between(start, end), fallback.between(start, end),
                        target.is_(None), target.in_(malformed[:MAX_PLANS])))
             .order_by(target.desc(), Plan.id).limit(MAX_PLANS + 1))
    headers = list(db.execute(query))
    coverage['limit_reached'] |= len(headers) > MAX_PLANS
    plans, budget = {}, MAX_TOTAL_CHARS
    for key, version, day, declared_branch, origin, execution, constraints, size in headers[:MAX_PLANS]:
        doc = dict(target_date=day, data_origin=origin, execution_context=execution, constraints_valid=constraints)
        if declared_branch is not None:
            doc['branch_id'] = declared_branch
        plan = HistoricalPlan(key, version, organization, branch, doc)
        source = source_state(plan, context)
        if source == 'different':
            continue
        if (source != 'matched' or not canonical_date(day) or not start <= day <= end or
                not constraints or size is None or type(version) is not int or version < 1):
            coverage['unverified_plans'] += 1
            continue
        if size > min(budget, MAX_GROUP_CHARS):
            coverage['limit_reached'] = True
            coverage['unverified_plans'] += 1
            continue
        budget -= size
        plans[key] = plan
    plans = approvals(db, plans, organization, branch, end, context, coverage)
    if not plans:
        return {}
    orders = {}
    query = select(Plan.id, raw_lines).where(Plan.organization_id == organization, Plan.branch_id == branch,
                                             Plan.id.in_(plans)).order_by(target.desc(), Plan.id)
    for key, lines in db.execute(query):
        if not isinstance(lines, list) or len(lines) > MAX_PLAN_LINES:
            coverage['unverified_plans'] += 1
            coverage['limit_reached'] |= isinstance(lines, list) and len(lines) > MAX_PLAN_LINES
            continue
        plan = plans[key]
        plan.result['lines'] = lines
        groups = defaultdict(list)
        try:
            for row in lines:
                if not isinstance(row, dict):
                    raise ValueError('Invalid order line')
                groups[identifier(row.get('supplier_id'))].append(row)
        except (StockError, ValueError):
            coverage['unverified_plans'] += 1
            continue
        for supplier, items in sorted(groups.items()):
            if len(orders) >= MAX_ORDERS:
                coverage['limit_reached'] = True
                return orders
            try:
                doc, quantities, digest = order_lines(plan, supplier, items=items)
            except StockError:
                coverage['unverified_orders'] += 1
                continue
            orders[key, plan.version, supplier] = OrderBalance(doc, quantities, digest)
    return orders


def apply_linked_receipts(db, orders, actor, branch, end, context, coverage):
    if not orders:
        return
    ledger = _ledger(db, actor.organization_id, branch, required=False)
    if ledger is None:
        return
    if ledger.data_context != context:
        for balance in orders.values():
            balance.verified = False
        return
    m, link, price = StockMovement, StockReceiptOrder, StockReceiptPrice
    keys = (link.plan_id, link.plan_version, link.supplier_id)
    scope = (m.organization_id == actor.organization_id, m.branch_id == branch, m.ledger_id == ledger.id,
             m.kind == 'receipt', m.business_date <= end)
    # Transfer only complete groups within the read limit. Truncating a supplier's
    # receipt documents would produce a falsely outstanding quantity.
    grouped = (select(*keys, func.count(), func.sum(func.length(cast(m.entries, Text))))
               .select_from(link).join(m, m.id == link.movement_id)
               .where(tuple_(*keys).in_(list(orders)), *scope).group_by(*keys).order_by(*keys))
    eligible, available_docs, available_chars = [], MAX_RECEIPTS, MAX_TOTAL_CHARS
    for plan, version, supplier, count, chars in db.execute(grouped):
        key = plan, version, supplier
        if chars is None or chars > min(MAX_GROUP_CHARS, available_chars) or count > available_docs:
            orders[key].verified = False
            coverage['limit_reached'] = True
            continue
        eligible.append(key)
        available_docs -= count
        available_chars -= chars
    if not eligible:
        return
    rev = aliased(m)
    query = (select(link, m.business_date, m.entries, price.receipt_basis, price.supplier_name, rev.id)
             .select_from(link).join(m, m.id == link.movement_id).outerjoin(price, price.movement_id == m.id)
             .outerjoin(rev, and_(rev.reverses_id == m.id, rev.ledger_id == ledger.id, rev.branch_id == branch,
                                  rev.organization_id == actor.organization_id, rev.kind == 'reversal',
                                  rev.business_date <= end))
             .where(*scope, tuple_(*keys).in_(eligible)).execution_options(yield_per=32))
    for row, day, entries, basis, supplier, reversal_id in db.execute(query):
        balance = orders[row.plan_id, row.plan_version, row.supplier_id]
        if balance.verified:
            balance.apply(row, day, entries, basis, supplier, reversal_id is not None)


def receipt_register(db, user, branch, as_of, days):
    actor, context = _actor(db, user, branch)
    receipt_date(context, as_of)
    end = date.fromisoformat(as_of)
    if end.toordinal() < days:
        reject('STOCK_ORDER_DATE', 'Выберите допустимый период.')
    start = (end - timedelta(days=days - 1)).isoformat()
    coverage = dict(complete=True, limit_reached=False, unverified_plans=0, unverified_orders=0)
    with localcontext() as decimal_context:
        decimal_context.prec = 64
        orders = select_orders(db, actor.organization_id, branch, start, as_of, context, coverage)
        apply_linked_receipts(db, orders, actor, branch, as_of, context, coverage)
        source_hash = fingerprint(context)
        decisions = latest_decisions(db, actor.organization_id, branch, as_of, orders.keys())
        items = []
        for key, balance in orders.items():
            decision = decisions.get(key)
            if balance.verified:
                expectation = expectation_view(decision) if matches_order(decision, source_hash, balance.digest) else None
                items.append(dict(balance.view(), expectation=expectation))
        coverage['unverified_orders'] += sum(not balance.verified for balance in orders.values())
    coverage['complete'] = not any(coverage[key] for key in ('limit_reached', 'unverified_plans', 'unverified_orders'))
    items.sort(key=lambda r: (r['status'] == 'covered', r['target_date'], r['supplier_name'], r['plan_id'], r['supplier_id']))
    return dict(branch_id=branch, as_of=as_of, date_from=start, days=days, items=items,
                public_context=public_context(context), coverage=coverage)
