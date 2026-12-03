"""Upgrade from the single journal reference, retaining receipt provenance and operation history."""
import unittest
from unittest.mock import patch

from sqlalchemy import inspect, select, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from apps.api import migrations
from apps.api.db import StockLedger, StockMovement, StockReceiptPrice, migrate
import test_stock_migration as fixture


class SupplierInvoiceMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions
    ledger_values = fixture.StockMigrationTests.ledger_values
    movement_values = fixture.StockMigrationTests.movement_values

    def prepare(self):
        with patch.object(migrations, 'VERSIONS', migrations.VERSIONS[:22]):
            self.assertEqual(migrate(self.engine), migrations.VERSIONS)
        self.assertNotIn('supplier_invoice_number', {c['name'] for c in inspect(self.engine).get_columns('stock_receipt_prices')})
        kinds = [('external_invoice','Vendor'), (None, 'Vendor'), ('internal_market_record','Outlet'), ('external_invoice', None)]
        with self.engine.begin() as db:
            db.execute(StockLedger.__table__.insert(), self.ledger_values(version=5))
            for n, (basis, name) in enumerate(kinds, 1):
                db.execute(StockMovement.__table__.insert(), self.movement_values(id=f'm{n}', sequence=n, source_reference=f'000{n}'))
                db.execute(StockReceiptPrice.__table__.insert(), dict(movement_id=f'm{n}', receipt_basis=basis,
                    supplier_name=name, priced_lines=[dict(ingredient_id='0007',lot_id='lot-01',unit_cost_kzt='8.50')]))

    def test_only_explicit_named_invoices_backfilled_and_unique_constraint_enforced(self):
        self.prepare()
        self.assertEqual(migrate(self.engine), migrations.VERSIONS[22:])
        self.assertEqual(migrate(self.engine), ())
        with self.engine.begin() as db:
            rows = db.execute(select(StockReceiptPrice).order_by(StockReceiptPrice.movement_id)).mappings().all()
            self.assertEqual([(row['invoice_ledger_id'],row['supplier_invoice_number']) for row in rows],
                             [('ledger','0001'),(None,None),(None,None),(None,None)])
            self.assertTrue(all(row['priced_lines'][0]['unit_cost_kzt']=='8.50' for row in rows))
            self.assertEqual(list(db.scalars(select(StockMovement.source_reference).order_by(StockMovement.sequence))),
                             ['0001','0002','0003','0004'])
            self.assertEqual(db.scalar(select(StockLedger.version)), 5)
            db.execute(StockMovement.__table__.insert(), self.movement_values(id='m5',sequence=5,source_reference='other-operation'))
        proof = dict(movement_id='m5', receipt_basis='external_invoice', supplier_name='Vendor',
                     invoice_ledger_id='ledger', supplier_invoice_number='0001', priced_lines=[])
        with self.assertRaises(IntegrityError), self.engine.begin() as db:
            db.execute(StockReceiptPrice.__table__.insert(), proof)
        with self.assertRaises(IntegrityError), self.engine.begin() as db:
            db.execute(StockReceiptPrice.__table__.insert(), proof | {'supplier_name':None})
        with self.assertRaises(IntegrityError), self.engine.begin() as db:
            db.execute(StockReceiptPrice.__table__.insert(), proof | {'receipt_basis':None})
        with self.engine.begin() as db:
            db.execute(StockReceiptPrice.__table__.insert(), proof | {'supplier_name':'Second issuer'})

    def test_partial_schema_conflict_rolls_back_without_stamping_or_rewriting_history(self):
        self.prepare()
        with self.engine.begin() as db:
            db.execute(text('ALTER TABLE stock_receipt_prices ADD COLUMN supplier_invoice_number TEXT'))
            db.execute(text("UPDATE stock_receipt_prices SET supplier_invoice_number='preserved' WHERE movement_id='m1'"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(), migrations.VERSIONS[:22])
        self.assertNotIn('invoice_ledger_id', {c['name'] for c in inspect(self.engine).get_columns('stock_receipt_prices')})
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text("SELECT supplier_invoice_number FROM stock_receipt_prices WHERE movement_id='m1'")), 'preserved')
