"""Cold-start menu scenarios with visible abstention and past-only sales."""
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from apps.api.data_policy import policy_context
from apps.api.db import Audit, Forecast, Job, Organization, OrganizationSource, Plan, ProductionPlan, RecipeActivation, Record, User
from apps.api.importing import insert_rows
from apps.api.menu_launch import estimate_from_analogs
from apps.api.stock import fingerprint
import test_import_lineage as fixture


DAY = date(2026, 1, 1)


def sale(meal, days_before, count, **changes):
    return dict(date=(DAY - timedelta(days=days_before)).isoformat(), meal_id=meal, units_sold=count,
                available_portions=200, stockout_flag=0, is_open=1) | changes


def past_weekdays(meal, counts):
    return [sale(meal, week * 7, count) for week, count in enumerate(counts, 1)]


class MenuLaunchArithmeticTests(unittest.TestCase):
    def setUp(self):
        self.meals = {'T': 'Target', 'A': 'Analog A', 'B': 'Analog B'}
        self.recipes = {meal: {'rice': ('kg', '0.1'), 'stock': ('L', '0.2')} for meal in self.meals}
        self.history = past_weekdays('A', [0, 8, 10, 10]) + past_weekdays('B', [20, 20, 20, 20])

    def scenario(self, history=None):
        return estimate_from_analogs('T', DAY, self.meals, self.recipes,
                                     self.history if history is None else history)

    def test_dimensionless_weighting_retains_real_zero_and_limited_sales(self):
        self.recipes['B']['rice'] = ('kg', '0.2')
        self.history[1].update(stockout_flag=1, available_portions=8)
        result = self.scenario()
        first, second = result['candidates']
        self.assertEqual((first['mean_observed_sales'], first['stockout_days'], first['observation_days']), (7, 1, 4))
        self.assertEqual((second['similarity'], second['matched_ingredients']), (0.75, ['rice', 'stock']))
        # (7 + 20 * .75) / 1.75 = 12.57 portions
        self.assertEqual((result['status'], result['estimated_observed_sales'], result['observed_range']),
                         ('estimate', 13, {'min': 0, 'max': 20}))

    def test_unknown_closed_unoffered_future_and_duplicate_observations_are_not_evidence(self):
        extra = [sale('T', 1, 2), sale('T', 1, 0, is_open=0), sale('T', 84, 0), sale('T', 85, 10),
                 sale('T', 4, 2, date='2025-12-29x'), sale('A', 0, 190), sale('A', -7, 199),
                 sale('A', 1, 70), sale('A', 35, 0, available_portions=0), sale('A', 42, 0, is_open=0),
                 sale('A', 49, None), sale('A', 56, 4, available_portions=None), sale('A', 63, 140)]
        future = [dict(row, latent_demand_ORACLE_ONLY=-1, demand_multiplier=999) for row in self.history + extra]
        result = self.scenario(future)
        self.assertEqual(result, self.scenario(list(reversed(future))))
        self.assertEqual(result['own_observation_days'], 1)
        self.assertEqual(result['candidates'][0]['observation_days'], 4)
        self.assertEqual(result['estimated_observed_sales'], self.scenario()['estimated_observed_sales'])

    def test_abstains_at_each_threshold_and_keeps_observations_for_one_analog(self):
        self.history.pop()
        result = self.scenario()
        self.assertEqual(result['status'], 'single_analog')
        self.assertEqual(result['observed_range'], {'min': 0, 'max': 10})
        self.assertIsNone(result['estimated_observed_sales'])
        self.assertEqual(result['candidates'][1]['reason'], 'insufficient_weekdays')
        self.recipes['A'] = {'rice': ('L', '0.1'), 'oil': ('L', '0.2')}
        self.assertEqual(self.scenario()['status'], 'insufficient_analogs')
        self.assertEqual(self.scenario()['candidates'][1]['reason'], 'low_similarity')
        self.recipes['T']['rice'] = ('gram', '10')
        self.assertEqual(self.scenario()['status'], 'missing_recipe')
        own = [sale('T', i, 0) for i in range(1, 85)]
        self.assertEqual(self.scenario(own)['status'], 'sufficient_own_history')
        self.assertEqual(self.scenario(own[:-1])['own_observation_days'], 83)

    def test_deterministic_top_three_and_half_up_rounding(self):
        for meal in ('C', 'D'):
            self.meals[meal] = meal
            self.recipes[meal] = deepcopy(self.recipes['T'])
        history = sum((past_weekdays(meal, [1, 2, 1, 2]) for meal in 'ABCD'), [])
        result = self.scenario(history)
        self.assertEqual([c['meal_id'] for c in result['candidates'] if c['eligible']], ['A', 'B', 'C'])
        self.assertEqual(result['candidates'][-1]['reason'], 'outside_top_three')
        self.assertEqual(result['estimated_observed_sales'], 2)


