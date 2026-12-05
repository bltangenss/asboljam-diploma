"""Explain dated offer exclusions for a saved procurement calculation."""

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, localcontext
from hashlib import sha256
import json
from operator import itemgetter
from typing import Literal

from fastapi import Depends
from pydantic import BaseModel
from sqlalchemy import Text, cast, func, select

from .db import Job, Plan
from .engine import QUANTITY_TOLERANCE, _hash, _string
from .meal_reservations import source_context
from .procurement_capacity import indexed, require
from .procurement_overlap import PublicSource, canonical_date, source_state
from .production import SourceId, reject


MAX_LIST_ROWS = 25_000
MAX_ITEMS = 1_000
MAX_SNAPSHOT_CHARS = 16_000_000
SNAPSHOT_LISTS = ('ingredients', 'recipes', 'inventory_lots', 'suppliers', 'supplier_offers')


class MissedOffer(BaseModel):
    ingredient_id: str
    ingredient_name: str | None
    unit: Literal['kg', 'L']
    shortage_qty: str
    supplier_id: str
    supplier_name: str | None
    lead_time_days: int
    order_by_date: date | None


class LeadTimeReport(BaseModel):
    plan_id: str
    plan_version: int
    branch_id: str
    forecast_id: str | None
    target_date: date | None
    data_origin: Literal['SYNTHETIC', 'REAL']
    usage_mode: Literal['DEMO', 'TEST', 'PILOT']
    source: PublicSource | None
    method: Literal['frozen_offer_lead_days_v1']
    status: Literal['ready', 'unavailable']
    reason: Literal['snapshot_unavailable', 'evidence_mismatch', 'calculation_limit'] | None
    items: list[MissedOffer]


def bounded(rows):
    require(isinstance(rows, list))
    if len(rows) > MAX_LIST_ROWS:
        raise OverflowError('Evidence row limit')
    return rows


def amount(value):
    text = str(value)
    require(len(text) <= 128)
    parsed = Decimal(text)
    require(
        parsed.is_finite()
        and parsed >= 0
        and (not parsed or (parsed.adjusted() <= 64 and parsed.as_tuple().exponent >= -80))
    )
    return parsed


def integer(value):
    parsed = amount(value)
    require(parsed == parsed.to_integral_value())
    return int(parsed)


def label(row, field):
    value = row.get(field)
    require(value is None or isinstance(value, str))
    return value if value and value.strip() else None


def frozen_demand(plan, job, snap):
    if getattr(plan, 'manual_basis_id', None):
        return frozen_manual_demand(plan, job, snap)
    result, payload = plan.result, job.payload
    forecast, context = snap['forecast_result'], snap['execution_context']
    require(
        job.id == job.result_id == plan.id
        and job.status == 'succeeded'
        and job.kind == 'procurement'
        and job.organization_id == context['organization_id'] == plan.organization_id
        and job.branch_id
        == payload['branch_id']
        == forecast['branch_id']
        == result['branch_id']
        == context['branch_id']
        == plan.branch_id
        and payload['forecast_id'] == plan.forecast_id
        and result['constraints_valid'] is True
        and result['execution_context'] == context
        and result['data_origin'] == forecast['data_origin'] == context['data_origin']
        and result['target_date'] == forecast['target_date'] == context['target_date']
        and (
            forecast.get('execution_context') == context
            or (context['data_origin'] == 'SYNTHETIC' and forecast.get('execution_context') is None)
        )
        and result['strategy'] == payload['strategy']
        and amount(result['budget']) == amount(payload['budget'])
    )
    predictions = bounded(forecast['predictions'])
    by_meal = indexed(predictions, itemgetter('meal_id'))
    require(bool(by_meal))
    strategy = result['strategy']
    measurement = {'point': 'point_forecast', 'p50': 'p50', 'p90_stress': 'p90'}[strategy]
    production = snap.get('production_plan_evidence')
    if production is None:
        require(
            payload.get('production_plan_id') is None
            and result.get('production_plan_id') is None
            and result.get('production_plan_evidence') is None
            and result.get('demand_basis') in (None, 'forecast')
        )
    else:
        require(
            strategy == 'point'
            and production['basis'] == 'manual_portions'
            and result['demand_basis'] == 'production_plan'
            and result['production_plan_evidence'] == production
            and result['production_plan_id'] == production['id'] == payload['production_plan_id']
            and production['forecast_id'] == plan.forecast_id
            and production['branch_id'] == plan.branch_id
            and production['target_date'] == result['target_date']
            and production['data_origin'] == context['data_origin']
            and production['usage_mode'] == context['usage_mode']
        )
        portions = indexed(bounded(production['portions']), itemgetter('meal_id'))
        require(
            portions.keys() == by_meal.keys()
            and all(type(r['portions']) is int and 0 <= r['portions'] <= 10**9 for r in portions.values())
        )
        predictions = [
            dict(row, point_forecast=portions[row['meal_id']]['portions'], p10=None, p50=None, p90=None)
            for row in predictions
        ]
    # The worker's input hash also binds the selected production variant (as opposed to its source model).
    require(
        result['metadata']['input_hash']
        == _hash(
            dict(
                forecast=predictions,
                ingredients=snap['ingredients'],
                recipes=snap['recipes'],
                inventory=snap['inventory_lots'],
                offers=snap['supplier_offers'],
                suppliers=snap['suppliers'],
                budget=payload['budget'],
                strategy=strategy,
                branch_id=plan.branch_id,
                target_date=result['target_date'],
            )
        )
    )
    return {r['meal_id']: amount(r[measurement]) for r in predictions}


