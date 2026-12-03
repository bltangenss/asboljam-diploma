"""Explain physical count differences with the signed documents between two accepted counts."""
from collections import defaultdict
from decimal import Decimal, localcontext
from typing import Literal

from fastapi import Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from .data_policy import ensure_rows
from .db import StockMovement, StockReceiptPrice
from .importing import rows_for
from .lineage import input_freshness
from .stock import decimal_text, quantity, reject
from .stock_service import _actor, _anchors, _ledger


class CountCheckpoint(BaseModel):
    id: str
    kind: Literal['baseline', 'count']
    date: str
    ledger_version: int
    through_sequence: int


class CountMovement(BaseModel):
    id: str
    sequence: int
    kind: Literal['receipt', 'waste', 'recipe_usage', 'adjustment', 'reversal']
    business_date: str
    source_reference: str
    supplier_invoice_number: str | None = None
    supplier_name: str | None = None
    delta_qty: str
    reverses_id: str | None


class CountBridgeLot(BaseModel):
    ingredient_id: str
    ingredient_name: str
    lot_id: str
    unit: str
    expiry_date: str
    expired_at_close: bool
    opening_qty: str | None
    opening_basis: Literal['counted', 'introduced_by_receipt', 'unknown']
    received_qty: str
    recipe_usage_qty: str
    waste_qty: str
    adjustment_qty: str
    reversal_qty: str
    expected_qty: str | None
    counted_qty: str | None
    unexplained_qty: str | None
    intermediate_count_delta_qty: str | None
    closing_variance_qty: str | None
    status: Literal['matched', 'shortage', 'surplus', 'unknown']
    movements: list[CountMovement]


class CountBridge(BaseModel):
    branch_id: str
    data_origin: str
    usage_mode: str
    status: Literal['no_ledger', 'need_two_counts', 'ready']
    checkpoints: list[CountCheckpoint]
    start: CountCheckpoint | None = None
    end: CountCheckpoint | None = None
    start_source_freshness: str | None = None
    end_source_freshness: str | None = None
    movement_count: int = 0
    intermediate_count_count: int = 0
    items: list[CountBridgeLot] = Field(default_factory=list)


def _key(row):
    return row['ingredient_id'], row['lot_id']


def _rows_by_lot(rows):
    mapped = {_key(row): row for row in rows}
    if len(mapped) != len(rows):
        reject('STOCK_HISTORY_INVALID', 'An accepted count contains a duplicate lot.', 409)
    return mapped


def _bridge_rows(db, ledger, start, end, start_rows, anchors, ingredients):
    opening = _rows_by_lot(start_rows)
    closing = _rows_by_lot(anchors[-1].counted_rows)
    closing_differences = _rows_by_lot(anchors[-1].differences)
    known_metadata = {}

    def observe(row):
        key = _key(row)
        meta = (row['unit'], row['expiry_date'])
        if known_metadata.setdefault(key, meta) != meta:
            reject('STOCK_HISTORY_INVALID', 'A lot changed its expiry or unit between counts.', 409)
        return key

    for row in opening.values():
        observe(row)
    moves = defaultdict(list)
    first_count_sequence = {}
    # An accepted count can discover a lot whose earlier balance was never measured.
    intermediate_deltas = defaultdict(lambda: Decimal(0))
    for anchor in anchors:
        for row in anchor.counted_rows:
            first_count_sequence.setdefault(observe(row), anchor.through_movement_sequence)
        if anchor.id != end['id']:
            for diff in anchor.differences:
                key, change = _key(diff), diff['difference']
                if change is None:
                    intermediate_deltas[key] = None
                elif intermediate_deltas[key] is not None:
                    intermediate_deltas[key] += quantity(change)

    fields = (StockMovement.id, StockMovement.sequence, StockMovement.kind, StockMovement.business_date,
              StockMovement.source_reference, StockReceiptPrice.supplier_invoice_number, StockReceiptPrice.supplier_name,
              StockMovement.reverses_id, StockMovement.entries)
    statement = select(*fields).outerjoin(StockReceiptPrice, StockReceiptPrice.movement_id == StockMovement.id).where(
        StockMovement.organization_id == ledger.organization_id,
        StockMovement.branch_id == ledger.branch_id, StockMovement.ledger_id == ledger.id,
        StockMovement.sequence > start['through_sequence'], StockMovement.sequence <= end['through_sequence']
    ).order_by(StockMovement.sequence)
    last = start['through_sequence']
    for movement in db.execute(statement.execution_options(yield_per=128)):
        if movement.sequence != last + 1 or not start['date'] <= movement.business_date < end['date']:
            reject('STOCK_HISTORY_INVALID', 'Movements do not match the accepted count boundaries.', 409)
        last = movement.sequence
        for entry in movement.entries:
            key = observe(entry)
            moves[key].append(dict(id=movement.id, sequence=movement.sequence, kind=movement.kind,
                business_date=movement.business_date, source_reference=movement.source_reference,
                supplier_invoice_number=movement.supplier_invoice_number, supplier_name=movement.supplier_name,
                delta_qty=entry['quantity_delta'], reverses_id=movement.reverses_id))
    if last != end['through_sequence']:
        reject('STOCK_HISTORY_INVALID', 'The journal is missing a movement between counts.', 409)

    result = []
    for key, (unit, expiry) in sorted(known_metadata.items()):
        evidence = moves.get(key, [])
        totals = defaultdict(lambda: Decimal(0))
        for entry in evidence:
            totals[entry['kind']] += quantity(entry['delta_qty'])
        initial = quantity(opening[key]['on_hand_qty'], positive=True) if key in opening else None
        counted = quantity(closing[key]['on_hand_qty'], positive=True) if key in closing else None
        base = initial
        basis = 'counted' if initial is not None else 'unknown'
        if initial is None and evidence and evidence[0]['kind'] == 'receipt':
            prior_discovery = first_count_sequence.get(key)
            if prior_discovery is None or evidence[0]['sequence'] <= prior_discovery:
                # Only receipt postings may introduce a previously unknown journal lot.
                base, basis = Decimal(0), 'introduced_by_receipt'
        expected = base + sum(totals.values()) if base is not None else None
        delta = counted - expected if expected is not None and counted is not None else None
        middle_delta = intermediate_deltas[key]
        final_delta = closing_differences.get(key, {}).get('difference')
        if (delta is not None and middle_delta is not None and final_delta is not None
                and delta != middle_delta + quantity(final_delta)):
            reject('STOCK_HISTORY_INVALID', 'The interval no longer agrees with the frozen counts.', 409)
        status = 'unknown' if delta is None else 'shortage' if delta < 0 else 'surplus' if delta > 0 else 'matched'
        result.append(dict(ingredient_id=key[0], ingredient_name=ingredients.get(key[0]) or key[0],
            lot_id=key[1], unit=unit, expiry_date=expiry, expired_at_close=expiry < end['date'],
            opening_qty=None if initial is None else decimal_text(initial), opening_basis=basis,
            received_qty=decimal_text(totals['receipt']), waste_qty=decimal_text(-totals['waste']),
            recipe_usage_qty=decimal_text(-totals['recipe_usage']), adjustment_qty=decimal_text(totals['adjustment']),
            reversal_qty=decimal_text(totals['reversal']), expected_qty=None if expected is None else decimal_text(expected),
            counted_qty=None if counted is None else decimal_text(counted),
            unexplained_qty=None if delta is None else decimal_text(delta), status=status,
            intermediate_count_delta_qty=None if middle_delta is None else decimal_text(middle_delta),
            closing_variance_qty=final_delta, movements=evidence))
    return result


