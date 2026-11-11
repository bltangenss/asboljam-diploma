"""Request-local read reuse must preserve REAL evidence and mutation freshness."""
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from apps.api import day_finalization as finalization
from apps.api.data_policy import policy_context
from apps.api.db import (DayClosure, DayFinalization, Organization, OrganizationSource,
                         make_engine, migrate, sessions)
from apps.api.importing import insert_rows
from apps.api.lineage import capture_lineage, input_freshness
from database_fixture import isolated_database_url
from scripts.pilot_fixture import BRANCH, SOURCE, dataset


DECLARED = '2026-06-03T15:00:00+00:00'


class FinalizationFreshnessCacheTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='finalization-cache-')
        self.addCleanup(temporary.cleanup)
        self.engine = make_engine(isolated_database_url('sqlite:///' + (Path(temporary.name) / 'isolated.sqlite').as_posix()))
        self.addCleanup(self.engine.dispose)
        migrate(self.engine)
        self.factory = sessions(self.engine)
        clock = patch('apps.api.day_finalization.now', return_value=DECLARED)
        clock.start(); self.addCleanup(clock.stop)
        generated = dataset('2026-06-02')
        self.sales = generated['daily_sales'][-3:]
        with self.factory.begin() as db:
            db.add(Organization(id='fixture', name='ARTIFICIAL TEST ONLY', timezone='Asia/Qyzylorda',
                currency='KZT', status='active', data_policy='real_only', provenance='test_fixture'))
            db.add(OrganizationSource(organization_id='fixture', **SOURCE, branch_id=BRANCH,
                authorization_reference='generated-test-reference', purpose='test_fixture',
                version=1, actor_id='test_operator'))
            for kind in ('branches', 'meals'):
                insert_rows(db, 'fixture', kind, generated[kind])
            insert_rows(db, 'fixture', 'daily_sales', self.sales)
            for row in self.sales:
                db.add(DayClosure(organization_id='fixture', branch_id=BRANCH, business_date=row['date'],
                    status='closed', version=2, is_open=1, data_origin='REAL',
                    lines=[dict(meal_id=row['meal_id'], state='sold', units_sold=row['units_sold'],
                        available_portions=row['available_portions'], stockout_flag=0, promo=0, price_kzt=row['price_kzt'])],
                    created_by='test_operator', updated_by='test_operator', closed_by='test_operator'))
            db.flush()
            for row in self.sales[:2]:
                self.add_evidence(db, row)
            db.flush()
            # One legacy date deliberately has no finalization yet.
            self.lineage = capture_lineage(db, 'fixture', [dict(kind='daily_sales', branch_id=BRANCH,
                date_lte=self.sales[-1]['date'], rows=self.sales)])
        self.assertEqual(len(self.lineage['day_finalizations']), 2)

    def add_evidence(self, db, row):
        closure = db.get(DayClosure, ('fixture', BRANCH, row['date']))
        sealed = finalization._closure_document(closure)
        context = policy_context(db, 'fixture')
        db.add(DayFinalization(id='fixture-' + row['date'], organization_id='fixture', branch_id=BRANCH,
            business_date=row['date'], closure_version=2, mode='calendar_elapsed', declared_by='test_operator',
            declared_at_utc=DECLARED, timezone=context['timezone'], reason=None, source_context=deepcopy(context),
            sealed_sales=[deepcopy(row)], sealed_closure=sealed,
            sales_sha256=finalization.sales_digest([row]), closure_sha256=finalization._digest(sealed)))

    def test_read_cache_reuses_exact_validations_but_uncached_calls_recheck(self):
        with self.factory() as db, patch('apps.api.day_finalization.finalization_freshness',
                wraps=finalization.finalization_freshness) as checked:
            cache = {}
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'unchanged')
            self.assertEqual(input_freshness(db, 'fixture', deepcopy(self.lineage), state_cache=cache), 'unchanged')
            self.assertEqual(checked.call_count, 2)
            self.assertEqual(input_freshness(db, 'fixture', self.lineage), 'unchanged')
            self.assertEqual(input_freshness(db, 'fixture', self.lineage), 'unchanged')
            self.assertEqual(checked.call_count, 6)

    def test_same_id_tampered_metadata_cannot_borrow_a_valid_cached_result(self):
        with self.factory() as db, patch('apps.api.day_finalization.finalization_freshness',
                wraps=finalization.finalization_freshness) as checked:
            cache = {}
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'unchanged')
            for field, replacement in (('sales_sha256', '0' * 64), ('closure_version', 999)):
                with self.subTest(field=field):
                    altered = deepcopy(self.lineage)
                    altered['day_finalizations'][0][field] = replacement
                    before = checked.call_count
                    self.assertEqual(input_freshness(db, 'fixture', altered, state_cache=cache), 'changed')
                    self.assertEqual(checked.call_count, before + 1)
            altered = deepcopy(self.lineage)
            altered['day_finalizations'][0]['source_context']['source']['mapping_version'] = 'tampered'
            self.assertEqual(input_freshness(db, 'fixture', altered, state_cache=cache), 'changed')
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'unchanged')

    def test_revocation_is_detected_by_a_new_request_and_even_an_existing_read_cache(self):
        cache = {}
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'unchanged')
            self.assertTrue(finalization.revoke_finalization(db, 'fixture', BRANCH, self.sales[0]['date'],
                actor_id='test_operator', reason='Generated revocation'))
            db.commit()
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'changed')
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache={}), 'changed')

    def test_source_change_is_rechecked_without_cache_and_on_a_new_request(self):
        cache = {}
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'unchanged')
            db.get(OrganizationSource, 'fixture').mapping_version = 'reconfigured'
            db.commit()
            # Worker/mutation callers omit the optional request cache.
            self.assertEqual(input_freshness(db, 'fixture', self.lineage), 'changed')
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache={}), 'changed')
        with self.factory() as db:
            # Session identity is part of the validation key, even if a caller
            # mistakenly supplies a prior request's cache object.
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'changed')

    def test_new_declaration_cannot_be_hidden_by_cached_prior_day_validations(self):
        cache = {}
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'unchanged')
            self.add_evidence(db, self.sales[-1])
            db.commit()
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache=cache), 'changed')

    def test_uncached_same_session_check_observes_changed_sealed_closure_fields(self):
        with self.factory() as db:
            self.assertEqual(input_freshness(db, 'fixture', self.lineage, state_cache={}), 'unchanged')
            closure = db.get(DayClosure, ('fixture', BRANCH, self.sales[0]['date']))
            lines = deepcopy(closure.lines)
            lines[0]['kitchen'] = {'prepared_portions': 30}
            closure.lines = lines
            db.commit()
            self.assertEqual(input_freshness(db, 'fixture', self.lineage), 'changed')


if __name__ == '__main__':
    unittest.main()
