import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import migrate
from apps.api.forecast_debrief import DebriefNote
import test_stock_migration as fixture


class ForecastDebriefMigrationTests(unittest.TestCase):
    setUp=fixture.StockMigrationTests.setUp
    versions=fixture.StockMigrationTests.versions

    def old(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:20]):
            migrate(self.engine)
        self.assertNotIn('forecast_debrief_notes',inspect(self.engine).get_table_names())

    def test_upgrade_and_repeat_open_without_invented_notes(self):
        self.old();self.assertEqual(migrate(self.engine),migrations.VERSIONS[20:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(DebriefNote)),0)

    def test_schema_collision_does_not_mark_upgrade_applied(self):
        self.old()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE forecast_debrief_notes (fixture INTEGER)'))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(tuple(self.versions()),migrations.VERSIONS[:20])
