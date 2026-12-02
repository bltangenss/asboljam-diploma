"""Check frozen ingredient allocation with an independent integer-menu enumeration."""
from copy import deepcopy
from fractions import Fraction
from itertools import product
from random import Random
import unittest

from sqlalchemy import func,select

from apps.api.db import Audit,Job,Plan,ProductionPlan,Record
from apps.api.portion_allocation import allocate
from apps.api.procurement_capacity import frozen_inputs,frozen_minima,number,quantity
from apps.api.production import digest
import test_production_plans as fixture


class AllocationTests(unittest.TestCase):
    def test_canonical_decimal_strings_and_conservative_display(self):
        self.assertEqual(number('1E-9'),Fraction(1,10**9))
        self.assertEqual(number('1.02E+2'),102)
        self.assertEqual(quantity(Fraction(1,3),up=True),'0.333333334')
        self.assertEqual(quantity(Fraction(1,3)),'0.333333333')
        for invalid in ('1E999999','NaN','-1'):
            with self.assertRaises(ValueError):number(invalid)

    def test_exact_lexicographic_objective_against_enumeration(self):
        rng=Random(719)
        for _ in range(190):
            n=rng.randint(1,4)
            requested=[rng.randint(1,5) for _ in range(n)]
            minima=[rng.randint(0,v) for v in requested]
            matrix=[[Fraction(rng.randint(1,5),rng.randint(1,7)) for _ in range(n)] for _ in range(rng.randint(1,3))]
            stocks=[Fraction(rng.randint(0,22),2) for row in matrix]
            valid=[q for q in product(*(range(m,r+1) for m,r in zip(minima,requested)))
                   if all(sum(v*c for v,c in zip(q,row))<=cap for row,cap in zip(matrix,stocks))]
            answer=allocate(requested,minima,stocks,matrix)
            if not valid:
                self.assertIsNone(answer); continue
            def score(q):
                return min((Fraction(v-m,t-m) for v,m,t in zip(q,minima,requested) if t>m),default=1),sum(q)
            counts,share,optimal=answer
            self.assertIn(tuple(counts),valid)
            self.assertEqual(score(counts),max(map(score,valid)))
            self.assertTrue(optimal)
            if share is not None:
                self.assertEqual(share,score(counts)[0])

    def test_precision_at_billion_portions_and_kg_L_are_independent(self):
        F=Fraction
        requested=[10**9,10**9-1];reserved=[0,0]
        matrix=[[F(1,10**9),F(0)],[F(0),F(1,10**9)]]
        self.assertEqual(allocate(requested,reserved,[F(10**9-1,10**9),F(2)],matrix),
                         ([10**9-1,10**9-1],F(10**9-1,10**9),True))
        q,share,_=allocate([15,15],[5,0],[F(8)],[[F(1),F(1)]])
        self.assertEqual((q,share),([6,2],F(1,10)))
        self.assertIsNone(allocate([15,15],[8,1],[F(8)],[[F(1),F(1)]]))

    def test_low_search_budget_does_not_promise_unverified_optimum(self):
        rng=Random(990)
        for _ in range(100):
            matrix=[[Fraction(rng.randint(1,12)) for i in range(5)] for j in range(3)]
            stocks=list(map(Fraction,[42,37,55]))
            counts,share,optimal=allocate([8]*5,[0]*5,stocks,matrix,work_limit=1)
            if not optimal:
                self.assertTrue(all(sum(q*c for q,c in zip(counts,row))<=cap for cap,row in zip(stocks,matrix)))
                self.assertEqual(share,min(Fraction(q,8) for q in counts))
                return
        self.fail('Fixture should exercise the bounded secondary search')

    def test_frozen_floor_is_distinct_from_a_missing_or_partial_basis(self):
        meals={'a':{'portions':4},'b':{'portions':3}}
        doc={'id':'P','forecast_id':'F','branch_id':'1','target_date':'2026-01-01'}
        self.assertEqual(frozen_minima(doc,meals),('not_recorded',{'a':0,'b':0}))
        basis=dict(method='interval_minimax_v1',forecast_id='F',branch_id='1',target_date=doc['target_date'],
            confirmed_total=2,reservations_fingerprint=digest({'a':2}),
            rows=[dict(meal_id='a',confirmed_minimum=2),dict(meal_id='b',confirmed_minimum=0)])
        self.assertEqual(frozen_minima(doc|{'suggestion_basis':basis},meals),('frozen',{'a':2,'b':0}))
        for field in ('rows','confirmed_total','reservations_fingerprint','target_date'):
            partial=dict(basis);del partial[field]
            with self.assertRaises((KeyError,ValueError)):
                frozen_minima(doc|{'suggestion_basis':partial},meals)


