"""Expose the API factory to tests with an isolated module-level application."""
import os
import sys
from unittest.mock import patch


if 'apps.api.main' not in sys.modules:
    # Keep the exported ASGI application's configuration separate from the real
    # instance under test, including suites which explicitly use PostgreSQL.
    with patch.dict(os.environ, {
        'ASBOLJAM_ENV': 'local',
        'DATABASE_URL': 'sqlite:///:memory:',
        'ALLOWED_ORIGINS': 'http://localhost:3000',
        'COOKIE_SECURE': 'false',
    }):
        from apps.api import main as api
else:
    api = sys.modules['apps.api.main']

create_app = api.create_app
