"""A catalogue quotation's change history is separate from the prices paid on receipts."""
from copy import deepcopy
import json
import unittest
import uuid

from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from apps.api.data_policy import DataPolicyError, policy_context
from apps.api.db import Base, ImportBatch, ImportEvidence, Organization, OrganizationSource, Record, RecordRevision
from apps.api.importing import natural_key
from apps.api.lineage import row_digest
from apps.api.supplier_offer_history import offer_price_history


class OfferHistoryTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine('sqlite://')
        models = (Organization, OrganizationSource, Record, RecordRevision, ImportBatch, ImportEvidence)
        Base.metadata.create_all(engine, tables=[m.__table__ for m in models])
        self.addCleanup(engine.dispose)
        self.db = Session(engine)
        self.addCleanup(self.db.close)
        self.db.add(Organization(id='org', data_policy='synthetic_only', provenance='fixture', timezone='Asia/Almaty'))
        self.material = self.record('ingredients', dict(ingredient_id='0007', unit='L', data_origin='SYNTHETIC'))
        self.offer = self.record('supplier_offers', dict(supplier_id='00081', ingredient_id='0007', pack_qty='1.50',
            min_packs=0, max_packs=20, lead_time_days=0, unit_cost_kzt='0.000000001', data_origin='SYNTHETIC'))
        self.db.flush()

    def record(self, kind, data):
        row = Record(organization_id='org', kind=kind, natural_key=natural_key(kind, data), data=data)
        self.db.add(row)
        return row

    def attach(self, row, revision, before):
        context = policy_context(self.db, 'org')
        bid = uuid.uuid4().hex
        stamp = f'2026-01-01T10:{revision:02}:00+00:00'
        reason = 'Новый прайс' if before is not None else None
        source = {k: context[k] for k in ('timezone', 'currency', 'usage_mode', 'data_origin')}
        source.update(source_contract=context['source'], source_id='partner' if context['source'] else 'demo',
                      mapping_version='v1')
        evidence = ImportEvidence(batch_id=bid, organization_id='org', actor_id='actor', kind=row.kind,
            source=source, expected_state={}, summary={}, mode='correction' if before is not None else 'append',
            committed_at=stamp, reason=reason)
        item = RecordRevision(id=uuid.uuid4().hex, organization_id='org', kind=row.kind, record_id=row.id,
            natural_key=row.natural_key, revision=revision, before_data=before, after_data=deepcopy(row.data),
            before_sha256=row_digest(before) if before else None, after_sha256=row_digest(row.data),
            actor_id='actor', batch_id=bid, reason=reason, recorded_at=stamp)
        self.db.add_all([evidence, item, ImportBatch(id=bid, organization_id='org', kind=row.kind, actor_id='actor',
            rows=[dict(private_marker='must never be selected')], errors=[], status='committed')])
        self.db.flush()
        return item, evidence

    def price(self, revision, value):
        old = deepcopy(self.offer.data)
        self.offer.data = dict(old, unit_cost_kzt=value)
        return self.attach(self.offer, revision, old)

    def history(self, **kw):
        return offer_price_history(self.db, 'org', 'B', '00081', '0007', **kw)

    def real(self):
        self.db.get(Organization, 'org').data_policy = 'real_only'
        self.db.add(OrganizationSource(organization_id='org', source_id='partner', mapping_version='v1', branch_id='B',
            authorization_reference='private-attestation', purpose='test_fixture', actor_id='owner'))
        for record in (self.offer, self.material):
            record.data = dict(record.data, data_origin='REAL')
        self.db.flush()

    def test_legacy_seed_and_first_correction_dont_invent_creation_time(self):
        seed = self.history()
        self.assertEqual((seed['current_unit_cost_kzt'], seed['head_revision'], seed['history_start'], seed['items']),
                         ('0.000000001', 0, 'no_recorded_revision', []))
        self.price(1, '0')
        report = self.history()
        self.assertEqual(report['history_start'], 'previous_price_undated')
        self.assertEqual(report['items'], [dict(revision=1, kind='price_changed', previous_unit_cost_kzt='0.000000001',
            unit_cost_kzt='0', recorded_at='2026-01-01T10:01:00+00:00', actor_id='actor', reason='Новый прайс')])

    def test_creation_and_keyset_pages_include_aba_and_detect_new_head(self):
        self.attach(self.offer, 1, None)
        for idx, price in enumerate(('12.50', '1E-9', '999999999999.999999999'), start=2):
            self.price(idx, price)
        first = self.history(limit=2)
        self.assertEqual((first['history_start'], first['next_before_revision'], first['current_unit_cost_kzt']),
                         ('recorded_creation', 3, '999999999999.999999999'))
        self.assertEqual([(i['previous_unit_cost_kzt'], i['unit_cost_kzt']) for i in first['items']],
                         [('0.000000001', '999999999999.999999999'), ('12.5', '0.000000001')])
        second = self.history(limit=2, before_revision=3, head_revision=4)
        self.assertEqual([i['revision'] for i in second['items']], [2, 1])
        self.assertIsNone(second['next_before_revision'])
        self.assertIsNone(second['items'][1]['previous_unit_cost_kzt'])
        self.price(5, '16')
        with self.assertRaises(DataPolicyError) as raised:
            self.history(limit=2, before_revision=3, head_revision=4)
        self.assertEqual(raised.exception.code, 'OFFER_HISTORY_CHANGED')

    def test_real_legacy_is_unknown_and_public_source_excludes_attestation(self):
        self.real()
        result = self.history()
        self.assertEqual((result['history_start'], result['current_unit_cost_kzt'], result['unit'], result['items']),
                         ('unverified', None, None, []))
        self.attach(self.material, 1, None)
        self.attach(self.offer, 1, None)
        self.assertNotIn('private-attestation', json.dumps(self.history()))
        with self.assertRaises(DataPolicyError) as caught:
            offer_price_history(self.db, 'org', 'wrong', '00081', '0007')
        self.assertEqual(caught.exception.status, 403)

    def test_source_actor_and_canonical_hash_changes_fail_closed(self):
        self.real()
        self.attach(self.material, 1, None)
        self.attach(self.offer, 1, None)
        item, evidence = self.price(2, '0')
        for obj, field, replacement in ((item, 'after_sha256', 'wrong'), (item, 'reason', 'Different reason'),
                (evidence, 'actor_id', 'other'), (evidence, 'source', dict(evidence.source, source_contract=None)),
                (evidence, 'source', dict(evidence.source, source_contract=dict(evidence.source['source_contract'], authorization_reference='different'))),
                (item, 'recorded_at', '2026-01-01'), (self.material, 'data', dict(self.material.data, unit='kg')),
                (self.offer, 'data', dict(self.offer.data, pack_qty='invalid decimal'))):
            with self.subTest(field=field):
                old = getattr(obj, field)
                setattr(obj, field, replacement)
                with self.assertRaises(DataPolicyError) as caught:
                    self.history()
                self.assertEqual(caught.exception.code, 'OFFER_HISTORY_UNVERIFIED')
                setattr(obj, field, old)
        self.assertEqual(self.history()['current_unit_cost_kzt'], '0')

    def test_wrong_tenant_disconnected_chain_and_non_price_revision_are_hidden(self):
        self.db.add(Organization(id='other', data_policy='synthetic_only', provenance='fixture', timezone='Asia/Almaty'))
        with self.assertRaises(DataPolicyError) as caught:
            offer_price_history(self.db, 'other', 'B', '00081', '0007')
        self.assertEqual(caught.exception.status, 404)
        self.attach(self.offer, 1, None)
        rev, _ = self.price(2, '18')
        self.offer.data = dict(self.offer.data, pack_qty='3')
        self.price(3, '20')
        with self.assertRaises(DataPolicyError):
            self.history(limit=1)
        self.db.delete(rev)
        self.db.flush()
        with self.assertRaises(DataPolicyError):
            self.history(limit=1)

    def test_one_page_has_bounded_keyed_queries_and_excludes_import_payloads(self):
        self.attach(self.offer, 1, None)
        for revision in range(2, 15):
            self.price(revision, str(revision))
        self.db.commit()
        statements = []
        def capture(connection, cursor, st, parameters, context, many):
            statements.append(st.lower())
        engine = self.db.get_bind()
        event.listen(engine, 'before_cursor_execute', capture)
        try:
            result = self.history(limit=3)
        finally:
            event.remove(engine, 'before_cursor_execute', capture)
        self.assertEqual(len(result['items']), 3)
        self.assertLessEqual(len(statements), 6)
        self.assertFalse(any('import_batches.rows' in q or 'import_evidence.summary' in q for q in statements))
        self.assertTrue(all('record_revisions.natural_key =' in q for q in statements if 'from record_revisions' in q))
