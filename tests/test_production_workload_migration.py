"""0020 preserves past production choices without inventing labor standards."""
import unittest
from unittest.mock import patch

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import Forecast, ProductionPlan, migrate
from apps.api.production_workload import WorkloadSheet
import test_stock_migration as fixture


class WorkloadMigrationTests(unittest.TestCase):
    setUp=fixture.StockMigrationTests.setUp
    versions=fixture.StockMigrationTests.versions

    def old(self):
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:19]):
            self.assertEqual(migrate(self.engine),migrations.VERSIONS)
        self.assertNotIn('production_workload_sheets',inspect(self.engine).get_table_names())

    def test_populated_cooking_plan_keeps_exact_portions_and_labor_is_unknown(self):
        self.old()
        doc={'portions':[{'meal_id':'001','portions':23}]}
        with self.engine.begin() as db:
            db.execute(Forecast.__table__.insert(),dict(id='fc',organization_id='o',branch_id='b',result={}))
            db.execute(ProductionPlan.__table__.insert(),dict(id='plan',organization_id='o',branch_id='b',forecast_id='fc',
                target_date='2026-01-01',actor_id='u',document=doc,input_lineage={},forecast_sha256='0'*64))
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[19:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(WorkloadSheet)),0)
            self.assertEqual(db.scalar(select(ProductionPlan.document)),doc)

    def test_unknown_preexisting_table_is_preserved_without_stamp(self):
        self.old()
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE production_workload_sheets (original VARCHAR(16))'))
            db.execute(text("INSERT INTO production_workload_sheets VALUES ('existing')"))
        with self.assertRaises(SQLAlchemyError):
            migrate(self.engine)
        self.assertEqual(self.versions(),migrations.VERSIONS[:19])
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT original FROM production_workload_sheets')),'existing')