def count_bridge(db, user, branch_id, start_id, end_id):
    actor, context = _actor(db, user, branch_id)
    if (start_id is None) != (end_id is None):
        reject('STOCK_COUNT_PAIR_REQUIRED', 'Choose both the opening and closing count.')
    ledger = _ledger(db, actor.organization_id, branch_id, required=False)
    report = dict(branch_id=branch_id, data_origin=context['data_origin'], usage_mode=context['usage_mode'],
                  status='no_ledger', checkpoints=[])
    if ledger is None:
        if start_id is not None:
            reject('STOCK_COUNT_NOT_FOUND', 'The selected count is unavailable in this branch.', 404)
        return report
    if ledger.data_context != context:
        reject('STOCK_CONTEXT_CHANGED', 'The accepted counts belong to a different data source.', 409)
    anchors = _anchors(db, ledger)
    checkpoints = [dict(id=ledger.id, kind='baseline', date=ledger.baseline_date, ledger_version=1, through_sequence=0)]
    checkpoints.extend(dict(id=a.id, kind='count', date=a.count_date, ledger_version=a.ledger_version,
                            through_sequence=a.through_movement_sequence) for a in anchors)
    report.update(status='need_two_counts', checkpoints=checkpoints)
    positions = {checkpoint['id']: i for i, checkpoint in enumerate(checkpoints)}
    if start_id is not None:
        if start_id not in positions or end_id not in positions:
            reject('STOCK_COUNT_NOT_FOUND', 'The selected count is unavailable in this branch.', 404)
        start_index, end_index = positions[start_id], positions[end_id]
        if start_index >= end_index:
            reject('STOCK_COUNT_ORDER_INVALID', 'Select an earlier opening count and a later closing count.')
    elif not anchors:
        return report
    else:
        start_index, end_index = len(checkpoints) - 2, len(checkpoints) - 1
    start, end = checkpoints[start_index], checkpoints[end_index]
    start_anchor = anchors[start_index - 1] if start_index else None
    source = start_anchor.counted_rows if start_anchor else ledger.baseline_rows
    catalog = rows_for(db, actor.organization_id, 'ingredients')
    ensure_rows(context, catalog)
    ingredients = {row['ingredient_id']: row.get('ingredient_name') for row in catalog}
    with localcontext() as precision:
        precision.prec = 50
        items = _bridge_rows(db, ledger, start, end, source, anchors[start_index:end_index], ingredients)
    report.update(status='ready', start=start, end=end, items=items,
                intermediate_count_count=end_index - start_index - 1,
                movement_count=end['through_sequence'] - start['through_sequence'],
                start_source_freshness=input_freshness(db, actor.organization_id,
                                                      start_anchor.count_lineage if start_anchor else ledger.baseline_lineage),
                end_source_freshness=input_freshness(db, actor.organization_id, anchors[end_index - 1].count_lineage))
    return report


def register_stock_count_bridge(app, *, current, get_db):
    @app.get('/api/v1/stock/count-bridge', response_model=CountBridge)
    def report(request: Request, branch_id: str, start_id: str | None = Query(None, min_length=1, max_length=64),
               end_id: str | None = Query(None, min_length=1, max_length=64), user=Depends(current), db=Depends(get_db)):
        if request.state.auth.kind != 'web':
            reject('NATIVE_STOCK_UNSUPPORTED', 'Use the web stock workflow.', 403)
        return count_bridge(db, user, branch_id, start_id, end_id)
