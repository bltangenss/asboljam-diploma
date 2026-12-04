"""API/queue supervision must not load the model runtime before computation."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest


class EngineLoadingTests(unittest.TestCase):
    def test_service_imports_leave_model_and_optimizer_unloaded(self):
        for module in ('apps.api.engine', 'apps.api.main', 'apps.worker.main'):
            with self.subTest(module=module):
                code = (
                    'import importlib,json,sys; '
                    f'importlib.import_module({module!r}); '
                    'print(json.dumps([name for name in ("sklearn", "scipy.optimize") '
                    'if name in sys.modules]))'
                )
                result = subprocess.run([sys.executable, '-c', code],
                    cwd=Path(__file__).resolve().parents[1],
                    env={**os.environ, 'ASBOLJAM_ENV': 'local', 'COOKIE_SECURE': 'false',
                         'DATABASE_URL': 'sqlite:///:memory:',
                         'ALLOWED_ORIGINS': 'http://localhost:3000'},
                    capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), [])