def frozen_manual_demand(plan, job, snap):
    from .engine import procurement_input_hash
    from .manual_procurement import validate_manual_evidence
    result, payload, context = plan.result, job.payload, snap['execution_context']
    document = snap['manual_basis_evidence']
    portions = validate_manual_evidence(document, plan.manual_basis_id, plan.branch_id, context=context)
    require(job.id == job.result_id == plan.id and job.status == 'succeeded' and job.kind == 'procurement'
        and job.organization_id == context['organization_id'] == plan.organization_id
        and job.branch_id == payload['branch_id'] == result['branch_id'] == context['branch_id'] == plan.branch_id
        and plan.forecast_id is None and payload.get('forecast_id') is None
        and payload['manual_basis_id'] == result['manual_basis_id'] == plan.manual_basis_id
        and payload.get('production_plan_id') is None and result.get('production_plan_id') is None
        and result.get('production_plan_evidence') is None
        and 'forecast_result' not in snap and 'production_plan_evidence' not in snap
        and result['constraints_valid'] is True and result['execution_context'] == context
        and result['data_origin'] == context['data_origin']
        and result['target_date'] == document['target_date'] == context['target_date']
        and result['demand_basis'] == 'manual_portions' and result['manual_basis_evidence'] == document
        and result['strategy'] == payload['strategy'] == 'point'
        and amount(result['budget']) == amount(payload['budget']))
    require(result['metadata']['input_hash'] == procurement_input_hash(
        {'manual_basis':document},snap['ingredients'],snap['recipes'],snap['inventory_lots'],
        snap['supplier_offers'],snap['suppliers'],plan.branch_id,result['target_date'],payload['budget'],'point'))
    return {meal:amount(quantity) for meal,quantity in portions.items()}


