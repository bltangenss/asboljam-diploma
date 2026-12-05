import unittest
from unittest.mock import patch
from sqlalchemy import create_engine,inspect,text
from sqlalchemy.exc import SQLAlchemyError

from apps.api import migrations
from apps.api.db import migrate


class SupplierContactMigrationTests(unittest.TestCase):
    def setUp(self):
        self.engine=create_engine('sqlite://')
        self.addCleanup(self.engine.dispose)
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:26]):
            migrate(self.engine)

    def test_empty_incremental_upgrade_and_repeat(self):
        self.assertNotIn('supplier_contacts',inspect(self.engine).get_table_names())
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[26:])
        self.assertEqual(migrate(self.engine),())
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT count(*) FROM supplier_contacts')),0)

    def test_existing_unknown_table_is_not_adopted(self):
        with self.engine.begin() as db:
            db.execute(text('CREATE TABLE supplier_contacts (old_data INTEGER)'))
        with self.assertRaises(SQLAlchemyError):migrate(self.engine)
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(text('SELECT max(version) FROM schema_migrations')),'0026')
