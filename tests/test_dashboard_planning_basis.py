"""Today must route through its date and the kitchen's decision while retaining history separately."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from threading import Event
import unittest
from unittest.mock import patch

from sqlalchemy import select

from apps.api import dashboard_planning
from apps.api.data_policy import execution_context
from apps.api.db import Forecast, Organization, OrganizationSource, Plan, ProductionPlan, Record, User
from apps.api.importing import insert_rows, rows_for
from apps.api.lineage import capture_lineage
import test_working_plan as fixture


class DashboardPlanningTests(unittest.TestCase):
    setUpClass = classmethod(fixture.WorkingPlanTests.setUpClass.__func__)
    setUp = fixture.WorkingPlanTests.setUp
    client = fixture.WorkingPlanTests.client
    compute_forecast = fixture.WorkingPlanTests.compute_forecast
    correct_sale = fixture.WorkingPlanTests.correct_sale
    payload = fixture.WorkingPlanTests.payload
    save = fixture.WorkingPlanTests.save
    enqueue = fixture.WorkingPlanTests.enqueue
    calculate = fixture.WorkingPlanTests.calculate
    choose = fixture.WorkingPlanTests.choose
    target = '2026-01-01'

    def day(self, client, target=None):
        response = client.get('/api/v1/dashboard', params={'branch_id': '1', 'planning_target_date': target or self.target})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_explicit_working_variant_keeps_its_purchase_beyond_five_newer_documents(self):
        client = self.client()
        a = self.compute_forecast(client)
        saved = self.save(client, a, 30, name='Working lunch')
        selected = self.choose(client, saved).json()['selection']
        basis = self.day(client)['planning_basis']
        self.assertEqual((basis['demand_basis'], basis['forecast']['id'], basis['planned_portions'], basis['purchase']),
                         ('production_plan', a, 30, None))
        bound_purchase = self.calculate(client, a, saved['id'])
        approved = client.post('/api/v1/plans/' + bound_purchase['id'] + '/approve',
            json={'expected_version': 1, 'reason': 'Manager checked the exact plan', 'acknowledge_shortage': True},
            headers={'Idempotency-Key': 'planning-approval'})
        self.assertEqual(approved.status_code, 200, approved.text)
        b = self.compute_forecast(client)
        alternative = self.save(client, b, 0, name='Alternative')
        for _ in range(5):
            self.calculate(client, b, None)
        dashboard = self.day(client)
        basis = dashboard['planning_basis']
        self.assertEqual(dashboard['latest_forecast']['id'], b)
        self.assertNotIn(bound_purchase['id'], [item['id'] for item in dashboard['latest_plans']])
        self.assertEqual((basis['selection_id'], basis['selection_version'], basis['production_plan_id'], basis['plan_name']),
                         (selected['id'], 1, saved['id'], 'Working lunch'))
        self.assertEqual((basis['plan_freshness'], basis['planned_portions'], basis['reason'], basis['forecast']['id']),
                         ('unchanged', 30, None, a))
        self.assertEqual((basis['purchase']['id'], basis['purchase']['status']), (bound_purchase['id'], 'approved'))
        second = self.choose(client, alternative, expected=1).json()['selection']
        replacement = self.day(client)['planning_basis']
        self.assertEqual((replacement['selection_id'], replacement['planned_portions'], replacement['forecast']['id'],
                          replacement['purchase']), (second['id'], 0, b, None))
        self.assertEqual(client.get('/api/v1/plans/' + bound_purchase['id']).json()['status'], 'approved')

    def test_without_a_choice_only_the_forecast_based_purchase_qualifies_and_stale_purchase_is_visible(self):
        client = self.client()
        forecast = self.compute_forecast(client)
        draft = self.save(client, forecast, 80)
        purchase = self.calculate(client, forecast, None)
        manual = self.calculate(client, forecast, draft['id'])
        day = self.day(client)
        self.assertEqual(day['latest_plans'][0]['id'], manual['id'])
        default = day['planning_basis']
        self.assertEqual((default['demand_basis'], default['selection_id'], default['production_plan_id'],
                          default['planned_portions'], default['purchase']['id']),
                         ('forecast', None, None, None, purchase['id']))
        with self.factory.begin() as db:
            stock = db.scalar(select(Record).filter_by(organization_id='A', kind='inventory_lots'))
            stock.data = dict(stock.data, on_hand_qty='2')
        default = self.day(client)['planning_basis']
        self.assertEqual((default['plan_freshness'], default['purchase']['input_freshness']), ('unchanged', 'changed'))
        foreign = self.day(self.client('B'))['planning_basis']
        self.assertEqual((foreign['reason'], foreign['forecast'], foreign['purchase']), ('no_forecast', None, None))
        self.assertEqual(client.get('/api/v1/dashboard?branch_id=2&planning_target_date=' + self.target).status_code, 403)
        self.assertIsNone(client.get('/api/v1/dashboard?branch_id=1').json()['planning_basis'])

    def test_stale_or_inconsistent_choice_never_falls_back_to_another_fresh_forecast(self):
        client = self.client()
        a = self.compute_forecast(client)
        manual = self.save(client, a, 20)
        selected = self.choose(client, manual).json()['selection']
        self.correct_sale(6)
        other = self.compute_forecast(client)
        current = self.day(client)
        self.assertEqual(current['latest_forecast']['id'], other)
        stale = current['planning_basis']
        self.assertEqual((stale['selection_id'], stale['production_plan_id'], stale['plan_name']),
                         (selected['id'], manual['id'], manual['name']))
        self.assertEqual((stale['demand_basis'], stale['plan_freshness'], stale['reason']), ('unavailable', 'changed', 'plan_changed'))
        for key in ('planned_portions', 'forecast', 'purchase'):
            self.assertIsNone(stale[key])
        with self.factory.begin() as db:
            db.get(ProductionPlan, manual['id']).branch_id = '2'
        unknown = self.day(client)['planning_basis']
        self.assertEqual((unknown['selection_id'], unknown['plan_freshness'], unknown['reason']),
                         (selected['id'], 'unknown', 'plan_unverified'))
        self.assertTrue(all(unknown[key] is None for key in ('planned_portions', 'forecast', 'purchase', 'plan_name', 'production_plan_id')))

    def test_target_and_source_are_checked_independently_of_latest_creation_date(self):
        client = self.client()
        target = date.fromisoformat(self.target)
        earlier = target - timedelta(days=1)
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='test-source', mapping_version='v1',
                branch_id='1', authorization_reference='private-test-fixture', purpose='test_fixture', actor_id='operator'))
            for row in db.scalars(select(Record).filter_by(organization_id='A')):
                row.data = dict(row.data, data_origin='REAL')
            db.flush()
            sale, = rows_for(db, 'A', 'daily_sales', '1')
            insert_rows(db, 'A', 'daily_sales', [dict(sale, date=(earlier - timedelta(days=1)).isoformat())])
            for day, identifier in ((target, 'current-day'), (earlier, 'historical-rerun')):
                origin = (day - timedelta(days=1)).isoformat()
                facts = [row for row in rows_for(db, 'A', 'daily_sales', '1') if row['date'] <= origin]
                context = execution_context(db, 'A', '1', origin)
                lineage = capture_lineage(db, 'A', [dict(kind='daily_sales', branch_id='1', date_lte=origin, rows=facts)])
                db.add(Forecast(id=identifier, branch_id='1', organization_id='A', result=dict(
                    origin=origin, target_date=day.isoformat(), branch_id='1', data_origin='REAL', execution_context=context,
                    input_lineage=lineage, predictions=[dict(meal_id='1', point_forecast=2, p10=None, p50=None, p90=None)])))
                db.flush()
        current = self.day(client)
        self.assertEqual((current['latest_forecast']['id'], current['planning_basis']['forecast']['id']),
                         ('historical-rerun', 'current-day'))
        source = current['planning_basis']['public_context']
        self.assertEqual((source['organization_id'], source['branch_id'], source['data_origin'], source['usage_mode'],
                          source['source']['mapping_version']), ('A', '1', 'REAL', 'TEST', 'v1'))
        self.assertNotIn('authorization_reference', source['source'])
        earlier_view = self.day(client, earlier.isoformat())['planning_basis']
        self.assertEqual(earlier_view['forecast']['id'], 'historical-rerun')
        self.assertNotIn('authorization_reference', earlier_view['forecast']['execution_context']['source'])
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'A').mapping_version = 'v2'
        missing = self.day(client)['planning_basis']
        self.assertEqual((missing['demand_basis'], missing['reason'], missing['forecast']), ('unavailable', 'plan_unverified', None))
        self.assertEqual(missing['public_context']['source']['mapping_version'], 'v2')

    def test_purchase_and_choice_come_from_one_snapshot_during_another_managers_write(self):
        client = self.client()
        forecast = self.compute_forecast(client)
        first = self.save(client, forecast, 30)
        choice = self.choose(client, first).json()['selection']
        second = self.save(client, forecast, 70)
        with self.factory.begin() as db:
            db.add(User(id='A-reader', organization_id='A', email='a-reader@fixture.invalid', role='manager',
                        branch_ids=['1'], password_hash=db.get(User, 'A-user').password_hash))
        reader = self.client('A-reader')
        entered, resume = Event(), Event()
        original_match = dashboard_planning.matching_purchase
        def pause(*args):
            entered.set()
            if not resume.wait(15):
                raise RuntimeError('Timed out waiting for concurrent update')
            return original_match(*args)
        with patch.object(dashboard_planning, 'matching_purchase', side_effect=pause), ThreadPoolExecutor() as pool:
            pending = pool.submit(self.day, reader)
            try:
                self.assertTrue(entered.wait(15))
                self.calculate(client, forecast, first['id'])
                replacement = self.choose(client, second, expected=1).json()['selection']
            finally:
                resume.set()
            before = pending.result()['planning_basis']
        self.assertEqual((before['selection_id'], before['planned_portions'], before['purchase']), (choice['id'], 30, None))
        after = self.day(reader)['planning_basis']
        self.assertEqual((after['selection_id'], after['planned_portions'], after['purchase']), (replacement['id'], 70, None))

    def test_purchase_with_disagreeing_frozen_manual_evidence_is_not_presented_as_matching(self):
        client = self.client()
        forecast = self.compute_forecast(client)
        plan = self.save(client, forecast, 25)
        self.choose(client, plan)
        saved = self.calculate(client, forecast, plan['id'])
        with self.factory.begin() as db:
            row = db.get(Plan, saved['id'])
            evidence = dict(row.result['production_plan_evidence'], id='another-cooking-variant')
            row.result = dict(row.result, production_plan_evidence=evidence)
        basis = self.day(client)['planning_basis']
        self.assertEqual((basis['demand_basis'], basis['production_plan_id'], basis['planned_portions']),
                         ('production_plan', plan['id'], 25))
        self.assertIsNone(basis['purchase'])

    def test_planning_and_warehouse_agree_after_the_selected_forecasts_source_changes(self):
        client = self.client()
        forecast = self.compute_forecast(client)
        saved = self.save(client, forecast, 25)
        receipt = self.choose(client, saved, key='before-context-change').json()
        with self.factory.begin() as db:
            db.get(Organization, 'A').timezone = 'UTC'
        basis = self.day(client)['planning_basis']
        self.assertEqual((basis['plan_freshness'], basis['reason']), ('unknown', 'plan_unverified'))
        warehouse_read = client.get('/api/v1/working-plan', params={'branch_id': '1', 'target_date': self.target}).json()
        self.assertEqual(warehouse_read['selection_freshness'], 'unknown')
        self.assertEqual(warehouse_read['history'], receipt['history'])
        self.assertEqual(self.choose(client, saved, key='before-context-change').json(), receipt)
