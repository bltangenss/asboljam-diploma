"""Authorization and read-after-review through the application's normal HTTP endpoints."""
import csv
import io
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import unittest
import uuid
from unittest.mock import patch

from sqlalchemy import func, select

from apps.api.db import ImportBatch, ImportEvidence, Record, RecordRevision, User
from apps.api.importing import SCHEMAS, insert_rows
from apps.api import supplier_offer_history as history_service
import test_import_lineage as fixture


class OfferHistoryHttpTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp = fixture.ImportLineageTests.setUp
    client = fixture.ImportLineageTests.client

    def get(self, client, **params):
        return client.get('/api/v1/supplier_offers/price-history',
                          params={'branch_id': '1', 'supplier_id': '1', 'ingredient_id': '1', **params})

    def test_permissions_scope_inputs_and_absent_pair(self):
        client = self.client()
        for role in ('manager', 'analyst', 'admin', 'warehouse'):
            with self.factory.begin() as db:
                db.get(User, 'A-user').role = role
            response = self.get(client)
            self.assertEqual(response.status_code, 403 if role == 'warehouse' else 200, response.text)
            if role != 'warehouse':
                self.assertEqual(response.json()['public_context'], dict(organization_id='A', branch_id='1',
                    data_origin='SYNTHETIC', usage_mode='DEMO', source=None))
        with self.factory.begin() as db:
            db.get(User, 'A-user').role = 'manager'
            insert_rows(db, 'B', 'supplier_offers', [dict(supplier_id='B-ONLY', ingredient_id='1', pack_qty='1',
                unit_cost_kzt='66', min_packs=0, max_packs=10, lead_time_days=0, data_origin='SYNTHETIC')])
        self.assertEqual(self.get(client, supplier_id='B-ONLY').status_code, 404)
        self.assertEqual(self.get(client, branch_id='2').status_code, 403)
        for params in ({'limit': 51}, {'before_revision': 4}, {'head_revision': 3},
                       {'head_revision': 3, 'before_revision': 4}, {'supplier_id': ' '}, {'ingredient_id': '../2'}):
            self.assertEqual(self.get(client, **params).status_code, 422)

    def prepare_price(self, client):
        with self.factory.begin() as db:
            db.get(User, 'A-user').role = 'admin'
            saved = db.scalar(select(Record.data).filter_by(organization_id='A', kind='supplier_offers', natural_key='["1","1"]'))
        text = io.StringIO(newline='')
        writer = csv.DictWriter(text, fieldnames=SCHEMAS['supplier_offers'].split())
        writer.writeheader()
        writer.writerow(dict(saved, unit_cost_kzt='0.000000001'))
        result = client.post('/api/v1/imports/preview', json=dict(kind='supplier_offers', mode='correction',
            reason='Новое предложение поставщика', csv_text=text.getvalue()))
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()['id']

    def test_preview_is_invisible_until_commit_and_get_does_not_append(self):
        client = self.client()
        batch = self.prepare_price(client)
        self.assertEqual(self.get(client).json()['items'], [])
        confirmed = client.post('/api/v1/imports/' + batch + '/commit', headers={'Idempotency-Key': uuid.uuid4().hex})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        def sizes():
            with self.factory() as db:
                return tuple(db.scalar(select(func.count()).select_from(m)) for m in (RecordRevision, ImportBatch, ImportEvidence))
        initial = sizes()
        after = self.get(client).json()
        self.assertEqual(after['head_revision'], 1)
        self.assertEqual((after['items'][0]['previous_unit_cost_kzt'], after['items'][0]['unit_cost_kzt'],
                          after['items'][0]['reason'], after['items'][0]['actor_id']),
                         ('100', '0.000000001', 'Новое предложение поставщика', 'A-user'))
        self.assertEqual(self.get(client).json(), after)
        self.assertEqual(sizes(), initial)

    def test_one_response_pins_current_price_before_concurrent_confirmed_correction(self):
        writer = self.client()
        batch = self.prepare_price(writer)
        reader = self.client()
        entered, release = Event(), Event()
        real_query = history_service._revisions
        def interleave(*args):
            if not entered.is_set():
                # Current catalogue rows have been read; the history head has not.
                entered.set()
                if not release.wait(15):
                    raise AssertionError('writer did not release the report')
            return real_query(*args)
        with patch.object(history_service, '_revisions', interleave), ThreadPoolExecutor(max_workers=1) as thread:
            pending = thread.submit(self.get, reader)
            try:
                self.assertTrue(entered.wait(15))
                saved = writer.post('/api/v1/imports/' + batch + '/commit', headers={'Idempotency-Key': uuid.uuid4().hex})
                self.assertEqual(saved.status_code, 200, saved.text)
            finally:
                release.set()
            completed = pending.result(timeout=15)
        self.assertEqual(completed.status_code, 200, completed.text)
        old = completed.json()
        self.assertEqual((old['current_unit_cost_kzt'], old['head_revision'], old['items']), ('100', 0, []))
        updated = self.get(reader).json()
        self.assertEqual((updated['current_unit_cost_kzt'], updated['head_revision']), ('0.000000001', 1))
