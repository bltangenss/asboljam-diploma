"""Same-day changes in comparable, explicitly paid receipt prices for one branch."""
from collections import OrderedDict, defaultdict
from decimal import Decimal, ROUND_HALF_UP, localcontext
from threading import Lock

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import aliased

from .data_policy import DEMO_TARGET, business_clock, ensure_rows
from .db import Record, StockMovement, StockReceiptPrice
from .importing import natural_key
from .purchase_prices import _comparison, _price_map
from .purchase_recipe_impact import recipe_impacts
from .stock import decimal_text, reject
from .stock_api import SourceId
from .stock_service import _actor, _ledger


SHOW = 3


class RiseCache:
    """A bounded per-app cache of up to three price summaries per ledger revision."""
    def __init__(self):
        self.entries = OrderedDict()
        self.lock = Lock()

    def get(self, key, calculate):
        with self.lock:
            if key in self.entries:
                self.entries.move_to_end(key)
                return self.entries[key]
        result = calculate()
        with self.lock:
            self.entries[key] = result
            self.entries.move_to_end(key)
            if len(self.entries) > 128:
                self.entries.popitem(last=False)
        return result


def receipts(db, ledger, day, latest, *, today, suppliers=None):
    m, price = StockMovement, StockReceiptPrice
    reversal = aliased(m)
    excluded = select(reversal.id).where(
        reversal.ledger_id == ledger.id, reversal.organization_id == ledger.organization_id,
        reversal.branch_id == ledger.branch_id, reversal.kind == 'reversal', reversal.reverses_id == m.id,
        reversal.business_date <= day, reversal.sequence <= latest)
    query = (select(m.business_date, m.source_reference, m.entries, price)
             .join(price, price.movement_id == m.id)
             .where(m.organization_id == ledger.organization_id, m.branch_id == ledger.branch_id,
                    m.ledger_id == ledger.id, m.kind == 'receipt', m.sequence <= latest,
                    m.business_date == day if today else m.business_date < day,
                    price.supplier_name.is_not(None), ~excluded.exists())
             .order_by(m.sequence.desc()))
    if suppliers and len(suppliers) <= 500:
        query = query.where(price.supplier_name.in_(suppliers))
    # The caller may stop after the first comparable match for every required key.
    with db.execute(query.execution_options(yield_per=64)) as result:
        for business_date, reference, entries, evidence in result:
            prices = _price_map(evidence)
            groups = defaultdict(list)
            for row in entries:
                groups[(evidence.supplier_name, row['ingredient_id'], row['unit'])].append(
                    (prices.get((row['ingredient_id'], row['lot_id'])), Decimal(row['quantity_delta'])))
            for key, lots in groups.items():
                paid = {Decimal(price) for price, _ in lots if price is not None}
                if len(paid) > 1:
                    yield key, 'ambiguous', None
                elif not paid:
                    yield key, 'unpriced', None
                else:
                    # Only the quantity actually bought at this documented price has a known impact.
                    quantity = sum(qty for price, qty in lots if price is not None)
                    yield key, 'priced', (paid.pop(), quantity, business_date, reference, evidence.supplier_invoice_number)


