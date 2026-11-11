"""REAL service-day declarations use generated TEST fixtures, never enterprise facts."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from apps.api import day_close, day_finalization as finalization
from apps.api.db import (Audit, DayClosure, DayFinalization, ImportBatch, ImportEvidence,
                         Idempotency, Job, Organization, OrganizationSource, Record, RecordRevision, User)
from apps.api.importing import insert_rows, rows_for
from apps.api.import_service import ImportProblem, commit_import, preview_import
from apps.api.main import create_app
from apps.api.security import password_hash
from scripts.pilot_fixture import BRANCH, SOURCE, csv_text, dataset


DAY = '2026-06-03'
ORIGIN = {'Origin': 'http://localhost:3000'}
DECLARATION = {'acknowledge_service_finished': True, 'reason': 'All service ended; no further sales today'}


class DayFinalizationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password = 'Artificial-service-day-2026!'
        cls.password_hash = password_hash(cls.password)

    def setUp(self):
        Path('.cache').mkdir(exist_ok=True)
        folder = tempfile.TemporaryDirectory(prefix='night-service-day-', dir='.cache')
        self.addCleanup(folder.cleanup)
        env = patch.dict(os.environ, {'ASBOLJAM_ENV': 'local', 'COOKIE_SECURE': 'false',
                                     'ALLOWED_ORIGINS': 'http://localhost:3000'})
        env.start(); self.addCleanup(env.stop)
        self.app = create_app('sqlite:///' + (Path(folder.name).resolve() / 'isolated.sqlite').as_posix())
        self.addCleanup(self.app.state.engine.dispose)
        self.factory = self.app.state.sessions
        self.instant = datetime(2026, 6, 3, 15, 0, tzinfo=timezone.utc)
        def clock(context, instant=None):
            current = instant or self.instant
            return current, current.astimezone(ZoneInfo(context['timezone'])).date()
        for name in ('apps.api.data_policy.business_clock', 'apps.api.day_close.business_clock',
                     'apps.api.import_service.business_clock'):
            patched = patch(name, side_effect=clock); patched.start(); self.addCleanup(patched.stop)
        patched = patch('apps.api.day_finalization.now', side_effect=lambda: self.instant.isoformat())
        patched.start(); self.addCleanup(patched.stop)
        self.rows = dataset('2026-06-02')
        with self.factory() as db:
            for org, branch in (('fixture', BRANCH), ('other', 'other-branch')):
                db.add(Organization(id=org, name='ARTIFICIAL TEST ONLY', timezone='Asia/Qyzylorda',
                    status='active', data_policy='real_only', provenance='test_fixture', currency='KZT'))
                db.add(OrganizationSource(organization_id=org, **SOURCE, branch_id=branch,
                    authorization_reference='not-enterprise-private-reference', purpose='test_fixture',
                    version=1, actor_id='test_operator'))
            db.add_all([User(id='manager', organization_id='fixture', email='manager@service.test',
                password_hash=self.password_hash, role='manager', branch_ids=[BRANCH]),
                User(id='analyst', organization_id='fixture', email='analyst@service.test',
                password_hash=self.password_hash, role='analyst', branch_ids=[BRANCH]),
                User(id='other-manager', organization_id='other', email='other@service.test',
                password_hash=self.password_hash, role='manager', branch_ids=['other-branch'])])
            for kind in ('branches', 'meals'):
                insert_rows(db, 'fixture', kind, self.rows[kind])
            db.commit()
        self.client = self.login('manager@service.test')

    def login(self, email):
        client = TestClient(self.app); self.addCleanup(client.close)
        response = client.post('/api/v1/session/login', headers=ORIGIN,
            json={'email': email, 'password': self.password})
        self.assertEqual(response.status_code, 200, response.text)
        client.headers.update({**ORIGIN, 'X-CSRF-Token': response.json()['csrf_token']})
        return client

    def command(self, path, body, *, client=None, key=None, method='POST'):
        return (client or self.client).request(method, '/api/v1/day-close' + path, json=body,
            headers={'Idempotency-Key': key or uuid.uuid4().hex})

    def draft(self, *, day=DAY, version=0, units=12, kitchen=None):
        line = dict(meal_id='test-meal', state='sold', units_sold=units, available_portions=50,
                    stockout_flag=0, promo=0, price_kzt='1500')
        if kitchen is not None:
            line['kitchen'] = kitchen
        response = self.command('', dict(branch_id=BRANCH, business_date=day, expected_version=version,
            is_open=1, lines=[line]), method='PUT')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def close(self, *, day=DAY, version=1, declaration=DECLARATION, key=None, reason=None):
        body = dict(branch_id=BRANCH, business_date=day, expected_version=version)
        if declaration is not None:
            body['service_end'] = deepcopy(declaration)
        if reason is not None:
            body['correction_reason'] = reason
        return self.command('/close', body, key=key)

    def finish(self, **kwargs):
        self.draft(day=kwargs.get('day', DAY))
        result = self.close(**kwargs)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def counts(self):
        with self.factory() as db:
            return {model.__name__: db.scalar(select(func.count()).select_from(model))
                    for model in (Record, RecordRevision, DayFinalization, ImportBatch, ImportEvidence, Idempotency)}

    def test_today_requires_explicit_true_ack_and_nonblank_reason(self):
        draft = self.draft()
        self.assertTrue(draft['closable'])
        self.assertTrue(draft['supports_finalization'])
        self.assertTrue(draft['service_end_required'])
        before = self.counts()
        for declaration in (None, dict(DECLARATION, acknowledge_service_finished=False),
                            dict(DECLARATION, acknowledge_service_finished='true'),
                            dict(DECLARATION, acknowledge_service_finished=1), dict(DECLARATION, reason='   '),
                            dict(DECLARATION, reason='ab'), dict(DECLARATION, reason='a' * 1001)):
            with self.subTest(declaration=declaration):
                response = self.close(declaration=declaration)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertEqual(self.counts(), before)

    def test_today_close_seals_exact_facts_and_redacts_source_reference(self):
        response = self.finish()
        evidence = response['finalization']
        self.assertEqual(evidence['mode'], 'service_end_declared')
        self.assertEqual(evidence['closure_version'], 2)
        self.assertTrue(evidence['active'])
        self.assertNotIn('authorization_reference', evidence['source_context']['source'])
        self.assertEqual(evidence['source_context']['usage_mode'], 'TEST')
        with self.factory() as db:
            stored = db.get(DayFinalization, evidence['id'])
            self.assertEqual(stored.sealed_sales[0]['units_sold'], 12)
            self.assertEqual(stored.sealed_sales[0]['data_origin'], 'REAL')
            self.assertEqual(stored.sales_sha256, finalization.sales_digest(stored.sealed_sales))
            self.assertIn('authorization_reference', stored.source_context['source'])
            dependency = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dependency), 'unchanged')
            finalization.validate_finalization_snapshot(dependency, stored.sealed_sales)
            bulk = finalization.current_finalizations(db, 'fixture', [(BRANCH, DAY), ('other-branch', DAY)])
            self.assertEqual(set(bulk), {(BRANCH, DAY)})

    def test_calendar_elapsed_close_records_new_evidence_without_declaration(self):
        response = self.finish(day='2026-06-02', declaration=None)
        self.assertFalse(response['service_end_required'])
        self.assertEqual(response['finalization']['mode'], 'calendar_elapsed')
        self.assertIsNone(response['finalization']['reason'])

    def test_future_date_is_forbidden_even_with_declaration(self):
        body = dict(branch_id=BRANCH, business_date='2026-06-04', expected_version=1, service_end=DECLARATION)
        response = self.command('/close', body)
        self.assertEqual((response.status_code, response.json()['detail']['code']), (422, 'BUSINESS_DATE_IN_FUTURE'))
        self.assertEqual(self.counts()['DayFinalization'], 0)

    def test_today_csv_and_json_permit_spoof_remain_forbidden(self):
        row = dict(self.rows['daily_sales'][-1], date=DAY)
        for day in (DAY, '2026-06-04'):
            response = self.client.post('/api/v1/imports/preview', json=dict(kind='daily_sales',
                csv_text=csv_text('daily_sales', [dict(row, date=day)]), source=SOURCE))
            self.assertEqual(response.status_code, 200, response.text)
            self.assertFalse(response.json()['valid'])
            self.assertIn('BUSINESS_DATE_NOT_CLOSED', [item['code'] for item in response.json()['errors']])
            self.assertEqual(self.client.post('/api/v1/imports/' + response.json()['id'] + '/commit').status_code, 422)
        response = self.client.post('/api/v1/imports/preview', json=dict(kind='daily_sales',
            csv_text=csv_text('daily_sales', [row]), source=dict(SOURCE, channel='day_close',
                day_finalization_permit={'acknowledge_service_finished': True})))
        self.assertEqual(response.status_code, 422)
        with self.factory() as db:
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', BRANCH), [])

    def test_pending_internal_batch_never_commits_through_public_endpoint_or_new_session(self):
        self.draft()
        with self.factory() as db:
            user = db.get(User, 'manager')
            closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
            rows = day_close.sales_rows(closure, self.rows['meals'], 'REAL')
            prepared = finalization.prepare_finalization(db, user, closure, canonical_rows=rows, service_end=DECLARATION)
            permit = finalization.make_day_close_import_permit(prepared, mode='append', canonical_rows=rows)
            preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text('daily_sales', rows),
                source=dict(SOURCE, channel='day_close'), _day_close_permit=permit)
            self.assertTrue(preview['valid'])
            with self.assertRaises(ImportProblem) as refused:
                commit_import(db, user, preview['id'])
            self.assertEqual(refused.exception.code, 'DAY_IMPORT_PERMIT_INVALID')
            with self.assertRaises(finalization.FinalizationError):
                finalization.make_day_close_import_permit(prepared, mode='append', canonical_rows=[dict(rows[0], units_sold=99)])
            db.commit()
            with self.assertRaises(ImportProblem):
                commit_import(db, user, preview['id'], _day_close_permit=permit)
        response = self.client.post('/api/v1/imports/' + preview['id'] + '/commit')
        self.assertEqual((response.status_code, response.json()['detail']['code']), (409, 'DAY_IMPORT_PERMIT_INVALID'))
        with self.factory() as db:
            with self.assertRaises(ImportProblem):
                commit_import(db, db.get(User, 'manager'), preview['id'], _day_close_permit=permit)
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', BRANCH), [])

    def test_permit_rechecks_closure_version_and_does_not_accept_dict(self):
        self.draft()
        with self.factory() as db:
            user = db.get(User, 'manager'); closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
            rows = day_close.sales_rows(closure, self.rows['meals'], 'REAL')
            prepared = finalization.prepare_finalization(db, user, closure, canonical_rows=rows, service_end=DECLARATION)
            permit = finalization.make_day_close_import_permit(prepared, mode='append', canonical_rows=rows)
            for bad in ({'token': True, 'rows_sha256': finalization.sales_digest(rows)}, None):
                with self.assertRaises(finalization.FinalizationError):
                    finalization.validate_day_close_import_permit(db, user, bad, kind='daily_sales', rows=rows,
                        mode='append', source=dict(SOURCE, channel='day_close'))
            closure.version += 1; db.flush()
            with self.assertRaises(finalization.FinalizationError):
                finalization.validate_day_close_import_permit(db, user, permit, kind='daily_sales', rows=rows,
                    mode='append', source=dict(SOURCE, channel='day_close'))

    def test_public_commit_rechecks_dates_even_if_preview_errors_are_tampered_with(self):
        row = dict(self.rows['daily_sales'][-1], date=DAY)
        with self.factory() as db:
            user = db.get(User, 'manager')
            preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text('daily_sales', [row]), source=SOURCE)
            db.get(ImportBatch, preview['id']).errors = []
            db.flush()
            with self.assertRaises(ImportProblem) as refused:
                commit_import(db, user, preview['id'])
            self.assertEqual(refused.exception.code, 'BUSINESS_DATE_NOT_CLOSED')
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', BRANCH), [])

    def test_a_staged_permit_rechecks_actor_and_source_before_rows_are_written(self):
        self.draft()
        with self.factory() as db:
            user = db.get(User, 'manager'); closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
            rows = day_close.sales_rows(closure, self.rows['meals'], 'REAL')
            prepared = finalization.prepare_finalization(db, user, closure, canonical_rows=rows, service_end=DECLARATION)
            permit = finalization.make_day_close_import_permit(prepared, mode='append', canonical_rows=rows)
            preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text('daily_sales', rows),
                source=dict(SOURCE, channel='day_close'), _day_close_permit=permit)
            user.role = 'analyst'; db.flush()
            with self.assertRaises(ImportProblem):
                commit_import(db, user, preview['id'], _day_close_permit=permit)
            user.role = 'manager'; db.flush()
            db.get(OrganizationSource, 'fixture').mapping_version = 'changed-source'; db.flush()
            with self.assertRaises(ImportProblem) as refused:
                commit_import(db, user, preview['id'], _day_close_permit=permit)
            self.assertEqual(refused.exception.code, 'SOURCE_CONTEXT_CHANGED')
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', BRANCH), [])

    def test_finish_cannot_transfer_a_prepared_declaration_to_another_actor_or_tenant(self):
        self.draft()
        for foreign_tenant in (False, True):
            with self.subTest(foreign_tenant=foreign_tenant), self.factory() as db:
                user = db.get(User, 'manager'); closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
                rows = day_close.sales_rows(closure, self.rows['meals'], 'REAL')
                prepared = finalization.prepare_finalization(db, user, closure, canonical_rows=rows, service_end=DECLARATION)
                insert_rows(db, 'fixture', 'daily_sales', rows)
                closure.status = 'closed'; closure.version = 2
                if foreign_tenant:
                    # Equal source metadata does not make two tenants identical.
                    stranger = db.get(User, 'other-manager'); stranger.branch_ids = [BRANCH]
                    db.get(OrganizationSource, 'other').branch_id = BRANCH
                else:
                    stranger = User(id='second-manager', organization_id='fixture', email='second@service.test',
                        password_hash=self.password_hash, role='manager', branch_ids=[BRANCH])
                    db.add(stranger)
                db.flush()
                with self.assertRaises(finalization.FinalizationError):
                    finalization.finish_finalization(db, stranger, prepared)
                self.assertEqual(db.scalar(select(func.count()).select_from(DayFinalization)), 0)

    def test_native_real_closure_remains_explicitly_unsupported(self):
        token = self.client.post('/api/v1/auth/token', json={'email': 'manager@service.test', 'password': self.password})
        self.assertEqual(token.status_code, 200, token.text)
        response = self.client.get('/api/v1/day-close', params={'branch_id': BRANCH},
            headers={'Authorization': 'Bearer ' + token.json()['access_token']})
        self.assertEqual((response.status_code, response.json()['detail']['code']), (403, 'NATIVE_REAL_UNSUPPORTED'))

    def test_scope_roles_revoked_session_and_csrf_block_mutations(self):
        self.draft()
        body = dict(branch_id=BRANCH, business_date=DAY, expected_version=1, service_end=DECLARATION)
        analyst = self.login('analyst@service.test')
        self.assertEqual(self.command('/close', body, client=analyst).status_code, 403)
        other = self.login('other@service.test')
        self.assertEqual(self.command('/close', body, client=other).status_code, 403)
        self.client.headers['X-CSRF-Token'] = 'wrong'
        self.assertEqual(self.command('/close', body).status_code, 403)
        self.client = self.login('manager@service.test')
        with self.factory() as db:
            db.get(User, 'manager').active = False; db.commit()
        self.assertEqual(self.command('/close', body).status_code, 401)
        self.assertEqual(self.counts()['DayFinalization'], 0)

    def test_failure_after_sales_and_evidence_rolls_back_all_effects(self):
        self.draft(); before = self.counts()
        original = day_close.finish_finalization
        def broken(*args):
            original(*args)
            raise RuntimeError('Controlled failure after evidence')
        with patch('apps.api.day_close.finish_finalization', side_effect=broken), self.assertRaises(RuntimeError):
            self.close()
        self.assertEqual(self.counts(), before)
        with self.factory() as db:
            closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
            self.assertEqual((closure.status, closure.version), ('draft', 1))
            self.assertEqual(rows_for(db, 'fixture', 'daily_sales', BRANCH), [])

    def test_incomplete_kitchen_balance_never_issues_evidence(self):
        self.draft(kitchen=dict(opening_portions=0, prepared_portions=20, leftover_portions=0,
            waste_portions=0, staff_portions=0, other_out_portions=0))
        before = self.counts(); response = self.close()
        self.assertEqual((response.status_code, response.json()['detail']['code']), (422, 'DAY_INCOMPLETE'))
        self.assertEqual(self.counts(), before)

    def test_replay_after_midnight_is_exact_and_changed_declaration_conflicts(self):
        self.draft(); key = uuid.uuid4().hex
        first = self.close(key=key)
        self.assertEqual(first.status_code, 200, first.text)
        before = self.counts(); self.instant += timedelta(days=1)
        self.assertEqual(self.close(key=key).json(), first.json())
        self.assertEqual(self.counts(), before)
        response = self.close(key=key, declaration=dict(DECLARATION, reason='Different attestation'))
        self.assertEqual((response.status_code, response.json()['detail']['code']), (409, 'IDEMPOTENCY_CONFLICT'))
        self.assertEqual(self.close().status_code, 409)

    def test_reopen_cancels_only_dependent_pending_jobs_and_aba_never_revives(self):
        first = self.finish()
        with self.factory() as db:
            dep = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            for job_id, status, branch, snapshot in (
                ('origin', 'queued', BRANCH, {'execution_context': {'finalization': dep}}),
                ('history', 'running', BRANCH, {'input_lineage': {'day_finalizations': [dep]}}),
                ('legacy', 'queued', BRANCH, {'sales': [{'date': DAY, 'branch_id': BRANCH}]}),
                ('legacy-procurement', 'queued', BRANCH, {'input_lineage': {'records': [
                    {'kind': 'daily_sales', 'natural_key': '["2026-06-03","test-branch","test-meal"]'}]}}),
                ('terminal', 'completed', BRANCH, {'execution_context': {'finalization': dep}}),
                ('unrelated', 'queued', BRANCH, {'sales': [{'date': '2026-06-01', 'branch_id': BRANCH}]}),
                ('other-branch', 'queued', 'different', {'execution_context': {'finalization': dep}})):
                db.add(Job(id=job_id, organization_id='fixture', branch_id=branch, actor_id='manager',
                    kind='forecast', status=status, payload={}, snapshot=snapshot))
            db.commit()
        self.instant += timedelta(minutes=5)
        response = self.command('/reopen', dict(branch_id=BRANCH, business_date=DAY, expected_version=2, reason='Correction required'))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()['finalization']['active'])
        with self.factory() as db:
            states = {job.id: job.status for job in db.scalars(select(Job))}
            self.assertEqual(states, dict(origin='failed', history='failed', legacy='failed', terminal='completed',
                                         unrelated='queued', **{'other-branch': 'queued', 'legacy-procurement': 'failed'}))
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dep), 'changed')
        # Reclose unchanged rows: a new ID/version is still mandatory.
        second = self.close(version=3)
        self.assertEqual(second.status_code, 200, second.text)
        self.assertNotEqual(second.json()['finalization']['id'], first['finalization']['id'])
        with self.factory() as db:
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dep), 'changed')
            self.assertEqual(db.get(DayFinalization, dep['id']).revoked_reason, 'Correction required')

    def test_noop_import_does_not_revoke_but_correction_and_aba_do(self):
        self.finish(); self.instant += timedelta(days=1)
        with self.factory() as db:
            dep = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            user = db.get(User, 'manager'); sales = rows_for(db, 'fixture', 'daily_sales', BRANCH)
            preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text('daily_sales', sales), source=SOURCE)
            commit_import(db, user, preview['id']); db.commit()
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dep), 'unchanged')
            for amount in (13, 12):
                modified = [dict(sales[0], units_sold=amount)]
                preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text('daily_sales', modified),
                    mode='correction', reason='Correct test measurement', source=SOURCE)
                commit_import(db, user, preview['id']); db.commit()
            self.assertEqual(finalization.sales_digest(rows_for(db, 'fixture', 'daily_sales', BRANCH)), dep['sales_sha256'])
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dep), 'changed')
            with self.assertRaises(finalization.FinalizationError):
                finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)

    def test_correction_rollback_restores_active_evidence_and_jobs(self):
        self.finish(); self.instant += timedelta(days=1)
        with self.factory() as db:
            dep = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            db.add(Job(id='queued', organization_id='fixture', branch_id=BRANCH, actor_id='manager',
                kind='forecast', status='queued', payload={}, snapshot={'input_lineage': {'day_finalizations': [dep]}}))
            db.commit()
            user = db.get(User, 'manager'); row = rows_for(db, 'fixture', 'daily_sales', BRANCH)[0]
            preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text('daily_sales', [dict(row, units_sold=14)]),
                mode='correction', reason='Rollback test correction', source=SOURCE)
            commit_import(db, user, preview['id']); db.rollback()
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dep), 'unchanged')
            self.assertEqual(db.get(Job, 'queued').status, 'queued')

    def test_dependency_checks_scope_source_sealed_hash_and_as_of_order(self):
        self.finish()
        with self.factory() as db:
            dep = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            for org, branch, changed in (('other', BRANCH, dep), ('fixture', 'other', dep),
                ('fixture', BRANCH, dict(dep, sales_sha256='a' * 64))):
                with self.assertRaises(finalization.FinalizationError):
                    finalization.validate_finalization_dependency(db, org, branch, changed)
            with self.assertRaises(finalization.FinalizationError):
                finalization.validate_finalization_dependency(db, 'fixture', BRANCH, dep,
                    as_of_utc=(self.instant - timedelta(seconds=1)).isoformat())
            stored = db.get(DayFinalization, dep['id'])
            with self.assertRaises(finalization.FinalizationError):
                finalization.validate_finalization_snapshot(dep, [dict(stored.sealed_sales[0], units_sold=999)])
            db.get(OrganizationSource, 'fixture').mapping_version = 'changed'; db.flush()
            self.assertEqual(finalization.finalization_freshness(db, 'fixture', dep), 'changed')

    def test_sealed_storage_corruption_is_not_accepted_as_valid_hash_metadata(self):
        self.finish()
        with self.factory() as db:
            dep = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            db.execute(update(DayFinalization).where(DayFinalization.id == dep['id']).values(sealed_sales=[]))
            with self.assertRaises(finalization.FinalizationError):
                finalization.validate_finalization_dependency(db, 'fixture', BRANCH, dep)

    def test_historical_eligibility_observes_revocation_cutoff_without_rewriting_past(self):
        self.finish()
        cutoff = datetime(2026, 6, 3, 19, tzinfo=timezone.utc)  # tomorrow midnight, UTC+5
        with self.factory() as db:
            dep = finalization.capture_finalization_dependency(db, 'fixture', BRANCH, DAY)
            self.assertTrue(finalization.finalization_was_valid_at(db, 'fixture', BRANCH, dep, cutoff.isoformat()))
            self.instant = cutoff + timedelta(minutes=1)
            finalization.revoke_finalization(db, 'fixture', BRANCH, DAY, actor_id='manager', reason='Later correction')
            db.commit()
            self.assertTrue(finalization.finalization_was_valid_at(db, 'fixture', BRANCH, dep, cutoff.isoformat()))
            self.assertFalse(finalization.finalization_was_valid_at(db, 'fixture', BRANCH, dep, (self.instant + timedelta(minutes=1)).isoformat()))
            self.assertFalse(finalization.finalization_was_valid_at(db, 'other', BRANCH, dep, cutoff.isoformat()))

    def test_orm_evidence_is_immutable_and_revocation_cannot_be_cleared(self):
        self.finish()
        with self.factory() as db:
            evidence = db.scalar(select(DayFinalization)); identifier = evidence.id
            evidence.reason = 'Rewrite old attestation'
            with self.assertRaises(ValueError):
                db.flush()
            db.rollback()
            self.instant += timedelta(minutes=1)
            self.assertTrue(finalization.revoke_finalization(db, 'fixture', BRANCH, DAY, actor_id='manager', reason='Test revoke'))
            db.commit()
            self.assertFalse(finalization.revoke_finalization(db, 'fixture', BRANCH, DAY, actor_id='manager', reason='Second reason'))
            evidence = db.get(DayFinalization, identifier)
            evidence.revoked_at = None; evidence.revoked_by = None; evidence.revoked_reason = None
            with self.assertRaises(ValueError):
                db.flush()
            db.rollback()
            db.delete(db.get(DayFinalization, identifier))
            with self.assertRaises(ValueError):
                db.flush()


if __name__ == '__main__':
    unittest.main()
