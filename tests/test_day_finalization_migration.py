"""Migration0013 preserves earlier closures/imports/results; it invents no finality."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from sqlalchemy import inspect, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.schema import CreateTable

from apps.api import migrations
from apps.api.db import Base, DayClosure, DayFinalization, Idempotency, Job, Record, make_engine, migrate


class DayFinalizationMigrationTests(unittest.TestCase):
    def setUp(self):
        Path('.cache').mkdir(exist_ok=True)
        directory = tempfile.TemporaryDirectory(prefix='night-service-day-migration-', dir='.cache')
        self.addCleanup(directory.cleanup)
        self.engine = make_engine('sqlite:///' + (Path(directory.name).resolve() / 'migration.sqlite').as_posix())
        self.addCleanup(self.engine.dispose)

    def versions(self):
        with self.engine.connect() as db:
            return tuple(db.execute(text('SELECT version FROM schema_migrations ORDER BY version')).scalars())

    def prepare(self):
        previous = migrations.VERSIONS[:12]
        with patch.object(migrations, 'VERSIONS', previous):
            self.assertEqual(migrate(self.engine), previous)
        with self.engine.begin() as db:
            db.execute(DayClosure.__table__.insert(), dict(organization_id='fixture', branch_id='001',
                business_date='2026-06-01', status='closed', version=5, is_open=1,
                lines=[{'meal_id': 'meal', 'state': 'sold', 'units_sold': 0}], data_origin='REAL',
                created_by='operator', updated_by='operator', closed_by='operator', closed_at='2026-06-02T06:00:00+00:00',
                batch_ids=['preserved-old-import']))
            db.execute(Record.__table__.insert(), dict(organization_id='fixture', branch_id='001', kind='daily_sales',
                natural_key='["2026-06-01","001","meal"]', data={'date': '2026-06-01', 'units_sold': 0, 'data_origin': 'REAL'}))
            db.execute(Job.__table__.insert(), dict(id='historical-job', organization_id='fixture', branch_id='001',
                actor_id='operator', kind='forecast', status='completed', payload={}, snapshot={'legacy': True}, result_id='result'))
            db.execute(Idempotency.__table__.insert(), dict(id='receipt', organization_id='fixture', actor_id='operator',
                key='historical-close', payload_hash='a' * 64, response={'status': 'closed', 'version': 5}))

    def snapshot(self):
        with self.engine.connect() as db:
            return {name: list(db.execute(select(table).order_by(*table.primary_key.columns)).mappings())
                    for name, table in Base.metadata.tables.items() if name not in migrations.FINALIZATION_TABLE_NAMES + migrations.RECEIPT_PRICE_TABLE_NAMES + migrations.RESERVATION_TABLE_NAMES + migrations.CASH_DAY_TABLE_NAMES + migrations.STOCK_ORDER_TABLE_NAMES + migrations.SETTLEMENT_TABLE_NAMES + migrations.WORKLOAD_TABLE_NAMES + migrations.DEBRIEF_TABLE_NAMES + migrations.CASH_DRAWER_TABLE_NAMES}

    def test_upgrade_preserves_closed_facts_receipts_and_results_without_backfill(self):
        self.prepare(); before = self.snapshot()
        self.assertEqual(migrate(self.engine), migrations.VERSIONS[12:])
        self.assertEqual(self.snapshot(), before)
        with self.engine.connect() as db:
            self.assertEqual(list(db.execute(select(DayFinalization))), [])
        self.assertEqual(self.versions(), migrations.VERSIONS)
        self.assertEqual(migrate(self.engine), ())
        self.assertEqual(self.snapshot(), before)

    def test_failed_migration_rolls_back_new_table_marker_and_keeps_prior_rows(self):
        self.prepare(); before = self.snapshot()
        operation = migrations._day_finalization_schema
        def interrupted(db):
            operation(db)
            raise RuntimeError('Controlled finalization schema interruption')
        with patch.object(migrations, '_day_finalization_schema', side_effect=interrupted), self.assertRaises(RuntimeError):
            migrate(self.engine)
        self.assertEqual(self.versions(), migrations.VERSIONS[:12])
        self.assertNotIn('day_finalizations', inspect(self.engine).get_table_names())
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(migrate(self.engine), migrations.VERSIONS[12:])

    def test_unknown_table_is_not_silently_adopted(self):
        self.prepare(); before = self.snapshot()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE day_finalizations (sentinel TEXT NOT NULL)'))
            db.execute(text("INSERT INTO day_finalizations VALUES ('preserve')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(), migrations.VERSIONS[:12])
        self.assertEqual(self.snapshot(), before)
        with self.engine.connect() as db:
            self.assertEqual(db.execute(text('SELECT sentinel FROM day_finalizations')).scalar_one(), 'preserve')

    def test_concurrent_startups_apply_one_explicit_migration(self):
        self.prepare()
        with ThreadPoolExecutor(max_workers=3) as pool:
            result = list(pool.map(lambda _: migrate(self.engine), range(3)))
        self.assertCountEqual(result, [migrations.VERSIONS[12:], (), ()])

    def test_postgresql_ddl_contains_explicit_evidence_constraints_without_claiming_runtime(self):
        ddl = str(CreateTable(DayFinalization.__table__).compile(dialect=postgresql.dialect()))
        for fragment in ('sealed_sales JSON NOT NULL', 'sealed_closure JSON NOT NULL', 'uq_day_finalization_version',
                         'ck_day_finalization_revocation', 'closure_version >= 2', 'service_end_declared'):
            self.assertIn(fragment, ddl)


if __name__ == '__main__':
    unittest.main()
