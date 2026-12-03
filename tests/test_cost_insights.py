"""Current-quotation ingredient estimates: exact arithmetic and scoped reads."""
from copy import deepcopy
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from apps.api.cost_insights import cost_insights, register_cost_insight_routes
from apps.api.db import Audit, Organization, OrganizationSource, Record, StockMovement, User, make_engine, migrate, sessions
from apps.api.importing import insert_rows
from apps.api.stock import StockError
from apps.api.stock_recipes import activate_recipe, preview_activation
from database_fixture import isolated_database_url


class CostInsightTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='cost-insights-')
        self.addCleanup(temporary.cleanup)
        self.engine = make_engine(isolated_database_url('sqlite:///' + (Path(temporary.name) / 'cost.sqlite').as_posix()))
        self.addCleanup(self.engine.dispose)
        migrate(self.engine)
        self.factory = sessions(self.engine)
        with self.factory.begin() as db:
            for org in ('A', 'B'):
                db.add(Organization(id=org, name='Artificial costing test', timezone='Asia/Qyzylorda', currency='KZT',
                                    status='active', data_policy='synthetic_only', provenance='test_fixture'))
                for role in ('admin', 'manager', 'warehouse', 'analyst', 'unknown'):
                    db.add(User(id=org + role, organization_id=org, email=org + role + '@fixture.invalid',
                                password_hash='not-a-login-password', role=role, branch_ids=['001'], active=True))
                insert_rows(db, org, 'branches', [dict(branch_id='001', branch_name='Generated branch', data_origin='SYNTHETIC')])
                insert_rows(db, org, 'meals', [dict(meal_id='01', meal_name='Generated meal', base_price_kzt='1000', data_origin='SYNTHETIC')])
                insert_rows(db, org, 'ingredients', [
                    dict(ingredient_id='kg01', ingredient_name='Generated meat', unit='kg', reference_cost_kzt='9999',
                         shelf_life_days=5, yield_factor='0.5', storage_capacity='100', data_origin='SYNTHETIC'),
                    dict(ingredient_id='L01', ingredient_name='Generated sauce', unit='L', reference_cost_kzt='9999',
                         shelf_life_days=5, yield_factor='1', storage_capacity='100', data_origin='SYNTHETIC')])
                insert_rows(db, org, 'recipes', [
                    dict(meal_id='01', ingredient_id='kg01', net_qty_per_portion='0.1', recipe_version='csv1', data_origin='SYNTHETIC'),
                    dict(meal_id='01', ingredient_id='L01', net_qty_per_portion='0.05', recipe_version='csv1', data_origin='SYNTHETIC')])
                insert_rows(db, org, 'suppliers', [dict(supplier_id=identity, supplier_name=identity, lead_time_days=0,
                                                     data_origin='SYNTHETIC') for identity in ('s01', 's02', 's03')])
                insert_rows(db, org, 'supplier_offers', [self.offer('kg01', cost='400'), self.offer('L01', cost='1000')])

    @staticmethod
    def offer(ingredient, supplier='s01', cost='1', **changes):
        return dict(supplier_id=supplier, ingredient_id=ingredient, pack_qty='5', unit_cost_kzt=cost,
                    min_packs=2, max_packs=10, lead_time_days=0, data_origin='SYNTHETIC') | changes

    def read(self, actor='Amanager', branch='001', recipe_date='2026-01-01', **options):
        with self.factory() as db:
            return cost_insights(db, db.get(User, actor), branch, recipe_date, **options)

    def change(self, kind, predicate=None, org='A', **values):
        with self.factory.begin() as db:
            for row in db.scalars(select(Record).where(Record.organization_id == org, Record.kind == kind)):
                if predicate is None or predicate(row.data):
                    row.data = row.data | values

    def remove(self, kind, predicate=None, org='A'):
        with self.factory.begin() as db:
            for row in db.scalars(select(Record).where(Record.organization_id == org, Record.kind == kind)):
                if predicate is None or predicate(row.data):
                    db.delete(row)

    def add(self, kind, rows, org='A'):
        with self.factory.begin() as db:
            insert_rows(db, org, kind, rows)

    def expect_error(self, code, callback):
        with self.assertRaises(StockError) as caught:
            callback()
        self.assertEqual(caught.exception.code, code)

    def activate(self, meal='01', branch='001', effective='2025-12-30', net='0.25'):
        values = dict(branch_id=branch, meal_id=meal, recipe_version='dated1', effective_date=effective,
                      rows=[dict(ingredient_id='kg01', net_qty_per_portion=net)], expected_version=0,
                      reason='Explicit generated costing recipe')
        with self.factory.begin() as db:
            user = db.get(User, 'Amanager')
            preview = preview_activation(db, user, **values)
            return activate_recipe(db, user, **values, expected_fingerprint=preview['preview_fingerprint'],
                                   idempotency_key='activation-' + branch + '-' + meal)

    def test_exact_units_yield_and_price_basis_without_implied_purchasing_total(self):
        result = self.read()
        meal = result['meals'][0]
        self.assertEqual(meal['estimated_ingredient_cost_kzt'], '130.00')  # 0.1 / 0.5 * 400 + 0.05 * 1000.
        self.assertEqual(meal['catalog_price_less_ingredients_kzt'], '870.00')
        self.assertEqual(meal['ingredient_cost_share_pct'], '13.00')
        by_unit = {row['unit']: row for row in meal['ingredients']}
        self.assertEqual(by_unit['kg']['gross_qty_per_portion'], '0.200000000')
        self.assertEqual(by_unit['L']['gross_qty_per_portion'], '0.050000000')
        self.assertEqual(by_unit['kg']['offer']['pack_cost_kzt'], '2000.00')
        self.assertFalse(result['purchase_total_supported'])  # MOQ is two 5-kg packs, not 0.2 kg.
        self.assertFalse(result['historical_cost_supported'])
        self.assertIsNone(result['price_effective_date'])
        self.assertEqual(result['price_basis'], 'current_supplier_offers')
        self.assertIn('pack_rounding_and_moq', result['exclusions'])

    def test_eligibility_and_ties_do_not_choose_unavailable_cheap_supplier(self):
        self.add('supplier_offers', [self.offer('kg01', supplier='s02', cost='1', lead_time_days=1),
                                     self.offer('kg01', supplier='s03', cost='1', max_packs=0, min_packs=0)])
        self.assertEqual(self.read()['meals'][0]['estimated_ingredient_cost_kzt'], '130.00')
        self.change('supplier_offers', lambda row: row['supplier_id'] == 's02', lead_time_days=0, unit_cost_kzt='400')
        selected = next(row for row in self.read()['meals'][0]['ingredients'] if row['unit'] == 'kg')
        self.assertEqual(selected['offer']['supplier_id'], 's01')
        self.change('supplier_offers', lambda row: row['supplier_id'] == 's02', unit_cost_kzt='300')
        self.assertEqual(self.read()['meals'][0]['estimated_ingredient_cost_kzt'], '110.00')

    def test_missing_offer_keeps_total_unknown_despite_reference_cost(self):
        self.remove('supplier_offers', lambda row: row['ingredient_id'] == 'kg01')
        result = self.read()
        meal = result['meals'][0]
        self.assertEqual(meal['status'], 'incomplete_prices')
        self.assertEqual(meal['known_ingredient_subtotal_kzt'], '50.00')
        self.assertIsNone(meal['estimated_ingredient_cost_kzt'])
        self.assertIsNone(meal['catalog_price_less_ingredients_kzt'])
        self.assertIsNone(meal['ingredient_cost_share_pct'])
        self.assertEqual(meal['missing_ingredient_ids'], ['kg01'])
        self.assertEqual(result['coverage']['incomplete_prices'], 1)

    def test_missing_and_ambiguous_recipes_are_not_guessed(self):
        self.remove('recipes')
        self.assertEqual(self.read()['meals'][0]['status'], 'missing_recipe')
        self.add('recipes', [dict(meal_id='01', ingredient_id='kg01', net_qty_per_portion='0.1', recipe_version='v1', data_origin='SYNTHETIC'),
                             dict(meal_id='01', ingredient_id='L01', net_qty_per_portion='0.1', recipe_version='v2', data_origin='SYNTHETIC')])
        result = self.read()
        self.assertEqual(result['meals'][0]['status'], 'ambiguous_recipe')
        self.assertIsNone(result['meals'][0]['estimated_ingredient_cost_kzt'])
        self.assertEqual(result['coverage']['missing_recipe'], 1)

    def test_frozen_recipe_yield_applied_once_and_historical_price_not_claimed(self):
        self.activate()
        self.change('ingredients', lambda row: row['ingredient_id'] == 'kg01', yield_factor='0.8')
        meal = self.read()['meals'][0]
        self.assertEqual(meal['recipe_source'], 'dated_activations')
        self.assertEqual(meal['estimated_ingredient_cost_kzt'], '200.00')  # frozen 0.25 / 0.5 * 400.
        self.assertEqual(meal['ingredients'][0]['yield_factor'], '0.5')
        historical = self.read(recipe_date='2025-12-29')
        self.assertEqual(historical['recipe_mode'], 'canonical_csv')
        self.assertFalse(historical['historical_cost_supported'])

    def test_dated_coverage_never_falls_back_to_csv_for_other_meals(self):
        self.activate()
        self.add('meals', [dict(meal_id='02', meal_name='Unactivated meal', base_price_kzt='1000', data_origin='SYNTHETIC')])
        self.add('recipes', [dict(meal_id='02', ingredient_id='kg01', net_qty_per_portion='0.1', recipe_version='csv1', data_origin='SYNTHETIC')])
        result = self.read()
        second = next(row for row in result['meals'] if row['meal_id'] == '02')
        self.assertEqual(second['status'], 'missing_recipe')
        self.assertIsNone(second['estimated_ingredient_cost_kzt'])
        self.assertEqual(result['coverage']['costed_meals'], 1)

    def test_other_branch_activation_does_not_supply_requested_branch_recipe(self):
        self.add('branches', [dict(branch_id='002', branch_name='Other branch', data_origin='SYNTHETIC')])
        with self.factory.begin() as db:
            db.get(User, 'Amanager').branch_ids = ['001', '002']
        self.activate(branch='002')
        self.assertEqual(self.read(branch='001')['recipe_mode'], 'canonical_csv')
        self.assertEqual(self.read(branch='002')['meals'][0]['estimated_ingredient_cost_kzt'], '200.00')

    def test_zero_price_and_zero_quote_are_known_not_missing(self):
        self.change('meals', base_price_kzt='0')
        self.change('supplier_offers', unit_cost_kzt='0')
        meal = self.read()['meals'][0]
        self.assertEqual(meal['status'], 'complete')
        self.assertEqual(meal['estimated_ingredient_cost_kzt'], '0.00')
        self.assertEqual(meal['catalog_price_less_ingredients_kzt'], '0.00')
        self.assertIsNone(meal['ingredient_cost_share_pct'])

    def test_rounding_occurs_after_exact_recipe_cost_sum(self):
        self.change('ingredients', yield_factor='0.3')
        self.change('recipes', net_qty_per_portion='0.1')
        self.change('supplier_offers', unit_cost_kzt='1')
        meal = self.read()['meals'][0]
        self.assertEqual(meal['estimated_ingredient_cost_kzt'], '0.67')
        self.assertEqual(meal['catalog_price_less_ingredients_kzt'], '999.33')
        self.assertEqual({row['gross_qty_per_portion'] for row in meal['ingredients']}, {'0.333333333'})

    def test_negative_remainder_is_visible_without_profit_claim(self):
        self.change('meals', base_price_kzt='100')
        meal = self.read()['meals'][0]
        self.assertEqual(meal['catalog_price_less_ingredients_kzt'], '-30.00')
        self.assertEqual(meal['ingredient_cost_share_pct'], '130.00')
        self.assertNotIn('profit', meal)

    def test_user_target_compares_exact_recipe_cost_to_the_catalog_budget(self):
        before = self.read()
        self.assertNotIn('ingredient_cost_target_pct', before)
        self.assertNotIn('source', before)
        self.assertNotIn('ingredient_cost_target', before['meals'][0])
        for pct, status, allowance, remaining, minimum in (
            ('12', 'above', '120.00', '-10.00', '1083.34'),
            ('13.0', 'exact', '130.00', '0.00', '1000.00'),
            ('13.01', 'within', '130.10', '0.10', '999.24'),
            ('100', 'within', '1000.00', '870.00', '130.00'),
            ('0.01', 'above', '0.10', '-129.90', '1300000.00'),
        ):
            with self.subTest(pct=pct):
                report = self.read(ingredient_cost_target_pct=pct)
                self.assertEqual(Fraction(report['ingredient_cost_target_pct']), Fraction(pct))
                self.assertIsNone(report['source'])
                self.assertEqual(report['meals'][0]['ingredient_cost_target'],
                    dict(status=status, allowed_ingredient_cost_kzt=allowance,
                         remaining_ingredient_budget_kzt=remaining, minimum_menu_price_kzt=minimum))
                rate, threshold = Fraction(pct) / 100, Fraction(minimum)
                self.assertLess((threshold - Fraction(1,100)) * rate, 130)
                self.assertGreaterEqual(threshold * rate, 130)
        self.assertEqual(self.read(), before)

    def test_sub_tiyn_variance_and_price_threshold_use_unrounded_fractions(self):
        self.change('meals', base_price_kzt='100')
        self.remove('recipes', lambda row: row['ingredient_id'] == 'L01')
        self.change('recipes', net_qty_per_portion='1')
        self.change('ingredients', yield_factor='0.3')
        for quote, status, minimum in [('3.900001','above','100.01'), ('3.899999','within','100.00'), ('3.9','exact','100.00')]:
            with self.subTest(quote=quote):
                self.change('supplier_offers', unit_cost_kzt=quote)
                meal = self.read(ingredient_cost_target_pct='13')['meals'][0]
                self.assertEqual((meal['estimated_ingredient_cost_kzt'], meal['ingredient_cost_share_pct']), ('13.00','13.00'))
                self.assertEqual(meal['ingredient_cost_target'], dict(status=status, allowed_ingredient_cost_kzt='13.00',
                    remaining_ingredient_budget_kzt='0.00', minimum_menu_price_kzt=minimum))
        # Discount the exact threshold by one tiyn; the displayed share is still 13.00%.
        self.change('meals', base_price_kzt='99.99')
        discounted = self.read(ingredient_cost_target_pct='13')['meals'][0]
        self.assertEqual(discounted['ingredient_cost_share_pct'], '13.00')
        self.assertEqual(discounted['ingredient_cost_target']['status'], 'above')
        self.assertEqual(discounted['ingredient_cost_target']['minimum_menu_price_kzt'], '100.00')

    def test_target_distinguishes_missing_inputs_zero_menu_price_and_free_ingredients(self):
        def comparison():
            return self.read(ingredient_cost_target_pct='13')['meals'][0]['ingredient_cost_target']
        self.change('meals', base_price_kzt='0')
        self.assertEqual(comparison(), dict(status='unknown', allowed_ingredient_cost_kzt=None,
            remaining_ingredient_budget_kzt=None, minimum_menu_price_kzt='1000.00'))
        self.change('supplier_offers', unit_cost_kzt='0')
        self.assertEqual(comparison()['minimum_menu_price_kzt'], '0.01')
        self.change('meals', base_price_kzt='1000')
        self.assertEqual(comparison(), dict(status='within', allowed_ingredient_cost_kzt='130.00',
            remaining_ingredient_budget_kzt='130.00', minimum_menu_price_kzt='0.01'))
        self.remove('supplier_offers', lambda row: row['ingredient_id']=='kg01')
        unknown = dict(status='unknown', allowed_ingredient_cost_kzt='130.00',
                       remaining_ingredient_budget_kzt=None, minimum_menu_price_kzt=None)
        self.assertEqual(comparison(), unknown)
        self.remove('recipes')
        self.assertEqual(comparison(), unknown)

    def test_target_rechecks_tenant_dated_recipe_price_basis_and_roles(self):
        self.change('supplier_offers', org='B', unit_cost_kzt='100')
        def compare(**options):
            return self.read(ingredient_cost_target_pct='10', **options)['meals'][0]['ingredient_cost_target']
        self.assertEqual(compare(actor='Bmanager')['remaining_ingredient_budget_kzt'], '75.00')
        self.assertEqual(compare()['remaining_ingredient_budget_kzt'], '-30.00')
        self.activate(effective='2025-12-30')
        self.assertEqual(compare(recipe_date='2025-12-29')['remaining_ingredient_budget_kzt'], '-30.00')
        self.assertEqual(compare(recipe_date='2025-12-30')['remaining_ingredient_budget_kzt'], '-100.00')
        self.assertEqual(compare(price_basis='last_receipt')['status'], 'unknown')
        self.expect_error('BRANCH_FORBIDDEN', lambda: compare(branch='002'))
        self.expect_error('ROLE_FORBIDDEN', lambda: compare(actor='Aunknown'))
        self.expect_error('COST_DATE_OUT_OF_RANGE', lambda: compare(recipe_date='2026-01-02'))

    def test_service_rechecks_scope_access_and_current_tenant(self):
        self.change('supplier_offers', org='B', unit_cost_kzt='100')
        self.assertEqual(self.read(actor='Bmanager')['meals'][0]['estimated_ingredient_cost_kzt'], '25.00')
        self.expect_error('BRANCH_FORBIDDEN', lambda: self.read(branch='002'))
        self.expect_error('ROLE_FORBIDDEN', lambda: self.read(actor='Aunknown'))
        for actor in ('Aadmin', 'Amanager', 'Awarehouse', 'Aanalyst'):
            self.assertEqual(self.read(actor=actor)['coverage']['costed_meals'], 1)
        with self.factory.begin() as db:
            db.get(User, 'Amanager').active = False
        self.expect_error('AUTH_REQUIRED', self.read)
        with self.factory.begin() as db:
            db.get(Organization, 'B').status = 'suspended'
        self.expect_error('AUTH_REQUIRED', lambda: self.read(actor='Bmanager'))

    def test_reads_do_not_create_audit_stock_or_business_records(self):
        with self.factory() as db:
            before = {model.__name__: db.scalar(select(func.count()).select_from(model)) for model in (Record, Audit, StockMovement)}
        first = self.read()
        self.assertEqual(first, self.read())
        with self.factory() as db:
            after = {model.__name__: db.scalar(select(func.count()).select_from(model)) for model in (Record, Audit, StockMovement)}
        self.assertEqual(before, after)

    def test_invalid_date_and_demo_future_are_rejected(self):
        self.expect_error('STOCK_DATE_INVALID', lambda: self.read(recipe_date='2026-02-30'))
        self.expect_error('COST_DATE_OUT_OF_RANGE', lambda: self.read(recipe_date='2026-01-02'))

    def test_receipt_costs_reuse_recipe_math_and_never_fill_missing_prices_from_offers(self):
        with self.factory() as db, patch('apps.api.purchase_prices.latest_receipt_prices') as latest:
            user = db.get(User, 'Amanager')
            meat = dict(unit='kg', unit_cost_kzt='455.55', business_date='2025-12-31',
                        supplier_name='Market', movement_id='confirmed-1', source_reference='invoice-1')
            latest.return_value = {'kg01': meat}
            report = cost_insights(db, user, '001', '2026-01-01', 'last_receipt')
            latest.assert_called_once_with(db, 'A', '001', '2026-01-01')
            meal = report['meals'][0]
            self.assertEqual(meal['known_ingredient_subtotal_kzt'], '91.11')
            self.assertIsNone(meal['estimated_ingredient_cost_kzt'])
            self.assertEqual(meal['missing_ingredient_ids'], ['L01'])
            latest.return_value['L01'] = dict(unit='L', unit_cost_kzt='0', business_date='2026-01-01')
            priced = cost_insights(db, user, '001', '2026-01-01', 'last_receipt')['meals'][0]
            self.assertEqual(priced['estimated_ingredient_cost_kzt'], '91.11')
            self.assertFalse(any(row['offer'] for row in priced['ingredients']))
            self.assertEqual(next(row['receipt'] for row in priced['ingredients'] if row['unit']=='kg'), meat)
            latest.return_value['kg01'] = dict(meat, unit='L')
            self.expect_error('STOCK_UNIT_MISMATCH', lambda: cost_insights(db, user, '001', '2026-01-01', 'last_receipt'))

    def test_real_test_source_preserves_origin_and_bounds_in_business_timezone(self):
        with self.factory.begin() as db:
            org = db.get(Organization, 'A'); org.data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='generated', mapping_version='v1', branch_id='001',
                                      authorization_reference='fixture-not-enterprise-permission', purpose='test_fixture', actor_id='operator'))
            for row in db.scalars(select(Record).where(Record.organization_id == 'A')):
                row.data = row.data | {'data_origin': 'REAL'}
        with patch('apps.api.cost_insights.business_clock', return_value=(datetime(2026, 11, 10, tzinfo=timezone.utc), datetime(2026, 11, 10).date())):
            result = self.read(recipe_date='2026-11-11')
            self.assertEqual((result['data_origin'], result['usage_mode']), ('REAL', 'TEST'))
            with self.factory() as db:
                tomorrow = cost_insights(db, db.get(User, 'Amanager'), '001', '2026-11-11', 'last_receipt')
                self.assertEqual((tomorrow['recipe_date'], tomorrow['receipt_cutoff']), ('2026-11-11', '2026-11-10'))
            targeted = self.read(recipe_date='2026-11-11', price_basis='last_receipt', ingredient_cost_target_pct='20')
            self.assertEqual(targeted['source'], dict(source_id='generated', mapping_version='v1', branch_id='001',
                                                     purpose='test_fixture', version=1))
            self.assertEqual((targeted['usage_mode'], targeted['receipt_cutoff']), ('TEST', '2026-11-10'))
            self.assertNotIn('authorization_reference', str(targeted))
            self.assertNotIn('authorization_reference', str(result))
            self.expect_error('COST_DATE_OUT_OF_RANGE', lambda: self.read(recipe_date='2026-11-12'))

    def test_http_adapter_validates_dates_scope_and_native_boundary(self):
        app = FastAPI()

        @app.exception_handler(StockError)
        async def failure(request, exc):
            return JSONResponse({'detail': {'code': exc.code}}, status_code=exc.status)

        def current(request: Request):
            request.state.auth = SimpleNamespace(kind=request.headers.get('x-test-kind', 'web'))
            with self.factory() as db:
                return deepcopy(db.get(User, 'Amanager'))

        def get_db():
            with self.factory() as db:
                yield db

        register_cost_insight_routes(app, current=current, get_db=get_db,
                                    roles=lambda *args: None, branch_access=lambda *args: None)
        with TestClient(app) as client:
            route = '/api/v1/cost-insights?branch_id=001&recipe_date=2026-01-01'
            self.assertEqual(client.get(route).status_code, 200)
            self.assertEqual(client.get(route + '&price_basis=last_receipt').json()['coverage']['incomplete_prices'], 1)
            self.assertEqual(client.get(route + '&price_basis=unknown').status_code, 422)
            self.assertEqual(client.get(route, headers={'x-test-kind': 'native'}).status_code, 403)
            self.assertEqual(client.get(route.replace('branch_id=001', 'branch_id=002')).status_code, 403)
            self.assertEqual(client.get(route.replace('2026-01-01', 'tomorrow')).status_code, 422)
            self.assertEqual(client.get('/api/v1/cost-insights?branch_id=001').status_code, 422)
            target = route + '&ingredient_cost_target_pct='
            response = client.get(target+'13.0')
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['ingredient_cost_target_pct'], '13.00')
            self.assertEqual(response.json()['meals'][0]['ingredient_cost_target']['status'], 'exact')
            for invalid in ('', '0', '0.00', '-1', '1.001', '100.01', '1e2', 'NaN', 'inf', '0,5'):
                with self.subTest(invalid=invalid):
                    self.assertEqual(client.get(target + invalid).status_code, 422)
            self.assertEqual(client.get(target+'10', headers={'x-test-kind': 'native'}).status_code, 403)
