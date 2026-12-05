from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import func, inspect, insert, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import migrate
from migration_snapshot import historical_table
from apps.api.order_expectations import OrderExpectation
import test_stock_migration as fixture


class OrderExpectationMigrationTests(TestCase):
    setUp=fixture.StockMigrationTests.setUp
    versions=fixture.StockMigrationTests.versions

    def old(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:25]):
            migrate(self.engine)
        self.assertNotIn('stock_order_expectations',inspect(self.engine).get_table_names())

    def test_upgrade_preserves_approved_orders_and_adds_no_inferred_decisions(self):
        self.old()
        with self.engine.begin() as db:
            db.execute(insert(historical_table("plans",25)).values(id='existing',organization_id='A',branch_id='001',forecast_id='history',
                version=2,status='approved',result={'lines':[{'supplier_id':'001'}]},created_at='2026-01-01'))
            before=db.execute(select(historical_table("plans",25))).mappings().all()
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[25:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.execute(select(historical_table("plans",25))).mappings().all(),before)
            self.assertEqual(db.scalar(select(func.count()).select_from(OrderExpectation)),0)

    def test_conflicting_table_does_not_advance_schema(self):
        self.old()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE stock_order_expectations (fixture INTEGER)'))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(tuple(self.versions()),migrations.VERSIONS[:25])
