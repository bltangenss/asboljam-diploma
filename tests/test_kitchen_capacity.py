from fractions import Fraction
from itertools import product
import unittest

from apps.api.kitchen_capacity import suggest_portions, WEIGHTS


def dish(name, low, high):
    return dict(meal_id=name, p10=low, p50=(low+high)/2, p90=high)


class CapacityAllocationTests(unittest.TestCase):
    def test_matches_exhaustive_integer_optimum_under_each_priority_and_cap(self):
        dishes = [dish('001', .5, 2.75), dish('002', 1, 4.5), dish('003', 1.25, 1.25)]
        for priority,(over,under) in WEIGHTS.items():
            def loss(vector):
                return sum(max(over*(q-Fraction(str(d['p10']))),under*(Fraction(str(d['p90']))-q))
                           for d,q in zip(dishes,vector))
            candidates = [(sum(v),loss(v)) for v in product(range(6), repeat=3)]
            for cap in range(16):
                with self.subTest(priority=priority,capacity=cap):
                    output = suggest_portions(dishes, cap, priority)
                    vector = [r['portions'] for r in output['rows']]
                    self.assertLessEqual(sum(vector), cap)
                    self.assertEqual(loss(vector),min(cost for used,cost in candidates if used<=cap))

    def test_ties_do_not_depend_on_display_order_and_large_limits_are_bounded(self):
        rows = [dish('z',0,1000000000), dish('a',0,1000000000)]
        result = suggest_portions(rows, 999999999, 'balanced')
        self.assertEqual(result, suggest_portions(list(reversed(rows)),999999999,'balanced'))
        self.assertEqual([r['portions'] for r in result['rows']], [500000000,499999999])

    def test_unavailable_or_crossed_interval_is_never_filled_with_a_point_estimate(self):
        for bad in (None,-1,True,float('nan'),float('inf'),11):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                suggest_portions([dict(dish('01',1,10),p10=bad)], 25, 'balanced')

    def test_confirmed_meals_are_a_floor_not_extra_forecast_demand(self):
        dishes = [dish('1',1,4),dish('2',0,3)]
        for minimum in (0,1,3,5):
            for priority,(over,under) in WEIGHTS.items():
                for cap in range(minimum,9):
                    result = suggest_portions(dishes,cap,priority,{'1':minimum})
                    x,y=[r['portions'] for r in result['rows']]
                    def objective(a,b):
                        return max(over*(a-1), under*(4-a)) + max(over*b, under*(3-b))
                    exhaustive=min(objective(a,b) for a in range(minimum,cap+1) for b in range(cap-a+1))
                    self.assertGreaterEqual(x,minimum)
                    self.assertLessEqual(x+y,cap)
                    self.assertEqual(objective(x,y), exhaustive)
        with self.assertRaises(ValueError):
            suggest_portions(dishes,1,'balanced',{'1':2})
