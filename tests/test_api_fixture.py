"""Guard test discovery from migrating the configured desktop database."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest


class ApiFixtureImportTests(unittest.TestCase):
    def test_reading_the_real_asgi_schema_does_not_open_or_migrate_the_database(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as temporary:
            store = Path(temporary) / 'server.sqlite'
            env = dict(os.environ, DATABASE_URL='sqlite:///'+store.as_posix(), ASBOLJAM_ENV='local',
                       COOKIE_SECURE='false', ALLOWED_ORIGINS='http://localhost:3000')
            program = textwrap.dedent('''
                from pathlib import Path
                import sqlite3, sys
                from unittest.mock import patch
                from fastapi.testclient import TestClient
                store = Path(sys.argv[1])
                with patch('sqlalchemy.engine.Engine.raw_connection', side_effect=AssertionError('opened during import')):
                    from apps.api.main import app
                    assert '/api/v1/cash-day' in app.openapi()['paths']
                assert not store.exists()
                with TestClient(app) as browser:
                    assert browser.get('/api/v1/ready').status_code == 200
                    assert browser.get('/api/v1/session/me').status_code == 401
                from apps.api.migrations import VERSIONS
                with sqlite3.connect(store.as_uri()+'?mode=ro',uri=True) as db:
                    assert tuple(row[0] for row in db.execute('select version from schema_migrations order by version')) == VERSIONS
                    assert db.execute('select count(*) from users').fetchone()[0] == 0
            ''')
            run = subprocess.run([sys.executable,'-X','utf8','-c',program,str(store)], cwd=root, env=env,
                                 capture_output=True,text=True,timeout=60)
            self.assertEqual(run.returncode,0,run.stderr)

    def test_first_import_failure_and_success_restore_configuration_and_preserve_desktop_store(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            desktop = directory / 'configured-desktop.sqlite'
            selected = directory / 'explicit-test.sqlite'
            # Exercise first imports in a fresh interpreter, independently of
            # test order. The sentinel path is inside this isolated temp folder.
            environment = dict(os.environ, DATABASE_URL='sqlite:///'+desktop.as_posix(),
                               ASBOLJAM_ENV='production')
            root = Path(__file__).resolve().parents[1]
            program = textwrap.dedent('''
                import os, sys
                from pathlib import Path
                from unittest.mock import patch
                sys.path.insert(0, 'tests')
                original = dict(os.environ)
                with patch('apps.api.config.load_settings', side_effect=RuntimeError('controlled import failure')):
                    try:
                        import api_fixture
                    except RuntimeError as error:
                        assert str(error) == 'controlled import failure'
                    else:
                        raise AssertionError('expected bootstrap to fail')
                assert dict(os.environ) == original
                from api_fixture import api, create_app
                assert str(api.app.state.engine.url) == 'sqlite:///:memory:'
                assert dict(os.environ) == original
                with patch.dict(os.environ, {'ASBOLJAM_ENV':'local','ALLOWED_ORIGINS':'http://localhost:3000','COOKIE_SECURE':'false'}):
                    explicit = create_app('sqlite:///'+Path(sys.argv[1]).as_posix())
                    explicit.state.engine.dispose()
                assert dict(os.environ) == original
            ''')
            run = subprocess.run([sys.executable, '-X', 'utf8', '-c', program, str(selected)], cwd=root,
                                 env=environment, capture_output=True, text=True, timeout=60)
            self.assertEqual(run.returncode,0,run.stderr)
            self.assertFalse(desktop.exists())
            self.assertTrue(selected.exists())
