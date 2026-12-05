"""Explicit receipts against the immutable supplier portion of an approved purchase."""
import base64
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, localcontext
import json

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import aliased

from .data_policy import DEMO_TARGET
from .db import Plan, StockMovement, StockReceiptPrice
from .order_expectations import detail_fields
from .order_price_variance import order_price_variance
from .purchase_prices import _price_map
from .stock import StockError, day, decimal_text, fingerprint, identifier, quantity, reject
from .stock_order_model import StockReceiptOrder
from .stock_service import _actor, _business_date, _ingredients, _ledger, public_context


def receipt_date(context, value):
    _business_date(context, value)
    if context['data_origin'] == 'SYNTHETIC' and value != DEMO_TARGET:
        reject('STOCK_ORDER_DATE', 'Доступна только дата демонстрационной поставки.')


def check_source(plan, context):
    data = plan.result
    prior = data.get('execution_context')
    if (data.get('data_origin') != context['data_origin'] or context['currency'] != 'KZT' or
            data.get('branch_id', plan.branch_id) != plan.branch_id):
        reject('STOCK_ORDER_SOURCE_MISMATCH', 'Источник закупки отличается от источника склада.', 409)
    if prior is None and context['data_origin'] == 'SYNTHETIC' and data.get('target_date') == DEMO_TARGET:
        return
    if (not isinstance(prior, dict) or prior.get('organization_id') != plan.organization_id or
            prior.get('branch_id') != plan.branch_id or prior.get('target_date') != data.get('target_date') or
            any(prior.get(key) != value for key, value in context.items())):
        reject('STOCK_ORDER_SOURCE_MISMATCH', 'Происхождение утверждённой заявки не подтверждено.', 409)


def incomplete():
    reject('STOCK_ORDER_INCOMPLETE', 'Сохранённые позиции заявки не позволяют проверить поставку.', 409)


def order_lines(plan, supplier_id, *, items=None):
    data = plan.result
    if data.get('constraints_valid') is not True or not isinstance(data.get('lines'), list):
        incomplete()
    if items is None:
        items = [r for r in data['lines'] if isinstance(r, dict) and r.get('supplier_id') == supplier_id]
    if not items:
        reject('STOCK_ORDER_SUPPLIER', 'В этой закупке нет заявки на выбранного поставщика.', 404)
    labels = [r.get('supplier_name') or supplier_id for r in items]
    if any(not isinstance(label, str) for label in labels):
        incomplete()
    names = set(labels)
    if len(names) != 1:
        incomplete()
    supplier_name = names.pop()
    if not isinstance(supplier_name, str) or not supplier_name.strip() or len(supplier_name) > 128:
        incomplete()
    descriptor = dict(plan_id=plan.id, plan_version=plan.version, supplier_id=supplier_id,
                      supplier_name=supplier_name.strip(), target_date=day(data.get('target_date')))
    ordered = {}
    for r in items:
        key = identifier(r.get('ingredient_id'))
        unit = r.get('unit')
        packs = r.get('packs')
        if unit not in ('L', 'kg') or type(packs) is not int or packs <= 0:
            incomplete()
        try:
            pack = quantity(r.get('pack_qty'), positive=True, allow_zero=False)
            amount = quantity(r.get('purchased_qty'), positive=True, allow_zero=False)
            if pack * packs != amount:
                incomplete()
        except (StockError, InvalidOperation):
            incomplete()
        if key in ordered and ordered[key]['unit'] != unit:
            incomplete()
        if key not in ordered:
            ordered[key] = dict(unit=unit, qty=Decimal(0))
        ordered[key]['qty'] += amount
    digest = fingerprint(dict(order=descriptor, lines=items, data_origin=data['data_origin']))
    return descriptor, ordered, digest


