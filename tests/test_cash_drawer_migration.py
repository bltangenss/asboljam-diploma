import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.cash_drawer import CashDrawerRevision
from apps.api.db import migrate
import test_stock_migration as fixture


class CashDrawerMigrationTests(unittest.TestCase):
    setUp=fixture.StockMigrationTests.setUp
    versions=fixture.StockMigrationTests.versions

    def old(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:21]):
            migrate(self.engine)
        self.assertNotIn('cash_drawer_revisions',inspect(self.engine).get_table_names())

    def test_upgrade_leaves_cash_unknown_and_repeat_is_empty(self):
        self.old()
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[21:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDrawerRevision)),0)

    def test_conflicting_table_rolls_back_version_marker(self):
        self.old()
        with self.engine.begin() as db:db.execute(text('CREATE TABLE cash_drawer_revisions (fixture INTEGER)'))
        with self.assertRaises(SQLAlchemyError):migrate(self.engine)
        self.assertEqual(tuple(self.versions()),migrations.VERSIONS[:21])