class CapacityApiTests(unittest.TestCase):
    setUpClass=classmethod(fixture.ProductionPlanTests.setUpClass.__func__)
    setUp=fixture.ProductionPlanTests.setUp
    client=fixture.ProductionPlanTests.client
    compute_forecast=fixture.ProductionPlanTests.compute_forecast
    payload=fixture.ProductionPlanTests.payload
    save=fixture.ProductionPlanTests.save
    enqueue=fixture.ProductionPlanTests.enqueue
    calculate=fixture.ProductionPlanTests.calculate

    def setup_plan(self,budget='100'):
        c=self.client();forecast=self.compute_forecast(c);manual=self.save(c,forecast,25)
        plan=self.calculate(c,forecast,manual['id'],budget=budget)
        return c,forecast,manual,plan

    def read(self,c,plan,branch='1'):
        return c.get('/api/v1/plans/'+plan+'/kitchen-capacity',params={'branch_id':branch})

    def test_uses_snapshot_and_ordered_packs_without_touching_any_current_business_row(self):
        c,forecast,manual,plan=self.setup_plan()
        other=self.client('B')
        with self.factory() as db:
            counts_before=[db.scalar(select(func.count()).select_from(m)) for m in (Job,Plan,ProductionPlan,Audit)]
        answer=self.read(c,plan['id']);self.assertEqual(answer.status_code,200,answer.text)
        report=answer.json()
        self.assertEqual((report['status'],report['allocated_total'],report['bookings_basis']),('ready',18,'not_recorded'),report)
        self.assertEqual(report['minimum_share'],{'numerator':18,'denominator':25})
        self.assertEqual(report['rows'][0]['confirmed_minimum'],None)
        self.assertEqual({k:report['ingredients'][0][k] for k in ('unit','usable_stock','planned_delivery','available_qty','used_qty','remaining_qty')},
                         dict(unit='kg',usable_stock='1',planned_delivery='1',available_qty='2',used_qty='2',remaining_qty='0'))
        self.assertEqual(self.read(other,plan['id']).status_code,404)
        self.assertEqual(self.read(c,plan['id'],'inaccessible').status_code,403)
        with self.factory() as db:
            stock=db.scalars(select(Record).where(Record.organization_id=='A',Record.kind=='inventory_lots')).one()
            stock.data=dict(stock.data,on_hand_qty='18');db.commit()
            self.assertEqual([db.scalar(select(func.count()).select_from(m)) for m in (Job,Plan,ProductionPlan,Audit)],counts_before)
        self.assertEqual(self.read(c,plan['id']).json(),report)
        self.assertEqual(c.get('/api/v1/production-plans/'+manual['id']).json()['portions'][0]['portions'],25)

    def test_old_and_inconsistent_snapshots_fail_closed_and_forecast_only_is_distinguished(self):
        c,forecast,manual,plan=self.setup_plan()
        forecast_only=self.calculate(c,forecast,None,budget='0')
        self.assertEqual(self.read(c,forecast_only['id']).json()['reason'],'manual_plan_required')
        with self.factory() as db:
            job=db.get(Job,plan['id'])
            original=deepcopy(job.snapshot)
            modified=deepcopy(original)
            modified['inventory_lots'][0]['on_hand_qty']='30'
            job.snapshot=modified;db.commit()
        self.assertEqual(self.read(c,plan['id']).json()['reason'],'evidence_mismatch')
        with self.factory() as db:
            job=db.get(Job,plan['id'])
            del original['recipes'];job.snapshot=original;db.commit()
        unavailable=self.read(c,plan['id']).json()
        self.assertEqual((unavailable['status'],unavailable['reason'],unavailable['rows']),('unavailable','snapshot_unavailable',[]))

    def test_frozen_recipe_yield_applies_to_its_own_dish_not_to_all_shared_material(self):
        c,forecast,manual,plan=self.setup_plan()
        with self.factory() as db:
            saved=db.get(Plan,plan['id'])
            snapshot=deepcopy(db.get(Job,plan['id']).snapshot)
            recipe=snapshot['recipes'][0]
            recipe.update(captured_yield_factor='0.5',activation_id='historical',unit='kg')
            snapshot['production_plan_evidence']['portions'].append(dict(meal_id='second',meal_name='Second',portions=9))
            snapshot['forecast_result']['predictions'].append(dict(meal_id='second',point_forecast=9))
            snapshot['recipes'].append(dict(meal_id='second',ingredient_id='1',net_qty_per_portion='0.1',recipe_version='base'))
            saved.result=deepcopy(saved.result)
            saved.result['requirements'][0]['gross_required']='6'
            prepared=frozen_inputs(snapshot,saved)
            self.assertEqual(prepared[5][('1','1')],Fraction(1,5))
            self.assertEqual(prepared[5][('second','1')],Fraction(1,9))
            recipe['unit']='L'
            with self.assertRaises(ValueError):frozen_inputs(snapshot,saved)