def load_order(db, actor, branch_id, context, link, cutoff):
    if not isinstance(link, dict) or set(link) != {'plan_id', 'plan_version', 'supplier_id'}:
        reject('STOCK_ORDER_INCOMPLETE', 'Укажите номер, версию закупки и код поставщика.')
    plan = db.scalar(select(Plan).where(Plan.id == identifier(link['plan_id']), Plan.organization_id == actor.organization_id,
                                       Plan.branch_id == branch_id).execution_options(populate_existing=True))
    if plan is None:
        reject('STOCK_ORDER_NOT_FOUND', 'Заявка не найдена в филиале.', 404)
    if plan.status != 'approved':
        reject('STOCK_ORDER_NOT_APPROVED', 'Приёмка возможна после утверждения закупки.', 409)
    if type(link['plan_version']) is not int or plan.version != link['plan_version']:
        reject('STOCK_ORDER_VERSION', 'Выберите действующую версию утверждённого заказа.', 409)
    check_source(plan, context)
    descriptor, ordered, digest = order_lines(plan, identifier(link['supplier_id']))
    if descriptor['target_date'] > cutoff:
        reject('STOCK_ORDER_DATE', 'Дата приёмки предшествует дате поставки.')
    return descriptor, ordered, digest, plan


def bind_order(db, actor, context, branch_id, business_date, kind, basis, supplier_name, entries, link):
    if kind != 'receipt' or basis != 'external_invoice':
        reject('STOCK_ORDER_BASIS', 'Связь с заказом доступна для приёмки по накладной поставщика.')
    receipt_date(context, business_date)
    order, ordered, digest, plan = load_order(db, actor, branch_id, context, link, business_date)
    if supplier_name is not None and (not isinstance(supplier_name, str) or supplier_name.strip() != order['supplier_name']):
        reject('STOCK_ORDER_SUPPLIER', 'Поставщик в накладной отличается от поставщика заявки.', 409)
    supplied = {(entry['ingredient_id'], entry['unit']) for entry in entries}
    if any(ingredient in ordered and ordered[ingredient]['unit'] != unit for ingredient, unit in supplied):
        reject('STOCK_ORDER_UNIT', 'Единица измерения в накладной и заявке различается.')
    if not any(ingredient in ordered for ingredient, _ in supplied):
        reject('STOCK_ORDER_NO_MATCH', 'Накладная не содержит ни одной позиции выбранной заявки.')
    warnings = [dict(code='ORDER_EXTRA_ITEM', ingredient_id=ingredient, unit=unit)
                for ingredient, unit in sorted(supplied) if ingredient not in ordered]
    return dict(purchase_order=order, order_fingerprint=digest, order_warnings=warnings), plan.result['lines']


def encode_cursor(plan, supplier):
    value = [plan.created_at, plan.id, supplier]
    return base64.urlsafe_b64encode(json.dumps(value, separators=(',', ':')).encode()).decode().rstrip('=')


def decode_cursor(cursor):
    if cursor == '0':
        return None
    try:
        value = json.loads(base64.b64decode(cursor + '=' * (-len(cursor) % 4), altchars=b'-_', validate=True))
        if not isinstance(value, list) or len(value) != 3 or not isinstance(value[0], str) or not 1 <= len(value[0]) <= 64:
            raise ValueError()
        return value[0], identifier(value[1]), identifier(value[2]) if value[2] is not None else None
    except (ValueError, StockError, TypeError):
        reject('STOCK_PAGE_INVALID', 'Обновите список заявок, чтобы продолжить просмотр.')


