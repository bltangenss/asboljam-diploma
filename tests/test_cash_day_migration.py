"""v0017 creates an empty cash ledger, including on stores that already have sales."""
import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import CashDayRevision, Record, migrate
import test_stock_migration as fixture


class CashDayMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions

    def old_schema(self):
        with patch.object(migrations, 'VERSIONS', migrations.VERSIONS[:16]):
            self.assertEqual(migrate(self.engine), migrations.VERSIONS)
        self.assertNotIn('cash_day_revisions', inspect(self.engine).get_table_names())

    def test_existing_sales_do_not_infer_paid_amount_receipts_or_refunds(self):
        self.old_schema()
        sales = dict(date='2025-12-31', branch_id='1', meal_id='001', units_sold=4, price_kzt='150.55', data_origin='SYNTHETIC')
        with self.engine.begin() as db:
            db.execute(Record.__table__.insert(), dict(organization_id='old', kind='daily_sales',
                       natural_key='2025-12-31|1|001', branch_id='1', data=sales))
        self.assertEqual(migrate(self.engine), migrations.VERSIONS[16:])
        self.assertEqual(migrate(self.engine), ())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDayRevision)), 0)
            self.assertEqual(db.scalar(select(Record.data)), sales)

    def test_existing_unrecognized_table_stops_without_alteration(self):
        self.old_schema()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE cash_day_revisions (outside_value VARCHAR(32) NOT NULL)'))
            db.execute(text("INSERT INTO cash_day_revisions VALUES ('original')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(), migrations.VERSIONS[:16])
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT outside_value FROM cash_day_revisions')), 'original')
