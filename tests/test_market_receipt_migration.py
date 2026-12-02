"""The source of already posted purchases remains unknown after v0016."""
import unittest
from unittest.mock import patch

from sqlalchemy import inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import StockLedger, StockMovement, StockReceiptPrice, migrate
import test_stock_migration as fixture


class MarketReceiptMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions

    def prepare(self):
        with patch.object(migrations, 'VERSIONS', migrations.VERSIONS[:15]):
            self.assertEqual(migrate(self.engine), migrations.VERSIONS)
        self.assertNotIn('receipt_basis', {c['name'] for c in inspect(self.engine).get_columns('stock_receipt_prices')})
        with self.engine.begin() as db:
            db.execute(StockLedger.__table__.insert(), fixture.StockMigrationTests.ledger_values(self, version=2))
            db.execute(StockMovement.__table__.insert(), fixture.StockMigrationTests.movement_values(self))
            db.execute(StockReceiptPrice.__table__.insert(), dict(movement_id='movement', supplier_name='Point A',
                priced_lines=[{'ingredient_id':'0007','lot_id':'lot-01','unit_cost_kzt':'77.50'}]))

    def test_v15_migrates_without_guesses_or_replay_changes(self):
        self.prepare()
        self.assertEqual(migrate(self.engine), migrations.VERSIONS[15:])
        self.assertEqual(migrate(self.engine), ())
        with self.engine.connect() as db:
            row = db.execute(select(StockReceiptPrice)).mappings().one()
            self.assertIsNone(row['receipt_basis'])
            self.assertEqual(row['priced_lines'][0]['unit_cost_kzt'], '77.50')
            self.assertEqual(row['supplier_name'], 'Point A')
            self.assertEqual(db.scalar(select(StockLedger.version)), 2)

    def test_conflicting_existing_column_is_preserved_without_stamping(self):
        self.prepare()
        with self.engine.begin() as db:
            db.execute(text('ALTER TABLE stock_receipt_prices ADD COLUMN receipt_basis TEXT'))
            db.execute(text("UPDATE stock_receipt_prices SET receipt_basis='unmanaged-value'"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(), migrations.VERSIONS[:15])
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT receipt_basis FROM stock_receipt_prices')), 'unmanaged-value')
