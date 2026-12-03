"""Volume-weighted receipt prices for a single physical ingredient and dated ledger."""

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP, localcontext
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import JSON, Text, case, cast, func, literal, or_, select

from .data_policy import ensure_rows
from .db import Record, StockMovement, StockReceiptPrice
from .importing import natural_key
from .purchase_prices import _supplier, receipt_statement, receipt_unit_price
from .stock import MAX_LINES, StockError, decimal_text, identifier, quantity, reject
from .stock_order_register import RegisterContext
from .stock_service import _actor, _business_date, _ledger, public_context


Basis = Literal['external_invoice', 'internal_market_record', 'legacy']
BASES = ('external_invoice', 'internal_market_record', 'legacy')
MAX_DOCUMENTS = 5000
MAX_DOCUMENT_CHARS = 1_000_000
MAX_TOTAL_CHARS = 8_000_000
WEIGHTED_SCALE = Decimal('0.000000001')


class BasisCounts(BaseModel):
    external_invoice: int
    internal_market_record: int
    legacy: int


class PriceTotals(BaseModel):
    """Posted quantities in the ingredient's unit and the KZT value of priced portions."""

    document_count: int
    basis_document_counts: BasisCounts
    quantity: str
    priced_quantity: str
    unpriced_quantity: str
    priced_value_kzt: str | None
    weighted_unit_cost_kzt: str | None
    min_unit_cost_kzt: str | None
    max_unit_cost_kzt: str | None
    last_date: date | None


class SupplierPrice(PriceTotals):
    supplier_name: str | None


class PeriodCoverage(BaseModel):
    status: Literal['complete', 'partial', 'unavailable']
    reason: (
        Literal['ledger_missing', 'before_opening', 'period_before_opening', 'scan_limit', 'unverified_data']
        | None
    )
    ledger_opening_date: date | None
    covered_from: date | None
    covered_through: date | None
    limit_reached: bool
    unverified_documents: int | None


class SupplierPriceComparison(BaseModel):
    """Documented receipt prices over an inclusive business-date range in one branch."""

    branch_id: str
    ingredient_id: str
    ingredient_name: str | None
    unit: Literal['kg', 'L']
    as_of: date
    date_from: date
    days: Literal[7, 14, 28]
    receipt_basis: Basis | None
    public_context: RegisterContext
    coverage: PeriodCoverage
    total_groups: int | None
    cursor: int
    limit: int
    next_cursor: int | None
    totals: PriceTotals | None
    items: list[SupplierPrice]


@dataclass
class Totals:
    counts: dict = field(default_factory=lambda: dict.fromkeys(BASES, 0))
    priced: Decimal = Decimal(0)
    unpriced: Decimal = Decimal(0)
    value: Decimal = Decimal(0)
    low: Decimal | None = None
    high: Decimal | None = None
    latest: str | None = None

    def accept(self, quantities, business_date, basis):
        self.counts[basis] += 1
        self.latest = business_date if self.latest is None else max(self.latest, business_date)
        for units, price in quantities:
            if price is None:
                self.unpriced += units
                continue
            self.priced += units
            self.value += units * price
            self.low = price if self.low is None else min(self.low, price)
            self.high = price if self.high is None else max(self.high, price)

    def view(self):
        weighted = (
            (self.value / self.priced).quantize(WEIGHTED_SCALE, rounding=ROUND_HALF_UP) if self.priced else None
        )
        return dict(
            document_count=sum(self.counts.values()),
            basis_document_counts=self.counts,
            quantity=decimal_text(self.priced + self.unpriced),
            priced_quantity=decimal_text(self.priced),
            unpriced_quantity=decimal_text(self.unpriced),
            priced_value_kzt=decimal_text(self.value) if self.priced else None,
            weighted_unit_cost_kzt=decimal_text(weighted) if weighted is not None else None,
            min_unit_cost_kzt=decimal_text(self.low) if self.low is not None else None,
            max_unit_cost_kzt=decimal_text(self.high) if self.high is not None else None,
            last_date=self.latest,
        )


