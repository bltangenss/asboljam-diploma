"""Compare supplier invoice and approved order prices at the same received quantity."""
from decimal import Decimal, InvalidOperation, localcontext

from .stock import decimal_text


def _order_amount(value):
    # Historical or inconsistent money must not prevent the physical reconciliation.
    if not isinstance(value, str) or len(value) > 128:
        return None
    try:
        amount = Decimal(value)
    except InvalidOperation:
        return None
    if not amount.is_finite() or amount < 0:
        return None
    if amount == 0:
        return Decimal(0)
    if amount.adjusted() > 30 or amount.as_tuple().exponent < -18:
        return None
    return amount


def _approved_rates(lines, supplier_id):
    rates = {}
    for line in lines:
        if not isinstance(line, dict) or line.get('supplier_id') != supplier_id:
            continue
        key = line['ingredient_id'], line['unit']
        rate = _order_amount(line.get('unit_cost_kzt'))
        extended = _order_amount(line.get('line_cost_kzt'))
        qty = _order_amount(line.get('purchased_qty'))
        if rate is None or qty is None or extended != rate * qty:
            rate = None
        if key in rates and rates[key] != rate:
            rate = None
        rates[key] = rate
    return rates


def order_price_variance(lines, supplier_id, receipt_rows):
    """Input rows already exclude reversals and keep unpriced lots distinct from paid zero."""
    rows = []
    invoice_total = approved_total = Decimal(0)
    covered = incomplete = 0
    with localcontext() as ctx:
        ctx.prec = 96
        rates = _approved_rates(lines, supplier_id)
        for row in receipt_rows:
            received = Decimal(row['received_qty'])
            if received == 0:
                continue
            key = row['ingredient_id'], row['unit']
            rate = rates.get(key)
            without_price = Decimal(row['unpriced_qty'])
            qty = received - without_price if rate is not None else Decimal(0)
            if row['extra_item']:
                status = 'outside_order'
            elif rate is None:
                status = 'order_price_unknown'
            elif qty == 0:
                status = 'invoice_price_unknown'
            elif without_price:
                status = 'partial'
            else:
                status = 'comparable'
            approved = invoice = difference = None
            if qty > 0:
                approved = rate * qty
                invoice = Decimal(row['known_cost_kzt'])
                difference = invoice - approved
                invoice_total += invoice
                approved_total += approved
                covered += 1
            if qty < received:
                incomplete += 1
            rows.append(dict(ingredient_id=key[0], unit=key[1], status=status,
                             compared_qty=decimal_text(qty), uncovered_qty=decimal_text(received - qty),
                             approved_unit_cost_kzt=decimal_text(rate) if rate is not None else None,
                             approved_cost_kzt=decimal_text(approved) if approved is not None else None,
                             invoice_cost_kzt=decimal_text(invoice) if invoice is not None else None,
                             difference_kzt=decimal_text(difference) if difference is not None else None))
        status = 'complete' if covered and not incomplete else 'partial' if covered else 'unavailable' if rows else 'no_receipts'
        return dict(method='received_quantity_at_approved_rate_v1', status=status, rows=rows,
                    approved_cost_kzt=decimal_text(approved_total) if covered else None,
                    invoice_cost_kzt=decimal_text(invoice_total) if covered else None,
                    difference_kzt=decimal_text(invoice_total - approved_total) if covered else None)


def preview_order_prices(lines, supplier_id, entries):
    """Compare just the currently reviewed invoice, before it becomes a stock movement."""
    ordered = {(line['ingredient_id'], line['unit']) for line in lines
               if isinstance(line, dict) and line.get('supplier_id') == supplier_id}
    quantities = {}
    with localcontext() as ctx:
        ctx.prec = 96
        for entry in entries:
            key = entry['ingredient_id'], entry['unit']
            row = quantities.setdefault(key, dict(ingredient_id=key[0], unit=key[1], extra_item=key not in ordered,
                                                  received_qty=Decimal(0), unpriced_qty=Decimal(0), known_cost_kzt=Decimal(0)))
            amount = Decimal(entry['quantity_delta'])
            row['received_qty'] += amount
            if entry.get('unit_cost_kzt') is None:
                row['unpriced_qty'] += amount
            else:
                row['known_cost_kzt'] += amount * Decimal(entry['unit_cost_kzt'])
        return order_price_variance(lines, supplier_id, [quantities[key] for key in sorted(quantities)])