class MenuLaunchAPITests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    client = fixture.ImportLineageTests.client
    path = '/api/v1/menu-launch'

    def setUp(self):
        fixture.ImportLineageTests.setUp(self)
        with self.factory.begin() as db:
            for kind, rows in {
                'meals': [dict(meal_id=meal, meal_name=meal) for meal in ('target', 'other')],
                'recipes': [dict(meal_id=meal, ingredient_id='1', net_qty_per_portion='0.1', recipe_version='v1')
                            for meal in ('target', 'other')],
                'daily_sales': [dict(row, branch_id='1') for row in
                                past_weekdays('1', [4, 8, 6, 6]) + past_weekdays('other', [4, 8, 6, 6])]
                               + [dict(row, branch_id='2') for row in past_weekdays('1', [199] * 8)],
            }.items():
                insert_rows(db, 'A', kind, [dict(row, data_origin='SYNTHETIC') for row in rows])

    def read(self, client, **changes):
        return client.get(self.path, params=dict(branch_id='1', meal_id='target', target_date=DAY.isoformat()) | changes)

    def counts(self):
        with self.factory() as db:
            return [db.scalar(select(func.count()).select_from(model))
                    for model in (Record, Audit, Forecast, ProductionPlan, Plan, Job, RecipeActivation)]

    def activate(self, db, meal, effective, *, quantity='0.1', when='2025-12-01T10:00:00+00:00'):
        version = effective
        rows = [dict(ingredient_id='1', unit='kg', net_qty_per_portion=quantity)]
        record = RecipeActivation(id=meal + effective, organization_id='A', branch_id='1', meal_id=meal,
            sequence=int(effective[-2:]), recipe_version=version, effective_date=effective, rows=rows,
            snapshot_sha256=fingerprint(rows), data_context=policy_context(db, 'A'), reason='fixture',
            actor_id='A-user', created_at=when)
        db.add(record)
        return record

    def test_read_only_http_scope_role_foreign_target_and_demo_calendar(self):
        c = self.client()
        before = self.counts()
        response = self.read(c)
        self.assertEqual(response.status_code, 200, response.text)
        row = response.json()
        self.assertEqual((row['data_origin'], row['usage_mode'], row['scenario_date']), ('SYNTHETIC', 'DEMO', DAY.isoformat()))
        self.assertEqual((row['estimated_observed_sales'], row['recipe_source'], row['own_observation_days']),
                         (6, 'canonical_csv', 0))
        self.assertEqual(before, self.counts())
        self.assertEqual(self.read(self.client('B')).status_code, 404)
        self.assertEqual(self.read(c, branch_id='2').status_code, 403)
        self.assertEqual(self.read(c, target_date='2026-02-30').status_code, 422)
        self.assertEqual(self.read(c, target_date='2025-12-31').status_code, 422)
        with TestClient(self.app) as anonymous:
            self.assertEqual(self.read(anonymous).status_code, 401)
        with self.factory.begin() as db:
            db.get(User, 'A-user').role = 'analyst'
        self.assertEqual(self.read(c).status_code, 200)
        with self.factory.begin() as db:
            db.get(User, 'A-user').role = 'guest'
        self.assertEqual(self.read(c).status_code, 403)

    def test_dated_recipe_uses_latest_eligible_version_without_csv_fallback(self):
        c = self.client()
        with self.factory.begin() as db:
            self.activate(db, '1', '2025-12-02')
            self.activate(db, 'target', '2026-02-04')
        self.assertEqual(self.read(c).json()['status'], 'missing_recipe')
        with self.factory.begin() as db:
            self.activate(db, 'target', '2025-12-03')
            self.activate(db, 'other', '2025-12-03', quantity='0.002')
        row = self.read(c).json()
        self.assertEqual((row['status'], row['recipe_source']), ('single_analog', 'dated_activations'))
        self.assertIsNone(row['estimated_observed_sales'])
        with self.factory.begin() as db:
            db.get(RecipeActivation, '12025-12-02').snapshot_sha256 = 'x' * 64
        self.assertEqual(self.read(c).status_code, 409)

    def test_real_retrospective_excludes_later_recorded_activations_and_future_dates(self):
        c = self.client()
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='generated-test', mapping_version='v1',
                branch_id='1', authorization_reference='fixture', purpose='test_fixture', actor_id='A-user'))
            for rec in db.scalars(select(Record).where(Record.organization_id == 'A', Record.branch_id != '2')):
                rec.data = dict(rec.data, data_origin='REAL')
            for rec in db.scalars(select(Record).where(Record.organization_id == 'A', Record.branch_id.is_(None))):
                rec.data = dict(rec.data, data_origin='REAL')
            self.activate(db, '1', '2025-12-02')
            self.activate(db, 'other', '2025-12-03')
            self.activate(db, 'target', '2025-12-04', when='2026-01-01T00:00:01+00:00')
        now = datetime(2026, 1, 2, 13, tzinfo=timezone.utc)
        with patch('apps.api.menu_launch.business_clock', return_value=(now, now.date())):
            response = self.read(c)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['status'], 'missing_recipe')
            self.assertIsNone(response.json()['scenario_date'])
            self.assertEqual(self.read(c, target_date='2026-01-04').status_code, 422)

    def test_ambiguous_csv_recipe_and_wrong_source_are_explicit(self):
        c = self.client()
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'recipes', [dict(meal_id='target', ingredient_id='1', recipe_version='v2',
                                                 net_qty_per_portion='0.2', data_origin='SYNTHETIC')])
        self.assertEqual(self.read(c).json()['status'], 'missing_recipe')
        with self.factory.begin() as db:
            rec = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == 'recipes'))
            rec.data = dict(rec.data, data_origin='REAL')
        self.assertEqual(self.read(c).status_code, 409)