def dated_shortages(plan, snap, demand, target, catalog, eligible_offers):
    """Verify the published shortage of each ingredient from its demand, usable lots and chosen packs."""
    net, captured_net, captured_gross = (defaultdict(Decimal) for _ in range(3))
    recipe_keys = set()
    for recipe in snap['recipes']:
        meal = recipe['meal_id']
        if meal not in demand:
            continue
        ingredient = recipe['ingredient_id']
        qty = amount(recipe['net_qty_per_portion'])
        require(ingredient in catalog and qty > 0 and (meal, ingredient) not in recipe_keys)
        recipe_keys.add((meal, ingredient))
        needed = demand[meal] * qty
        net[ingredient] += needed
        if 'captured_yield_factor' in recipe:
            factor = amount(recipe['captured_yield_factor'])
            require(0 < factor <= 1 and recipe['activation_id'] and recipe['unit'] == catalog[ingredient]['unit'])
            captured_net[ingredient] += needed
            captured_gross[ingredient] += needed / factor
    require({meal for meal, _ in recipe_keys} == demand.keys())
    lots = indexed(snap['inventory_lots'], itemgetter('ingredient_id', 'lot_id'))
    require(bool(lots))
    stock, purchased = defaultdict(Decimal), defaultdict(Decimal)
    for (ingredient, _), lot in lots.items():
        require(
            lot['branch_id'] == plan.branch_id
            and lot['snapshot_date'] == target.isoformat()
            and lot['unit'] == catalog[ingredient]['unit']
        )
        expiry = canonical_date(lot['expiry_date'])
        require(expiry is not None)
        count = amount(lot['on_hand_qty'])
        if expiry >= target.isoformat():
            stock[ingredient] += count
    result = plan.result
    manual_gross = None
    if getattr(plan, 'manual_basis_id', None):
        from .engine import manual_gross_requirements
        manual_gross = manual_gross_requirements(snap['manual_basis_evidence'],
            {meal:int(value) for meal,value in demand.items()},snap['recipes'],snap['ingredients'])
    required = indexed(bounded(result['requirements']), itemgetter('ingredient_id'))
    expected = set(catalog)
    if result['data_origin'] == 'REAL' or getattr(plan, 'manual_basis_id', None):
        counted = {ingredient for ingredient, _ in lots}
        require(net.keys() <= counted)
        expected = net.keys() | counted
    require(required.keys() == expected)
    for key, line in indexed(bounded(result['lines']), itemgetter('supplier_id', 'ingredient_id')).items():
        offer = eligible_offers[key]
        packs = integer(line['packs'])
        size = amount(offer['pack_qty'])
        require(
            integer(offer['lead_time_days']) == 0
            and line['unit'] == catalog[key[1]]['unit']
            and packs > 0
            and integer(offer['min_packs']) <= packs <= integer(offer['max_packs'])
            and amount(line['pack_qty']) == size
            and amount(line['purchased_qty']) == packs * size
        )
        purchased[key[1]] += packs * size
    shortages = {}
    for ingredient, row in required.items():
        entry = catalog[ingredient]
        factor = amount(entry['yield_factor'])
        require(0 < factor <= 1 and row['unit'] == entry['unit'] and entry['unit'] in ('kg', 'L'))
        gross = (manual_gross.get(ingredient,Decimal(0)) if manual_gross is not None else
                 (net[ingredient] - captured_net[ingredient]) / factor + captured_gross[ingredient])
        short = max(Decimal(0), -(stock[ingredient] + purchased[ingredient] - gross))
        require(
            amount(row['gross_required']) == gross
            and amount(row['usable_stock']) == stock[ingredient]
            and amount(row['purchased_qty']) == purchased[ingredient]
            and amount(row['shortage_qty']) == short
        )
        if short > QUANTITY_TOLERANCE:
            shortages[ingredient] = _string(short)
    require(type(result['shortage_count']) is int and result['shortage_count'] == len(shortages))
    return shortages


def options(plan, job, snap, target):
    demand = frozen_demand(plan, job, snap)
    catalog = indexed(snap['ingredients'], itemgetter('ingredient_id'))
    suppliers = indexed(snap['suppliers'], itemgetter('supplier_id'))
    offers = indexed(snap['supplier_offers'], itemgetter('supplier_id', 'ingredient_id'))
    excluded = indexed(bounded(plan.result['excluded_offers']), itemgetter('supplier_id', 'ingredient_id'))
    planned = {row['ingredient_id'] for row in bounded(plan.result['requirements'])}
    eligible, delayed = {}, []
    expected_excluded = {}
    for key, offer in offers.items():
        supplier, ingredient = key
        lead, maximum = integer(offer['lead_time_days']), integer(offer['max_packs'])
        require(ingredient in catalog and integer(offer['min_packs']) <= maximum and amount(offer['pack_qty']) > 0)
        if ingredient not in planned:
            reason = 'unobserved_stock_not_required'
        elif supplier not in suppliers:
            reason = 'unknown_supplier'
        elif lead:
            reason = 'lead_time'
            if maximum:
                delayed.append((ingredient, lead, supplier))
        elif not maximum:
            reason = 'unavailable'
        else:
            eligible[key] = offer
            continue
        expected_excluded[key] = reason
    require({key: row['reason'] for key, row in excluded.items()} == expected_excluded)
    deficits = dated_shortages(plan, snap, demand, target, catalog, eligible)
    items = []
    for ingredient, lead, supplier in sorted(delayed):
        if ingredient not in deficits:
            continue
        if len(items) == MAX_ITEMS:
            raise OverflowError('Offer response limit')
        # Avoid constructing timedelta for large but valid supplier lead times.
        cutoff = target - timedelta(days=lead) if lead < target.toordinal() else None
        items.append(
            dict(
                ingredient_id=ingredient,
                ingredient_name=label(catalog[ingredient], 'ingredient_name'),
                unit=catalog[ingredient]['unit'],
                shortage_qty=deficits[ingredient],
                supplier_id=supplier,
                supplier_name=label(suppliers[supplier], 'supplier_name'),
                lead_time_days=lead,
                order_by_date=cutoff,
            )
        )
    return items