def compare_today(db, ledger, day, latest):
    # The scope/date index answers this without walking the ledger's sequence index.
    # In particular, a quiet branch never reads an older receipt or its JSON lines.
    recent = select(StockMovement.id).where(
        StockMovement.organization_id == ledger.organization_id, StockMovement.branch_id == ledger.branch_id,
        StockMovement.business_date == day, StockMovement.kind == 'receipt').limit(1)
    if db.scalar(recent) is None:
        return 0, []
    current, previous = {}, {}
    def record_prior(key, status, observation):
        if current.get(key) and key not in previous and status != 'unpriced':
            previous[key] = observation  # Ambiguous previous document blocks fallback to an older price.

    with localcontext() as ctx:
        ctx.prec = 60
        for key, status, observation in receipts(db, ledger, day, latest, today=True):
            if key not in current:
                # A later unpriced or ambiguous purchase cannot establish the current price.
                current[key] = observation
            else:
                record_prior(key, status, observation)
        pending = {key for key, row in current.items() if row is not None and key not in previous}
        if pending:
            stream = receipts(db, ledger, day, latest, today=False, suppliers={key[0] for key in pending})
            try:
                for key, status, observation in stream:
                    if key in pending and status != 'unpriced':
                        previous[key] = observation
                        pending.remove(key)
                        if not pending:
                            break
            finally:
                stream.close()
        changes = []
        for key, prior in previous.items():
            if prior is None:
                continue
            price, quantity, when, reference, invoice_number = current[key]
            old, _, prior_day, prior_reference, prior_invoice_number = prior
            if price <= old:
                continue
            delta = price - old
            impact = delta * quantity
            changes.append((impact, key, dict(
                supplier_name=key[0], ingredient_id=key[1], unit=key[2],
                unit_cost_kzt=format(price, '.2f'), previous_unit_cost_kzt=format(old, '.2f'),
                delta_kzt=format(delta, '.2f'), change_pct=_comparison(price, old),
                quantity=decimal_text(quantity), additional_cost_kzt=format(impact.quantize(Decimal('.01'), rounding=ROUND_HALF_UP), '.2f'),
                business_date=when, previous_business_date=prior_day, source_reference=reference,
                previous_source_reference=prior_reference, supplier_invoice_number=invoice_number,
                previous_supplier_invoice_number=prior_invoice_number)))
    changes.sort(key=lambda item: item[1])
    changes.sort(key=lambda item: item[0], reverse=True)
    return len(changes), [row for _, _, row in changes[:SHOW]]


def report(db, user, branch_id, cache, include_recipe_impact=False):
    actor, context = _actor(db, user, branch_id)
    if context.get('source') and context['source'].get('branch_id') != branch_id:
        reject('SOURCE_BRANCH_MISMATCH', 'The source belongs to a different branch.', 409)
    day = DEMO_TARGET if context['data_origin'] == 'SYNTHETIC' else business_clock(context)[1].isoformat()
    source=context.get('source')
    result = dict(branch_id=branch_id, business_date=day, data_origin=context['data_origin'],
                  usage_mode=context['usage_mode'], currency=context['currency'], items=[], total=0,
                  source={key:source[key] for key in ('source_id','branch_id','mapping_version','purpose','version')} if source else None)
    ledger = _ledger(db, actor.organization_id, branch_id, required=False)
    if ledger is None:
        return result
    if ledger.data_context != context:
        reject('STOCK_CONTEXT_CHANGED', 'Receipt prices belong to a different source policy.', 409)
    latest = db.scalar(select(StockMovement.sequence).where(StockMovement.ledger_id == ledger.id)
                       .order_by(StockMovement.sequence.desc()).limit(1))
    if latest is None:
        return result
    key = (actor.organization_id, branch_id, ledger.id, ledger.version, latest, day)
    count, rows = cache.get(key, lambda: compare_today(db, ledger, day, latest))
    if not rows:
        return result
    names = list(db.scalars(select(Record.data).where(
        Record.organization_id == actor.organization_id, Record.kind == 'ingredients',
        Record.natural_key.in_([natural_key('ingredients', row) for row in rows]))))
    ensure_rows(context, names)
    titles = {row['ingredient_id']: row['ingredient_name'] for row in names}
    items = [dict(row, ingredient_name=titles.get(row['ingredient_id'])) for row in rows]
    if include_recipe_impact:
        recipe_impacts(db,actor.organization_id,branch_id,day,context,items)
    return dict(result,items=items,total=count)


def register_workday_price_rises(app, *, current, get_db, roles, branch_access):
    cache = RiseCache()

    def read_snapshot(db=Depends(get_db)):
        # Establish the read boundary before authentication or either half of the comparison.
        if db.get_bind().dialect.name=='sqlite':
            connection=db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level':'REPEATABLE READ'})
        return db

    @app.get('/api/v1/workday/purchase-price-rises')
    def alerts(request: Request, branch_id: SourceId, include_recipe_impact: bool=False,
               db=Depends(read_snapshot), actor=Depends(current)):
        if request.state.auth.kind != 'web':
            reject('NATIVE_STOCK_UNSUPPORTED', 'Use the web stock workflow.', 403)
        roles(actor, 'admin', 'manager', 'analyst')
        branch_access(db, actor, branch_id)
        return report(db, actor, branch_id, cache, include_recipe_impact)
