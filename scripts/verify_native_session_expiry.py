"""Verify native session rotation after two real 15-minute idle periods on a temporary local API."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.verify_pilot_browser import api_process, environment


def exercise():
    node = shutil.which('node')
    if not node or not (ROOT / 'node_modules/typescript/package.json').is_file():
        raise RuntimeError('Install Node.js and the locked web dependencies first.')
    cache = ROOT / '.cache'
    cache.mkdir(exist_ok=True)
    report = Path(tempfile.mkdtemp(prefix='native-expiry-', dir=cache))
    with tempfile.TemporaryDirectory(prefix='fixture-', dir=report) as workspace:
        scratch = Path(workspace)
        env = environment(scratch, scratch / 'generated.sqlite')
        for key in ('DATABASE_URL', 'ASBOLJAM_ENV', 'COOKIE_SECURE'):
            os.environ[key] = env[key]
        from apps.api.db import make_engine, migrate, sessions
        from apps.api.tenants import bootstrap_tenant
        org = 'native-test-' + uuid.uuid4().hex[:12]
        email, password = uuid.uuid4().hex + '@fixture.invalid', secrets.token_urlsafe(32)
        engine = make_engine(env['DATABASE_URL'])
        try:
            migrate(engine)
            with sessions(engine).begin() as db:
                bootstrap_tenant(db, organization_id=org, name='Generated native expiry test',
                                 timezone='Asia/Qyzylorda', data_policy='synthetic_only', email=email,
                                 password=password, operator_id='native-session-fixture',
                                 reason='Generated mobile session verification')
        finally:
            engine.dispose()
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            base = f'http://127.0.0.1:{listener.getsockname()[1]}/api/v1'
            env['ALLOWED_ORIGINS'] = base.removesuffix('/api/v1')
            with api_process(listener, env) as service:
                opener = build_opener(ProxyHandler({}))
                for _ in range(160):
                    try:
                        with opener.open(base + '/ready', timeout=2) as response:
                            if response.status == 200:
                                break
                    except OSError:
                        pass
                    if not service.is_alive():
                        raise RuntimeError('The disposable API exited before readiness.')
                    time.sleep(.4)
                else:
                    raise RuntimeError('The disposable API did not become ready.')
                print('Two real 15-minute idle periods. Aggregate report:', report.name, flush=True)
                config = dict(base=base, directory=str(scratch), email=email, password=password, expectedOrg=org)
                subprocess.run([node, str(ROOT / 'scripts/native_session_expiry.cjs')], cwd=ROOT,
                               env=env, input=json.dumps(config).encode(), check=True, timeout=2040)
        result = json.loads((scratch / 'summary.json').read_bytes())
        if result['status'] != 'passed':
            raise RuntimeError('The client did not confirm both expiry periods.')
        (report / 'summary.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    return report / 'summary.json'


if __name__ == '__main__':
    argparse.ArgumentParser(description=__doc__).parse_args()
    print(exercise(), flush=True)