def lead_time_report(db, plan):
    context = source_context(db, plan.organization_id, plan.branch_id)
    result = plan.result if isinstance(plan.result, dict) else {}
    target = canonical_date(result.get('target_date'))
    source = context.get('source')
    report = dict(
        plan_id=plan.id,
        plan_version=plan.version,
        branch_id=plan.branch_id,
        forecast_id=plan.forecast_id,
        target_date=target,
        data_origin=context['data_origin'],
        usage_mode=context['usage_mode'],
        source={k: source[k] for k in PublicSource.model_fields} if source else None,
        method='frozen_offer_lead_days_v1',
        status='unavailable',
        reason='snapshot_unavailable',
        items=[],
    )
    state = source_state(plan, context)
    if state == 'different':
        reject('LEAD_TIME_SOURCE_CHANGED', 'План относится к другому источнику данных.', 409)
    if not result.get('input_snapshot_sha256'):
        return report
    if state != 'matched' or target is None:
        return report | {'reason': 'evidence_mismatch'}
    scope = (
        Job.id == plan.id,
        Job.organization_id == plan.organization_id,
        Job.branch_id == plan.branch_id,
        Job.kind == 'procurement',
    )
    size = db.scalar(select(func.length(cast(Job.snapshot, Text))).where(*scope))
    if size is None:
        return report
    if size > MAX_SNAPSHOT_CHARS:
        return report | {'reason': 'calculation_limit'}
    job = db.scalar(select(Job).where(*scope))
    snap = job.snapshot
    basis_key = 'manual_basis_evidence' if getattr(plan, 'manual_basis_id', None) else 'forecast_result'
    if not isinstance(snap, dict) or any(
        k not in snap for k in (*SNAPSHOT_LISTS, basis_key, 'execution_context')
    ):
        return report
    try:
        if getattr(plan, 'manual_basis_id', None):
            from .manual_procurement import checked_manual_basis
            basis = checked_manual_basis(db,plan.organization_id,plan.branch_id,plan.manual_basis_id,fresh=False)
            require(snap['manual_basis_evidence'] == basis.document)
        for name in SNAPSHOT_LISTS:
            bounded(snap[name])
        digest = sha256(json.dumps(snap, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        require(result['input_snapshot_sha256'] == digest)
        # Historical worker quantities were produced by 28-significant-digit Decimal arithmetic.
        with localcontext() as ctx:
            ctx.prec = 28
            items = options(plan, job, snap, date.fromisoformat(target))
        return report | {'status': 'ready', 'reason': None, 'items': items}
    except OverflowError:
        return report | {'reason': 'calculation_limit'}
    except (ValueError, KeyError, IndexError, AttributeError, TypeError, ArithmeticError, RecursionError):
        return report | {'reason': 'evidence_mismatch'}


def register_procurement_lead_times(app, *, current, get_db, roles, scoped):
    def read_snapshot(db=Depends(get_db)):
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db

    @app.get('/api/v1/plans/{plan_id}/lead-time-options', response_model=LeadTimeReport)
    def lead_times(plan_id: SourceId, db=Depends(read_snapshot), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst')
        return lead_time_report(db, scoped(db, Plan, user, plan_id))
