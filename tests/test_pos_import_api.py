"""Isolated synthetic fixtures for the explicit POS-to-canonical bridge."""
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from apps.api.db import ImportBatch, ImportReceipt, Organization, OrganizationSource, Record, User
from apps.api.importing import insert_rows
from api_fixture import create_app
from database_fixture import isolated_database_url
from apps.api.security import password_hash

PASSWORD = 'Synthetic-POS-test-2026!'
ORIGIN = {'Origin': 'http://localhost:3000'}
FIELDS = ['date', 'branch_id', 'meal_id', 'units_sold', 'available_portions', 'stockout_flag', 'is_open', 'promo', 'price_kzt']
HEADERS = ['business_date', 'location_code', 'product_code', 'sold_portions', 'available', 'shortage', 'opened', 'promotion', 'unit_price']


class PosImportApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password_hash = password_hash(PASSWORD)

    def setUp(self):
        env = patch.dict(os.environ, {'ASBOLJAM_ENV': 'local', 'COOKIE_SECURE': 'false', 'ALLOWED_ORIGINS': ORIGIN['Origin']})
        env.start()
        self.addCleanup(env.stop)
        Path('.cache').mkdir(exist_ok=True)
        temporary = tempfile.TemporaryDirectory(prefix='night-pos-api-', dir='.cache')
        self.addCleanup(temporary.cleanup)
        self.app = create_app(isolated_database_url('sqlite:///' + (Path(temporary.name).resolve() / 'test.sqlite').as_posix()))
        self.addCleanup(self.app.state.engine.dispose)
        self.factory = self.app.state.sessions
        with self.factory() as db:
            for org in ('A', 'B'):
                db.add(Organization(id=org, name='Synthetic fixture', timezone='Asia/Qyzylorda', data_policy='synthetic_only', provenance='test_fixture'))
                insert_rows(db, org, 'branches', [{'branch_id': '001', 'branch_name': 'Synthetic fixture', 'data_origin': 'SYNTHETIC'}, {'branch_id': '002', 'branch_name': 'Other fixture', 'data_origin': 'SYNTHETIC'}])
                insert_rows(db, org, 'meals', [{'meal_id': '0009', 'meal_name': 'Synthetic meal', 'base_price_kzt': '1250.10', 'data_origin': 'SYNTHETIC'}])
            for identifier, org, role in [('admin', 'A', 'admin'), ('manager', 'A', 'manager'), ('analyst', 'A', 'analyst'), ('warehouse', 'A', 'warehouse'), ('foreign', 'B', 'manager')]:
                db.add(User(id=identifier, organization_id=org, email=identifier+'@fixture.invalid', password_hash=self.password_hash, role=role, branch_ids=['001']))
            db.commit()

    def client(self, user='manager'):
        client = TestClient(self.app)
        self.addCleanup(client.close)
        login = client.post('/api/v1/session/login', json={'email': user+'@fixture.invalid', 'password': PASSWORD}, headers=ORIGIN)
        self.assertEqual(login.status_code, 200, login.text)
        client.headers.update({**ORIGIN, 'X-CSRF-Token': login.json()['csrf_token']})
        return client

    def source(self, *, values=None, headers=None, delimiter=';', bom=True):
        out = io.StringIO(newline='')
        writer = csv.writer(out, delimiter=delimiter, lineterminator='\n')
        writer.writerow(headers or HEADERS)
        writer.writerow(values or ['31.12.2025', '001', '0009', '7', '10', '0', '1', '0', '1250,10'])
        return ('\ufeff' if bom else '') + out.getvalue()

    def payload(self, **overrides):
        return dict(branch_id='001', csv_text=self.source(), delimiter=';', mapping={'mapping_version': '1', 'columns': dict(zip(FIELDS, HEADERS)), 'date_format': '%d.%m.%Y', 'decimal_separator': ','}, declared_data_origin='SYNTHETIC', declared_sales_unit='portion', declared_currency='KZT', source={'source_id': 'fixture-export', 'mapping_version': 'venue-v1'}, **overrides)

    def count(self, model=ImportBatch, **filters):
        with self.factory() as db:
            return db.scalar(select(func.count()).select_from(model).filter_by(**filters))

    def test_header_inspection_is_not_row_validation_and_writes_no_batch(self):
        client = self.client()
        text = self.source(values=['bad date', '001', '0009', 'bad', '10', '0', '1', '0', 'bad'])
        response = client.post('/api/v1/imports/pos/inspect', json={'branch_id': '001', 'csv_text': text, 'delimiter': ';'})
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data['headers'], HEADERS)
        self.assertFalse(data['rows_validated'])
        self.assertFalse(data['import_performed'])
        self.assertEqual(data['required_fields'], FIELDS)
        self.assertEqual(data['received_pos_text_sha256'], hashlib.sha256(text.encode()).hexdigest())
        self.assertEqual(self.count(), 0)

    def test_valid_preview_preserves_ids_decimals_evidence_and_existing_idempotent_commit(self):
        client = self.client()
        payload = self.payload()
        payload['source']['declared_original_sha256'] = hashlib.sha256(payload['csv_text'].encode()).hexdigest()
        response = client.post('/api/v1/imports/pos/preview', json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        batch = result['batch']
        self.assertTrue(result['adapter']['valid'])
        self.assertTrue(batch['can_commit'])
        self.assertEqual(batch['preview'][0]['branch_id'], '001')
        self.assertEqual(batch['preview'][0]['meal_id'], '0009')
        self.assertEqual(batch['preview'][0]['price_kzt'], '1250.10')
        self.assertEqual(batch['preview'][0]['date'], '2025-12-31')
        self.assertFalse(batch['source']['original_hash_verified'])
        evidence = batch['source']['pos_adapter']
        self.assertEqual(evidence['received_pos_text_sha256'], hashlib.sha256(payload['csv_text'].encode()).hexdigest())
        self.assertNotEqual(evidence['received_pos_text_sha256'], batch['received_text_sha256'])
        self.assertEqual(evidence['origin_evidence'], 'operator_declaration_only')
        self.assertEqual(evidence['mapping']['columns'], payload['mapping']['columns'])
        self.assertNotIn('1250', str(evidence))
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)
        self.assertEqual(client.get('/api/v1/imports/'+batch['id']).json(), batch)
        for _ in range(2):
            commit = client.post('/api/v1/imports/'+batch['id']+'/commit', headers={'Idempotency-Key': 'synthetic-pos-commit'})
            self.assertEqual(commit.status_code, 200, commit.text)
        self.assertEqual(self.count(Record, kind='daily_sales'), 1)
        self.assertEqual(self.count(ImportReceipt), 1)
        foreign = self.client('foreign').get('/api/v1/imports/'+batch['id'])
        self.assertEqual(foreign.status_code, 404)

    def test_sparse_export_does_not_infer_operational_fields(self):
        client = self.client()
        payload = self.payload()
        payload['mapping']['columns'] = {field: header for field, header in zip(FIELDS[:4], HEADERS[:4])}
        payload['csv_text'] = self.source(headers=HEADERS[:4], values=['31.12.2025', '001', '0009', '7'])
        response = client.post('/api/v1/imports/pos/preview', json=payload)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['detail']['code'], 'POS_MAPPING_INVALID')
        self.assertEqual(self.count(), 0)
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)

    def test_invalid_values_duplicates_extra_columns_and_personal_data_create_no_batch(self):
        client = self.client()
        cases = [self.source(values=['31.12.2025','001','0009','11','10','0','1','0','1250,10']),
                 self.source(values=['31.12.2025','001','0009','7','10','0','0','0','1250,10']),
                 self.source(values=['31.12.2025','001','0009','7','10','0','1','0','person@example.invalid']),
                 self.source(headers=HEADERS+['extra'], values=['31.12.2025','001','0009','7','10','0','1','0','1250,10','0'])]
        cases.append(self.source() + self.source(bom=False).split('\n')[1]+'\n')
        for text in cases:
            with self.subTest(text=text[-25:]):
                payload = self.payload(); payload['csv_text'] = text
                response = client.post('/api/v1/imports/pos/preview', json=payload)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertIsNone(response.json()['batch'])
                self.assertFalse(response.json()['adapter']['valid'])
                self.assertNotIn('person@example.invalid', response.text)
        self.assertEqual(self.count(), 0)
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)

    def test_unknown_reference_remains_canonical_invalid_and_cannot_commit(self):
        payload = self.payload(); payload['csv_text'] = self.source(values=['31.12.2025','001','0999','7','10','0','1','0','1250,10'])
        client = self.client(); response = client.post('/api/v1/imports/pos/preview', json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        batch = response.json()['batch']
        self.assertTrue(response.json()['adapter']['valid'])
        self.assertFalse(batch['can_commit'])
        self.assertIn('UNKNOWN_REFERENCE', [error['code'] for error in batch['errors']])
        commit = client.post('/api/v1/imports/'+batch['id']+'/commit', headers={'Idempotency-Key': 'invalid-pos'})
        self.assertEqual(commit.status_code, 422)
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)

    def test_roles_branch_csrf_origin_and_declared_hash_are_enforced(self):
        payload = self.payload()
        for role in ('analyst', 'warehouse'):
            self.assertEqual(self.client(role).post('/api/v1/imports/pos/preview', json=payload).status_code, 403)
        client = self.client()
        wrong = {**payload, 'branch_id': '002'}
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=wrong).status_code, 403)
        wrong = {**payload, 'csv_text': self.source(values=['31.12.2025','002','0009','7','10','0','1','0','1250,10'])}
        response = client.post('/api/v1/imports/pos/preview', json=wrong)
        self.assertEqual(response.json()['detail']['code'], 'POS_BRANCH_MISMATCH')
        wrong = {**payload, 'declared_data_origin': 'REAL'}
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=wrong).json()['detail']['code'], 'POS_ORIGIN_MISMATCH')
        payload['source']['declared_original_sha256'] = 'a'*64
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=payload).json()['detail']['code'], 'POS_FILE_HASH_MISMATCH')
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=payload, headers={'X-CSRF-Token': 'wrong'}).status_code, 403)
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=payload, headers={'Origin': 'https://untrusted.invalid'}).status_code, 403)
        self.assertEqual(self.count(), 0)

    def test_forbidden_duplicate_and_malformed_headers_are_rejected_without_echo(self):
        client = self.client()
        for text in ('customer_email\nperson@example.invalid\n', 'same,same\n1,2\n', '"unterminated\n1,2', '\ud800'):
            response = client.post('/api/v1/imports/pos/inspect', content=json.dumps({'branch_id':'001','csv_text':text,'delimiter':','}), headers={'Content-Type':'application/json'})
            self.assertEqual(response.status_code, 422, response.text)
            self.assertNotIn('person@example.invalid', response.text)
        self.assertEqual(self.count(), 0)

    def test_source_evidence_cannot_be_forged_and_mapping_fields_are_strict(self):
        client = self.client()
        payload = self.payload(); payload['source']['original_hash_verified'] = True
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=payload).status_code, 422)
        payload = self.payload(); payload['mapping']['constants'] = {'available_portions':'0'}
        self.assertEqual(client.post('/api/v1/imports/pos/preview', json=payload).status_code, 422)
        self.assertEqual(self.count(), 0)

    def test_real_source_contract_is_required_and_preserved_for_test_fixture(self):
        with self.factory() as db:
            org = db.get(Organization, 'A'); org.data_policy='real_only'
            db.add(OrganizationSource(organization_id='A', source_id='registered-fixture', mapping_version='registered-v1', branch_id='001', authorization_reference='synthetic-test-only', purpose='test_fixture', version=1, actor_id='admin'))
            for record in db.scalars(select(Record).where(Record.organization_id=='A')):
                if record.branch_id == '002':
                    db.delete(record)
                else:
                    record.data = {**record.data, 'data_origin':'REAL'}
            db.commit()
        client=self.client(); payload=self.payload(); payload['declared_data_origin']='REAL'
        response=client.post('/api/v1/imports/pos/preview',json=payload)
        self.assertEqual(response.json()['detail']['code'],'SOURCE_PROFILE_MISMATCH')
        payload['source']={'source_id':'registered-fixture','mapping_version':'registered-v1'}
        response=client.post('/api/v1/imports/pos/preview',json=payload)
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual(response.json()['batch']['source']['usage_mode'],'TEST')
        self.assertEqual(response.json()['batch']['preview'][0]['data_origin'],'REAL')
        self.assertEqual(self.count(Record,kind='daily_sales'),0)


if __name__ == '__main__':
    unittest.main()
