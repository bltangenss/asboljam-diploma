"""Issued forecasts against a frozen seven-day rule on fully artificial service days."""

import unittest
from copy import deepcopy
from datetime import datetime
from decimal import Decimal
from unittest.mock import patch
from zoneinfo import ZoneInfo

import test_day_finalization as service

from apps.api.db import Forecast, Job, Organization, OrganizationSource
from apps.api.importing import insert_rows
from apps.api.weekly_baseline import observed, summarize
from apps.worker.main import inline_calculation, run_once

WEEK = '2026-05-28'
TARGET = '2026-06-04'
ROUTE = '/api/v1/forecast-review/weekly-baseline'


class IssuedWeeklyBaselineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        service.DayFinalizationTests.setUpClass()

    def setUp(self):
        self.case = case = service.DayFinalizationTests()
        self.addCleanup(case.doCleanups)
        case.setUp()

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return case.instant.astimezone(tz) if tz else case.instant.replace(tzinfo=None)

        self.enterContext(patch('apps.api.db.datetime', Clock))
        self.enterContext(
            patch(
                'apps.api.weekly_baseline.business_clock',
                side_effect=lambda context: (
                    case.instant,
                    case.instant.astimezone(ZoneInfo(context['timezone'])).date(),
                ),
            )
        )

    def at(self, day):
        self.case.instant = datetime.fromisoformat(day + 'T15:00:00+00:00')

    def close(self, day, units):
        self.case.draft(day=day, units=units)
        result = self.case.close(day=day)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()['finalization']['id']

    def issue(self, *, signed=True, baseline=9, prior_stockout=False, history_window=None):
        case = self.case
        self.at(WEEK)
        if prior_stockout:
            self.close_stockout(WEEK)
        elif signed:
            self.close(WEEK, baseline)
        with case.factory() as db:
            history = [r for r in case.rows['daily_sales'] if not signed or r['date'] != WEEK]
            if history_window:
                history.append(dict(history[0], date='2025-12-11'))
            insert_rows(db, 'fixture', 'daily_sales', history)
            db.commit()
        self.at(service.DAY)
        origin_seal = self.close(service.DAY, 17)
        response = case.client.post(
            '/api/v1/forecasts',
            json={
                'branch_id': service.BRANCH,
                'model': 'seasonal_naive_7',
                'origin': service.DAY,
                'expected_finalization_id': origin_seal,
                **({'history_window': history_window} if history_window else {}),
            },
        )
        self.assertEqual(response.status_code, 202, response.text)
        self.run_id = response.json()['run_id']
        self.assertTrue(run_once(case.factory, calculator=inline_calculation))
        with case.factory() as db:
            job = db.get(Job, self.run_id)
            self.assertEqual(job.status, 'succeeded', job.error)
            self.forecast_id = job.result_id
            self.assertEqual(
                {r['business_date'] for r in job.snapshot['input_lineage']['day_finalizations']},
                {service.DAY, WEEK} if signed else {service.DAY},
            )
        self.at(TARGET)

    def close_stockout(self, day):
        draft = self.case.command(
            '',
            {
                'branch_id': service.BRANCH,
                'business_date': day,
                'expected_version': 0,
                'is_open': 1,
                'lines': [
                    {
                        'meal_id': 'test-meal',
                        'state': 'sold',
                        'units_sold': 14,
                        'available_portions': 14,
                        'stockout_flag': 1,
                        'stockout_time': '13:15',
                        'promo': 0,
                        'price_kzt': '1500',
                    }
                ],
            },
            method='PUT',
        )
        self.assertEqual(draft.status_code, 200, draft.text)
        closed = self.case.close(day=day)
        self.assertEqual(closed.status_code, 200, closed.text)

    def read(self, **extra):
        response = self.case.client.get(
            ROUTE, params={'branch_id': service.BRANCH, 'end_date': TARGET, 'days': 1, **extra}
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_issued_worker_to_signed_target_keeps_original_week_after_its_correction(self):
        self.issue()
        self.assertEqual(self.read()['days'][0]['reason'], 'target_not_confirmed')
        self.close(TARGET, 12)
        counts = self.case.counts()
        result = self.read()
        self.assertEqual(result['mode'], 'prospective')
        self.assertEqual(result['usage_mode'], 'TEST')
        self.assertNotIn('authorization_reference', repr(result))
        self.assertEqual(result['days'][0]['forecast_id'], self.forecast_id)
        self.assertEqual(result['days'][0]['issued_at'], service.DAY + 'T15:00:00+00:00')
        pair = result['days'][0]['rows'][0]
        self.assertEqual((pair['actual_units'], pair['baseline_units'], pair['model_point']), (12, 9, 9))
        self.assertEqual(
            result['summary'],
            {
                'pairs': 1,
                'meal_count': 1,
                'day_count': 1,
                'model_mae': 3,
                'baseline_mae': 3,
                'mae_difference': 0,
                'model_better_days': 0,
                'baseline_better_days': 0,
                'tied_days': 1,
            },
        )
        self.assertEqual(self.case.counts(), counts)
        reopened = self.case.command(
            '/reopen',
            {
                'branch_id': service.BRANCH,
                'business_date': WEEK,
                'expected_version': 2,
                'reason': 'Rechecking generated test counts',
            },
        )
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.case.draft(day=WEEK, version=3, units=33)
        corrected = self.case.close(
            day=WEEK, version=4, declaration=None, reason='Corrected generated sale'
        )
        self.assertEqual(corrected.status_code, 200, corrected.text)
        self.assertEqual(self.read(), result)
        reopened = self.case.command(
            '/reopen',
            {
                'branch_id': service.BRANCH,
                'business_date': TARGET,
                'expected_version': 2,
                'reason': 'Unconfirm generated target',
            },
        )
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(self.read()['days'][0]['reason'], 'target_not_confirmed')

    def test_unattested_history_does_not_qualify_under_current_mapping(self):
        self.issue(signed=False)
        self.close(TARGET, 15)
        result = self.read()
        self.assertEqual(result['status'], 'no_pairs')
        self.assertEqual(
            result['days'][0]['exclusions'], [{'meal_id': 'test-meal', 'reason': 'baseline_unverified'}]
        )
        self.assertIsNone(result['summary']['model_mae'])
        self.assertIsNone(result['summary']['mae_difference'])

    def test_late_publication_scope_and_unverified_inputs_fail_closed(self):
        self.issue(baseline=0)
        self.close(TARGET, 0)
        self.assertEqual(self.read()['days'][0]['rows'][0]['baseline_units'], 0)
        with self.case.factory() as db:
            job = db.get(Job, self.run_id)
            original = deepcopy(job.snapshot)
            modified = deepcopy(original)
            next(r for r in modified['sales'] if r['date'] == WEEK)['stockout_flag'] = 1
            job.snapshot = modified
            db.commit()
        self.assertEqual(self.read()['days'][0]['exclusions'][0]['reason'], 'baseline_unverified')
        with self.case.factory() as db:
            job = db.get(Job, self.run_id)
            job.snapshot = original
            forecast = db.get(Forecast, self.forecast_id)
            created = forecast.created_at
            forecast.created_at = service.DAY + 'T19:00:00+00:00'  # exactly midnight in the branch
            db.commit()
        self.assertEqual(self.read()['days'][0]['reason'], 'forecast_not_prior')
        with self.case.factory() as db:
            db.get(Forecast, self.forecast_id).created_at = created
            db.get(OrganizationSource, 'fixture').mapping_version = 'another-test-map'
            db.commit()
        rotated = self.read()
        self.assertEqual(rotated['summary']['pairs'], 0)
        self.assertIsNone(rotated['days'][0]['forecast_id'])
        self.assertEqual(rotated['source']['mapping_version'], 'another-test-map')

    def test_censored_dates_are_removed_with_the_side_named(self):
        self.issue(prior_stockout=True)
        self.close(TARGET, 7)
        prior = self.read()
        self.assertEqual(
            prior['days'][0]['exclusions'], [{'meal_id': 'test-meal', 'reason': 'baseline_stockout'}]
        )
        self.assertIsNone(prior['summary']['baseline_mae'])
        reopened = self.case.command(
            '/reopen',
            {
                'branch_id': service.BRANCH,
                'business_date': TARGET,
                'expected_version': 2,
                'reason': 'Confirm generated stockout',
            },
        )
        self.assertEqual(reopened.status_code, 200, reopened.text)
        draft = self.case.command(
            '',
            {
                'branch_id': service.BRANCH,
                'business_date': TARGET,
                'expected_version': 3,
                'is_open': 1,
                'lines': [
                    {
                        'meal_id': 'test-meal',
                        'state': 'sold',
                        'units_sold': 7,
                        'available_portions': 7,
                        'stockout_flag': 1,
                        'stockout_time': '14:20',
                        'promo': 0,
                        'price_kzt': '1500',
                    }
                ],
            },
            method='PUT',
        )
        self.assertEqual(draft.status_code, 200, draft.text)
        closed = self.case.close(day=TARGET, version=4, reason='Recorded stockout after correction')
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertEqual(
            self.read()['days'][0]['exclusions'], [{'meal_id': 'test-meal', 'reason': 'target_stockout'}]
        )

    def test_explicit_continuous_tail_uses_only_the_forecasts_saved_selection(self):
        self.issue(history_window='continuous_tail')
        self.close(TARGET, 10)
        result = self.read()
        self.assertEqual(result['days'][0]['rows'][0]['baseline_units'], 9)
        with self.case.factory() as db:
            forecast = db.get(Forecast, self.forecast_id)
            data = deepcopy(forecast.result)
            data['metadata'].pop('history_window')
            forecast.result = data
            db.commit()
        self.assertEqual(self.read()['days'][0]['reason'], 'snapshot_unverified')

    def test_calendar_range_roles_and_isolation(self):
        self.at(TARGET)
        result = self.read(days=3)
        self.assertEqual([d['date'] for d in result['days']], ['2026-06-02', service.DAY, TARGET])
        self.assertEqual(result['exclusions'], [{'reason': 'no_forecast', 'days': 3, 'meal_days': 0}])
        for q in ({'days': 29}, {'end_date': '2026-06-05'}, {'end_date': '0001-01-01'}):
            response = self.case.client.get(ROUTE, params={'branch_id': service.BRANCH, **q})
            self.assertEqual(response.status_code, 422, response.text)
        denied = self.case.login('other@service.test').get(ROUTE, params={'branch_id': service.BRANCH})
        self.assertEqual(denied.status_code, 403, denied.text)
        allowed = self.case.login('analyst@service.test').get(
            ROUTE, params={'branch_id': service.BRANCH}
        )
        self.assertEqual(allowed.status_code, 200, allowed.text)

    def test_migrated_demo_without_timezone_uses_utc_and_no_prospective_claim(self):
        with self.case.factory() as db:
            org = db.get(Organization, 'fixture')
            org.data_policy = 'synthetic_only'
            org.timezone = None
            db.commit()
        result = self.read(end_date='2026-01-01')
        self.assertEqual(
            (result['mode'], result['timezone'], result['source']), ('synthetic_replay', 'UTC', None)
        )
        self.assertEqual(result['summary']['day_count'], 0)

    def test_pairing_counts_dish_days_and_compares_daily_errors_on_identical_rows(self):
        def day(*values):
            return {
                'reason': None,
                'exclusions': [],
                'rows': [
                    {
                        'meal_id': meal,
                        'model_absolute_error': Decimal(str(model)),
                        'baseline_absolute_error': baseline,
                    }
                    for meal, model, baseline in values
                ],
            }

        summary, _ = summarize([day(('a', 1.25, 2), ('b', 4, 3)), day(('a', 1, 1)), day(('a', 0, 2))])
        self.assertEqual((summary['pairs'], summary['day_count'], summary['meal_count']), (4, 3, 2))
        self.assertEqual(
            (summary['model_better_days'], summary['baseline_better_days'], summary['tied_days']),
            (1, 1, 1),
        )
        self.assertEqual(summary['mae_difference'], -0.4375)
        valid = {'units_sold': 0, 'is_open': 1, 'stockout_flag': 0, 'available_portions': 5}
        for side in ('target', 'baseline'):
            self.assertEqual(observed(valid, side), (0, None))
            for patch_row, reason in (
                ({'stockout_flag': 1}, 'stockout'),
                ({'available_portions': 0}, 'not_offered'),
                ({'is_open': 0, 'available_portions': 0}, 'not_offered'),
                ({'is_open': 0}, 'unverified'),
                ({'stockout_flag': None}, 'unverified'),
            ):
                self.assertEqual(observed(valid | patch_row, side), (None, side + '_' + reason))
