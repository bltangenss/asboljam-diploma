"""Historical notes carry the revision a manager could have read before service."""

import unittest
from copy import deepcopy
from datetime import date
from unittest.mock import patch
from uuid import uuid4

import test_forecast_review as fixture
from sqlalchemy import select

from apps.api.data_policy import policy_context
from apps.api.db import Job, OrganizationSource, Record


class DebriefTemporalTests(unittest.TestCase):
    forecast = fixture.ForecastReviewTests.forecast
    close = fixture.ForecastReviewTests.close
    http_client = fixture.ForecastReviewTests.http_client

    def setUp(self):
        fixture.ForecastReviewTests.setUp(self)
        clock = patch(
            'apps.api.forecast_debrief.business_clock', return_value=(None, date(2026, 10, 20))
        )
        clock.start()
        self.addCleanup(clock.stop)
        self.result = self.forecast()
        self.result.result = dict(
            self.result.result,
            execution_context={
                **self.result.result['execution_context'],
                'source': policy_context(self.db, 'one')['source'],
            },
        )
        self.db.commit()
        self.closure = self.close(stockout=True)
        self.client = self.http_client()

    def report(self, day):
        response = self.client.get(
            '/api/v1/forecast-debrief',
            params={
                'branch_id': '1',
                'business_date': day,
                'meal_id': '1',
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def note(self, stamp, version, classification='observation'):
        evidence = self.report(fixture.DAY)
        body = {
            'branch_id': '1',
            'business_date': fixture.DAY,
            'meal_id': '1',
            'category': 'queue',
            'classification': classification,
            'text': f'Measured note revision {version + 1}',
            'expected_version': version,
            'expected_evidence_fingerprint': evidence['evidence_fingerprint'],
        }
        if version:
            body['revision_reason'] = 'Checked the service-day log'
        with patch('apps.api.forecast_debrief.now', return_value=stamp):
            response = self.client.post(
                '/api/v1/forecast-debrief', json=body, headers={'Idempotency-Key': uuid4().hex}
            )
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()['note']

    def test_previous_week_uses_branch_midnight_and_only_revisions_strictly_before_it(self):
        first = self.note('2026-10-07T18:59:59.999999+00:00', 0)
        self.note('2026-10-07T19:00:00+00:00', 1)
        last = self.note('2026-10-07T19:00:00.000001+00:00', 2)
        hypothesis = self.note('2026-10-07T19:00:00+00:00', 0, 'hypothesis')
        response = self.report('2026-10-08')
        self.assertEqual(response['timezone'], 'Asia/Qyzylorda')
        grouped = {x['latest']['classification']: x for x in response['previous']}
        self.assertEqual(grouped['observation']['known_before_target']['id'], first['id'])
        self.assertEqual(grouped['observation']['latest']['id'], last['id'])
        self.assertEqual(grouped['hypothesis']['latest']['id'], hypothesis['id'])
        self.assertIsNone(grouped['hypothesis']['known_before_target'])
        self.assertEqual(self.report('2026-10-09')['previous'], [])
        self.assertEqual(self.report('2026-12-03')['previous'], [])

    def test_revised_fact_and_reclassified_forecast_do_not_rewrite_original_observation(self):
        first = self.note('2026-10-02T10:20:00+00:00', 0)
        self.assertEqual(first['evidence']['actual_units'], 12)
        self.assertEqual(first['evidence']['forecast_kind'], 'prospective')
        self.db.get(Job, 'forecast').finished_at = fixture.LATE
        record = self.db.scalar(
            select(Record).where(Record.kind == 'daily_sales', Record.data['meal_id'].as_string() == '1')
        )
        record.data = dict(record.data, units_sold=13)
        lines = deepcopy(self.closure.lines)
        lines[0]['units_sold'] = 13
        self.closure.lines = lines
        self.closure.version += 1
        self.db.commit()
        actual = self.report(fixture.DAY)
        self.assertEqual(actual['evidence']['forecast_kind'], 'historical')
        self.assertEqual(actual['unavailable_reason'], 'no_prior_forecast')
        self.assertFalse(actual['can_record'])
        original = actual['notes'][0]
        self.assertEqual(original['evidence'], first['evidence'])
        self.assertEqual(original['fact_state'], 'changed')
        self.assertTrue(original['forecast_changed'])
        self.assertTrue(original['closure_changed'])
        history = self.report('2026-10-08')['previous'][0]
        self.assertEqual(history['known_before_target']['evidence'], first['evidence'])
        self.assertEqual(history['latest']['fact_state'], 'changed')

    def test_source_rotation_never_inherits_the_old_forecast_or_previous_private_notes(self):
        self.note('2026-10-02T10:20:00+00:00', 0)
        self.assertTrue(self.report(fixture.DAY)['can_record'])
        self.db.get(OrganizationSource, 'one').mapping_version = 'new-source-map'
        self.db.commit()
        for expected in ('changed', 'unverified'):
            view = self.report(fixture.DAY)
            self.assertEqual(view['evidence']['forecast_source_status'], expected)
            self.assertFalse(view['can_record'])
            self.assertEqual(view['unavailable_reason'], 'forecast_source_unverified')
            self.assertEqual(view['notes'], [])
            self.assertEqual(self.report('2026-10-08')['previous'], [])
            self.assertNotIn('private-test-reference', str(view))
            rejected = self.client.post(
                '/api/v1/forecast-debrief',
                json={
                    'branch_id': '1',
                    'business_date': fixture.DAY,
                    'meal_id': '1',
                    'classification': 'hypothesis',
                    'category': 'other',
                    'text': 'Current source only',
                    'expected_version': 0,
                    'expected_evidence_fingerprint': view['evidence_fingerprint'],
                },
                headers={'Idempotency-Key': uuid4().hex},
            )
            self.assertEqual(rejected.status_code, 409, rejected.text)
            if expected == 'changed':
                execution = dict(self.result.result['execution_context'])
                del execution['source']
                self.result.result = dict(self.result.result, execution_context=execution)
                self.db.commit()
