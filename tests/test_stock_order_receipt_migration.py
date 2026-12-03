"""0018 must never assign old stock invoices to an order by coincidence."""
import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import Plan, StockLedger, StockMovement, StockReceiptPrice, migrate
from apps.api.stock_order_model import StockReceiptOrder
import test_stock_migration as fixture


class StockReceiptOrderMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions

    def through_17(self):
        with patch.object(migrations, 'VERSIONS', migrations.VERSIONS[:17]):
            self.assertEqual(migrate(self.engine), migrations.VERSIONS)
        self.assertNotIn('stock_receipt_orders', inspect(self.engine).get_table_names())

    def test_matching_historical_supplier_ingredient_and_day_do_not_create_links(self):
        self.through_17()
        with self.engine.begin() as db:
            ledger = fixture.StockMigrationTests.ledger_values(self, version=2)
            movement = fixture.StockMigrationTests.movement_values(self)
            db.execute(StockLedger.__table__.insert(),ledger)
            db.execute(StockMovement.__table__.insert(),movement)
            prices = dict(movement_id=movement['id'],supplier_name='Supplier',receipt_basis='external_invoice',priced_lines=[])
            db.execute(StockReceiptPrice.__table__.insert(),prices)
            plan = dict(id='stored-plan',organization_id=movement['organization_id'],branch_id=movement['branch_id'],
                        forecast_id='f',version=2,status='approved',result=dict(target_date=movement['business_date'],
                        lines=[{'supplier_id':'s1','supplier_name':'Supplier','ingredient_id':'0007'}]))
            db.execute(Plan.__table__.insert(),plan)
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[17:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockReceiptOrder)),0)
            self.assertEqual(db.scalar(select(StockLedger.version)),2)
            self.assertEqual(dict(db.execute(select(StockReceiptPrice)).mappings().one()),
                             prices | {'invoice_ledger_id':ledger['id'], 'supplier_invoice_number':movement['source_reference']})
            self.assertEqual(db.scalar(select(Plan.result)),plan['result'])

    def test_unknown_existing_table_preserved_and_not_stamped(self):
        self.through_17()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE stock_receipt_orders (outside_value VARCHAR(32) NOT NULL)'))
            db.execute(text("INSERT INTO stock_receipt_orders VALUES ('original')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(),migrations.VERSIONS[:17])
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT outside_value FROM stock_receipt_orders')),'original')
