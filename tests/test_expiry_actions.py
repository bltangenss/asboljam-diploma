"""Exact-date expiry review: unknown counts, stale evidence and expired food stay explicit."""
from copy import deepcopy
from datetime import date, datetime, timezone
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from apps.api.db import Audit, Organization, OrganizationSource, Record, StockLedger, StockMovement, User
from apps.api.expiry_actions import expiry_actions, register_expiry_action_routes
from apps.api.stock import StockError
from apps.api.stock_service import open_ledger, preview_open
import test_cost_insights as fixtures


class ExpiryActionTests(unittest.TestCase):
    setUp = fixtures.CostInsightTests.setUp
    offer = staticmethod(fixtures.CostInsightTests.offer)
    change = fixtures.CostInsightTests.change
    remove = fixtures.CostInsightTests.remove
    add = fixtures.CostInsightTests.add
    activate = fixtures.CostInsightTests.activate
    expect_error = fixtures.CostInsightTests.expect_error

    def lot(self, lot='near', ingredient='kg01', qty='1.2', expiry='2026-01-02', snapshot='2026-01-01', branch='001'):
        return dict(branch_id=branch, ingredient_id=ingredient, lot_id=lot, snapshot_date=snapshot,
                    expiry_date=expiry, on_hand_qty=qty, unit='L' if ingredient == 'L01' else 'kg', data_origin='SYNTHETIC')

    def read(self, actor='Amanager', branch='001', snapshot='2026-01-01', window=2):
        with self.factory() as db:
            return expiry_actions(db, db.get(User, actor), branch, snapshot, window)

    def open(self):
        with self.factory.begin() as db:
            actor = db.get(User, 'Amanager')
            args = dict(branch_id='001', baseline_date='2026-01-01', reason='Explicit artificial baseline')
            preview = preview_open(db, actor, **args)
            return open_ledger(db, actor, **args, expected_fingerprint=preview['preview_fingerprint'], idempotency_key='expiry-open')

    def test_same_date_expiry_is_usable_expired_and_zero_lots_never_receive_usage_links(self):
        self.add('inventory_lots', [self.lot('expired', expiry='2025-12-31', qty='2.25'), self.lot('today', expiry='2026-01-01', qty='0.1'),
            self.lot('edge', expiry='2026-01-03', qty='0.2'), self.lot('later', expiry='2026-01-04'), self.lot('zero', qty='0')])
        result = self.read()
        self.assertEqual([row['lot_id'] for row in result['near_expiry']], ['today', 'edge'])
        self.assertEqual(result['near_expiry'][0]['days_until_expiry'], 0)
        self.assertEqual(result['expired'][0]['lot_id'], 'expired')
        self.assertNotIn('recipes', result['expired'][0])
        self.assertEqual(result['summary'], dict(near_expiry_lots=2, expired_lots=1, later_expiry_lots=1, zero_quantity_lots=1))
        self.assertEqual(result['unit_totals'], [{'unit': 'kg', 'near_expiry_qty': '0.3', 'expired_qty': '2.25'}])
        self.assertTrue(result['same_date_expiry_usable']);self.assertTrue(result['actions_ready'])
        self.assertFalse(result['joint_meal_capacity_supported']);self.assertFalse(result['stock_posted'])
        self.assertEqual(result['near_expiry'][0]['recipes'][0]['meal_id'], '01')

    def test_missing_exact_count_never_carries_other_dates_forward(self):
        self.add('inventory_lots', [self.lot(snapshot='2025-12-31', qty='999')])
        result = self.read()
        self.assertEqual(result['snapshot']['status'], 'missing')
        self.assertEqual(result['snapshot']['latest_available_date'], '2025-12-31')
        self.assertEqual((result['near_expiry'], result['expired'], result['unit_totals']), ([], [], []))
        self.assertEqual(result['snapshot']['known_ingredient_count'], 0)
        self.assertEqual(result['snapshot']['missing_ingredient_ids'], ['L01', 'kg01'])
        self.assertIn('COUNT_MISSING', result['warnings']);self.assertFalse(result['actions_ready'])

    def test_explicit_zero_is_known_while_unlisted_ingredient_remains_unknown(self):
        self.add('inventory_lots', [self.lot(qty='0')])
        result = self.read()
        self.assertEqual(result['snapshot']['status'], 'available')
        self.assertEqual(result['snapshot']['known_ingredient_count'], 1)
        self.assertEqual(result['snapshot']['missing_ingredient_ids'], ['L01'])
        self.assertEqual(result['unit_totals'], [{'unit': 'kg', 'near_expiry_qty': '0', 'expired_qty': '0'}])
        self.assertEqual(result['near_expiry'], [])

    def test_kilograms_and_litres_have_separate_exact_totals_and_the_window_is_explicit(self):
        self.add('inventory_lots', [self.lot(qty='0.1', expiry='2026-01-01'), self.lot('second', qty='0.2'),
                                  self.lot('liquid', ingredient='L01', qty='7.5', expiry='2026-01-01')])
        result = self.read(window=0)
        self.assertEqual(result['window_end'], '2026-01-01')
        self.assertEqual(result['unit_totals'], [{'unit': 'L', 'near_expiry_qty': '7.5', 'expired_qty': '0'},
                                               {'unit': 'kg', 'near_expiry_qty': '0.1', 'expired_qty': '0'}])
        for value in [-1, 15, True, '2']:
            self.expect_error('EXPIRY_WINDOW_INVALID', lambda value=value: self.read(window=value))
        self.expect_error('STOCK_DATE_INVALID', lambda: self.read(snapshot='2026-02-30'))
        self.expect_error('STOCK_DATE_INVALID', lambda: self.read(snapshot='9999-12-31', window=1))

    def test_ambiguous_recipe_is_not_recommended_and_no_capacity_is_invented(self):
        self.add('inventory_lots', [self.lot()])
        self.add('recipes', [dict(meal_id='01', ingredient_id='kg01', net_qty_per_portion='0.2', recipe_version='second', data_origin='SYNTHETIC')])
        result = self.read()
        self.assertEqual(result['near_expiry'][0]['recipes'], [])
        self.assertEqual(result['recipe_issues'], [{'meal_id': '01', 'code': 'AMBIGUOUS_RECIPE'}])
        self.assertNotIn('portions', result['near_expiry'][0])

    def test_dated_recipe_scope_and_partial_coverage_never_fall_back_to_csv(self):
        self.add('inventory_lots', [self.lot()])
        self.add('meals', [dict(meal_id='02', meal_name='Second generated meal', base_price_kzt='1200', data_origin='SYNTHETIC')])
        self.add('recipes', [dict(meal_id='02', ingredient_id='kg01', net_qty_per_portion='0.1', recipe_version='csv2', data_origin='SYNTHETIC')])
        self.activate()
        result = self.read()
        self.assertEqual(result['recipe_coverage']['mode'], 'dated_activations')
        self.assertEqual([row['meal_id'] for row in result['near_expiry'][0]['recipes']], ['01'])
        self.assertEqual(result['near_expiry'][0]['recipes'][0]['recipe_version'], 'dated1')
        self.assertEqual(result['recipe_issues'], [{'meal_id': '02', 'code': 'MISSING_RECIPE'}])
        self.add('branches', [dict(branch_id='002', branch_name='Second generated branch', data_origin='SYNTHETIC')])
        self.add('inventory_lots', [self.lot(branch='002')])
        with self.factory.begin() as db:
            db.get(User, 'Amanager').branch_ids = ['001', '002']
        second = self.read(branch='002')
        self.assertEqual(second['recipe_coverage']['mode'], 'canonical_csv')
        self.assertEqual(len(second['near_expiry'][0]['recipes']), 2)

    def test_matching_journal_allows_review_but_changed_count_blocks_actions(self):
        self.add('inventory_lots', [self.lot()]);self.open()
        initial = self.read()
        self.assertEqual(initial['journal']['status'], 'matched');self.assertTrue(initial['actions_ready'])
        self.change('inventory_lots', on_hand_qty='9')
        changed = self.read()
        self.assertEqual(changed['journal']['status'], 'unresolved')
        self.assertEqual(changed['journal']['effective_freshness'], 'changed')
        self.assertEqual(changed['journal']['difference_count'], 1)
        self.assertFalse(changed['actions_ready']);self.assertIn('JOURNAL_RECHECK_REQUIRED', changed['warnings'])
        self.assertEqual(changed['near_expiry'][0]['on_hand_qty'], '9')  # exact count remains visible, not silently replaced by ledger

    def test_period_before_journal_baseline_is_explicit(self):
        self.add('inventory_lots', [self.lot(), self.lot(snapshot='2025-12-31')]);self.open()
        result = self.read(snapshot='2025-12-31')
        self.assertEqual(result['journal']['status'], 'before_baseline')
        self.assertFalse(result['actions_ready'])
        self.assertEqual(result['snapshot']['temporal_status'], 'historical_snapshot')

    def test_real_latest_old_count_is_historical_and_never_current_action_readiness(self):
        self.add('inventory_lots', [self.lot()])
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='generated', mapping_version='v1', branch_id='001',
                authorization_reference='artificial-test-only', purpose='test_fixture', actor_id='operator'))
            for row in db.scalars(select(Record).where(Record.organization_id == 'A')):
                row.data = {**row.data, 'data_origin': 'REAL'}
        with patch('apps.api.expiry_actions.business_clock', return_value=(datetime(2026, 11, 11, tzinfo=timezone.utc), date(2026, 11, 11))):
            result = self.read()
            self.assertTrue(result['snapshot']['is_latest_available'])
            self.assertEqual(result['snapshot']['temporal_status'], 'historical_snapshot')
            self.assertEqual(result['business_today'], '2026-11-11');self.assertFalse(result['actions_ready'])
            self.assertEqual((result['data_origin'], result['usage_mode']), ('REAL', 'TEST'))
            self.assertNotIn('authorization_reference', str(result))
            self.expect_error('STOCK_FUTURE_DATE', lambda: self.read(snapshot='2026-11-12'))

    def test_synthetic_reference_never_uses_computer_clock_and_future_counts_do_not_redate_it(self):
        self.add('inventory_lots', [self.lot(), self.lot(snapshot='2026-01-02')])
        with patch('apps.api.expiry_actions.business_clock', side_effect=AssertionError('Synthetic clock must not be read')):
            result = self.read()
            self.assertEqual(result['business_today'], '2026-01-01');self.assertTrue(result['actions_ready'])
            later = self.read(snapshot='2026-01-02')
            self.assertEqual(later['snapshot']['temporal_status'], 'future_scenario');self.assertFalse(later['actions_ready'])

    def test_service_rechecks_tenant_role_branch_and_read_does_not_mutate_stock(self):
        self.add('inventory_lots', [self.lot()])
        self.add('inventory_lots', [self.lot(qty='77')], org='B')
        self.assertEqual(self.read()['near_expiry'][0]['on_hand_qty'], '1.2')
        self.assertEqual(self.read(actor='Bmanager')['near_expiry'][0]['on_hand_qty'], '77')
        for role in ('admin', 'warehouse', 'analyst'):
            self.assertTrue(self.read(actor='A'+role)['actions_ready'])
        self.expect_error('ROLE_FORBIDDEN', lambda: self.read(actor='Aunknown'))
        self.expect_error('BRANCH_FORBIDDEN', lambda: self.read(branch='002'))
        tables = (Audit, Record, StockLedger, StockMovement)
        with self.factory() as db:
            before = [db.scalar(select(func.count()).select_from(table)) for table in tables]
        self.assertEqual(self.read(), self.read())
        with self.factory() as db:
            self.assertEqual(before, [db.scalar(select(func.count()).select_from(table)) for table in tables])
        with self.factory.begin() as db:
            db.get(Organization, 'A').status = 'suspended'
        self.expect_error('AUTH_REQUIRED', self.read)

    def test_http_adapter_requires_explicit_date_bounds_window_and_blocks_native(self):
        app = FastAPI()
        @app.exception_handler(StockError)
        async def failed(request, exc):
            return JSONResponse({'detail': {'code': exc.code}}, status_code=exc.status)
        def current(request: Request):
            request.state.auth = SimpleNamespace(kind=request.headers.get('x-test-kind', 'web'))
            with self.factory() as db:
                return deepcopy(db.get(User, 'Amanager'))
        def get_db():
            with self.factory() as db:
                yield db
        register_expiry_action_routes(app, current=current, get_db=get_db, roles=lambda *args: None, branch_access=lambda *args: None)
        with TestClient(app) as client:
            route = '/api/v1/expiry-actions?branch_id=001&snapshot_date=2026-01-01'
            self.assertEqual(client.get(route).status_code, 200)
            self.assertEqual(client.get(route, headers={'x-test-kind': 'native'}).status_code, 403)
            self.assertEqual(client.get(route.replace('branch_id=001', 'branch_id=002')).status_code, 403)
            self.assertEqual(client.get(route+'&window_days=15').status_code, 422)
            self.assertEqual(client.get('/api/v1/expiry-actions?branch_id=001').status_code, 422)


if __name__ == '__main__':
    unittest.main()
