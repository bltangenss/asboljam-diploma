"""Selected browser acceptances must run, and their reports may contain only safe outcomes."""
from contextlib import redirect_stdout
import base64
import http.client
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import verify_pilot_browser as runner


class PilotBrowserHarnessTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('node') and (runner.ROOT/'node_modules/vite/package.json').is_file(),
                         'Requires the installed web dependencies')
    def test_vite_websocket_is_served_on_the_same_private_port(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            env = runner.environment(folder, folder/'unused.sqlite')
            command = [shutil.which('node'), '--input-type=module', '-e', runner.SERVE_WEB, str(folder),
                       'http://127.0.0.1:1']
            with runner.process(command, env) as web:
                port = runner.wait_until(lambda: int((folder/'web.port').read_text()),
                                         lambda: web.poll() is None, 'vite_startup_failed')
                client = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
                try:
                    client.request('GET', '/', headers={
                        'Connection': 'Upgrade', 'Upgrade': 'websocket', 'Sec-WebSocket-Version': '13',
                        'Sec-WebSocket-Protocol': 'vite-ping', 'Origin': f'http://127.0.0.1:{port}',
                        'Sec-WebSocket-Key': base64.b64encode(os.urandom(16)).decode('ascii'),
                    })
                    response = client.getresponse()
                    self.assertEqual(response.status, 101)
                    self.assertEqual(response.getheader('Sec-WebSocket-Protocol'), 'vite-ping')
                finally:
                    client.close()

    def test_stopping_an_owned_process_leaves_an_unrelated_process_alive(self):
        sleeper = [sys.executable, '-c', 'import time; time.sleep(45)']
        options = {'creationflags': subprocess.CREATE_NO_WINDOW} if os.name=='nt' else {}
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            env = runner.environment(folder, folder/'fixture.sqlite')
            other = subprocess.Popen(sleeper, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
            try:
                with runner.process(sleeper,env) as owned:
                    self.assertIsNone(owned.poll())
                self.assertIsNotNone(owned.returncode)
                self.assertIsNone(other.poll())
            finally:
                other.kill()
                other.wait(timeout=5)

    def test_only_an_executed_passing_test_can_pass_the_aggregate(self):
        filename = 'food_cost_target_live.spec.ts'
        with tempfile.TemporaryDirectory() as temp:
            report = Path(temp)/'pw.json'
            def result(status, outcome, *, expected='passed', exit_code=0):
                test = dict(status=status, expectedStatus=expected, results=[dict(status=outcome, errors=[])])
                spec = dict(file=filename, tests=[test])
                report.write_text(json.dumps(dict(suites=[dict(specs=[], suites=[dict(specs=[spec])])], errors=[])))
                return runner.test_results(report.read_bytes(), filename, exit_code)
            self.assertEqual(result('expected','passed')['status'], 'passed')
            self.assertEqual(result('skipped','skipped')['status'], 'skipped')
            self.assertEqual(result('expected','failed',expected='failed')['status'], 'failed')
            self.assertEqual(result('expected','passed',exit_code=1)['status'], 'failed')
            self.assertEqual(result('flaky','passed')['status'], 'failed')
            report.write_text(json.dumps(dict(suites=[], errors=[])))
            with self.assertRaises(runner.CaseFailure):
                runner.test_results(report.read_bytes(),filename,0)

    def test_fixture_env_excludes_user_database_credentials_and_proxy_overrides(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {
                'DATABASE_URL':'not-my-database','VITE_API_URL':'private-site','NODE_OPTIONS':'private-options',
                'DEMO_PASSWORD':'never-print','PREDAS_VENDOR_INVOICE_FIXTURE':'old','HTTPS_PROXY':'external'}):
            folder = Path(temp)
            env = runner.environment(folder, folder/'local.sqlite')
            self.assertEqual(env['DATABASE_URL'],'sqlite:///'+(folder/'local.sqlite').as_posix())
            self.assertEqual(Path(env['TMP']),folder/'tmp')
            for key in ('VITE_API_URL','NODE_OPTIONS','DEMO_PASSWORD','PREDAS_VENDOR_INVOICE_FIXTURE','HTTPS_PROXY'):
                self.assertNotIn(key,env)

    def test_skip_is_nonzero_and_temporary_login_is_removed_from_disk_and_output(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for file in ('node_modules/vite/package.json','node_modules/@playwright/test/cli.js'):
                path = root/file
                path.parent.mkdir(parents=True,exist_ok=True)
                path.touch()
            summary = root/'summary.json'
            def skipped(name,node,channel,folder):
                (folder/'fixture.json').write_text('private-fixture-password')
                return dict(status='skipped',reason='selected_test_skipped')
            output = io.StringIO()
            with patch.object(runner,'ROOT',root), patch.object(runner.shutil,'which',return_value='node'), \
                    patch.object(runner,'run_case',side_effect=skipped), redirect_stdout(output), \
                    patch.object(runner.sys,'argv',['runner','--case','food_cost_target','--report',str(summary)]):
                self.assertEqual(runner.main(),1)
            self.assertEqual(list((root/'.cache').iterdir()),[])
            self.assertNotIn('private-fixture-password',summary.read_text()+output.getvalue())
            self.assertEqual(json.loads(summary.read_bytes())['cases'][0]['status'],'skipped')