def candidate(db, ingredient):
    """Select relevant receipts including those whose ingredient cannot be identified."""
    m = StockMovement
    if db.get_bind().dialect.name == 'sqlite':
        arrays = case((func.json_type(m.entries) == 'array', m.entries), else_='[null]')
        rows = func.json_each(arrays).table_valued('value', 'type')
        text_key = case(
            (
                func.json_type(rows.c.value, '$.ingredient_id') == 'text',
                func.json_extract(rows.c.value, '$.ingredient_id'),
            )
        )
        key = case((rows.c.type == 'object', text_key))
        size = func.json_array_length(arrays)
    else:
        arrays = case((func.json_typeof(m.entries) == 'array', m.entries), else_=cast(literal('[null]'), JSON))
        rows = func.json_array_elements(arrays).table_valued('value')
        key_type = func.json_typeof(func.json_extract_path(rows.c.value, 'ingredient_id'))
        key = case((key_type == 'string', func.json_extract_path_text(rows.c.value, 'ingredient_id')))
        size = func.json_array_length(arrays)
    return or_(
        size == 0,
        select(1).select_from(rows).where(or_(key == ingredient, key.is_(None), key == '')).correlate(m).exists(),
    )


def within_budget(db, stmt):
    m, p = StockMovement, StockReceiptPrice
    chars = func.length(cast(m.entries, Text)) + func.coalesce(func.length(cast(p.priced_lines, Text)), 0)
    sizes = stmt.with_only_columns(chars.label('chars')).order_by(None).limit(MAX_DOCUMENTS + 1).subquery()
    count, total, largest = db.execute(
        select(func.count(), func.sum(sizes.c.chars), func.max(sizes.c.chars))
    ).one()
    return count <= MAX_DOCUMENTS and (total or 0) <= MAX_TOTAL_CHARS and (largest or 0) <= MAX_DOCUMENT_CHARS


def quantities(entries, priced_lines, ingredient, unit):
    if not isinstance(entries, list) or not 0 < len(entries) <= MAX_LINES:
        raise ValueError('Unverified receipt entries')
    lots = {}
    for line in entries:
        if not isinstance(line, dict):
            raise ValueError('Unverified receipt entry')
        if identifier(line.get('ingredient_id')) != ingredient:
            continue
        lot = identifier(line.get('lot_id'))
        if lot in lots or line.get('unit') != unit:
            raise ValueError('Conflicting receipt lot or unit')
        lots[lot] = quantity(line.get('quantity_delta'), positive=True, allow_zero=False)
    if not isinstance(priced_lines, list) or len(priced_lines) > MAX_LINES:
        raise ValueError('Unverified receipt prices')
    prices = {}
    for line in priced_lines:
        if not isinstance(line, dict):
            raise ValueError('Unverified price row')
        if identifier(line.get('ingredient_id')) != ingredient:
            continue
        lot = identifier(line.get('lot_id'))
        if lot not in lots or lot in prices:
            raise ValueError('Unverified price link')
        prices[lot] = receipt_unit_price(line.get('unit_cost_kzt'))
    return [(amount, prices.get(lot)) for lot, amount in lots.items()]


