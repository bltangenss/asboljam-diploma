"""0028 preserves approved purchase documents and their historical receipt/decision links."""
import unittest
from unittest.mock import patch

from sqlalchemy import event, inspect, select, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from apps.api import migrations
from apps.api.db import ManualProcurementBasis, Organization, Plan, StockLedger, StockMovement, migrate
from apps.api.order_expectations import OrderExpectation
from apps.api.stock_order_model import StockReceiptOrder
import test_stock_migration as fixture


class ManualProcurementMigrationTests(unittest.TestCase):
    setUp=fixture.StockMigrationTests.setUp
    ledger_values=fixture.StockMigrationTests.ledger_values
    movement_values=fixture.StockMigrationTests.movement_values

    def old(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:27]):
            migrate(self.engine)
        self.assertEqual([c['name'] for c in inspect(self.engine).get_columns('plans')],list(migrations._PLAN_V1.c.keys()))

    def seed(self):
        stamp='2026-01-01T03:00:00Z'
        with self.engine.begin() as db:
            db.execute(Organization.__table__.insert(),dict(id='A',currency='KZT',status='active',data_policy='synthetic_only',provenance='fixture'))
            db.execute(migrations._PLAN_V1.insert(),dict(id='old',organization_id='A',branch_id='01',forecast_id='legacy-opaque-id',
                version=2,status='approved',result=dict(lines=[{'ingredient_id':'0007','unit_cost_kzt':'100.000000001'}]),created_at=stamp))
            db.execute(StockLedger.__table__.insert(),self.ledger_values())
            db.execute(StockMovement.__table__.insert(),self.movement_values())
            db.execute(StockReceiptOrder.__table__.insert(),dict(movement_id='movement',plan_id='old',plan_version=2,
                supplier_id='004',supplier_name='Тест',target_date='2026-01-01',order_fingerprint='a'*64))
            db.execute(OrderExpectation.__table__.insert(),dict(id='event',organization_id='A',branch_id='01',plan_id='old',
                plan_version=2,supplier_id='004',version=1,state='stopped',reason='Не ждём остаток',actor_id='operator',
                business_date='2026-01-01',recorded_at=stamp,order_fingerprint='a'*64,source_fingerprint='b'*64,basis='c'*64))

    def history(self):
        with self.engine.connect() as db:
            return [db.execute(select(t)).mappings().all() for t in (migrations._PLAN_V1,StockReceiptOrder.__table__,OrderExpectation.__table__,StockMovement.__table__)]

    def test_populated_history_foreign_keys_and_exclusive_demand(self):
        self.old();self.seed()
        before=self.history()
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[27:]);self.assertEqual(migrate(self.engine),())
        self.assertEqual(self.history(),before)
        with self.engine.begin() as db:
            self.assertIsNone(db.scalar(select(Plan.manual_basis_id)))
            db.execute(ManualProcurementBasis.__table__.insert(),dict(id='manual',organization_id='A',branch_id='01',
                target_date='2026-01-01',actor_id='operator',created_at='2026-01-01T01:00:00Z',
                document={},input_lineage={},document_sha256='a'*64))
            common=dict(id='probe',organization_id='A',branch_id='01',version=1,status='ready',result={})
            db.execute(Plan.__table__.insert(),dict(common,forecast_id=None,manual_basis_id='manual'))
            if self.engine.dialect.name=='sqlite':
                self.assertEqual(db.scalar(text('PRAGMA foreign_keys')),1)
                self.assertEqual(db.execute(text('PRAGMA foreign_key_check')).all(),[])
        for forecast,manual in [(None,None),('old','manual'),(None,'missing')]:
            with self.assertRaises(IntegrityError),self.engine.begin() as db:
                db.execute(Plan.__table__.insert(),dict(common,id='invalid',forecast_id=forecast,manual_basis_id=manual))
        for wrong_scope in ({'organization_id':'B'},{'branch_id':'other'}):
            with self.assertRaises(IntegrityError),self.engine.begin() as db:
                db.execute(Plan.__table__.insert(),dict(common,id='foreign',forecast_id=None,manual_basis_id='manual',**wrong_scope))

    def test_unknown_schema_never_receives_marker_and_preserves_rows(self):
        self.old();self.seed();before=self.history()
        with self.engine.begin() as db:
            db.execute(text('ALTER TABLE plans ADD COLUMN legacy_extension INTEGER'))
        with self.assertRaises(migrations.MigrationError):migrate(self.engine)
        self.assertEqual(self.history(),before);self.assertNotIn('manual_procurement_bases',inspect(self.engine).get_table_names())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT max(version) FROM schema_migrations')),'0027')

    def test_existing_side_table_is_not_adopted(self):
        self.old()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE manual_procurement_bases (sentinel INTEGER)'))
            db.execute(text('INSERT INTO manual_procurement_bases VALUES (17)'))
        with self.assertRaises(SQLAlchemyError):migrate(self.engine)
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT sentinel FROM manual_procurement_bases')),17)
            self.assertEqual(db.scalar(text('SELECT max(version) FROM schema_migrations')),'0027')

    def test_interrupted_rebuild_rolls_back_parent_receipts_and_version(self):
        if self.engine.dialect.name!='sqlite':
            self.skipTest('SQLite parent rebuild only')
        self.old();self.seed();before=self.history()
        def fail_before_restoring(_connection,_cursor,statement,_parameters,_execution_context,_many):
            if statement.startswith('INSERT INTO stock_order_expectations ('):
                raise RuntimeError('Simulated interruption while restoring prior history')
        event.listen(self.engine,'before_cursor_execute',fail_before_restoring)
        try:
            with self.assertRaisesRegex(RuntimeError,'Simulated interruption'):
                migrate(self.engine)
        finally:
            event.remove(self.engine,'before_cursor_execute',fail_before_restoring)
        self.assertEqual(self.history(),before)
        self.assertNotIn('manual_procurement_bases',inspect(self.engine).get_table_names())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT max(version) FROM schema_migrations')),'0027')
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[27:])
        self.assertEqual(self.history(),before)
