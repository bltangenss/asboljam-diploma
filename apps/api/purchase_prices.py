"""Invoice price observations joined to immutable receipts and their dated reversals."""
from collections import defaultdict, deque
from decimal import Decimal, ROUND_HALF_UP
import re
import unicodedata

from sqlalchemy import select
from sqlalchemy.orm import aliased

from .data_policy import policy_context
from .db import StockMovement, StockReceiptPrice
from .stock import decimal_text, fingerprint, identifier, reject
from .stock_service import _actor, _business_date, _ledger, public_context


def _supplier(value):
    if (not isinstance(value, str) or not 1 <= len(value) <= 128 or not value.strip()
            or any(unicodedata.category(c).startswith('C') for c in value)):
        reject('STOCK_SUPPLIER_INVALID', 'Enter a supplier name of 1–128 printable characters.')
    return value.strip()


def source_fields(basis, reference, invoice_number=None):
    fields = dict(receipt_basis=basis or 'unspecified',
                  internal_number=reference if basis == 'internal_market_record' else None)
    if invoice_number is not None:
        fields['supplier_invoice_number'] = invoice_number
    return fields


def invoice_reference(db, ledger, kind, basis, supplier, number, reference, known_references):
    """Numbering is exact and case-sensitive within one named supplier and branch ledger."""
    if number is not None:
        if (kind != 'receipt' or basis != 'external_invoice' or not isinstance(number, str)
                or not 1 <= len(number) <= 128 or number != number.strip()
                or any(unicodedata.category(c).startswith('C') for c in number)):
            reject('STOCK_INVOICE_NUMBER_INVALID', 'Enter the original printable number on an external invoice.')
        if not supplier:
            reject('STOCK_INVOICE_SUPPLIER_REQUIRED', 'Identify the supplier that issued this invoice.')
    if kind != 'receipt' or not supplier or basis == 'internal_market_record':
        return reference
    candidate = number if number is not None else reference
    price = StockReceiptPrice
    existing = select(price.movement_id).where(price.invoice_ledger_id == ledger.id,
        price.supplier_name == supplier, price.supplier_invoice_number == candidate)
    if db.scalar(existing.limit(1)):
        reject('STOCK_INVOICE_DUPLICATE', 'This supplier invoice already appears in this branch ledger.', 409)
    if number is not None:
        # A pre-classification receipt can already document this purchase. Preserve its unknown basis.
        unclassified = select(price.movement_id).join(StockMovement, StockMovement.id == price.movement_id).where(
            StockMovement.ledger_id == ledger.id, StockMovement.kind == 'receipt',
            StockMovement.source_reference == number, price.receipt_basis.is_(None), price.supplier_name == supplier)
        if db.scalar(unclassified.limit(1)):
            reject('STOCK_INVOICE_DUPLICATE', 'An earlier unclassified receipt already has this supplier and document number.', 409)
        if reference is None:
            base = 'INV-' + fingerprint(dict(ledger_id=ledger.id, supplier_name=supplier, supplier_invoice_number=number))
            reference = base
            suffix = 0
            while reference in known_references:
                # A pre-existing free-form journal reference may already have the generated spelling.
                suffix += 1
                reference = f'{base}-{suffix}'
    return reference


def validate_basis_filter(basis):
    if basis not in {None, 'unspecified', 'external_invoice', 'internal_market_record'}:
        reject('STOCK_RECEIPT_BASIS_INVALID', 'Choose a supported receipt source.')


def receipt_unit_price(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,12}(?:\.[0-9]{1,2})?', value):
        reject('STOCK_UNIT_COST_INVALID', 'Enter a nonnegative KZT unit price with up to two decimals.')
    return Decimal(value)


def bind_receipt_prices(kind, supplier_name, input_lines, entries, *, receipt_basis=None, reference=None):
    """Enrich the signed preview, keeping old unpriced inputs byte-compatible."""
    if supplier_name is not None and kind != 'receipt':
        reject('STOCK_PRICE_RECEIPT_ONLY', 'A supplier belongs to a receipt.')
    fields = {} if supplier_name is None else {'supplier_name': _supplier(supplier_name)}
    if receipt_basis is not None:
        if kind != 'receipt' or receipt_basis not in {'external_invoice', 'internal_market_record'}:
            reject('STOCK_RECEIPT_BASIS_INVALID', 'A receipt source belongs only to a receipt.')
        fields.update(source_fields(receipt_basis, reference))
    if receipt_basis == 'internal_market_record' and supplier_name is None:
        reject('STOCK_MARKET_SUPPLIER_REQUIRED', 'Identify the trading outlet that supplied the goods.')
    for line, entry in zip(input_lines or (), entries):
        cost = line.get('unit_cost_kzt')
        if cost is None:
            if receipt_basis == 'internal_market_record':
                reject('STOCK_MARKET_PRICE_REQUIRED', 'Enter the paid unit price on every internal receipt line.')
            continue
        if kind != 'receipt':
            reject('STOCK_PRICE_RECEIPT_ONLY', 'A paid unit price belongs to a receipt.')
        entry['unit_cost_kzt'] = format(receipt_unit_price(cost), '.2f')
    return fields