def compare_suppliers(db, user, branch_id, ingredient_id, as_of, days, receipt_basis, cursor, limit):
    actor, context = _actor(db, user, branch_id)
    _business_date(context, as_of)
    end = date.fromisoformat(as_of)
    if days not in (7, 14, 28) or end.toordinal() < days:
        reject('STOCK_PRICE_PERIOD_INVALID', 'Выберите период в 7, 14 или 28 календарных дней.')
    start = (end - timedelta(days=days - 1)).isoformat()
    key = natural_key('ingredients', {'ingredient_id': ingredient_id})
    item = db.scalar(
        select(Record.data).where(
            Record.organization_id == actor.organization_id,
            Record.kind == 'ingredients',
            Record.natural_key == key,
        )
    )
    if not item:
        reject('STOCK_INGREDIENT_UNKNOWN', 'Ингредиент не найден в каталоге.', 404)
    ensure_rows(context, [item])
    unit = item.get('unit')
    if unit not in ('kg', 'L') or item.get('ingredient_id') != ingredient_id:
        reject('STOCK_UNIT_MISMATCH', 'Проверьте код и единицу ингредиента.', 409)
    basis_filter = 'legacy' if receipt_basis == 'unspecified' else receipt_basis
    ledger = _ledger(db, actor.organization_id, branch_id, required=False)
    coverage = dict(
        status='unavailable',
        reason=None,
        ledger_opening_date=ledger.baseline_date if ledger else None,
        covered_from=None,
        covered_through=None,
        limit_reached=False,
        unverified_documents=0,
    )
    report = dict(
        branch_id=branch_id,
        ingredient_id=ingredient_id,
        ingredient_name=item.get('ingredient_name'),
        unit=unit,
        as_of=as_of,
        date_from=start,
        days=days,
        receipt_basis=basis_filter,
        public_context=public_context(context),
        coverage=coverage,
        total_groups=None,
        cursor=cursor,
        limit=limit,
        next_cursor=None,
        totals=None,
        items=[],
    )
    if ledger is None:
        coverage['reason'] = 'ledger_missing'
        return report
    if ledger.data_context != context:
        reject('STOCK_CONTEXT_CHANGED', 'Источник складского журнала изменился.', 409)
    if as_of < ledger.baseline_date:
        coverage['reason'] = 'before_opening'
        return report
    first = max(start, ledger.baseline_date)
    m, p = StockMovement, StockReceiptPrice
    stmt = receipt_statement(ledger, as_of).where(m.business_date >= first, candidate(db, ingredient_id))
    if basis_filter is not None:
        stmt = stmt.where(
            p.receipt_basis.is_(None) if basis_filter == 'legacy' else p.receipt_basis == basis_filter
        )
    if not within_budget(db, stmt):
        coverage.update(reason='scan_limit', limit_reached=True, unverified_documents=None)
        return report
    rows = stmt.with_only_columns(
        m.business_date, m.entries, p.movement_id, p.receipt_basis, p.supplier_name, p.priced_lines
    ).order_by(None)
    groups, all_rows = {}, Totals()
    with localcontext() as exact:
        exact.prec = 70
        for day, entries, price_id, basis, name, lines in db.execute(rows.execution_options(yield_per=32)):
            try:
                basis = 'legacy' if basis is None else basis
                if basis not in BASES:
                    raise ValueError('Unverified receipt descriptor')
                if name is not None:
                    _supplier(name)  # Validate printable text while grouping by the exact stored value.
                if date.fromisoformat(day).isoformat() != day:
                    raise ValueError('Unverified receipt date')
                amounts = quantities(entries, lines if price_id is not None else [], ingredient_id, unit)
            except (StockError, TypeError, ValueError):
                coverage['unverified_documents'] += 1
                continue
            if amounts:
                if name not in groups:
                    groups[name] = Totals()
                groups[name].accept(amounts, day, basis)
                all_rows.accept(amounts, day, basis)
        if coverage['unverified_documents']:
            coverage['reason'] = 'unverified_data'
            return report
        ordered = sorted(groups, key=lambda name: (name is None, (name or '').casefold(), name or ''))
        page = ordered[cursor : cursor + limit]
        report.update(
            total_groups=len(ordered),
            next_cursor=cursor + limit if cursor + limit < len(ordered) else None,
            totals=all_rows.view(),
            items=[dict(supplier_name=name, **groups[name].view()) for name in page],
        )
    partial = first != start
    coverage.update(
        status='partial' if partial else 'complete',
        reason='period_before_opening' if partial else None,
        covered_from=first,
        covered_through=as_of,
    )
    return report
