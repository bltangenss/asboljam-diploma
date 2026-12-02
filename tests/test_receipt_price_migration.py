"""Upgrade a populated v0013 journal without fabricating historical paid prices."""
import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import Base, StockCommandReceipt, StockLedger, StockMovement, migrate
import test_stock_migration as fixture


class ReceiptPriceMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions
    ledger_values = fixture.StockMigrationTests.ledger_values
    movement_values = fixture.StockMigrationTests.movement_values

    def test_legacy_receipt_response_and_lot_quantities_survive_upgrade(self):
        previous = migrations.VERSIONS[:13]
        with patch.object(migrations, 'VERSIONS', previous):
            self.assertEqual(migrate(self.engine), previous)
        physical_tables = set(inspect(self.engine).get_table_names())
        self.assertNotIn('stock_receipt_prices',physical_tables)
        historical_response = {'movement_id': 'movement', 'version': 2, 'entries': self.movement_values()['entries']}
        with self.engine.begin() as db:
            db.execute(StockLedger.__table__.insert(), self.ledger_values(version=2))
            db.execute(StockMovement.__table__.insert(), self.movement_values())
            db.execute(StockCommandReceipt.__table__.insert(), dict(id='key-document-1', organization_id='A',
                actor_id='operator', ledger_id='ledger', key='document-key',
                payload_hash='9' * 64, response=historical_response))
        self.assertEqual(migrate(self.engine), migrations.VERSIONS[13:])
        self.assertEqual(self.versions(), migrations.VERSIONS)
        self.assertEqual(migrate(self.engine), ())
        self.assertTrue(physical_tables.issubset(inspect(self.engine).get_table_names()))
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Base.metadata.tables['stock_receipt_prices'])),0)
            self.assertEqual(db.scalar(select(StockCommandReceipt.response)), historical_response)
            self.assertEqual(db.scalar(select(StockLedger.version)), 2)
            self.assertEqual(db.scalar(select(StockMovement.entries)), self.movement_values()['entries'])

    def test_conflicting_preexisting_price_table_is_preserved_and_migration_is_not_stamped(self):
        previous = migrations.VERSIONS[:13]
        with patch.object(migrations, 'VERSIONS', previous):
            migrate(self.engine)
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE stock_receipt_prices (legacy_note TEXT NOT NULL)'))
            db.execute(text("INSERT INTO stock_receipt_prices VALUES ('preserve this document')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(),previous)
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT legacy_note FROM stock_receipt_prices')),'preserve this document')