def _price_map(evidence):
    return {(item['ingredient_id'], item['lot_id']): item['unit_cost_kzt']
            for item in evidence.priced_lines} if evidence is not None else {}


def enrich_movement_views(db, movements, scope):
    receipts = {row['id']: row for row in movements if row['kind'] == 'receipt'}
    for row in receipts.values():
        row.update(source_fields(None, row['source_reference']))
    reverse = {row['reverses_id']: row for row in movements if row['kind'] == 'reversal'}
    if reverse:
        originals = db.execute(select(StockMovement.id, StockMovement.source_reference, StockReceiptPrice.receipt_basis,
                                      StockReceiptPrice.supplier_invoice_number)
            .outerjoin(StockReceiptPrice, StockReceiptPrice.movement_id == StockMovement.id)
            .where(*scope, StockMovement.id.in_(reverse), StockMovement.kind == 'receipt'))
        for movement_id, reference, basis, invoice_number in originals:
            original = source_fields(basis, reference)
            reverse[movement_id].update(original_receipt_basis=original['receipt_basis'],
                                        original_internal_number=original['internal_number'])
            if invoice_number is not None:
                reverse[movement_id]['original_supplier_invoice_number'] = invoice_number
    if not receipts:
        return
    for evidence in db.scalars(select(StockReceiptPrice).where(StockReceiptPrice.movement_id.in_(receipts))):
        receipt = receipts[evidence.movement_id]
        receipt.update(source_fields(evidence.receipt_basis, receipt['source_reference'], evidence.supplier_invoice_number))
        if evidence.supplier_name is not None:
            receipt['supplier_name'] = evidence.supplier_name
        prices = _price_map(evidence)
        for entry in receipt['entries']:
            key = entry['ingredient_id'], entry['lot_id']
            if key in prices:
                entry['unit_cost_kzt'] = prices[key]


def receipt_statement(ledger, as_of, *, priced_only=False, through_sequence=None):
    """Effective receipts in one ledger, using the dated reversal rule on every report."""
    reversal = aliased(StockMovement)
    reversed_by_date = select(reversal.id).where(
        reversal.reverses_id == StockMovement.id, reversal.kind == 'reversal',
        reversal.ledger_id == ledger.id, reversal.organization_id == ledger.organization_id,
        reversal.branch_id == ledger.branch_id, reversal.business_date <= as_of)
    if through_sequence is not None:
        reversed_by_date = reversed_by_date.where(reversal.sequence <= through_sequence)
    statement = (select(StockMovement, StockReceiptPrice)
        .join(StockReceiptPrice, StockReceiptPrice.movement_id == StockMovement.id, isouter=not priced_only)
        .where(StockMovement.ledger_id == ledger.id, StockMovement.organization_id == ledger.organization_id,
               StockMovement.branch_id == ledger.branch_id, StockMovement.kind == 'receipt',
               StockMovement.business_date <= as_of, ~reversed_by_date.exists())
        .order_by(StockMovement.sequence))
    if through_sequence is not None:
        statement = statement.where(StockMovement.sequence <= through_sequence)
    return statement


