"""Verify reported shortage times and Excel POS imports over HTTP on a fresh loopback PostgreSQL 16 database."""
import argparse
import codecs
from collections import Counter
from contextlib import ExitStack, redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import re
import socket
import sys
import time
from threading import Thread
import unittest
from unittest.mock import patch

import httpx
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]
from apps.api.db import ImportBatch, ImportReceipt, Record
from database_fixture import isolated_database_url
import test_day_finalization as day
import test_pos_import_api as pos
from test_pos_file_transport import PosFileTests, TransferFileTests, sha, wire
from test_unserved_report import UnservedReportTests


class ExcelCommit(PosFileTests):
    def test_excel_utf16_header_and_byte_hash_gate_one_sale(self):
        client = self.client()
        source = 'sep=;\r\n' + self.source(bom=False)
        original = codecs.BOM_UTF16_LE + source.encode('utf-16-le')
        form = self.payload(file_base64=wire(original))
        del form['csv_text']
        form['source']['declared_original_sha256'] = sha(original)
        wrong_hash = form['source'] | {'declared_original_sha256': '0' * 64}
        for changes, code in [
            ({'delimiter': ','}, 'POS_DELIMITER_MISMATCH'),
            ({'source': wrong_hash}, 'POS_FILE_HASH_MISMATCH'),
        ]:
            response = client.post(self.preview_url, json=form | changes)
            self.assertEqual(response.status_code, 422)
            self.assertEqual(response.json()['detail']['code'], code)
        self.assertEqual(self.count(ImportBatch), 0)
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)

        response = client.post(self.preview_url, json=form)
        self.assertEqual(response.status_code, 200)
        batch = response.json()['batch']
        self.assertTrue(batch['can_commit'])
        self.assertTrue(batch['source']['original_hash_verified'])
        self.assertEqual(batch['source']['pos_adapter']['received_file_sha256'], sha(original))
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)

        for _ in range(2):
            response = client.post(
                f"/api/v1/imports/{batch['id']}/commit",
                headers={'Idempotency-Key': 'excel-proof'},
            )
            self.assertEqual(response.status_code, 200)
        with self.factory() as db:
            sale = db.scalars(select(Record.data).where(Record.kind == 'daily_sales')).one()
            self.assertEqual(
                (sale['branch_id'], sale['meal_id'], sale['units_sold'], sale['price_kzt']),
                ('001', '0009', 7, '1250.10'),
            )
        self.assertEqual(self.count(ImportReceipt), 1)


CASES = (
    (UnservedReportTests, 'test_signed_time_marks_keep_only_a_same_day_recorded_interval'),
    (UnservedReportTests, 'test_distinct_days_zero_unknown_partial_pagination_csv_isolation_and_reopen'),
    (UnservedReportTests, 'test_planning_filters_exact_dish_and_current_closures_before_plan'),
    (PosFileTests, 'test_separator_line_preserves_original_proof_and_only_maps_the_actual_header'),
    (TransferFileTests, 'test_separator_line_in_pasted_sales_and_error_row'),
    (TransferFileTests, 'test_preview_apply_replay_and_audit_bind_original_file_even_if_decoded_text_is_identical'),
    (ExcelCommit, 'test_excel_utf16_header_and_byte_hash_gate_one_sale'),
)


class LoopbackClient(httpx.Client):
    """Use the fixtures' session and CSRF helpers with a real HTTP connection."""

    def __init__(self, app, events):
        self.listener = socket.socket()
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen(64)
        port = self.listener.getsockname()[1]
        self.server = uvicorn.Server(uvicorn.Config(
            app, log_config=None, log_level='error', access_log=False, lifespan='off',
        ))
        self.thread = Thread(
            target=self.server.run, kwargs={'sockets': [self.listener]}, daemon=True,
        )
        super().__init__(
            base_url=f'http://127.0.0.1:{port}', timeout=45, trust_env=False,
            event_hooks={'response': [lambda response: events.update([response.status_code])]},
        )
        self.thread.start()
        deadline = time.monotonic() + 30
        while not self.server.started and self.thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.02)
        if not self.server.started:
            self.close()
            raise RuntimeError('loopback_server_unavailable')

    def close(self):
        super().close()
        self.server.should_exit = True
        self.thread.join(timeout=10)
        self.listener.close()
        if self.thread.is_alive():
            raise RuntimeError('loopback_server_did_not_stop')


