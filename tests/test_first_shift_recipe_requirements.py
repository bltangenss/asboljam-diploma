"""Branch-local read-only ingredient planning on an artificial REAL/TEST first shift."""
from datetime import timedelta
import unittest

from sqlalchemy import delete, func, select

from apps.api.data_policy import business_clock, policy_context
from apps.api.db import (Audit, Forecast, Job, Organization, OrganizationSource, Plan, ProductionPlan,
                         Record, StockCommandReceipt, StockLedger, StockMovement)
from apps.api.importing import insert_rows, natural_key
import test_stock_api as fixture


class FirstShiftRequirementsTests(unittest.TestCase):
    client = fixture.StockApiTests.client
    post_preview = fixture.StockApiTests.post_preview
    activation = fixture.StockApiTests.activation

    def setUp(self):
        fixture.StockApiTests.setUp(self)
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='fixture-menu', mapping_version='v1',
                branch_id='001', authorization_reference='private-test-reference', purpose='test_fixture', actor_id='Aadmin'))
            db.execute(delete(Record).where(Record.organization_id == 'A',
                                            Record.kind.in_(['daily_sales', 'inventory_lots', 'recipes'])))
            for row in db.scalars(select(Record).where(Record.organization_id == 'A')):
                row.data = {**row.data, 'data_origin': 'REAL'}
            insert_rows(db, 'A', 'meals', [dict(meal_id='02', meal_name='Bowl', base_price_kzt='800', data_origin='REAL')])
            insert_rows(db, 'A', 'ingredients', [dict(ingredient_id='0008', ingredient_name='Water', unit='L',
                reference_cost_kzt='0', shelf_life_days=3, yield_factor='1', storage_capacity='100', data_origin='REAL')])
            db.flush()
            self.day = business_clock(policy_context(db, 'A'))[1]
        self.today = self.day.isoformat()

    def records(self):
        with self.factory() as db:
            counts = {model.__tablename__: db.scalar(select(func.count()).select_from(model)
                .where(model.organization_id == 'A')) for model in
                (Audit, Job, Forecast, Plan, ProductionPlan, StockLedger, StockMovement, StockCommandReceipt)}
            for kind in ('daily_sales', 'inventory_lots'):
                counts[kind] = db.scalar(select(func.count(Record.id)).where(Record.organization_id == 'A', Record.kind == kind))
            return counts

    def calculate(self, portions, **changes):
        return self.client().post('/api/v1/stock/recipe-requirements', json={
            'branch_id': '001', 'business_date': self.today, 'portions': portions, **changes})

    def test_two_meals_frozen_yields_current_recipe_and_zero_operational_history(self):
        self.post_preview('/stock/recipes', self.activation(effective_date=(self.day-timedelta(days=1)).isoformat(),
            recipe_version='superseded'), 'old-recipe')
        self.post_preview('/stock/recipes', self.activation(effective_date=self.today, expected_version=1,
            recipe_version='today'), 'today-recipe')
        with self.factory.begin() as db:
            rice = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == 'ingredients',
                                                  Record.natural_key == natural_key('ingredients', {'ingredient_id': '0007'})))
            rice.data = {**rice.data, 'yield_factor': '0.25'}
        self.post_preview('/stock/recipes', self.activation(meal_id='02', effective_date=self.today,
            rows=[dict(ingredient_id='0007', net_qty_per_portion='0.1'),
                  dict(ingredient_id='0008', net_qty_per_portion='0.125')]), 'other-recipe')
        before = self.records()
        self.assertTrue(all(count == 0 for name, count in before.items() if name != Audit.__tablename__), before)
        response = self.calculate({'01': 4, '02': 2})
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data['business_date'], self.today)
        self.assertEqual(data['portions'], {'01': 4, '02': 2})
        self.assertEqual(data['versions'], {'01': 'today', '02': 'v1.0 fixture'})
        self.assertEqual(data['requirements'], [dict(ingredient_id='0007', unit='kg', gross_required='2.8'),
                                                dict(ingredient_id='0008', unit='L', gross_required='0.25')])
        evidence = data['recipe_evidence']['dated_recipes']
        self.assertEqual(evidence['organization_id'], 'A')
        self.assertEqual(evidence['data_context'], data['public_context'])
        self.assertEqual(data['public_context']['source']['source_id'], 'fixture-menu')
        self.assertNotIn('private-test-reference', response.text)
        self.assertEqual(self.records(), before)

    def test_no_effective_recipe_future_date_and_other_branch_refuse_without_partial_result(self):
        self.post_preview('/stock/recipes', self.activation(effective_date=self.today), 'one-ready')
        tomorrow = (self.day+timedelta(days=1)).isoformat()
        self.post_preview('/stock/recipes', self.activation(meal_id='02', effective_date=tomorrow), 'tomorrow-only')
        before = self.records()
        missing = self.calculate({'01': 2, '02': 1})
        self.assertEqual(missing.status_code, 409, missing.text)
        self.assertEqual(missing.json()['detail']['code'], 'STOCK_RECIPE_NOT_ACTIVE')
        self.assertNotIn('requirements', missing.json())
        self.assertIn('STOCK_FUTURE_DATE', self.calculate({'01': 1}, business_date=tomorrow).text)
        self.assertEqual(self.calculate({'01': 1}, branch_id='002').status_code, 403)
        self.assertEqual(self.records(), before)
