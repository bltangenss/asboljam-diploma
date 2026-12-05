"""A price change is an explicit reviewed correction. Other commercial terms and past orders are frozen."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import csv
from io import StringIO
import unittest
import uuid

from sqlalchemy import func, select

from apps.api.db import Audit, ImportBatch, ImportEvidence, Organization, OrganizationSource, Plan, Record, RecordRevision, User
from apps.api.importing import SCHEMAS, insert_rows
from apps.api.lineage import row_digest
from apps.worker import main as worker
import test_production_plans as fixture


class SupplierOfferPriceCorrectionTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ProductionPlanTests.setUpClass.__func__)
    client = fixture.ProductionPlanTests.client
    compute_forecast = fixture.ProductionPlanTests.compute_forecast
    payload = fixture.ProductionPlanTests.payload
    save = fixture.ProductionPlanTests.save
    enqueue = fixture.ProductionPlanTests.enqueue
    calculate = fixture.ProductionPlanTests.calculate

    def setUp(self):
        fixture.ProductionPlanTests.setUp(self)
        with self.factory.begin() as db:
            for org in ('A', 'B'):
                db.get(User, org + '-user').role = 'admin'
            for role in ('manager', 'analyst', 'warehouse', 'admin'):
                db.add(User(id='other-' + role, organization_id='A', email=role + '@fixture.invalid',
                            password_hash=self.password_hash, branch_ids=['1'], role=role))
            record = db.scalar(select(Record).filter_by(organization_id='A', kind='supplier_offers'))
            record.data = dict(record.data, pack_qty='1.00')
            self.offer = deepcopy(record.data)
        self.admin = self.client()

    def preview(self, rows, *, client=None, reason='New supplier quotation', source=None, **extra):
        text = StringIO(newline='')
        writer = csv.DictWriter(text, fieldnames=SCHEMAS['supplier_offers'].split())
        writer.writeheader()
        writer.writerows(rows)
        body = dict(kind='supplier_offers', csv_text=text.getvalue(), mode='correction', reason=reason, **extra)
        if source:
            body['source'] = source
        return (client or self.admin).post('/api/v1/imports/preview', json=body)

    def checked(self, rows, **other):
        response = self.preview(rows, **other)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['can_commit'], response.text)
        return response.json()

    def commit(self, batch, key=None, client=None):
        return (client or self.admin).post('/api/v1/imports/' + batch['id'] + '/commit',
            headers={'Idempotency-Key': key or uuid.uuid4().hex})

    def value(self):
        with self.factory() as db:
            return db.scalar(select(Record.data).filter_by(organization_id='A', kind='supplier_offers',
                                                           natural_key='["1","1"]'))

    def test_confirmation_records_only_price_reason_author_and_preserves_original_pack_representation(self):
        before = self.offer
        after = dict(before, unit_cost_kzt='1E-9')
        prepared = self.checked([dict(after, pack_qty='1.00000')], reason='  Updated quotation from supplier  ')
        self.assertEqual(self.value(), before)
        self.assertEqual(prepared['changes'], [dict(key='["1","1"]', operation='update', before=before, after=after)])
        self.assertEqual((prepared['counts']['updated'], prepared['counts']['new']), (1, 0))
        receipt = self.commit(prepared, 'price-replay')
        self.assertEqual(receipt.status_code, 200, receipt.text)
        self.assertEqual(self.value(), after)
        zero = self.checked([dict(before, unit_cost_kzt='0.00')])
        self.assertEqual(self.commit(zero).json()['updated_rows'], 1)
        self.assertEqual(self.commit(prepared, 'price-replay').json(), receipt.json())
        unchanged = self.checked([dict(before, unit_cost_kzt='0')])
        self.assertEqual(unchanged['changes'][0]['operation'], 'unchanged')
        self.assertEqual(self.commit(unchanged).json()['unchanged_rows'], 1)
        with self.factory() as db:
            revisions = list(db.scalars(select(RecordRevision).filter_by(organization_id='A', kind='supplier_offers')
                                        .order_by(RecordRevision.revision)))
            self.assertEqual([item.revision for item in revisions], [1, 2])
            first = revisions[0]
            self.assertEqual((first.before_data, first.after_data, first.before_sha256, first.after_sha256),
                             (before, after, row_digest(before), row_digest(after)))
            self.assertEqual((first.reason, first.actor_id, first.batch_id), ('Updated quotation from supplier', 'A-user', prepared['id']))
            event = db.scalar(select(Audit).filter_by(action='import.corrected', entity_id=prepared['id']))
            self.assertEqual((event.actor_id, event.details['reason'], event.details['kind']),
                             ('A-user', first.reason, 'supplier_offers'))
            self.assertEqual(db.scalar(select(Record.data).filter_by(organization_id='B', kind='supplier_offers'))['unit_cost_kzt'], '100')

    def test_changed_pack_limits_lead_unknown_pair_invalid_prices_and_mixed_batch_are_refused(self):
        for code, value in (('pack_qty', '0.5'), ('min_packs', 2), ('max_packs', 50), ('lead_time_days', 2)):
            with self.subTest(field=code):
                result = self.preview([dict(self.offer, unit_cost_kzt='250', **{code: value})]).json()
                self.assertFalse(result['can_commit'])
                self.assertEqual((result['errors'][0]['code'], result['errors'][0]['field']),
                                 ('SUPPLIER_OFFER_PRICE_ONLY', code))
        for price in ('-1', '1.0000000001', '1000000000001', 'nan'):
            check = self.preview([dict(self.offer, unit_cost_kzt=price)]).json()
            self.assertFalse(check['can_commit'])
            self.assertEqual(check['errors'][0]['field'], 'unit_cost_kzt')
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'suppliers', [dict(supplier_id='0002', supplier_name='Second', lead_time_days=0,
                                                      data_origin='SYNTHETIC')])
        second = dict(self.offer, supplier_id='0002')
        missing = self.preview([dict(self.offer, unit_cost_kzt='250'), second]).json()
        self.assertEqual(missing['errors'][0]['code'], 'CORRECTION_REQUIRES_EXISTING_KEY')
        self.assertEqual(self.commit(missing).status_code, 422)
        self.assertEqual(self.value(), self.offer)
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'supplier_offers', [second])
        # A valid line preceding one forbidden modification cannot be published independently.
        mixed = self.preview([dict(self.offer, unit_cost_kzt='230'), dict(second, max_packs=80, unit_cost_kzt='75')]).json()
        self.assertFalse(mixed['valid'])
        self.assertEqual(self.commit(mixed).status_code, 422)
        self.assertEqual(self.value(), self.offer)

    def test_commit_rechecks_terms_previewed_price_and_reason_before_any_row_is_written(self):
        for tamper, error in (('pack_qty', 'SUPPLIER_OFFER_PRICE_ONLY'), ('unit_cost_kzt', 'IMPORT_PREVIEW_REQUIRED'),
                              ('reason', 'CORRECTION_REASON_REQUIRED')):
            with self.subTest(tamper=tamper):
                batch = self.checked([dict(self.offer, unit_cost_kzt='123.40')])
                # An interrupted, restored or malformed draft must not publish terms the administrator did not review.
                with self.factory.begin() as db:
                    if tamper == 'reason':
                        db.get(ImportEvidence, batch['id']).reason = ' '
                    else:
                        record = db.get(ImportBatch, batch['id'])
                        record.rows = [dict(record.rows[0], **{tamper: '21'})]
                denied = self.commit(batch)
                self.assertIn(denied.status_code, (409, 422))
                self.assertEqual(denied.json()['detail']['code'], error)
                self.assertEqual(self.value(), self.offer)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(RecordRevision)), 0)

    def test_manager_warehouse_analyst_foreign_tenant_and_changed_real_source_cannot_publish(self):
        source = dict(source_id='test-supplier', mapping_version='price-v1')
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A', **source, branch_id='1', purpose='test_fixture',
                                      authorization_reference='private-fixture', actor_id='test-operator'))
            for record in db.scalars(select(Record).filter_by(organization_id='A')):
                if record.kind == 'branches' and record.branch_id == '2':
                    db.delete(record)  # This REAL fixture has one registered branch.
                else:
                    record.data = dict(record.data, data_origin='REAL')
        row = dict(self.offer, data_origin='REAL', unit_cost_kzt='250.5')
        for reason in (None, '  ab ', 'x' * 1001):
            self.assertEqual(self.preview([row], reason=reason, source=source).status_code, 422)
        for who in ('manager', 'warehouse', 'analyst'):
            self.assertEqual(self.preview([row], client=self.client(who), source=source).status_code, 403)
        self.assertEqual(self.preview([row], source=dict(source, mapping_version='wrong')).json()['detail']['code'], 'SOURCE_PROFILE_MISMATCH')
        batch = self.checked([row], source=source)
        for who in ('admin', 'B'):
            self.assertEqual(self.commit(batch, client=self.client(who)).status_code, 404)
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'A').mapping_version = 'price-v2'
        self.assertEqual(self.commit(batch).json()['detail']['code'], 'SOURCE_CONTEXT_CHANGED')
        self.assertEqual(self.value()['unit_cost_kzt'], '100')

    def test_concurrent_admins_and_aba_never_publish_an_obsolete_price(self):
        another = self.client('admin')
        old = self.checked([dict(self.offer, unit_cost_kzt='270')])
        a = self.checked([dict(self.offer, unit_cost_kzt='150')])
        b = self.checked([dict(self.offer, unit_cost_kzt='399')], client=another)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda pair:self.commit(pair[0], client=pair[1]), [(a, self.admin), (b, another)]))
        self.assertCountEqual([r.status_code for r in results], [200, 409])
        self.assertEqual(next(r for r in results if r.status_code == 409).json()['detail']['code'], 'STALE_IMPORT')
        self.assertEqual(self.commit(self.checked([self.offer])).status_code, 200)
        self.assertEqual(self.value(), self.offer)
        obsolete = self.commit(old)
        self.assertEqual((obsolete.status_code, obsolete.json()['detail']['code']), (409, 'STALE_IMPORT'))

    def test_approved_order_and_exports_keep_old_terms_pending_computation_uses_its_frozen_inputs(self):
        forecast = self.compute_forecast(self.admin)
        portions = self.save(self.admin, forecast, 30)
        purchase = self.calculate(self.admin, forecast, portions['id'])
        route = '/api/v1/plans/' + purchase['id']
        decision = dict(expected_version=1, reason='Human reviewed the old price', acknowledge_shortage=True)
        approved = self.admin.post(route + '/approve', json=decision, headers={'Idempotency-Key': 'approved-before-price'})
        self.assertEqual(approved.status_code, 200, approved.text)
        exported = self.admin.get(route + '/export')
        supplier_export = self.admin.get(route + '/supplier-order?supplier_id=1&version=2&language=ru')
        self.assertEqual((exported.status_code, supplier_export.status_code), (200, 200))
        queued = self.enqueue(self.admin, forecast, portions['id']).json()['run_id']
        with self.factory() as db:
            frozen = deepcopy(db.get(Plan, purchase['id']).result)
        self.assertTrue(frozen['lines'])
        self.assertEqual(self.commit(self.checked([dict(self.offer, unit_cost_kzt='250')])).status_code, 200)
        self.assertEqual(self.admin.get(route + '/export').content, exported.content)
        self.assertEqual(self.admin.get(route + '/supplier-order?supplier_id=1&version=2&language=ru').content, supplier_export.content)
        self.assertTrue(worker.run_once(self.factory, calculator=worker.inline_calculation))
        pending = self.admin.get('/api/v1/plans/' + queued).json()
        self.assertEqual((pending['status'], pending['input_freshness'], pending['lines'][0]['unit_cost_kzt']),
                         ('ready', 'changed', '100'))
        denied = self.admin.post('/api/v1/plans/' + queued + '/approve', json=decision, headers={'Idempotency-Key': 'stale-price'})
        self.assertEqual((denied.status_code, denied.json()['detail']['code']), (409, 'INPUTS_CHANGED'))
        with self.factory() as db:
            stored = db.get(Plan, purchase['id'])
            self.assertEqual((stored.status, stored.version, stored.result), ('approved', 2, frozen))
        new = self.calculate(self.admin, forecast, portions['id'])
        self.assertEqual((new['input_freshness'], new['lines'][0]['unit_cost_kzt']), ('unchanged', '250'))