def receivable_orders(db, user, branch_id, business_date, limit, cursor):
    actor, context = _actor(db, user, branch_id)
    receipt_date(context, business_date)
    bookmark = decode_cursor(cursor)
    query = select(Plan).where(Plan.organization_id == actor.organization_id, Plan.branch_id == branch_id,
        Plan.status == 'approved', Plan.result['target_date'].as_string() <= business_date,
        Plan.result['data_origin'].as_string() == context['data_origin'])
    if bookmark:
        created, key, after_supplier = bookmark
        candidates = Plan.id <= key if after_supplier is not None else Plan.id < key
        query = query.where(or_(Plan.created_at < created, and_(Plan.created_at == created, candidates)))
    batch_size = max(20, limit)
    plans = list(db.scalars(query.order_by(Plan.created_at.desc(), Plan.id.desc()).limit(batch_size + 1)))
    items, next_cursor = [], None
    for index, plan in enumerate(plans[:batch_size]):
        try:
            check_source(plan, context)
        except StockError:
            continue
        lines = plan.result.get('lines')
        suppliers = sorted({r['supplier_id'] for r in lines if isinstance(r, dict) and isinstance(r.get('supplier_id'), str)}) if isinstance(lines, list) else []
        if bookmark and bookmark[1] == plan.id and bookmark[2] is not None:
            suppliers = [supplier for supplier in suppliers if supplier > bookmark[2]]
        for position, supplier in enumerate(suppliers):
            try:
                descriptor, _, _ = order_lines(plan, identifier(supplier))
            except StockError:
                continue
            items.append(descriptor)
            if len(items) == limit:
                if position + 1 < len(suppliers):
                    next_cursor = encode_cursor(plan, supplier)
                elif index + 1 < len(plans):
                    next_cursor = encode_cursor(plan, None)
                break
        if len(items) == limit:
            break
    else:
        if len(plans) > batch_size:
            next_cursor = encode_cursor(plans[batch_size - 1], None)
    return dict(branch_id=branch_id, business_date=business_date, items=items,
                next_cursor=next_cursor, public_context=public_context(context))


def attach_order_history(db, movements, scope):
    receipt_ids = {r['id'] for r in movements if r['kind'] == 'receipt'}
    receipt_ids.update(r['reverses_id'] for r in movements if r['kind'] == 'reversal')
    if not receipt_ids:
        return
    links = {link.movement_id: link.descriptor() for link in db.scalars(select(StockReceiptOrder)
             .join(StockMovement, StockMovement.id == StockReceiptOrder.movement_id)
             .where(*scope, StockMovement.kind == 'receipt', StockMovement.id.in_(receipt_ids)))}
    for row in movements:
        if row['id'] in links:
            row['purchase_order'] = links[row['id']]
        if row.get('reverses_id') in links:
            row['original_purchase_order'] = links[row['reverses_id']]


def linked_documents(db, actor, branch, context, descriptor, digest, as_of):
    ledger = _ledger(db, actor.organization_id, branch, required=False)
    if ledger is None:
        return
    if ledger.data_context != context:
        reject('STOCK_ORDER_SOURCE_MISMATCH', 'Источник складских документов изменился.', 409)
    rev = aliased(StockMovement)
    query = (select(StockMovement, StockReceiptPrice, StockReceiptOrder.order_fingerprint, rev)
             .join(StockReceiptOrder, StockReceiptOrder.movement_id == StockMovement.id)
             .outerjoin(StockReceiptPrice, StockReceiptPrice.movement_id == StockMovement.id)
             .outerjoin(rev, and_(rev.reverses_id == StockMovement.id, rev.ledger_id == ledger.id,
                  rev.organization_id == actor.organization_id, rev.branch_id == branch, rev.kind == 'reversal',
                  rev.business_date <= as_of))
             .where(StockReceiptOrder.plan_id == descriptor['plan_id'], StockReceiptOrder.plan_version == descriptor['plan_version'],
                    StockReceiptOrder.supplier_id == descriptor['supplier_id'], StockMovement.ledger_id == ledger.id,
                    StockMovement.organization_id == actor.organization_id, StockMovement.branch_id == branch,
                    StockMovement.kind == 'receipt', StockMovement.business_date <= as_of).order_by(StockMovement.sequence))
    for movement, prices, stored_digest, reversal in db.execute(query):
        if digest != stored_digest or prices is None or prices.receipt_basis != 'external_invoice' or prices.supplier_name != descriptor['supplier_name']:
            reject('STOCK_ORDER_INCOMPLETE', 'Сохранённые основания заявки и накладной различаются.', 409)
        costs = _price_map(prices)
        lines = [dict(ingredient_id=r['ingredient_id'], lot_id=r['lot_id'], unit=r['unit'], qty=r['quantity_delta'],
                      unit_cost_kzt=costs.get((r['ingredient_id'], r['lot_id']))) for r in movement.entries]
        yield dict(movement_id=movement.id, source_reference=movement.source_reference, business_date=movement.business_date,
                   supplier_invoice_number=prices.supplier_invoice_number if prices else None,
                   sequence=movement.sequence, status='reversed' if reversal else 'active',
                   reversal_id=reversal.id if reversal else None, reversal_date=reversal.business_date if reversal else None,
                   reversal_reference=reversal.source_reference if reversal else None, lines=lines)