USER_SCHEMAS = text("""
    SELECT schema_name FROM information_schema.schemata
    WHERE schema_name NOT IN ('information_schema', 'public')
    AND schema_name NOT LIKE 'pg_%'
""")


def run_case(case):
    # Some assertion diagnostics include request bodies. Retain only the source location.
    quiet = io.StringIO()
    result = unittest.TestResult()
    with redirect_stderr(quiet), redirect_stdout(quiet):
        unittest.TestSuite([case]).run(result)
    issues = result.failures + result.errors
    locations = []
    for _, detail in issues:
        frames = re.findall(r'File "([^"\n]+)", line (\d+)', detail)
        if frames:
            path, number = frames[-1]
            locations.append(f'{Path(path).name}:{number}')
    return {
        'test': case.id().split('.')[-1],
        'passed': result.testsRun == 1 and not issues and not result.skipped,
        'failure_locations': locations,
    }


def verify():
    url = make_url(os.environ['ASBOLJAM_SECURITY_TEST_DATABASE_URL'])
    if (
        url.drivername not in ('postgresql', 'postgresql+psycopg')
        or url.host not in ('localhost', '127.0.0.1', '::1')
        or not re.fullmatch(r'asboljam_security_[0-9a-f]{32}', url.database or '')
        or url.query
    ):
        raise ValueError('new_loopback_database_required')

    engine = create_engine(url.set(drivername='postgresql+psycopg'))
    with ExitStack() as resources:
        resources.callback(engine.dispose)
        with engine.connect() as connection:
            version = connection.scalar(text('SHOW server_version'))
            major = int(connection.scalar(text('SHOW server_version_num'))) // 10000
            if major != 16 or connection.scalar(text('SELECT current_database()')) != url.database:
                raise ValueError('new_postgresql_16_database_required')
            public_objects = text("SELECT 1 FROM information_schema.tables WHERE table_schema='public' LIMIT 1")
            if connection.execute(USER_SCHEMAS).first() or connection.execute(public_objects).first():
                raise ValueError('empty_database_required')

        events = Counter()
        schemas = set()
        create_app = day.create_app

        def create_postgres_app(configured):
            app = create_app(configured)
            with app.state.engine.connect() as connection:
                schema = connection.scalar(text('SELECT current_schema()'))
                if (
                    app.state.engine.dialect.name != 'postgresql'
                    or connection.scalar(text('SELECT current_database()')) != url.database
                    or not re.fullmatch(r'test_[0-9a-f]{32}', schema or '')
                    or schema in schemas
                ):
                    raise RuntimeError('isolated_schema_required')
                schemas.add(schema)
            return app

        # The day-close fixture needs its own schema selection. POS already uses isolated_database_url.
        resources.enter_context(patch.object(day, 'create_app', lambda url: create_postgres_app(isolated_database_url(url))))
        resources.enter_context(patch.object(pos, 'create_app', create_postgres_app))
        for module in (day, pos):
            resources.enter_context(patch.object(module, 'TestClient', lambda app: LoopbackClient(app, events)))
        results = [run_case(cls(name)) for cls, name in CASES]
        with engine.connect() as connection:
            actual_schemas = set(connection.scalars(USER_SCHEMAS))
        isolated = len(schemas) == len(CASES) and actual_schemas == schemas
        return {
            'server_version': version,
            'transport': 'TCP loopback HTTP, HTTPX and Uvicorn',
            'fresh_schemas': len(schemas),
            'attempted': len(CASES),
            'http_status_counts': dict(sorted(events.items())),
            'passed': all(row['passed'] for row in results) and isolated and bool(events),
            'tests': results,
        }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True, help='New path for the credential-free JSON results.')
    args = parser.parse_args()
    if args.report.exists():
        parser.error('choose a new report path')
    try:
        report = verify()
    except Exception as error:
        sys.exit(f'Verification setup failed ({type(error).__name__}). Check the dedicated database and local dependencies.')
    with args.report.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(report, stream, indent=2)
        stream.write('\n')
    print(f"Passed {sum(row['passed'] for row in report['tests'])}/{report['attempted']} checks.")
    sys.exit(0 if report['passed'] else 1)
