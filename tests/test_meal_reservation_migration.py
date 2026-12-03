"""Explicit v0015 creates an empty commitments table on an existing stock database."""
import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import MealReservation, StockLedger, StockMovement, StockReceiptPrice, migrate
import test_stock_migration as fixture


class MealReservationMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions

    def old_schema(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:14]):
            self.assertEqual(migrate(self.engine),migrations.VERSIONS)
        self.assertNotIn('meal_reservations',inspect(self.engine).get_table_names())

    def test_existing_invoice_price_survives_and_no_reservations_are_inferred(self):
        self.old_schema()
        with self.engine.begin() as conn:
            conn.execute(StockLedger.__table__.insert(),fixture.StockMigrationTests.ledger_values(self,version=2))
            conn.execute(StockMovement.__table__.insert(),fixture.StockMigrationTests.movement_values(self))
            evidence = dict(movement_id='movement',supplier_name='Market',priced_lines=[
                dict(ingredient_id='0007',lot_id='lot-01',unit_cost_kzt='143.25')])
            conn.execute(StockReceiptPrice.__table__.insert(),evidence)
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[14:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as conn:
            self.assertEqual(conn.scalar(select(func.count()).select_from(MealReservation)),0)
            self.assertEqual(dict(conn.execute(select(StockReceiptPrice)).mappings().one()),evidence | {
                'receipt_basis': None, 'invoice_ledger_id': None, 'supplier_invoice_number': None})

    def test_existing_conflicting_table_is_preserved(self):
        self.old_schema()
        with self.engine.begin() as conn:
            conn.execute(text('CREATE TABLE meal_reservations (legacy_value TEXT NOT NULL)'))
            conn.execute(text("INSERT INTO meal_reservations VALUES ('old value')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(),migrations.VERSIONS[:14])
        with self.engine.connect() as conn:
            self.assertEqual(conn.scalar(text('SELECT legacy_value FROM meal_reservations')),'old value')
