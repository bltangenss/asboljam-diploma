"""Sparse POS aggregates may prefill a draft; they never become operational facts."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
import unittest
from unittest.mock import patch
import uuid

from sqlalchemy import func, select

from apps.api import day_close_transfer as transfer
from apps.api.db import (Audit, DayClosure, DayFinalization, Idempotency, ImportBatch,
                         ImportEvidence, Organization, OrganizationSource, Record, RecordRevision, User)
from apps.api.importing import insert_rows
from test_day_finalization import DAY
import test_day_finalization as fixture
from scripts.pilot_fixture import BRANCH, SOURCE


class DayCloseTransferTests(unittest.TestCase):
    setUpClass = classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    setUp = fixture.DayFinalizationTests.setUp
    login = fixture.DayFinalizationTests.login
    command = fixture.DayFinalizationTests.command
    draft = fixture.DayFinalizationTests.draft
    close = fixture.DayFinalizationTests.close

    def payload(self, text='Code,Qty\ntest-meal,12\n', *, version=0, **extra):
        body = dict(branch_id=BRANCH, business_date=DAY, expected_version=version, csv_text=text, delimiter=',',
            mapping={'columns': {'meal_id': 'Code', 'units_sold': 'Qty'}, 'date_format': '%Y-%m-%d',
                     'decimal_separator': '.', 'ignored_columns': []}, declared_data_origin='REAL',
            declared_sales_unit='portion', declared_currency='KZT', source=SOURCE, acknowledge_file_scope=True)
        body.update(extra)
        return body

    def preview(self, body, *, client=None):
        return (client or self.client).post('/api/v1/day-close/transfer/preview', json=body)

    def apply(self, body, report, *, key=None, client=None, **extra):
        request = {**body, 'proposal_sha256': report.get('proposal_sha256') or '0' * 64,
                   'acknowledge_draft_only': True, **extra}
        return (client or self.client).post('/api/v1/day-close/transfer/apply', json=request,
            headers={'Idempotency-Key': uuid.uuid4().hex if key is None else key})

    def counts(self):
        with self.factory() as db:
            return {model.__name__: db.scalar(select(func.count()).select_from(model)) for model in
                (DayClosure, DayFinalization, Record, RecordRevision, ImportBatch, ImportEvidence, Idempotency, Audit)}

    def assert_only_draft(self, before, after, *, new=1):
        for table in ('DayFinalization', 'Record', 'RecordRevision', 'ImportBatch', 'ImportEvidence'):
            self.assertEqual(after[table], before[table], table)
        self.assertEqual(after['DayClosure'], before['DayClosure'] + new)
        self.assertEqual(after['Idempotency'], before['Idempotency'] + 1)
        self.assertEqual(after['Audit'], before['Audit'] + 1)

    def test_preview_is_transient_and_apply_preserves_every_unknown_field(self):
        with self.factory() as db:
            insert_rows(db, 'fixture', 'meals', [dict(meal_id='0009', meal_name='Absent fixture meal', base_price_kzt='900', data_origin='REAL')]); db.commit()
        body = self.payload(); before = self.counts()
        response = self.preview(body)
        self.assertEqual(response.status_code, 200, response.text)
        report = response.json(); self.assertTrue(report['can_apply']); self.assertEqual(self.counts(), before)
        self.assertEqual((report['data_origin'], report['usage_mode'], report['operational_writes']), ('REAL', 'TEST', False))
        result = self.apply(body, report)
        self.assertEqual(result.status_code, 200, result.text)
        saved = result.json()
        self.assertEqual((saved['version'], saved['status'], saved['is_open']), (1, 'draft', None))
        entry = next(meal['entry'] for meal in saved['meals'] if meal['meal_id'] == 'test-meal')
        self.assertEqual(entry['units_sold'], 12)
        for field in ('state', 'available_portions', 'stockout_flag', 'promo', 'price_kzt', 'stockout_time', 'replenished_time'):
            self.assertIsNone(entry[field], field)
        self.assertIsNone(entry.get('kitchen'))
        self.assertIsNone(next(meal['entry'] for meal in saved['meals'] if meal['meal_id'] == '0009'))
        self.assertFalse(saved['completeness']['complete'])
        self.assert_only_draft(before, self.counts())
        with self.factory() as db:
            audit = db.scalar(select(Audit).where(Audit.action == 'day_close.sales_file_prefilled'))
            self.assertEqual(audit.details['received_text_sha256'], report['received_text_sha256'])
            self.assertNotIn('test-meal', json.dumps(audit.details))
            self.assertNotIn('Code', json.dumps(audit.details))
            self.assertNotIn(body['csv_text'], json.dumps(audit.details))

    def test_fill_only_keeps_measured_kitchen_and_other_known_fields(self):
        kitchen = dict(opening_portions=0, prepared_portions=20, leftover_portions=8, waste_portions=0, staff_portions=0, other_out_portions=0)
        line = dict(meal_id='test-meal', state='sold', units_sold=None, available_portions=20,
                    stockout_flag=0, promo=1, price_kzt='1500.00', kitchen=kitchen)
        response = self.command('', dict(branch_id=BRANCH, business_date=DAY, expected_version=0, is_open=1, lines=[line]), method='PUT')
        self.assertEqual(response.status_code, 200, response.text)
        old_entry = response.json()['meals'][0]['entry']; before = self.counts()
        body = self.payload('Code;Qty;Price\ntest-meal;12;\n', version=1, delimiter=';',
            mapping={'columns': {'meal_id': 'Code', 'units_sold': 'Qty', 'price_kzt': 'Price'}, 'decimal_separator': ','})
        report = self.preview(body).json(); result = self.apply(body, report)
        self.assertEqual(result.status_code, 200, result.text)
        entry = result.json()['meals'][0]['entry']
        self.assertEqual(entry, dict(old_entry, units_sold=12))
        self.assert_only_draft(before, self.counts(), new=0)

    def test_any_known_value_conflict_prevents_all_fills(self):
        self.draft(units=7)
        with self.factory() as db:
            insert_rows(db, 'fixture', 'meals', [dict(meal_id='0009', meal_name='Other fixture', base_price_kzt='900', data_origin='REAL')]); db.commit()
        body = self.payload('Code,Qty\ntest-meal,9\n0009,3\n', version=1); before = self.counts()
        report = self.preview(body).json()
        self.assertTrue(report['valid']); self.assertFalse(report['can_apply'])
        self.assertEqual(report['conflicts'][0]['code'], 'KNOWN_VALUE_CONFLICT')
        result = self.apply(body, report)
        self.assertEqual((result.status_code, result.json()['detail']['code']), (409, 'TRANSFER_CONFLICT'))
        self.assertEqual(self.counts(), before)
        with self.factory() as db:
            closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
            self.assertEqual(closure.version, 1); self.assertEqual(len(closure.lines), 1)
            self.assertEqual(closure.lines[0]['units_sold'], 7)

    def test_same_numbers_and_decimal_spelling_are_no_changes_not_another_save(self):
        self.draft(units=12); before = self.counts()
        body = self.payload('Code,Qty,Price\ntest-meal,12,1500.000\n', version=1,
            mapping={'columns': {'meal_id': 'Code', 'units_sold': 'Qty', 'price_kzt': 'Price'}})
        report = self.preview(body).json()
        self.assertTrue(report['valid']); self.assertFalse(report['can_apply']); self.assertEqual(report['conflicts'], [])
        self.assertEqual(report['counts']['unchanged_fields'], 2)
        result = self.apply(body, report)
        self.assertEqual((result.status_code, result.json()['detail']['code']), (409, 'TRANSFER_NO_CHANGES'))
        self.assertEqual(self.counts(), before)

    def test_duplicate_unknown_and_nonwhole_counts_are_not_aggregated_or_applied(self):
        cases = [('test-meal,1\ntest-meal,1', 'DUPLICATE_KEY'), ('unknown,2', 'MEAL_UNKNOWN'),
                 ('test-meal,-1', 'INVALID_INTEGER'), ('test-meal,1.5', 'INVALID_INTEGER'),
                 ('test-meal,', 'MISSING_OR_OVERSIZED_VALUE'), ('test-meal,1000000001', 'INVALID_INTEGER')]
        before = self.counts()
        for rows, code in cases:
            with self.subTest(code=code):
                body = self.payload('Code,Qty\n' + rows + '\n'); response = self.preview(body)
                self.assertEqual(response.status_code, 200, response.text)
                report = response.json(); self.assertFalse(report['valid']); self.assertIsNone(report['proposal_sha256'])
                self.assertIn(code, [item['code'] for item in report['errors']])
                self.assertEqual(self.apply(body, report).status_code, 422)
                self.assertEqual(self.counts(), before)

    def test_leading_zero_ids_zero_sales_and_optional_zero_price_are_preserved(self):
        with self.factory() as db:
            insert_rows(db, 'fixture', 'meals', [dict(meal_id='0009', meal_name='Leading zero fixture', base_price_kzt='900', data_origin='REAL')]); db.commit()
        body = self.payload('Code;Qty;Price\n0009;0;0,00\n', delimiter=';',
            mapping={'columns': {'meal_id': 'Code', 'units_sold': 'Qty', 'price_kzt': 'Price'}, 'decimal_separator': ','})
        report = self.preview(body).json(); self.assertTrue(report['can_apply'])
        result = self.apply(body, report)
        self.assertEqual(result.status_code, 200, result.text)
        entry = next(meal['entry'] for meal in result.json()['meals'] if meal['meal_id'] == '0009')
        self.assertEqual((entry['meal_id'], entry['units_sold'], entry['price_kzt'], entry['state']), ('0009', 0, '0.00', None))

    def test_mapped_date_branch_and_origin_cannot_override_explicit_scope(self):
        mapping = {'columns': {'meal_id': 'Code', 'units_sold': 'Qty', 'date': 'Date', 'branch_id': 'Branch', 'data_origin': 'Origin'}}
        for row, code in ((f'test-meal,12,2026-06-02,{BRANCH},REAL', 'DATE_SCOPE_MISMATCH'),
                          (f'test-meal,12,{DAY},different,REAL', 'BRANCH_SCOPE_MISMATCH'),
                          (f'test-meal,12,{DAY},{BRANCH},SYNTHETIC', 'ORIGIN_CONFLICT')):
            with self.subTest(code=code):
                body = self.payload('Code,Qty,Date,Branch,Origin\n' + row + '\n', mapping=mapping)
                report = self.preview(body).json()
                self.assertFalse(report['valid']); self.assertIn(code, [item['code'] for item in report['errors']])
        body = self.payload(business_date='2026-06-04')
        response = self.preview(body)
        self.assertEqual((response.status_code, response.json()['detail']['code']), (422, 'BUSINESS_DATE_IN_FUTURE'))
        self.assertEqual(self.counts()['DayClosure'], 0)

    def test_extra_columns_require_explicit_ignore_and_sensitive_content_still_fails(self):
        body = self.payload('Code,Qty,Revenue\ntest-meal,12,18000\n')
        self.assertEqual(self.preview(body).json()['detail']['code'], 'POS_MAPPING_INVALID')
        body['mapping']['ignored_columns'] = ['Revenue']
        report = self.preview(body).json(); self.assertTrue(report['can_apply'])
        self.assertIsNone(report['preview'][0]['price_kzt'])  # revenue is not a unit price
        body['csv_text'] = 'Code,Qty,Revenue\ntest-meal,12,person@example.invalid\n'
        report = self.preview(body).json(); self.assertFalse(report['valid'])
        self.assertEqual(report['errors'][0]['code'], 'POSSIBLE_PERSONAL_DATA')
        body['csv_text'] = 'Code,Qty,customer_email\ntest-meal,12,person@example.invalid\n'
        body['mapping']['ignored_columns'] = ['customer_email']
        self.assertEqual(self.preview(body).json()['detail']['code'], 'POS_HEADER_FORBIDDEN')
        body['csv_text'] = 'Code,Qty,latent_demand_ORACLE_ONLY\ntest-meal,12,100\n'
        body['mapping']['ignored_columns'] = ['latent_demand_ORACLE_ONLY']
        self.assertEqual(self.preview(body).json()['detail']['code'], 'POS_HEADER_FORBIDDEN')
        self.assertEqual(self.counts()['DayClosure'], 0)

    def test_explicit_origin_date_and_branch_columns_cannot_be_ignored_or_remapped(self):
        before = self.counts()
        for header, value in (('data_origin', 'SYNTHETIC'), ('DATA_ORIGIN', 'SYNTHETIC'),
                              ('Date', '2026-06-02'), ('branch_ID', 'foreign-branch'),
                              ('\ufeffdata_origin', 'SYNTHETIC')):
            with self.subTest(header=header):
                body = self.payload(f'Code,Qty,{header}\ntest-meal,12,{value}\n')
                body['mapping']['ignored_columns'] = [header]
                result = self.preview(body)
                self.assertEqual((result.status_code, result.json()['detail']['code']), (422, 'POS_SCOPE_MAPPING_REQUIRED'))
                result = self.apply(body, {'proposal_sha256': '0' * 64})
                self.assertEqual(result.status_code, 422)
                body['mapping']['ignored_columns'] = []
                body['mapping']['columns']['price_kzt'] = header
                self.assertEqual(self.preview(body).json()['detail']['code'], 'POS_SCOPE_MAPPING_REQUIRED')
                self.assertEqual(self.counts(), before)

    def test_apply_reparses_bytes_and_binds_the_preview_to_the_current_catalog(self):
        body = self.payload(); report = self.preview(body).json(); before = self.counts()
        altered = deepcopy(body); altered['csv_text'] = 'Code,Qty\ntest-meal,13\n'
        result = self.apply(altered, report)
        self.assertEqual((result.status_code, result.json()['detail']['code']), (409, 'TRANSFER_PREVIEW_CHANGED'))
        self.assertEqual(self.counts(), before)
        with self.factory() as db:
            meal = db.scalar(select(Record).where(Record.kind == 'meals', Record.organization_id == 'fixture'))
            meal.data = dict(meal.data, meal_name='Renamed current menu'); db.commit()
        result = self.apply(body, report)
        self.assertEqual(result.json()['detail']['code'], 'TRANSFER_PREVIEW_CHANGED')
        self.assertEqual(self.counts()['DayClosure'], 0)

    def test_exact_replay_survives_later_edit_but_reusing_key_for_new_file_conflicts(self):
        body = self.payload(); report = self.preview(body).json(); key = uuid.uuid4().hex
        first = self.apply(body, report, key=key); self.assertEqual(first.status_code, 200, first.text)
        before = self.counts()
        self.assertEqual(self.apply(body, report, key=key).json(), first.json())
        self.assertEqual(self.counts(), before)
        self.draft(version=1, units=15)
        self.assertEqual(self.apply(body, report, key=key).json(), first.json())
        altered = deepcopy(body); altered['csv_text'] = 'Code,Qty\ntest-meal,13\n'
        self.assertEqual(self.apply(altered, report, key=key).json()['detail']['code'], 'IDEMPOTENCY_CONFLICT')

    def test_version_race_allows_only_one_different_command(self):
        body = self.payload(); report = self.preview(body).json(); other = self.login('manager@service.test')
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(self.apply, body, report, client=client) for client in (self.client, other)]
            responses = [future.result() for future in futures]
        self.assertCountEqual([response.status_code for response in responses], [200, 409])
        self.assertEqual(next(response for response in responses if response.status_code == 409).json()['detail']['code'], 'STALE_VERSION')
        with self.factory() as db:
            self.assertEqual(db.get(DayClosure, ('fixture', BRANCH, DAY)).version, 1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action == 'day_close.sales_file_prefilled')), 1)

    def test_parallel_same_key_replays_one_draft_and_one_audit(self):
        body = self.payload(); report = self.preview(body).json(); other = self.login('manager@service.test'); key = uuid.uuid4().hex
        before = self.counts()
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(self.apply, body, report, client=client, key=key) for client in (self.client, other)]
            responses = [future.result() for future in futures]
        self.assertEqual([response.status_code for response in responses], [200, 200])
        self.assertEqual(responses[0].json(), responses[1].json())
        self.assert_only_draft(before, self.counts())

    def test_not_offered_closed_establishment_and_closed_day_are_not_overwritten(self):
        body = self.payload(version=1)
        for is_open, lines in ((1, [{'meal_id': 'test-meal', 'state': 'not_offered'}]), (0, [])):
            with self.subTest(is_open=is_open):
                with self.factory() as db:
                    closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
                    if closure:
                        closure.is_open = is_open; closure.lines = lines
                    else:
                        db.add(DayClosure(organization_id='fixture', branch_id=BRANCH, business_date=DAY, status='draft',
                            version=1, is_open=is_open, lines=lines, data_origin='REAL', created_by='manager', updated_by='manager', batch_ids=[]))
                    db.commit()
                before = self.counts(); report = self.preview(body).json()
                self.assertFalse(report['can_apply']); self.assertTrue(report['conflicts'])
                self.assertEqual(self.apply(body, report).status_code, 409); self.assertEqual(self.counts(), before)
        with self.factory() as db:
            db.get(DayClosure, ('fixture', BRANCH, DAY)).status = 'closed'; db.commit()
        before = self.counts(); response = self.preview(body)
        self.assertEqual(response.json()['detail']['code'], 'DAY_CLOSED')
        self.assertEqual(self.apply(body, {'proposal_sha256': '0' * 64}).json()['detail']['code'], 'DAY_CLOSED')
        self.assertEqual(self.counts(), before)

    def test_failure_after_draft_and_audit_staging_rolls_back_everything(self):
        body = self.payload(); report = self.preview(body).json(); before = self.counts()
        with patch('apps.api.day_close_transfer.day_close_view_document', side_effect=RuntimeError('Controlled receipt failure')):
            with self.assertRaises(RuntimeError):
                self.apply(body, report)
        self.assertEqual(self.counts(), before)

    def test_scope_roles_origin_source_csrf_and_explicit_confirmations_are_required(self):
        body = self.payload()
        clients = [self.login(email) for email in ('analyst@service.test', 'other@service.test')]
        before = self.counts()
        for client in clients:
            self.assertEqual(self.preview(body, client=client).status_code, 403)
        for change, code in (({'declared_data_origin': 'SYNTHETIC'}, 'POS_ORIGIN_MISMATCH'),
                             ({'source': dict(SOURCE, source_id='different')}, 'SOURCE_PROFILE_MISMATCH'),
                             ({'acknowledge_file_scope': False}, 'TRANSFER_CONFIRM_REQUIRED')):
            self.assertEqual(self.preview(dict(body, **change)).json()['detail']['code'], code)
        report = self.preview(body).json()
        self.assertEqual(self.apply(body, report, acknowledge_draft_only=False).json()['detail']['code'], 'TRANSFER_CONFIRM_REQUIRED')
        self.assertEqual(self.apply(body, report, key='').json()['detail']['code'], 'IDEMPOTENCY_REQUIRED')
        self.client.headers['X-CSRF-Token'] = 'wrong'
        self.assertEqual(self.preview(body).status_code, 403)
        self.assertEqual(self.counts(), before)

    def test_synthetic_date_stays_fixed_and_real_todays_draft_is_allowed(self):
        body = self.payload()
        report = self.preview(body).json(); self.assertTrue(report['can_apply'])
        with self.factory() as db:
            db.get(Organization, 'fixture').data_policy = 'synthetic_only'
            for record in db.scalars(select(Record).where(Record.organization_id == 'fixture')):
                record.data = dict(record.data, data_origin='SYNTHETIC')
            db.commit()
        body['declared_data_origin'] = 'SYNTHETIC'
        self.assertEqual(self.preview(body).json()['detail']['code'], 'BUSINESS_DATE_IN_FUTURE')
        body['business_date'] = '2026-01-01'
        report = self.preview(body).json(); self.assertTrue(report['can_apply'])
        self.assertEqual(self.apply(body, report).json()['data_origin'], 'SYNTHETIC')

    def test_malformed_unicode_and_partial_scans_never_apply_or_echo_file(self):
        body = self.payload('Code,Qty\ntest-meal,\ud800\n')
        # JSON escaped surrogate reaches the API without a transport encoder failure.
        headers = {'Content-Type': 'application/json', 'Idempotency-Key': uuid.uuid4().hex}
        request = dict(body, proposal_sha256='0' * 64, acknowledge_draft_only=True)
        response = self.client.post('/api/v1/day-close/transfer/apply', content=json.dumps(request), headers=headers)
        self.assertEqual((response.status_code, response.json()['detail']['code']), (422, 'VALIDATION_ERROR'))
        self.assertNotIn('test-meal', response.text)
        body = self.payload('Code,Qty\n' + '\n'.join(f'missing-{index},1' for index in range(1001)))
        report = self.preview(body).json()
        self.assertFalse(report['valid']); self.assertFalse(report['scan_complete'])
        self.assertLessEqual(len(report['errors']), transfer.MAX_ERRORS)
        self.assertEqual(self.counts()['DayClosure'], 0)

    def test_minimum_date_has_unknown_previous_day_and_applies_atomically(self):
        body = self.payload(business_date='0001-01-01'); before = self.counts()
        response = self.preview(body)
        self.assertEqual(response.status_code, 200, response.text)
        result = self.apply(body, response.json())
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['business_date'], '0001-01-01')
        self.assertIsNone(result.json()['meals'][0]['reference']['previous_day_units_sold'])
        self.assert_only_draft(before, self.counts())

    def test_malformed_rows_stop_at_error_cap_before_any_later_values_are_parsed(self):
        before = self.counts()
        for bad_row in ('test-meal,1,extra', 'person@example.com,1'):
            with self.subTest(bad_row=bad_row):
                body = self.payload('Code,Qty\n' + (bad_row + '\n') * transfer.MAX_ERRORS + ',invalid\n')
                response = self.preview(body)
                self.assertEqual(response.status_code, 200, response.text)
                report = response.json()
                self.assertFalse(report['valid']); self.assertFalse(report['scan_complete'])
                self.assertEqual(len(report['errors']), transfer.MAX_ERRORS)
                self.assertEqual(report['counts']['rows_checked'], transfer.MAX_ERRORS)
                self.assertEqual(self.apply(body, report).status_code, 422)
                self.assertEqual(self.counts(), before)

    def test_explicit_unit_and_currency_metadata_cannot_be_ignored_when_contradictory(self):
        before = self.counts()
        for header, value, code in (('unit', 'kg', 'SALES_UNIT_MISMATCH'),
                                    ('SALES_UNIT', 'L', 'SALES_UNIT_MISMATCH'),
                                    ('\ufeffunit', 'kg', 'SALES_UNIT_MISMATCH'),
                                    ('currency', 'USD', 'CURRENCY_MISMATCH'),
                                    ('CURRENCY_CODE', 'RUB', 'CURRENCY_MISMATCH')):
            with self.subTest(header=header):
                body = self.payload(f'Code,Qty,{header}\ntest-meal,12,{value}\n')
                body['mapping']['ignored_columns'] = [header]
                response = self.preview(body)
                self.assertEqual(response.status_code, 200, response.text)
                report = response.json()
                self.assertFalse(report['valid']); self.assertFalse(report['can_apply'])
                self.assertIsNone(report['proposal_sha256'])
                self.assertIn(code, [item['code'] for item in report['errors']])
                self.assertEqual(self.apply(body, report).status_code, 422)
                self.assertEqual(self.counts(), before)

    def test_exact_matching_or_unknown_metadata_preserves_portions_without_conversion(self):
        columns = ['unit', 'sales_unit', 'currency', 'currency_code']
        for values in ('portion,portion,KZT,KZT', ',,,'):
            with self.subTest(values=values):
                body = self.payload('Code,Qty,' + ','.join(columns) + '\ntest-meal,12,' + values + '\n')
                body['mapping']['ignored_columns'] = columns
                report = self.preview(body).json()
                self.assertTrue(report['valid']); self.assertTrue(report['can_apply'])
                self.assertEqual(report['preview'][0]['units_sold'], 12)
        before = self.counts()
        response = self.apply(body, report)
        self.assertEqual(response.status_code, 200, response.text)
        self.assert_only_draft(before, self.counts())

    def test_merged_draft_limit_returns_422_and_exactly_1000_meals_still_apply(self):
        meals = [dict(meal_id=f'generated-{index}', meal_name='Generated meal', base_price_kzt='1',
                      data_origin='REAL') for index in range(1000)]
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'meals', meals)
        lines = [dict(meal_id=row['meal_id']) for row in meals]
        saved = self.command('', dict(branch_id=BRANCH, business_date=DAY, expected_version=0,
                                     is_open=None, lines=lines), method='PUT')
        self.assertEqual(saved.status_code, 200, saved.text)
        body = self.payload(version=1); before = self.counts()
        response = self.preview(body)
        self.assertEqual((response.status_code, response.json()['detail']['code']), (422, 'TRANSFER_DRAFT_LIMIT'))
        response = self.apply(body, {'proposal_sha256': '0' * 64})
        self.assertEqual((response.status_code, response.json()['detail']['code']), (422, 'TRANSFER_DRAFT_LIMIT'))
        self.assertEqual(self.counts(), before)
        reduced = self.command('', dict(branch_id=BRANCH, business_date=DAY, expected_version=1,
                                       is_open=None, lines=lines[:-1]), method='PUT')
        self.assertEqual(reduced.status_code, 200, reduced.text)
        body = self.payload(version=2); report = self.preview(body).json(); before = self.counts()
        self.assertTrue(report['can_apply'])
        response = self.apply(body, report)
        self.assertEqual(response.status_code, 200, response.text)
        self.assert_only_draft(before, self.counts(), new=0)
        with self.factory() as db:
            closure = db.get(DayClosure, ('fixture', BRANCH, DAY))
            self.assertEqual(len(closure.lines), 1000)
            self.assertEqual(next(row['units_sold'] for row in closure.lines if row['meal_id'] == 'test-meal'), 12)


if __name__ == '__main__':
    unittest.main()
