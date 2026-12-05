"""Conditional kitchen capacity from an immutable procurement calculation."""
from datetime import date
from decimal import Decimal
from fractions import Fraction
from hashlib import sha256
import json
from operator import itemgetter
from typing import Literal

from fastapi import Depends
from pydantic import BaseModel
from sqlalchemy import select

from .db import Job, Plan
from .portion_allocation import allocate, MAX_MEALS, MAX_INGREDIENTS, MAX_RECIPE_ROWS
from .production import SourceId, digest


class MealCapacity(BaseModel):
    meal_id: str
    meal_name: str
    requested_portions: int
    confirmed_minimum: int | None
    allocated_portions: int | None
    reduction_portions: int | None


class IngredientCapacity(BaseModel):
    ingredient_id: str
    ingredient_name: str
    unit: Literal['kg','L']
    usable_stock: str
    planned_delivery: str
    available_qty: str
    minimum_required_qty: str | None
    minimum_short_qty: str | None
    used_qty: str | None
    remaining_qty: str | None


class CoverageFraction(BaseModel):
    numerator: int
    denominator: int


class CapacityReport(BaseModel):
    plan_id: str
    plan_version: int
    branch_id: str
    forecast_id: str | None
    production_plan_id: str | None
    target_date: str | None
    data_origin: str | None
    usage_mode: str | None
    method: Literal['reserved_maxmin_portions_v1']
    status: Literal['ready','minima_infeasible','unavailable']
    reason: Literal['manual_plan_required','manual_basis_without_reservations','evidence_mismatch','snapshot_unavailable','calculation_limit'] | None
    bookings_basis: Literal['not_recorded','frozen'] | None
    requested_total: int | None
    allocated_total: int | None
    total_optimal: bool | None
    minimum_share: CoverageFraction | None
    rows: list[MealCapacity]
    ingredients: list[IngredientCapacity]


def require(ok):
    if not ok:
        raise ValueError('Inconsistent frozen evidence')


def number(value):
    raw=str(value)
    require(len(raw)<=128)
    # The CSV importer preserves Decimal text; for 0.000000001 its canonical
    # representation is 1E-9. Bound the exponent before building a Fraction.
    amount=Decimal(raw)
    require(amount.is_finite() and amount>=0)
    if not amount:
        return Fraction(0)
    require(-80<=amount.as_tuple().exponent and amount.adjusted()<=64)
    return Fraction(amount)


def count(value):
    require(type(value) is int and 0<=value<=10**9)
    return value


