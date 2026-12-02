"""Observe receipt impact through the same stock API used by the warehouse UI."""
from sqlalchemy import select
import unittest

from apps.api.db import Record
from apps.api.importing import insert_rows
import test_stock_api as fixture


class ImpactTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    open = fixture.StockApiTests.open
    movement = fixture.StockApiTests.movement
    post_preview = fixture.StockApiTests.post_preview
    activation = fixture.StockApiTests.activation

    def post(self, version, source, price=None, *, extra=()):
        body = self.movement(expected_version=version, source_reference=source, supplier_name='market')
        if price is not None:
            body['lines'][0]['unit_cost_kzt'] = price
        body['lines'].extend(extra)
        return self.post_preview('/stock/movements', body, source)['movement_id']

    def reverse(self, version, movement):
        source = 'reverse-' + movement[:10]
        body = self.movement(expected_version=version, kind='reversal', reverses_id=movement, lines=None,
                             source_reference=source)
        return self.post_preview('/stock/movements', body, source)['movement_id']

    def impact(self, movement, *, actor='Amanager', status=200, branch='001'):
        response = self.client(actor).get('/api/v1/stock/receipt-impact',
            params={'branch_id':branch, 'movement_id':movement})
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def add_water(self):
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'ingredients', [dict(ingredient_id='water', ingredient_name='Water',
                unit='L', yield_factor='1', shelf_life_days=30, storage_capacity='100',
                reference_cost_kzt='9999', data_origin='SYNTHETIC')])
            insert_rows(db, 'A', 'recipes', [dict(meal_id='01', ingredient_id='water',
                net_qty_per_portion='0.25', recipe_version='legacy', data_origin='SYNTHETIC')])

    def test_receipts_and_reversals_respect_same_day_sequence(self):
        self.open()
        first = self.post(1, 'first', '10')
        second = self.post(2, 'second', '15')
        third = self.post(3, 'third', '100')
        reversal = self.reverse(4, second)
        self.reverse(5, third)
        fourth = self.post(6, 'fourth', '11')
        original = self.impact(second)
        self.assertEqual(original['status'], 'reversed')
        self.assertEqual(original['reversal']['movement_id'], reversal)
        meal, = original['items']
        # 0.1 kg at 50% yield => 0.2 kg per portion, 10 -> 15 KZT/kg.
        self.assertEqual((meal['before_cost_kzt'], meal['after_cost_kzt'], meal['delta_cost_kzt']),
                         ('2.00', '3.00', '1.00'))
        self.assertEqual(meal['component_changes'][0]['prior_movement_id'], first)
        third_meal, = self.impact(third)['items']
        self.assertEqual(third_meal['component_changes'][0]['prior_movement_id'], second)
        last, = self.impact(fourth)['items']
        self.assertEqual((last['status'], last['before_cost_kzt'], last['delta_cost_kzt']),
                         ('complete', '2.00', '0.20'))
        self.impact(reversal, status=422)

    def test_partial_changes_are_visible_when_other_recipe_prices_unknown(self):
        self.add_water()
        self.open()
        self.post(1,'prior','10')
        receipt = self.post(2,'increase','20')
        meal, = self.impact(receipt)['items']
        self.assertEqual(meal['status'], 'partial')
        self.assertEqual(meal['reason'], 'incomplete_recipe_cost')
        self.assertEqual(meal['affected_ingredient_ids'], ['0007'])
        self.assertEqual(meal['known_affected_delta_kzt'], '2.00')
        for key in ('delta_cost_kzt','before_cost_kzt','after_cost_kzt'):
            self.assertIsNone(meal[key])

    def test_unpriced_and_mixed_lots_never_compare_with_an_arbitrary_price(self):
        self.open()
        self.post(1,'prior','10')
        no_price = self.post(2,'no-price')
        unpriced, = self.impact(no_price)['items']
        self.assertEqual(unpriced['reason'], 'missing_receipt_price')
        self.assertEqual(unpriced['before_cost_kzt'],'2.00')
        self.assertIsNone(unpriced['after_cost_kzt'])
        self.assertIsNone(unpriced['known_affected_delta_kzt'])
        split_line = {**self.movement()['lines'][0], 'lot_id':'another', 'unit_cost_kzt':'30'}
        split = self.post(3,'split','20',extra=[split_line])
        mixed, = self.impact(split)['items']
        self.assertEqual(mixed['reason'], 'ambiguous_receipt_price')
        self.assertEqual(mixed['missing_comparison_ids'], ['0007'])
        after_split = self.post(4,'new','0')
        zero, = self.impact(after_split)['items']
        self.assertEqual(zero['reason'], 'ambiguous_receipt_price')
        self.assertEqual(zero['after_cost_kzt'], '0.00')
        self.assertIsNone(zero['delta_cost_kzt'])
        repeated = self.post(5,'also-free','0')
        stable, = self.impact(repeated)['items']
        self.assertEqual((stable['status'], stable['delta_cost_kzt']), ('complete','0.00'))

    def test_uses_frozen_activation_yield_and_isolates_access(self):
        self.post_preview('/stock/recipes', self.activation(), 'dated')
        self.open()
        self.post(1,'original','10')
        receipt = self.post(2,'increased','12')
        with self.factory.begin() as db:
            record = db.scalar(select(Record).where(Record.organization_id=='A', Record.kind=='ingredients'))
            record.data = record.data | {'yield_factor':'0.25'}
        result = self.impact(receipt, actor='Aanalyst')
        self.assertEqual(result['recipe_mode'],'dated_activations')
        row, = result['items']
        # Dated recipe retained 0.25 net / 0.5 frozen yield = 0.5 gross.
        self.assertEqual(row['delta_cost_kzt'], '1.00')
        self.assertEqual(row['recipe_version'], 'v1.0 fixture')
        self.impact(receipt, actor='Bmanager', status=404)
        self.impact(receipt, branch='999', status=403)

    def test_partial_document_retains_known_delta_and_individual_missing_component(self):
        self.add_water()
        self.open()
        self.post(1, 'prior-rice', '40')
        water = dict(ingredient_id='water', lot_id='spring', expiry_date='2026-01-05',
                     quantity='5', unit='L', unit_cost_kzt='8')
        receipt = self.post(2, 'rice-and-water', '30', extra=[water])
        row, = self.impact(receipt)['items']
        self.assertEqual(row['status'], 'partial')
        self.assertEqual(row['missing_comparison_ids'], ['water'])
        self.assertIsNone(row['before_cost_kzt'])
        self.assertEqual(row['after_cost_kzt'], '8.00')  # 0.2*30 + 0.25*8
        self.assertIsNone(row['delta_cost_kzt'])
        self.assertEqual(row['known_affected_delta_kzt'], '-2.00')
        rice, missing = row['component_changes']
        self.assertEqual(rice['prior_source_reference'], 'prior-rice')
        self.assertEqual(rice['delta_per_portion_kzt'], '-2.000000000')
        self.assertEqual(missing['unit'], 'L')
        self.assertIsNone(missing['before_unit_cost_kzt'])
        self.assertIsNone(missing['delta_per_portion_kzt'])


if __name__ == '__main__':
    unittest.main()
