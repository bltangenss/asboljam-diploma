"""0019 cannot infer a platform payment from an existing till observation."""
import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import CashDayRevision, migrate
from apps.api.platform_settlements import PlatformSettlementRevision
import test_stock_migration as fixture


class SettlementMigrationTests(unittest.TestCase):
    setUp = fixture.StockMigrationTests.setUp
    versions = fixture.StockMigrationTests.versions

    def old_schema(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:18]):
            self.assertEqual(migrate(self.engine),migrations.VERSIONS)
        self.assertNotIn('platform_settlement_revisions',inspect(self.engine).get_table_names())

    def test_0018_till_observation_preserved_without_platform_statement(self):
        self.old_schema()
        with self.engine.begin() as db:
            db.execute(CashDayRevision.__table__.insert(), dict(organization_id='o',branch_id='b',business_date='2025-01-01',
                version=1,status='reported',source_kind='z_report',source_reference='REF',currency='KZT',
                sale_receipt_count=2,sales_minor=10000,refunds_minor=2300,source_fingerprint='0'*64,
                data_origin='SYNTHETIC',usage_mode='DEMO',recorded_by='fixture'))
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[18:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(PlatformSettlementRevision)),0)
            self.assertEqual(db.execute(select(CashDayRevision.sales_minor,CashDayRevision.refunds_minor)).one(),(10000,2300))

    def test_conflicting_preexisting_table_and_version_are_preserved(self):
        self.old_schema()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE platform_settlement_revisions (outside_value VARCHAR(16))'))
            db.execute(text("INSERT INTO platform_settlement_revisions VALUES ('original')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(),migrations.VERSIONS[:18])
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT outside_value FROM platform_settlement_revisions')),'original')
