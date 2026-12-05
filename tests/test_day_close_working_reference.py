"""Day close reads a single verified working choice. Drafts, quantities and facts stay separate."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import unittest
from unittest.mock import patch
import uuid

from sqlalchemy import event, select

from apps.api import day_close
from apps.api.db import Organization, ProductionPlan, Record, WorkingPlanSelection
from apps.api.importing import insert_rows
import test_stock_api as fixture


class DayCloseWorkingReferenceTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    forecast = fixture.StockApiTests.forecast
    branch = '001'
    day = '2026-01-01'

    def variant(self, name, portions):
        response = self.client().post('/api/v1/production-plans', json={
            'branch_id': self.branch, 'forecast_id': 'forecast', 'name': name, 'reason': 'Lunch preparation',
            'portions': [{'meal_id': '01', 'portions': portions}],
        }, headers={'Idempotency-Key': uuid.uuid4().hex})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()['id']

    def choose(self, plan_id, expected=0):
        response = self.client().post('/api/v1/working-plan', json={
            'branch_id': self.branch, 'production_plan_id': plan_id, 'expected_version': expected,
            'reason_code': 'kitchen_capacity', 'reason': 'Kitchen manager confirmed',
        }, headers={'Idempotency-Key': uuid.uuid4().hex})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()['selection']

    def read(self, actor='Amanager', **params):
        response = self.client(actor).get('/api/v1/day-close', params={
            'branch_id': self.branch, 'business_date': self.day, **params})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def assert_unavailable(self, document, choice=None):
        expected = dict(selection_id=choice['id'] if choice else None, selection_version=choice['version'] if choice else None,
                        production_plan_id=None, plan_name=None, freshness='unknown',
                        reason='plan_unverified' if choice else 'no_working_plan')
        self.assertEqual(document['plan_reference'], expected)
        self.assertIsNone(document['production_plan_id'])
        self.assertTrue(all(meal['reference']['planned_portions'] is None for meal in document['meals']))

    def test_only_explicit_selections_supply_portions_and_zero_is_preserved(self):
        self.forecast()
        first = self.variant('Lunch A', 12)
        no_choice = self.read()
        self.assert_unavailable(no_choice)
        self.assertEqual(no_choice['meals'][0]['reference']['previous_day_units_sold'], 4)
        a = self.choose(first)
        second = self.variant('Lunch B', 0)
        current = self.read()
        self.assertEqual(current['plan_reference'], dict(selection_id=a['id'], selection_version=1,
            production_plan_id=first, plan_name='Lunch A', freshness='unchanged', reason=None))
        self.assertEqual(current['production_plan_id'], first)
        self.assertEqual(current['meals'][0]['reference'], {'previous_day_units_sold': 4, 'planned_portions': 12})
        saved = self.client().put('/api/v1/day-close', json={
            'branch_id': self.branch, 'business_date': self.day, 'expected_version': 0, 'is_open': 1,
            'lines': [{'meal_id': '01', 'state': 'sold', 'units_sold': 3}],
        }, headers={'Idempotency-Key': 'day-close-fact'})
        self.assertEqual(saved.status_code, 200, saved.text)
        b = self.choose(second, expected=1)
        current = self.read()
        self.assertEqual(current['plan_reference'], dict(selection_id=b['id'], selection_version=2,
            production_plan_id=second, plan_name='Lunch B', freshness='unchanged', reason=None))
        meal = current['meals'][0]
        self.assertEqual(meal['reference'], {'previous_day_units_sold': 4, 'planned_portions': 0})
        self.assertEqual(meal['entry'], saved.json()['meals'][0]['entry'])
        self.assertIsNone(meal['recorded'])
        replay = self.client().send(saved.request)
        self.assertEqual(replay.json(), saved.json())

    def test_correcting_previous_sales_hides_stale_estimate_and_keeps_corrected_sale(self):
        self.forecast()
        chosen = self.choose(self.variant('Morning batch', 12))
        with self.factory.begin() as db:
            row = db.scalar(select(Record).filter_by(organization_id='A', kind='daily_sales'))
            row.data = dict(row.data, units_sold=6, available_portions=6)
        current = self.read()
        self.assertEqual(current['plan_reference'], dict(selection_id=chosen['id'], selection_version=1,
            production_plan_id=chosen['production_plan_id'], plan_name='Morning batch', freshness='changed', reason='plan_changed'))
        self.assertEqual(current['meals'][0]['reference'], {'previous_day_units_sold': 6, 'planned_portions': None})
        self.assertIsNone(current['meals'][0]['entry'])

    def test_scope_source_and_forecast_binding_fail_closed_without_falling_back(self):
        self.forecast()
        first = self.choose(self.variant('Earlier choice', 7))
        second = self.choose(self.variant('Latest choice', 11), expected=first['version'])
        self.assert_unavailable(self.read('Bmanager'))
        self.assert_unavailable(self.read(business_date='2025-12-31'))
        forbidden = self.client().get('/api/v1/day-close', params={'branch_id': 'other', 'business_date': self.day})
        self.assertEqual(forbidden.status_code, 403)
        for field, bad_value in (('organization_id', 'B'), ('branch_id', 'other'), ('target_date', '2025-12-31'),
                                 ('forecast_sha256', 'invalid'), ('input_lineage', {})):
            with self.subTest(field=field):
                with self.factory.begin() as db:
                    plan = db.get(ProductionPlan, second['production_plan_id'])
                    original = getattr(plan, field)
                    setattr(plan, field, bad_value)
                document = self.read()
                self.assert_unavailable(document, second)
                self.assertEqual(document['meals'][0]['reference']['previous_day_units_sold'], 4)
                with self.factory.begin() as db:
                    setattr(db.get(ProductionPlan, second['production_plan_id']), field, original)
        with self.factory.begin() as db:
            db.get(WorkingPlanSelection, second['id']).usage_mode = 'PILOT'
        self.assert_unavailable(self.read(), second)
        with self.factory.begin() as db:
            db.get(WorkingPlanSelection, second['id']).usage_mode = 'DEMO'
            db.get(Organization, 'A').timezone = 'Asia/Almaty'
        self.assert_unavailable(self.read(), second)

    def test_many_menu_items_use_the_same_number_of_queries_as_one(self):
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'meals', [dict(meal_id=str(index), meal_name=f'Meal {index}',
                base_price_kzt='100', data_origin='SYNTHETIC') for index in range(2, 42)])
        self.forecast()
        self.choose(self.variant('Batch', 10))
        queries = []
        def count_select(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith('SELECT'):
                queries.append(statement)
        engine = self.app.state.engine
        event.listen(engine, 'before_cursor_execute', count_select)
        self.addCleanup(event.remove, engine, 'before_cursor_execute', count_select)
        real_menu = day_close._menu
        with patch.object(day_close, '_menu', side_effect=lambda *args: real_menu(*args)[:1]):
            one = self.read()
        self.assertEqual(len(one['meals']), 1)
        count = len(queries)
        queries.clear()
        many = self.read()
        self.assertEqual(len(many['meals']), 41)
        self.assertEqual(len(queries), count)
        self.assertEqual(many['meals'][0]['reference']['planned_portions'], 10)
        self.assertTrue(all(row['reference']['planned_portions'] is None for row in many['meals'][1:]))

    def test_reader_keeps_one_selection_version_during_a_concurrent_replacement(self):
        self.forecast()
        a = self.choose(self.variant('Lunch A', 20))
        alternative = self.variant('Lunch B', 9)
        self.client('Aanalyst')
        entered, resume = Event(), Event()
        original_reference = day_close.current_plan_reference
        def pause(*args):
            entered.set()
            if not resume.wait(15):
                raise RuntimeError('Concurrent selection did not finish')
            return original_reference(*args)
        with patch.object(day_close, 'current_plan_reference', side_effect=pause), ThreadPoolExecutor() as pool:
            pending = pool.submit(self.read, 'Aanalyst')
            try:
                self.assertTrue(entered.wait(15))
                b = self.choose(alternative, expected=1)
            finally:
                resume.set()
            read_before = pending.result()
        self.assertEqual(read_before['plan_reference']['selection_id'], a['id'])
        self.assertEqual(read_before['meals'][0]['reference']['planned_portions'], 20)
        read_after = self.read('Aanalyst')
        self.assertEqual(read_after['plan_reference']['selection_id'], b['id'])
        self.assertEqual(read_after['meals'][0]['reference']['planned_portions'], 9)
