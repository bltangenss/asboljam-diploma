"""Generated TEST evidence: close tonight, forecast tomorrow, fence corrections."""
from copy import deepcopy
from datetime import timedelta
import unittest
import uuid

from apps.api import data_policy
from apps.api.db import Forecast, Job, User
from apps.api.importing import insert_rows
from apps.api.lineage import input_freshness
from apps.worker import main as worker
import test_day_finalization as fixture


class RealEveningExecutionTests(unittest.TestCase):
    setUpClass = classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    login = fixture.DayFinalizationTests.login
    command = fixture.DayFinalizationTests.command
    draft = fixture.DayFinalizationTests.draft
    close = fixture.DayFinalizationTests.close
    finish = fixture.DayFinalizationTests.finish

    def setUp(self):
        fixture.DayFinalizationTests.setUp(self)
        with self.factory() as db:
            for kind in ('daily_sales', 'ingredients', 'recipes', 'suppliers', 'supplier_offers', 'inventory_lots'):
                insert_rows(db, 'fixture', kind, self.rows[kind])
            db.commit()

    def queue(self, proof=None, *, origin=fixture.DAY, expect=202):
        body = dict(branch_id=fixture.BRANCH, origin=origin, model='seasonal_naive_7')
        if proof is not None:
            body['expected_finalization_id'] = proof
        response = self.client.post('/api/v1/forecasts', json=body)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def reopen(self, *, day=fixture.DAY, version=2):
        response = self.command('/reopen', dict(branch_id=fixture.BRANCH, business_date=day,
            expected_version=version, reason='Correct counted service facts'))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def complete_forecast(self):
        closed = self.finish()
        job_id = self.queue(closed['finalization']['id'])['run_id']
        self.assertTrue(worker.run_once(self.factory, calculator=worker.inline_calculation))
        with self.factory() as db:
            job = db.get(Job, job_id)
            self.assertEqual(job.status, 'succeeded', job.error)
            result = deepcopy(db.get(Forecast, job_id).result)
        return job_id, result

    def test_today_requires_matching_proof_and_tomorrow_stays_forbidden(self):
        self.queue(expect=422)
        closed = self.finish()
        self.assertEqual(self.queue(expect=409)['detail']['code'], 'DAY_FINALIZATION_REQUIRED')
        self.assertEqual(self.queue('outdated-proof', expect=409)['detail']['code'], 'DAY_FINALIZATION_CHANGED')
        self.queue(closed['finalization']['id'], origin='2026-06-04', expect=422)
        self.queue(closed['finalization']['id'])

    def test_real_forecast_preserves_complete_contract_and_public_redaction(self):
        job_id, result = self.complete_forecast()
        self.assertEqual(result['target_date'], '2026-06-04')
        self.assertEqual(result['execution_context']['version'], 'execution-v2')
        self.assertEqual(result['execution_context']['usage_mode'], 'TEST')
        self.assertEqual(result['input_lineage']['day_finalization'], result['execution_context']['finalization'])
        self.assertEqual(len(result['input_lineage']['day_finalizations']), 1)
        self.assertIsNone(result['predictions'][0]['p90'])
        response = self.client.get('/api/v1/forecasts/' + job_id)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['input_freshness'], 'unchanged')
        self.assertNotIn('authorization_reference', response.text)
        self.assertNotIn('not-enterprise-private-reference', response.text)
        self.assertIn('authorization_reference', result['execution_context']['source'])
        workspace = self.client.get('/api/v1/settings', params={'branch_id': fixture.BRANCH}).json()['data_context']
        self.assertEqual(workspace['max_forecast_origin'], fixture.DAY)
        self.assertEqual(workspace['target_date'], '2026-06-04')
        procurement = self.client.post('/api/v1/procurement', json=dict(branch_id=fixture.BRANCH,
            forecast_id=job_id, budget='100000', strategy='point'))
        self.assertEqual(procurement.status_code, 422, procurement.text)
        self.assertEqual(procurement.json()['detail']['code'], 'STALE_INVENTORY')

    def test_unchanged_reclose_does_not_restore_old_forecast(self):
        job_id, result = self.complete_forecast()
        self.reopen()
        self.draft(version=3)
        closed = self.close(version=4)
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertNotEqual(closed.json()['finalization']['id'], result['execution_context']['finalization']['id'])
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', result['input_lineage']), 'changed')
        self.assertEqual(self.client.get('/api/v1/forecasts/' + job_id).json()['input_freshness'], 'changed')
        self.queue(result['execution_context']['finalization']['id'], expect=409)
        self.queue(closed.json()['finalization']['id'])

    def test_origin_reopened_during_calculation_cannot_publish(self):
        closed = self.finish()
        job_id = self.queue(closed['finalization']['id'])['run_id']
        claimed = worker.claim(self.factory)
        result = worker.inline_calculation(claimed[3], claimed[4], claimed[5])
        self.reopen()
        worker.finish(self.factory, job_id, claimed[1], result=result)
        with self.factory() as db:
            self.assertEqual(db.get(Job, job_id).status, 'failed')
            self.assertIsNone(db.get(Forecast, job_id))

    def test_unfinalized_history_correction_during_calculation_cannot_publish(self):
        closed = self.finish()
        job_id = self.queue(closed['finalization']['id'])['run_id']
        claimed = worker.claim(self.factory)
        result = worker.inline_calculation(claimed[3], claimed[4], claimed[5])
        corrected = dict(self.rows['daily_sales'][0], units_sold=5)
        preview = self.client.post('/api/v1/imports/preview', json=dict(kind='daily_sales',
            csv_text=fixture.csv_text('daily_sales', [corrected]), mode='correction',
            reason='Correct earlier unfinalized counted sales', source=fixture.SOURCE))
        self.assertEqual(preview.status_code, 200, preview.text)
        commit = self.client.post('/api/v1/imports/' + preview.json()['id'] + '/commit',
            headers={'Idempotency-Key': uuid.uuid4().hex})
        self.assertEqual(commit.status_code, 200, commit.text)
        with self.factory() as db:
            self.assertEqual(db.get(Job, job_id).status, 'running')
        worker.finish(self.factory, job_id, claimed[1], result=result)
        with self.factory() as db:
            self.assertEqual(db.get(Job, job_id).status, 'failed')
            self.assertTrue(db.get(Job, job_id).error.startswith('JOB_INPUT_INVALID'))
            self.assertIsNone(db.get(Forecast, job_id))

    def test_previous_training_day_reopen_invalidates_later_origin(self):
        previous = '2026-06-02'
        self.draft(day=previous, units=self.rows['daily_sales'][-1]['units_sold'])
        response = self.close(day=previous, declaration=None)
        self.assertEqual(response.status_code, 200, response.text)
        job_id, result = self.complete_forecast()
        self.assertEqual(len(result['input_lineage']['day_finalizations']), 2)
        queued = self.queue(result['execution_context']['finalization']['id'])['run_id']
        self.reopen(day=previous)
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', result['input_lineage']), 'changed')
            self.assertEqual(db.get(Job, queued).status, 'failed')
            self.assertIsNotNone(db.get(Forecast, job_id))
        self.queue(result['execution_context']['finalization']['id'], expect=409)

    def test_added_historical_proof_marks_legacy_result_changed(self):
        job_id = self.queue(origin='2026-06-02')['run_id']
        worker.run_once(self.factory, calculator=worker.inline_calculation)
        with self.factory() as db:
            result = deepcopy(db.get(Forecast, job_id).result)
            self.assertEqual(result['execution_context']['version'], 'execution-v1')
            self.assertEqual(input_freshness(db, 'fixture', result['input_lineage']), 'unchanged')
        self.draft(day='2026-06-01', units=self.rows['daily_sales'][-2]['units_sold'])
        closed = self.close(day='2026-06-01', declaration=None)
        self.assertEqual(closed.status_code, 200, closed.text)
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', result['input_lineage']), 'changed')

    def test_worker_rejects_omitted_and_altered_sealed_sales(self):
        closed = self.finish()
        job_id = self.queue(closed['finalization']['id'])['run_id']
        with self.factory() as db:
            job = db.get(Job, job_id)
            original = deepcopy(job.snapshot)
            for change in ('remove', 'alter', 'alter_unsealed_history', 'missing_lineage', 'missing_primary', 'invalid_array'):
                snapshot = deepcopy(original)
                if change == 'remove':
                    snapshot['sales'] = [r for r in snapshot['sales'] if r['date'] != fixture.DAY]
                elif change == 'alter':
                    next(r for r in snapshot['sales'] if r['date'] == fixture.DAY)['units_sold'] += 1
                elif change == 'alter_unsealed_history':
                    snapshot['sales'][0]['units_sold'] += 1
                elif change == 'missing_lineage':
                    snapshot.pop('input_lineage')
                elif change == 'missing_primary':
                    snapshot['input_lineage'].pop('day_finalization')
                else:
                    snapshot['input_lineage']['day_finalizations'] = None
                job.snapshot = snapshot
                with self.subTest(change=change):
                    self.assertEqual(worker.snapshot_error(job), 'JOB_INPUT_INVALID')
            db.rollback()

    def test_contract_rejects_mismatched_day_and_future_capture(self):
        closed = self.finish()
        job_id = self.queue(closed['finalization']['id'])['run_id']
        with self.factory() as db:
            job = db.get(Job, job_id)
            captured = deepcopy(job.snapshot['execution_context'])
            with self.assertRaises(data_policy.DataPolicyError):
                data_policy.validate_execution_context(db, 'fixture', dict(captured, origin='2026-06-02'))
            changed = deepcopy(job.snapshot)
            changed['execution_context']['as_of_utc'] = '2099-01-01T00:00:00+00:00'
            changed['execution_context']['as_of_date'] = '2099-01-01'
            job.snapshot = changed
            self.assertEqual(worker.access_error(db, job, db.get(User, 'manager')), 'JOB_INPUT_INVALID')
            db.rollback()

    def test_midnight_keeps_captured_evening_contract_reproducible(self):
        closed = self.finish()
        job_id = self.queue(closed['finalization']['id'])['run_id']
        self.instant += timedelta(days=1)
        self.assertTrue(worker.run_once(self.factory, calculator=worker.inline_calculation))
        with self.factory() as db:
            self.assertEqual(db.get(Job, job_id).status, 'succeeded', db.get(Job, job_id).error)
            self.assertEqual(db.get(Forecast, job_id).result['execution_context']['as_of_date'], fixture.DAY)


if __name__ == '__main__':
    unittest.main()
