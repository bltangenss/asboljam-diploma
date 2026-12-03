"""Measured reasons conserve the report's two cost buckets, including fractional tiyin."""
from collections import defaultdict
from decimal import Decimal
from fractions import Fraction
from itertools import permutations
import unittest

from apps.api.cost_insights import _rounded
from apps.api.kitchen_loss_valuation import ReasonSubtotal, _allocate_tiyin, _reason_rows, _record_reason_costs


class KitchenReasonCostTests(unittest.TestCase):
    def test_rounding_conserves_the_bucket_and_is_independent_of_order(self):
        facts = [('quality', Fraction(49, 10_000)), ('expired', Fraction(49, 10_000)),
                 ('overproduction', Fraction(60, 10_000))]
        for order in permutations(facts):
            result = _allocate_tiyin(dict(order))
            self.assertEqual(result, {'overproduction': '0.01', 'expired': '0.01', 'quality': '0.00'})
            self.assertEqual(sum(map(Decimal, result.values())), Decimal(_rounded(sum(cost for _, cost in order))))
        self.assertEqual(_allocate_tiyin({}), {})
        self.assertEqual(_allocate_tiyin({'quality': Fraction(1, 200)}), {'quality': '0.01'})

    def test_partial_and_unpriced_portions_never_gain_a_full_valuation(self):
        amounts = defaultdict(ReasonSubtotal)
        mixed = dict(waste_portions=5, waste_reason='multiple',
                     waste_breakdown=[dict(reason='quality', portions=2), dict(reason='other', portions=3)])
        _record_reason_costs(amounts, mixed, 'partial', Fraction(15, 2))
        _record_reason_costs(amounts, dict(waste_portions=1, waste_reason='other'), 'missing_recipe', None)
        _record_reason_costs(amounts, dict(waste_portions=2, waste_reason='other'), 'complete', Fraction(0))
        _record_reason_costs(amounts, dict(waste_portions=1, waste_reason='expired'), 'complete', Fraction(0))
        rows = {row['reason']: row for row in _reason_rows(amounts)}
        self.assertEqual(set(rows), {'quality', 'other', 'expired'})
        self.assertEqual((rows['quality']['fully_valued_cost_kzt'], rows['quality']['partial_known_cost_kzt'],
                          rows['quality']['estimated_total_kzt']), (None, '3.00', None))
        self.assertEqual((rows['other']['portions'], rows['other']['fully_valued_portions'],
                          rows['other']['partially_valued_portions'], rows['other']['unvalued_portions']), (6, 2, 3, 1))
        self.assertEqual((rows['other']['fully_valued_cost_kzt'], rows['other']['partial_known_cost_kzt'],
                          rows['other']['estimated_total_kzt']), ('0.00', '4.50', None))
        self.assertEqual((rows['expired']['estimated_total_kzt'], rows['expired']['partial_known_cost_kzt']),
                         ('0.00', None))

    def test_large_fractional_amount_keeps_its_tiyin_without_a_float(self):
        exact = Fraction(10**22) + Fraction(1, 200)
        self.assertEqual(_allocate_tiyin({'other': exact}), {'other': str(10**22) + '.01'})