def _documents(db, organization_id, branch_id, as_of, context, *, priced_only=False, supplier_name=None,
               through_sequence=None):
    ledger = _ledger(db, organization_id, branch_id, required=False)
    if ledger is None:
        return
    if ledger.data_context != context:
        reject('STOCK_CONTEXT_CHANGED', 'Receipt prices belong to a different source policy.', 409)
    statement = receipt_statement(ledger, as_of, priced_only=priced_only, through_sequence=through_sequence)
    if supplier_name is not None:
        statement = statement.where(StockReceiptPrice.supplier_name == supplier_name)
    for movement, evidence in db.execute(statement.execution_options(yield_per=128)):
        costs = _price_map(evidence)
        yield [dict(ingredient_id=e['ingredient_id'], lot_id=e['lot_id'], unit=e['unit'],
                    quantity=e['quantity_delta'], unit_cost_kzt=costs.get((e['ingredient_id'], e['lot_id'])),
                    movement_id=movement.id, business_date=movement.business_date,
                    source_reference=movement.source_reference, sequence=movement.sequence,
                    **source_fields(evidence.receipt_basis if evidence else None, movement.source_reference,
                                    evidence.supplier_invoice_number if evidence else None),
                    supplier_name=evidence.supplier_name if evidence else None)
               for e in movement.entries]


def _known_by_ingredient(lines):
    known = defaultdict(list)
    for item in lines:
        if item['unit_cost_kzt'] is not None:
            known[item['ingredient_id']].append(item)
    for ingredient_id, items in known.items():
        # One invoice can buy several lots at different prices; its line order has no temporal meaning.
        consistent = len({(row['unit'], row['unit_cost_kzt']) for row in items}) == 1
        yield ingredient_id, min(items, key=lambda r: r['lot_id']) if consistent else None


def receipt_price_state(db, organization_id, branch_id, as_of, context, *, through_sequence=None):
    """Keep an explicit None for a latest invoice with conflicting unit prices."""
    latest = {}
    for lines in _documents(db, organization_id, branch_id, as_of, context, priced_only=True,
                            through_sequence=through_sequence):
        for ingredient_id, known in _known_by_ingredient(lines):
            latest[ingredient_id] = known
    return latest


def latest_receipt_prices(db, organization_id, branch_id, as_of):
    """Read the latest known, unambiguous unit price per ingredient through a business date."""
    context = policy_context(db, organization_id)
    _business_date(context, as_of)
    state = receipt_price_state(db, organization_id, branch_id, as_of, context)
    return {k: row for k, row in state.items() if row is not None}


def _comparison(current, previous):
    if previous is None or current is None:
        return None
    old = Decimal(previous)
    if not old:
        return None
    change = (Decimal(current) - old) * 100 / old
    return decimal_text(change.quantize(Decimal('.01'), rounding=ROUND_HALF_UP))


def price_history(db, user, branch_id, as_of, ingredient_id=None, supplier_name=None, limit=25, cursor=0,
                  *, receipt_basis=None):
    actor, context = _actor(db, user, branch_id)
    _business_date(context, as_of)
    validate_basis_filter(receipt_basis)
    if ingredient_id is not None:
        identifier(ingredient_id)
    if supplier_name is not None:
        supplier_name = _supplier(supplier_name)
    if type(limit) is not int or not 1 <= limit <= 100 or type(cursor) is not int or cursor < 0:
        reject('STOCK_PAGE_INVALID', 'Use a page size of 1–100 and a nonnegative cursor.')
    # Keep only rows needed for the page. Older receipts still establish prior prices.
    page = deque()
    total = 0
    previous = {}
    for document in _documents(db, actor.organization_id, branch_id, as_of, context, supplier_name=supplier_name):
        lines = [r for r in document if ingredient_id is None or r['ingredient_id'] == ingredient_id]
        for row in sorted(lines, key=lambda r: (r['ingredient_id'], r['lot_id']), reverse=True):
            # Display filter only: a previous purchase from this supplier remains relevant.
            if receipt_basis is not None and row['receipt_basis'] != receipt_basis:
                continue
            key = row['ingredient_id'], row['unit'], row['supplier_name']
            prior = previous.get(key) if row['supplier_name'] is not None else None
            row.update(previous_unit_cost_kzt=prior, change_pct=_comparison(row['unit_cost_kzt'], prior))
            page.appendleft(row)
            if len(page) > cursor + limit:
                page.pop()
            total += 1
        if lines and lines[0]['supplier_name'] is not None:
            for ingredient, item in _known_by_ingredient(lines):
                unit = next(r['unit'] for r in lines if r['ingredient_id'] == ingredient)
                key = ingredient, unit, lines[0]['supplier_name']
                previous[key] = item['unit_cost_kzt'] if item else None
    return dict(branch_id=branch_id, as_of=as_of, currency=context['currency'],
                data_origin=context['data_origin'], usage_mode=context['usage_mode'],
                public_context=public_context(context), total=total, items=list(page)[cursor:],
                next_cursor=str(cursor + limit) if cursor + limit < total else None)
