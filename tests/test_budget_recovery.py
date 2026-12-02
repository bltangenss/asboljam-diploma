from decimal import Decimal as D
from fractions import Fraction
from itertools import product
import random
import unittest
from unittest.mock import patch

from apps.api.budget_recovery import budget_recovery
from apps.api.engine import QUANTITY_TOLERANCE, _validate_solution


def offer(supplier, item, size, price, low, high):
    return dict(supplier_id=supplier, ingredient_id=item, pack_qty=D(size), unit_cost_kzt=D(price),
                min_packs=low, max_packs=high, lead_time_days=0)


def requirement(item, need, room, unit='kg'):
    return dict(ingredient_id=item, required_purchase=D(need), storage_capacity=D(room),
                usable_stock=D(0), unit=unit)


def diagnose(offers, needs, budget='0.00'):
    return budget_recovery(offers, needs, D(budget), QUANTITY_TOLERANCE, _validate_solution)


class BudgetRecoveryTests(unittest.TestCase):
    def test_minimum_counts_all_ingredients_and_rounds_only_the_budget_up(self):
        offers = [offer('a','01','2.5','4.01',2,3), offer('b','01','1','4.50',0,6),
                  offer('c','01','1.5','4',1,1), offer('d','02','0.125','1.01',1,4)]
        rows = [requirement('01','4.5','5'), requirement('02','0.375','1','L')]
        result = diagnose(offers,rows,'19.87')
        self.assertEqual(result['status'],'covered')
        self.assertEqual((result['minimum_purchase_cost_kzt'],result['budget_to_enter_kzt'],result['extra_budget_kzt']),
                         ('19.87875','19.88','0.01'))
        self.assertEqual([(r['supplier_id'],r['packs']) for r in result['orders']],[('b',3),('c',1),('d',3)])

    def test_explains_limits_and_never_prices_partial_coverage_as_a_full_budget(self):
        offers = [offer('v','capacity','1','4',1,10),offer('v','pack','3','4',2,10),
                  offer('v','unsupplied','1','0',1,1)]
        rows = [requirement('capacity','5','4'),requirement('pack','4','5'),
                requirement('unsupplied','2','4'),requirement('absent','1','1')]
        result = diagnose(offers,rows)
        self.assertEqual(result['status'],'physical_limit')
        self.assertEqual({r['ingredient_id']:r['reason'] for r in result['issues']},
            {'capacity':'receiving_capacity','pack':'pack_capacity','unsupplied':'offer_limits','absent':'no_same_day_offer'})
        self.assertIsNone(result['budget_to_enter_kzt'])
        self.assertFalse(result['orders'])

    def test_free_offer_large_limit_and_unresolved_search(self):
        huge = [offer('a','01','0.001','0',1,1_000_000_000)]
        self.assertEqual(diagnose(huge,[requirement('01','456.789','1000')])['orders'][0]['packs'],456789)
        with patch('apps.api.budget_recovery.PER_INGREDIENT_STEPS',0):
            unknown = diagnose(huge+[offer('b','01','2','1',1,9)],[requirement('01','10','50')])
        self.assertEqual(unknown['status'],'search_incomplete')
        self.assertIsNone(unknown['minimum_purchase_cost_kzt'])
        self.assertEqual(unknown['issues'][0]['reason'],'search_limit')

    def test_exact_search_agrees_with_enumerated_menus_and_irregular_moq(self):
        rng=random.Random(42)
        for case in range(320):
            offers=[]
            for i in range(rng.randrange(1,5)):
                high=rng.randrange(1,5)
                offers.append(offer(str(i),'01',str(rng.randrange(1,9)/4),str(rng.randrange(0,12)/4),
                                    rng.randrange(0,high+1),high))
            needed=Fraction(rng.randrange(1,24),4)
            room=Fraction(rng.randrange(1,34),4)
            allowed=[(0,*range(max(1,o['min_packs']),o['max_packs']+1)) for o in offers]
            feasible=[]
            for counts in product(*allowed):
                qty=sum(n*Fraction(o['pack_qty']) for n,o in zip(counts,offers))
                if needed<=qty<=room:
                    feasible.append(sum(n*Fraction(o['pack_qty'])*Fraction(o['unit_cost_kzt']) for n,o in zip(counts,offers)))
            result=diagnose(offers,[requirement('01',str(float(needed)),str(float(room)))])
            with self.subTest(case=case):
                self.assertEqual(result['status'],'covered' if feasible else 'physical_limit')
                if feasible:
                    self.assertEqual(Fraction(result['minimum_purchase_cost_kzt']),min(feasible))

    def test_unverified_witness_has_no_suggested_budget(self):
        result = budget_recovery([offer('a','1','1','3',0,9)],[requirement('1','1','2')], D(1),
                                 QUANTITY_TOLERANCE,lambda *_:(False,['invalid']))
        self.assertEqual(result['status'],'verification_failed')
        self.assertIsNone(result['budget_to_enter_kzt'])
