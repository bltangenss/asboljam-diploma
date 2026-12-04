"""The local launcher verifies the same frontend URL an operator is about to open."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

from scripts.wait_local_ready import wait_for_site


@contextmanager
def local_site(home, ready):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append(self.path)
            status, content_type, content = home if self.path == '/' else ready(requests.count(self.path))
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.end_headers()
            self.wfile.write(content)

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .02})
        thread.start()
        try:
            yield server.server_port, requests
        finally:
            server.shutdown()
            thread.join()


HOME_PAGE = (200, 'text/html; charset=utf-8', b'<div id="root"></div>')
READY = (200, 'application/json', b'{"status":"ready"}')


class LocalStartupTests(unittest.TestCase):
    def test_waits_for_database_via_frontend_proxy(self):
        def ready(attempt):
            return (503, 'application/json', b'{"status":"unavailable"}') if attempt == 1 else READY

        with local_site(HOME_PAGE, ready) as (port, requests):
            wait_for_site(port, 10)
        self.assertEqual(requests, ['/', '/api/v1/ready', '/', '/api/v1/ready'])

    def test_index_fallback_does_not_confirm_the_api(self):
        with local_site(HOME_PAGE, lambda _: HOME_PAGE) as (port, requests):
            with self.assertRaisesRegex(TimeoutError, 'API and database'):
                wait_for_site(port, .7)
        self.assertIn('/api/v1/ready', requests)

    def test_unrelated_home_does_not_confirm_the_website(self):
        with local_site((200, 'text/html', b'<p>Other app</p>'), lambda _: READY) as (port, requests):
            with self.assertRaisesRegex(TimeoutError, 'web interface'):
                wait_for_site(port, .7)
        self.assertNotIn('/api/v1/ready', requests)


@unittest.skipUnless(sys.platform.startswith('linux') and shutil.which('bash'), 'Linux process identity')
class LocalShutdownTests(unittest.TestCase):
    def test_lifetime_receipt_rejects_another_identity_then_stops_the_correct_process(self):
        scripts = Path(__file__).resolve().parents[1] / 'scripts'
        with tempfile.TemporaryDirectory() as work:
            base = Path(work)
            (base / 'scripts').mkdir()
            (base / '.cache').mkdir()
            for name in ('local_process.sh', 'stop.sh'):
                shutil.copyfile(scripts / name, base / 'scripts' / name)
            with subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(90)']) as child:
                try:
                    def identity(zone):
                        return subprocess.check_output(
                            ['bash', '-c', 'source scripts/local_process.sh; process_identity "$1"', 'id', str(child.pid)],
                            cwd=base, env=os.environ | {'TZ': zone}, text=True)
                    token = identity('UTC')
                    self.assertTrue(token.startswith('linux:'))
                    self.assertEqual(token, identity('Asia/Qyzylorda'))
                    receipt = base / '.cache/processes.pid'
                    receipt.write_text(f'{child.pid}|{token}9\n')
                    first = subprocess.run(['bash', 'scripts/stop.sh'], cwd=base, capture_output=True, timeout=5)
                    self.assertNotEqual(first.returncode, 0)
                    self.assertIsNone(child.poll())
                    receipt.write_text(f'{child.pid}|{token}\n')
                    subprocess.run(['bash', 'scripts/stop.sh'], cwd=base, check=True, capture_output=True, timeout=5)
                    self.assertEqual(child.wait(timeout=2), -15)
                finally:
                    if child.poll() is None:
                        child.terminate()