@dataclass
class LineTotals:
    ordered: Decimal = Decimal(0)
    received: Decimal = Decimal(0)
    unpriced: Decimal = Decimal(0)
    known_cost: Decimal = Decimal(0)


def order_reconciliation(db, user, branch_id, as_of, link):
    actor, context = _actor(db, user, branch_id)
    receipt_date(context, as_of)
    loaded = load_order(db, actor, branch_id, context, link, as_of)
    return reconcile_loaded_order(db, actor, context, branch_id, as_of, loaded)


def reconcile_loaded_order(db, actor, context, branch_id, as_of, loaded):
    order, ordered, digest, plan = loaded
    names = {r['ingredient_id']: r.get('ingredient_name') for r in plan.result.get('requirements', [])
             if isinstance(r, dict) and 'ingredient_id' in r}
    receipts = list(linked_documents(db, actor, branch_id, context, order, digest, as_of))
    catalog = _ingredients(db, actor.organization_id, context)
    with localcontext() as ctx:
        # Ledger amounts can have nine fractional digits and invoice prices two.
        ctx.prec = 64
        items = {(key, value['unit']): LineTotals(ordered=value['qty']) for key, value in ordered.items()}
        unpriced_lines = 0
        known_total = Decimal(0)
        for doc in receipts:
            if doc['status'] == 'reversed':
                continue
            for row in doc['lines']:
                key = row['ingredient_id'], row['unit']
                item = items.setdefault(key, LineTotals())
                amount = Decimal(row['qty'])
                item.received += amount
                if row['unit_cost_kzt'] is None:
                    item.unpriced += amount
                    unpriced_lines += 1
                else:
                    cost = amount * Decimal(row['unit_cost_kzt'])
                    item.known_cost += cost
                    known_total += cost
        rows = []
        for (ingredient, unit), item in sorted(items.items()):
            rows.append(dict(ingredient_id=ingredient, ingredient_name=names.get(ingredient) or
                             catalog.get(ingredient, {}).get('ingredient_name') or ingredient, unit=unit,
                             extra_item=ingredient not in ordered, ordered_qty=decimal_text(item.ordered),
                             received_qty=decimal_text(item.received), short_qty=decimal_text(max(0, item.ordered - item.received)),
                             excess_qty=decimal_text(max(0, item.received - item.ordered)),
                             unpriced_qty=decimal_text(item.unpriced), known_cost_kzt=decimal_text(item.known_cost),
                             actual_cost_kzt=None if item.unpriced else decimal_text(item.known_cost)))
        totals = dict(known_cost_kzt=decimal_text(known_total), actual_cost_kzt=None if unpriced_lines else decimal_text(known_total),
                      unpriced_line_count=unpriced_lines)
    report = dict(branch_id=branch_id, order=order, as_of=as_of, public_context=public_context(context),
                rows=rows, receipts=receipts, totals=totals,
                price_comparison=order_price_variance(plan.result['lines'], order['supplier_id'], rows))
    return dict(report, **detail_fields(db, actor, context, plan, digest, report))
