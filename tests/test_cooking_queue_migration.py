"""A 0024 database upgrades without creating kitchen marks for existing plans."""
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.cooking_queue import KitchenTaskEvent
from apps.api.db import migrate
import test_stock_migration as fixture


class CookingQueueMigrationTests(TestCase):
    setUp=fixture.StockMigrationTests.setUp
    versions=fixture.StockMigrationTests.versions

    def old(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:24]):
            migrate(self.engine)
        self.assertNotIn('kitchen_task_events',inspect(self.engine).get_table_names())

    def test_upgrade_is_empty_and_reopening_is_idempotent(self):
        self.old()
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[24:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as connection:
            self.assertEqual(connection.scalar(select(func.count()).select_from(KitchenTaskEvent)),0)

    def test_collision_rolls_back_version(self):
        self.old()
        with self.engine.begin() as connection:
            connection.execute(text('CREATE TABLE kitchen_task_events (fixture INTEGER)'))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(tuple(self.versions()),migrations.VERSIONS[:24])