def quantity(value, *, up=False):
    """Conservative display only. Feasibility never uses rounded amounts."""
    scaled=value*10**9
    whole=-(-scaled.numerator//scaled.denominator) if up else scaled.numerator//scaled.denominator
    amount,remainder=divmod(whole,10**9)
    return str(amount) if not remainder else f'{amount}.{remainder:09d}'.rstrip('0')


def indexed(rows, key):
    require(isinstance(rows,list))
    by_key={key(row):row for row in rows}
    require(len(rows)==len(by_key))
    return by_key


def frozen_minima(production, meals):
    fields=[f for f in ('suggestion_basis','cost_basis') if f in production]
    if not fields:
        return 'not_recorded', dict.fromkeys(meals,0)
    require(len(fields)==1)
    basis=production[fields[0]]
    rows=indexed(basis['rows'],itemgetter('meal_id'))
    require(rows.keys()==meals.keys() and basis['target_date']==production['target_date'])
    if fields[0]=='suggestion_basis':
        require(basis['branch_id']==production['branch_id'] and basis['forecast_id']==production['forecast_id'] and
                basis['method']=='interval_minimax_v1')
    else:
        require(basis['method']=='receipt_cost_minimax_v1')
    floors={meal:count(row['confirmed_minimum']) for meal,row in rows.items()}
    require(all(floors[m]<=meals[m]['portions'] for m in meals))
    confirmed={m:q for m,q in floors.items() if q}
    require(sum(floors.values())==basis['confirmed_total'] and
            basis['reservations_fingerprint']==(digest(confirmed) if confirmed else None))
    return 'frozen', floors


def frozen_inputs(snapshot, plan):
    result=plan.result
    production=snapshot['production_plan_evidence']
    meals=indexed(production['portions'],itemgetter('meal_id'))
    if len(meals)>MAX_MEALS:
        raise OverflowError()
    require(bool(meals))
    forecast=snapshot['forecast_result']
    require(meals.keys()==indexed(forecast['predictions'],itemgetter('meal_id')).keys())
    for item in meals.values():
        count(item['portions'])
    bookings,floors=frozen_minima(production,meals)
    catalog=indexed(snapshot['ingredients'],itemgetter('ingredient_id'))
    recipes={}
    for row in snapshot['recipes']:
        meal,ing=row['meal_id'],row['ingredient_id']
        if meal not in meals:
            continue
        require((meal,ing) not in recipes and ing in catalog)
        unit=catalog[ing]['unit']
        net=number(row['net_qty_per_portion'])
        if 'captured_yield_factor' in row:
            require(row['activation_id'] and row['unit']==unit)
        factor=number(row.get('captured_yield_factor',catalog[ing]['yield_factor']))
        require(net>0 and 0<factor<=1 and unit in ('kg','L'))
        recipes[meal,ing]=net/factor
    ingredients=sorted({i for m,i in recipes})
    if len(recipes)>MAX_RECIPE_ROWS or len(ingredients)>MAX_INGREDIENTS:
        raise OverflowError()
    require(set(meals)=={m for m,i in recipes})
    target=date.fromisoformat(result['target_date'])
    lots=indexed(snapshot['inventory_lots'],itemgetter('ingredient_id','lot_id'))
    require(bool(lots))
    stock=dict.fromkeys(ingredients,Fraction(0))
    observed=set()
    for (ing,_),lot in lots.items():
        require(lot['branch_id']==plan.branch_id and lot['snapshot_date']==target.isoformat())
        if ing in stock:
            require(lot['unit']==catalog[ing]['unit'])
            observed.add(ing)
            amount=number(lot['on_hand_qty'])
            if date.fromisoformat(lot['expiry_date'])>=target:
                stock[ing]+=amount
    # The scenario needs positive evidence of the opening quantity for each
    # required resource; a recorded zero or an expired lot both establish zero.
    require(set(stock)==observed)
    orders=dict.fromkeys(ingredients,Fraction(0))
    offers=indexed(snapshot['supplier_offers'],itemgetter('supplier_id','ingredient_id'))
    suppliers=indexed(snapshot['suppliers'],itemgetter('supplier_id'))
    cost=Fraction(0)
    for key,line in indexed(result['lines'],itemgetter('supplier_id','ingredient_id')).items():
        supplier,ing=key
        offer=offers[key]
        packs=count(line['packs'])
        declared=number(line['purchased_qty'])
        price=number(offer['unit_cost_kzt'])
        require(supplier in suppliers and line['unit']==catalog[ing]['unit'] and int(offer['lead_time_days'])==0 and
                int(offer['min_packs'])<=packs<=int(offer['max_packs']) and packs>0 and
                number(offer['pack_qty'])==number(line['pack_qty']) and declared==packs*number(line['pack_qty']) and
                price==number(line['unit_cost_kzt']) and declared*price==number(line['line_cost_kzt']))
        cost+=declared*price
        if ing in orders:
            orders[ing]+=declared
    budget=number(result['budget'])
    require(cost==number(result['total_cost']) and cost<=budget and budget-cost==number(result['remaining_budget']))
    requirements=indexed(result['requirements'],itemgetter('ingredient_id'))
    for ing in ingredients:
        row=requirements[ing]
        require(row['unit']==catalog[ing]['unit'] and number(row['usable_stock'])==stock[ing] and number(row['purchased_qty'])==orders[ing])
        original=sum(meals[m]['portions']*coef for (m,i),coef in recipes.items() if i==ing)
        # Procurement persisted a 28-significant-digit Decimal division.
        require(abs(original-number(row['gross_required']))<=max(original,Fraction(1,10**9))/10**23)
    return meals,bookings,floors,ingredients,catalog,recipes,stock,orders


def capacity_report(plan,job):
    result=plan.result
    saved_context=result.get('execution_context')
    base=dict(plan_id=plan.id,plan_version=plan.version,branch_id=plan.branch_id,forecast_id=plan.forecast_id,
              production_plan_id=result.get('production_plan_id'),target_date=result.get('target_date'),
              data_origin=result.get('data_origin'),usage_mode=saved_context.get('usage_mode') if isinstance(saved_context,dict) else None,
              method='reserved_maxmin_portions_v1',bookings_basis=None,requested_total=None,allocated_total=None,
              total_optimal=None,minimum_share=None,rows=[],ingredients=[],status='unavailable')
    if getattr(plan,'manual_basis_id',None):
        return base|{'reason':'manual_basis_without_reservations'}
    if not base['production_plan_id']:
        return base|{'reason':'manual_plan_required'}
    if job is None or not isinstance(job.snapshot,dict) or not result.get('input_snapshot_sha256'):
        return base|{'reason':'snapshot_unavailable'}
    snapshot=job.snapshot
    required=('forecast_result','ingredients','inventory_lots','recipes','supplier_offers','suppliers','production_plan_evidence','execution_context')
    if any(k not in snapshot for k in required):
        return base|{'reason':'snapshot_unavailable'}
    try:
        if any(len(snapshot[k])>25000 for k in ('ingredients','inventory_lots','recipes','supplier_offers')):
            raise OverflowError()
        observed_hash=sha256(json.dumps(snapshot,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        require(job.id==plan.id and job.result_id==plan.id and job.status=='succeeded' and job.kind=='procurement' and
                job.organization_id==plan.organization_id and job.branch_id==plan.branch_id and job.payload['branch_id']==plan.branch_id and
                job.payload['forecast_id']==plan.forecast_id and result['constraints_valid'] is True and
                result['input_snapshot_sha256']==observed_hash and result['branch_id']==plan.branch_id and
                number(job.payload['budget'])==number(result['budget']))
        prod=snapshot['production_plan_evidence']
        context=snapshot['execution_context']
        require(result['execution_context']==context and result['demand_basis']=='production_plan' and result['strategy']==job.payload['strategy']=='point' and
                result['production_plan_evidence']==prod and prod['basis']=='manual_portions' and
                prod['id']==job.payload['production_plan_id']==base['production_plan_id'] and
                prod['forecast_id']==plan.forecast_id and prod['branch_id']==snapshot['forecast_result']['branch_id']==plan.branch_id and
                prod['target_date']==snapshot['forecast_result']['target_date']==base['target_date'] and
                prod['data_origin']==context['data_origin']==base['data_origin'] and prod['usage_mode']==context['usage_mode']==base['usage_mode'])
        meals,bookings,floors,ingredients,catalog,recipes,stock,orders=frozen_inputs(snapshot,plan)
        ids=sorted(meals)
        requested=[meals[m]['portions'] for m in ids]
        minimum=[floors[m] for m in ids]
        stocks=[stock[i]+orders[i] for i in ingredients]
        matrix=[[recipes.get((meal,ing),Fraction(0)) for meal in ids] for ing in ingredients]
        solved=allocate(requested,minimum,stocks,matrix)
        q,share,optimal=solved if solved is not None else (None,None,None)
        # Independently reapply the unscaled, exact recipe to the resulting menu.
        amounts=[]
        for ing,available,row in zip(ingredients,stocks,matrix):
            floor_need=sum(c*v for c,v in zip(row,minimum))
            used=None if q is None else sum(c*v for c,v in zip(row,q))
            require(used is None or 0<=used<=available)
            amounts.append(dict(ingredient_id=ing,ingredient_name=catalog[ing].get('ingredient_name') or ing,unit=catalog[ing]['unit'],
                usable_stock=quantity(stock[ing]),planned_delivery=quantity(orders[ing]),available_qty=quantity(available),
                minimum_required_qty=quantity(floor_need,up=True) if bookings=='frozen' else None,
                minimum_short_qty=quantity(max(0,floor_need-available),up=True) if bookings=='frozen' else None,
                used_qty=quantity(used,up=True) if used is not None else None,
                remaining_qty=quantity(available-used) if used is not None else None))
        if q is not None:
            require(all(type(v) is int and low<=v<=high for v,low,high in zip(q,minimum,requested)))
            actual=min((Fraction(v-low,high-low) for v,low,high in zip(q,minimum,requested) if high>low),default=None)
            require(actual==share)
        else:
            require(bookings=='frozen' and any(number(r['minimum_short_qty'])>0 for r in amounts))
        rows=[dict(meal_id=m,meal_name=meals[m].get('meal_name') or m,requested_portions=requested[j],
                   confirmed_minimum=minimum[j] if bookings=='frozen' else None,allocated_portions=q[j] if q is not None else None,
                   reduction_portions=requested[j]-q[j] if q is not None else None) for j,m in enumerate(ids)]
        return base|dict(status='ready' if q is not None else 'minima_infeasible',reason=None,bookings_basis=bookings,
            requested_total=sum(requested),allocated_total=sum(q) if q is not None else None,total_optimal=optimal,
            minimum_share=dict(numerator=share.numerator,denominator=share.denominator) if share is not None else None,
            ingredients=amounts,rows=rows)
    except OverflowError:
        return base|{'reason':'calculation_limit'}
    except (ValueError,KeyError,IndexError,AttributeError,TypeError,ArithmeticError,RecursionError):
        return base|{'reason':'evidence_mismatch'}


def register_procurement_capacity(app,*,current,get_db,roles,branch_access,scoped,fail):
    @app.get('/api/v1/plans/{plan_id}/kitchen-capacity',response_model=CapacityReport)
    def kitchen_capacity(plan_id:SourceId,branch_id:SourceId,user=Depends(current),db=Depends(get_db)):
        roles(user,'admin','manager','analyst')
        branch_access(db,user,branch_id)
        plan=scoped(db,Plan,user,plan_id)
        if plan.branch_id!=branch_id:
            fail('NOT_FOUND','План не найден в филиале.',404)
        job=db.scalar(select(Job).where(Job.id==plan.id,Job.organization_id==user.organization_id,
            Job.branch_id==branch_id,Job.kind=='procurement')) if plan.result.get('production_plan_id') else None
        return capacity_report(plan,job)
