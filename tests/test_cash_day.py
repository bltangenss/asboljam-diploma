"""Real web sessions and isolated tenant data; cash observations never come from portions."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from apps.api.db import Audit, CashDayRevision, DayClosure, Forecast, Idempotency, Organization, OrganizationSource, Record, User
import test_import_lineage as fixture


class CashDayTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp = fixture.ImportLineageTests.setUp
    client = fixture.ImportLineageTests.client
    day = '2026-01-01'
    path = '/api/v1/cash-day'

    def body(self, **changes):
        return dict(branch_id='1', business_date=self.day, expected_version=0, source_kind='z_report',
                    source_reference='Z-018', currency='KZT', all_registers_included=True,
                    sale_receipt_count=3, sales_amount_kzt='100.01', refund_amount_kzt='25') | changes

    def post(self, c, key='cash-post-1', **changes):
        return c.post(self.path, json=self.body(**changes), headers={'Idempotency-Key':key})

    def void(self, c, key='cash-void-1', **changes):
        body = dict(branch_id='1', business_date=self.day, expected_version=1, reason='Incorrect register scope') | changes
        return c.post(self.path + '/void', json=body, headers={'Idempotency-Key':key})

    def read(self, c, **changes):
        return c.get(self.path, params=dict(branch_id='1', business_date=self.day, include_history=True) | changes)

    def period(self, c, start='2025-12-26', end='2026-01-01', branch='1'):
        return c.get('/api/v1/cash-days', params=dict(branch_id=branch, date_from=start, date_to=end))

    def real(self):
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', source_id='register-test', mapping_version='v1', branch_id='1',
                   authorization_reference='private-attestation', purpose='test_fixture', actor_id='A-user'))

    def test_missing_even_with_sales_explicit_zero_refund_only_and_average_rounding(self):
        c = self.client()
        day = self.read(c).json()
        self.assertEqual((day['status'], day['version'], day['report'], day['history']), ('missing', 0, None, []))
        self.assertIsNone(self.period(c).json()['observed_totals'])
        response = self.post(c)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((response.json()['report']['net_turnover_kzt'], response.json()['report']['average_sale_receipt_kzt']),
                         ('75.01', '33.34'))
        refund_only = self.post(c, key='cash-rev-2', expected_version=1, correction_reason='Only refunds on date',
                                sale_receipt_count=0, sales_amount_kzt='0', refund_amount_kzt='450.90').json()
        self.assertEqual((refund_only['report']['net_turnover_kzt'], refund_only['report']['average_sale_receipt_kzt']), ('-450.90', None))
        zero = self.post(c, key='cash-rev-3', expected_version=2, correction_reason='Confirmed zero sales',
                         sale_receipt_count=0, sales_amount_kzt='0', refund_amount_kzt='0').json()
        self.assertEqual((zero['report']['net_turnover_kzt'], zero['report']['average_sale_receipt_kzt']), ('0.00', None))
        free = self.post(c, key='cash-rev-4', expected_version=3, correction_reason='Two zero price receipts',
                         sale_receipt_count=2, sales_amount_kzt='0', refund_amount_kzt='0').json()
        self.assertEqual(free['report']['average_sale_receipt_kzt'], '0.00')
        half = self.post(c, key='cash-rev-5', expected_version=4, correction_reason='One tiyn, two receipts',
                         sale_receipt_count=2, sales_amount_kzt='0.01', refund_amount_kzt='0').json()
        self.assertEqual(half['report']['average_sale_receipt_kzt'], '0.01')

    def test_replay_correction_void_restore_privacy_and_audit(self):
        c = self.client()
        created = self.post(c).json()
        self.assertEqual(self.post(c).json(), created)
        self.assertEqual(self.post(c, sales_amount_kzt='101').status_code, 409)
        self.assertEqual(self.post(c, key='other-new-key').json()['detail']['code'], 'CASH_VERSION_CONFLICT')
        self.assertEqual(self.post(c, key='no-reason-key', expected_version=1).status_code, 422)
        corrected = self.post(c, key='cash-correct', expected_version=1, source_reference='Z-019',
                              correction_reason='Reviewed second till')
        self.assertEqual(corrected.status_code, 200, corrected.text)
        self.assertEqual(self.void(c).status_code, 409)
        voided = self.void(c, expected_version=2)
        self.assertEqual(voided.status_code, 200, voided.text)
        self.assertEqual((voided.json()['status'], voided.json()['version'], voided.json()['report']), ('voided', 3, None))
        self.assertEqual(self.void(c, expected_version=2).json(), voided.json())
        self.assertEqual(self.void(c, key='another-void-key', expected_version=3).status_code, 409)
        self.assertEqual(self.post(c).json(), created)
        self.assertIsNone(self.period(c).json()['observed_totals'])
        self.assertEqual(self.post(c, key='cash-restore', expected_version=3, correction_reason='Corrected reference').status_code, 200)
        history = self.read(c).json()['history']
        self.assertEqual([v['status'] for v in history], ['reported','voided','reported','reported'])
        self.assertEqual(history[-2]['report']['source_reference'], 'Z-019')
        self.assertNotIn('history', self.read(c, include_history=False).json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action.like('cash_day.%'))), 4)
            self.assertEqual(db.scalar(select(func.count()).select_from(Idempotency)), 4)
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDayRevision)), 4)

    def test_weighted_period_counts_only_latest_report_per_day_and_current_branch(self):
        c = self.client()
        self.real()
        with patch('apps.api.cash_day.business_clock', return_value=(None,date(2026,1,8))):
            self.post(c, sale_receipt_count=1, sales_amount_kzt='300', refund_amount_kzt='0')
            self.post(c, key='second-day-key', business_date='2026-01-02', sale_receipt_count=3, sales_amount_kzt='300', refund_amount_kzt='40')
            self.post(c, key='third-day-key', business_date='2026-01-03')
            self.void(c, business_date='2026-01-03')
            self.post(c, key='next-correction', expected_version=1, correction_reason='Counted second till',
                      sale_receipt_count=1, sales_amount_kzt='500', refund_amount_kzt='50')
            report = self.period(c, '2026-01-01', '2026-01-04')
            self.assertEqual(report.status_code, 200, report.text)
            report = report.json()
            self.assertEqual((report['total_days'], report['reported_days'], report['usage_mode']), (4,2,'TEST'))
            self.assertEqual(report['uncovered_dates'], ['2026-01-03','2026-01-04'])
            self.assertEqual([d['status'] for d in report['days']], ['reported','reported','voided','missing'])
            self.assertEqual(report['observed_totals'], dict(sale_receipt_count=4,sales_amount_kzt='800.00',
                refund_amount_kzt='90.00',net_turnover_kzt='710.00',average_sale_receipt_kzt='200.00'))
            self.assertNotIn('private-attestation', str(report))
            self.assertEqual(self.period(c, '2025-12-09','2026-01-08').status_code, 200)
            for start, end in (('2025-12-08','2026-01-08'), ('2026-01-08','2026-01-07'), ('2026-01-06','2026-01-09'),
                               ('2026-02-30','2026-01-02')):
                self.assertEqual(self.period(c, start, end).status_code, 422)
            self.assertEqual(self.post(c, key='future-block', business_date='2026-01-09').status_code, 422)

    def test_closed_kitchen_day_untouched_source_scope_and_roles(self):
        c = self.client()
        with self.factory.begin() as db:
            db.add(DayClosure(organization_id='A', branch_id='1', business_date=self.day, status='closed', version=2,
                   is_open=1, created_by='A-user', updated_by='A-user', closed_by='A-user', closed_at='2026-01-01T15:00:00Z',
                   lines=[], batch_ids=[], data_origin='SYNTHETIC'))
            baseline = db.scalar(select(func.count()).select_from(Record))
        self.assertTrue(self.post(c).json()['day_closed'])
        self.assertEqual(self.void(c).status_code, 200)
        self.assertEqual(self.read(self.client('B')).json()['status'], 'missing')
        self.assertEqual(self.read(c, branch_id='2').status_code, 403)
        self.assertEqual(self.period(c, branch='2').status_code, 403)
        self.assertEqual(self.post(c, branch_id='2', key='other-branch').status_code, 403)
        with self.factory.begin() as db:
            db.get(User,'A-user').branch_ids = ['1','2']
        self.assertEqual(self.read(c, branch_id='2').json()['status'], 'missing')
        self.assertEqual(self.post(c, branch_id='2', key='other-branch', sales_amount_kzt='800').status_code, 200)
        self.assertEqual(self.period(c, branch='2').json()['observed_totals']['sales_amount_kzt'], '800.00')
        self.assertIsNone(self.period(c).json()['observed_totals'])
        self.assertEqual(c.post(self.path, json=self.body(), headers={'Idempotency-Key':'invalid-csrf','X-CSRF-Token':'bad'}).status_code, 403)
        with self.factory.begin() as db:
            self.assertEqual(db.scalar(select(DayClosure.version)), 2)
            self.assertEqual(db.scalar(select(func.count()).select_from(Forecast)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Record)), baseline)
            db.get(User,'A-user').role = 'analyst'
        self.assertFalse(self.read(c).json()['write_allowed'])
        self.assertEqual(self.period(c).status_code, 200)
        self.assertEqual(self.post(c).status_code, 403)
        self.assertEqual(self.void(c).status_code, 403)
        with self.factory.begin() as db:
            db.get(User,'A-user').role='warehouse'
        self.assertEqual(self.read(c).status_code, 403)
        self.assertEqual(self.period(c).status_code, 403)

    def test_validations_reject_incomplete_reports_special_numbers_and_details(self):
        c = self.client()
        for changes in ({'all_registers_included':False}, {'all_registers_included':1}, {'sale_receipt_count':True},
                        {'sale_receipt_count':0}, {'sale_receipt_count':-1}, {'currency':'USD'}, {'sales_amount_kzt':4},
                        {'source_reference':' '}, {'customer_card':'not-a-real-card'}, {'sales_amount_kzt':'1.001'},
                        {'sales_amount_kzt':'-20'}, {'refund_amount_kzt':'-3'}, {'sales_amount_kzt':'NaN'},
                        {'sales_amount_kzt':'1e2'}, {'sales_amount_kzt':'1000000000000.00'}, {'business_date':'2026-02-30'},
                        {'business_date':'2025-12-31'}, {'source_kind':'derived_from_menu'}):
            with self.subTest(changes=changes):
                response = self.post(c, **changes)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertNotIn('not-a-real-card', response.text)
        self.assertEqual(self.read(c).json()['status'], 'missing')

    def test_same_branch_date_race_exactly_one_mutation_and_provenance_mismatch(self):
        c = self.client()
        def post_once(number):
            with TestClient(self.app) as parallel:
                parallel.cookies.update(c.cookies)
                parallel.headers.update(c.headers)
                return self.post(parallel, key=f'cash-race-{number}')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(post_once, range(2)))
        self.assertEqual(sorted(r.status_code for r in results), [200,409])
        with self.factory.begin() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDayRevision)), 1)
            db.get(Organization,'A').timezone = 'UTC'
        for request in (self.read(c), self.period(c), self.void(c)):
            self.assertEqual(request.status_code, 409, request.text)
            self.assertEqual(request.json()['detail']['code'], 'CASH_SOURCE_CHANGED')

    def test_database_error_leaves_no_revision_receipt_or_audit(self):
        c = self.client()
        is_pg = self.app.state.engine.dialect.name == 'postgresql'
        with self.factory.begin() as db:
            if is_pg:
                db.execute(text("""CREATE FUNCTION cash_audit_abort() RETURNS trigger LANGUAGE plpgsql AS
                    $$ BEGIN RAISE EXCEPTION 'fixture failure' USING ERRCODE='23514'; END $$"""))
                db.execute(text("""CREATE TRIGGER cash_audit_failure BEFORE INSERT ON audit_events
                    FOR EACH ROW WHEN (NEW.action='cash_day.reported') EXECUTE FUNCTION cash_audit_abort()"""))
            else:
                db.execute(text("""CREATE TRIGGER cash_audit_failure BEFORE INSERT ON audit_events
                    WHEN NEW.action='cash_day.reported' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"""))
        self.assertEqual(self.post(c).status_code, 409)
        with self.factory.begin() as db:
            for model in (CashDayRevision, Idempotency):
                self.assertEqual(db.scalar(select(func.count()).select_from(model)), 0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action.like('cash_day.%'))), 0)
            db.execute(text('DROP TRIGGER cash_audit_failure ON audit_events' if is_pg else 'DROP TRIGGER cash_audit_failure'))
        self.assertEqual(self.post(c).status_code, 200)
