"""Run selected live pilot browser checks against throwaway, generated REAL/TEST fixtures."""
import argparse
from contextlib import contextmanager, ExitStack, redirect_stderr, redirect_stdout
from dataclasses import dataclass
import json
import multiprocessing
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler


ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Case:
    fixture_variable: str
    flags: tuple[str, ...] = ()
    worker: bool = False
    empty_organization: bool = False


CASES = {
    'supplier_invoice_number': Case('PREDAS_VENDOR_INVOICE_FIXTURE'),
    'stock_receipt_table': Case('PREDAS_RECEIPT_TABLE_FIXTURE', ('--supplier-order',)),
    'forecast_portion_adjustment': Case('PREDAS_PORTION_ADJUSTMENT_FIXTURE', ('--auto-history', '--portion-history'), True),
    'stock_supplier_price_comparison': Case('PREDAS_SUPPLIER_COMPARISON_FIXTURE', ('--supplier-order',)),
    'food_cost_target': Case('PREDAS_FOOD_COST_TARGET_FIXTURE'),
    'kitchen_waste_breakdown': Case('PREDAS_MIXED_WASTE_FIXTURE'),
    'procurement_lead_times': Case('PREDAS_LEAD_TIME_FIXTURE', ('--lead-time-options',), True),
    'manual_menu_entry': Case('PREDAS_MENU_ENTRY_FIXTURE'),
    'manual_ingredient_entry': Case('PREDAS_INGREDIENT_ENTRY_FIXTURE'),
    'first_branch_entry': Case('PREDAS_FIRST_BRANCH_FIXTURE', empty_organization=True),
}

# Vite middleware serves the actual project config and API proxy. The OS assigns the port
# to this listener directly; neither it nor the API ever races to reuse a released port.
SERVE_WEB = """
import { createServer as createVite } from 'vite';
import { createServer as createHttp } from 'node:http';
import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const [folder, target] = process.argv.slice(1);
const vite = await createVite({
  envDir: false, cacheDir: join(folder, 'vite-cache'), logLevel: 'error',
  server: { middlewareMode: true, hmr: false, proxy: { '/api': target } }
});
const server = createHttp(vite.middlewares);
server.listen(0, '127.0.0.1', () => {
  const file = join(folder, 'web.port');
  writeFileSync(file + '.tmp', String(server.address().port));
  renameSync(file + '.tmp', file);
});
"""


class CaseFailure(Exception):
    """Contains only a public reason code, never raw process output or fixture content."""


def environment(folder, database):
    allowed = {
        'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'HOME', 'USERPROFILE',
        'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
        'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'HOMEDRIVE', 'HOMEPATH',
        'LANG', 'LC_ALL', 'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH', 'XDG_CACHE_HOME',
        'PLAYWRIGHT_BROWSERS_PATH', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
    }
    safe = {key: value for key, value in os.environ.items() if key.upper() in allowed}
    temporary = folder/'tmp'
    temporary.mkdir()
    safe.update(DATABASE_URL='sqlite:///' + database.as_posix(), ASBOLJAM_ENV='local', COOKIE_SECURE='false',
                PYTHONUTF8='1', OMP_NUM_THREADS='1', MKL_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1',
                TEMP=str(temporary), TMP=str(temporary), TMPDIR=str(temporary), NO_COLOR='1')
    return safe


@contextmanager
def process(command, env, *, stdout=subprocess.DEVNULL):
    options = ({'creationflags': subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
               if os.name=='nt' else {'start_new_session': True})
    child = subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                             stdout=stdout, stderr=subprocess.DEVNULL, **options)
    try:
        yield child
    finally:
        if child.poll() is None:
            if os.name=='nt':
                subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], env=env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15, **options)
            else:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            try:
                child.wait(timeout=6)
            except subprocess.TimeoutExpired:
                if os.name=='nt':
                    child.kill()
                else:
                    os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)


def serve_api(listener, env):
    # Spawn passes the bound socket handle on Windows and Unix. Import the application
    # only after the generated SQLite URI and exact browser origin have been installed.
    os.environ.clear()
    os.environ.update(env)
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    with open(os.devnull, 'w') as quiet, redirect_stdout(quiet), redirect_stderr(quiet):
        import uvicorn
        server = uvicorn.Server(uvicorn.Config('apps.api.main:app', access_log=False, log_level='warning'))
        server.run(sockets=[listener])


@contextmanager
def api_process(listener, env):
    child = multiprocessing.get_context('spawn').Process(target=serve_api, args=(listener, env))
    child.start()
    try:
        yield child
    finally:
        if child.is_alive():
            child.terminate()
        child.join(timeout=8)
        if child.is_alive():
            child.kill()
            child.join(timeout=5)
        child.close()


def wait_until(check, alive, reason):
    deadline = time.monotonic() + 65
    while alive() and time.monotonic() < deadline:
        try:
            result = check()
            if result:
                return result
        except OSError:
            pass
        time.sleep(.2)
    raise CaseFailure(reason)


def test_results(report_bytes, filename, exit_code):
    if not report_bytes:
        raise CaseFailure('playwright_report_missing')
    report = json.loads(report_bytes)
    suites = list(report['suites'])
    tests = []
    while suites:
        suite = suites.pop()
        suites.extend(suite.get('suites', []))
        for spec in suite['specs']:
            if Path(spec['file']).name != filename:
                raise CaseFailure('unexpected_spec')
            tests.extend(spec['tests'])
    if len(tests)!=1 or report.get('errors'):
        raise CaseFailure('expected_exactly_one_live_test')
    test = tests[0]
    results = test['results']
    if test['status']=='skipped' or any(item['status']=='skipped' for item in results):
        return dict(status='skipped', reason='selected_test_skipped')
    if (exit_code==0 and test['status']=='expected' and test['expectedStatus']=='passed'
            and len(results)==1 and results[0]['status']=='passed'):
        return dict(status='passed')
    result = dict(status='failed', reason='assertion_or_browser_failure')
    for attempt in results:
        for error in attempt.get('errors', []):
            # Map browser installation errors to a fixed hint; never emit the full error.
            message = error.get('message', '').lower()
            if 'executable doesn\'t exist' in message or 'distribution' in message and 'is not found' in message:
                result['reason'] = 'browser_not_installed_for_channel'
            location = error.get('location') or {}
            if Path(location.get('file') or '').name == filename and type(location.get('line')) is int:
                result['spec_line'] = location['line']
    return result


def run_case(name, node, channel, folder):
    case = CASES[name]
    database, fixture = folder/'pilot.sqlite', folder/'fixture.json'
    env = environment(folder, database)
    env[case.fixture_variable] = str(fixture)
    setup = 'prepare_onboarding_e2e.py' if case.empty_organization else 'prepare_stock_e2e.py'
    prepare = [sys.executable, str(ROOT/'scripts'/setup), '--database', str(database),
               '--credentials-file', str(fixture)]
    if not case.empty_organization:
        prepare.extend(['--real-test', *case.flags])
    with process(prepare, env) as child:
        if child.wait(timeout=120) or not fixture.is_file():
            raise CaseFailure('fixture_preparation_failed')
    filename = name + '_live.spec.ts'
    with ExitStack() as owned:
        listener = owned.enter_context(socket.socket())
        listener.bind(('127.0.0.1', 0))
        listener.listen(128)
        api_url = 'http://127.0.0.1:' + str(listener.getsockname()[1])
        web = owned.enter_context(process([node,'--input-type=module','-e',SERVE_WEB,str(folder),api_url], env))
        port = wait_until(lambda:int((folder/'web.port').read_text()), lambda:web.poll() is None, 'vite_startup_failed')
        origin = f'http://127.0.0.1:{port}'
        env['ALLOWED_ORIGINS'] = origin
        api = owned.enter_context(api_process(listener,env))
        opener = build_opener(ProxyHandler({}))
        def healthy():
            with opener.open(origin+'/api/v1/health', timeout=2) as response:
                return response.status==200 and json.load(response).get('status')=='ok'
        wait_until(healthy, lambda:api.is_alive() and web.poll() is None, 'private_api_startup_failed')
        if case.worker:
            owned.enter_context(process([sys.executable,'-m','apps.worker.main'],env))
        config = dict(testDir=str(ROOT/'tests/e2e'), testMatch=filename, workers=1, retries=0, timeout=180000,
                      expect=dict(timeout=15000), outputDir=str(folder/'playwright-output'),
                      reporter='json',
                      use=dict(baseURL=origin, headless=True, actionTimeout=15000,
                               screenshot='off', trace='off', video='off', viewport=dict(width=1440,height=1100)))
        if channel=='chrome':
            config['use']['channel'] = 'chrome'
        path = folder/'playwright.config.cjs'
        path.write_text('module.exports = '+json.dumps(config)+';\n', encoding='utf-8')
        playwright = [node,str(ROOT/'node_modules/@playwright/test/cli.js'),'test','--config',str(path)]
        # Raw Playwright errors can contain a request body or DOM values. Parse the pipe
        # in memory, publishing only the fixed statuses, hints and source line numbers.
        with process(playwright,env,stdout=subprocess.PIPE) as child:
            report, _ = child.communicate(timeout=240)
        return test_results(report,filename,child.returncode)


def main():
    parser = argparse.ArgumentParser(description=__doc__,
        epilog='Requires installed Python requirements, npm ci and the selected browser. '
               'Runs sequentially on loopback. A skipped or failed selected test returns nonzero.')
    parser.add_argument('--list', action='store_true', help='list supported case names')
    parser.add_argument('--case', choices=CASES, action='append', help='select a case, repeat for more; default: all')
    parser.add_argument('--channel', choices=('chromium','chrome'), default='chromium',
                        help='Playwright Chromium or installed Google Chrome; default: chromium')
    parser.add_argument('--report', type=Path, help='also create a new JSON summary with case statuses only')
    args = parser.parse_args()
    if args.list:
        print('\n'.join(CASES))
        return 0
    if args.report and args.report.exists():
        parser.error('the report path already exists; choose a new file')
    selected = list(dict.fromkeys(args.case or CASES))
    node = shutil.which('node')
    installed = node and all((ROOT/p).is_file() for p in ('node_modules/vite/package.json','node_modules/@playwright/test/cli.js'))
    cache = ROOT/'.cache'
    cache.mkdir(exist_ok=True)
    summary = []
    for name in selected:
        print('Running '+name,flush=True)
        started = time.monotonic()
        try:
            if not installed:
                raise CaseFailure('node_or_installed_project_dependencies_missing')
            with tempfile.TemporaryDirectory(dir=cache, prefix='pilot-browser-') as workspace:
                result = run_case(name,node,args.channel,Path(workspace))
        except CaseFailure as exc:
            result = dict(status='failed', reason=str(exc))
        except subprocess.TimeoutExpired:
            result = dict(status='failed', reason='process_timeout')
        except (OSError, KeyError, TypeError, ValueError, RuntimeError):
            result = dict(status='failed', reason='fixture_or_process_error')
        entry = dict(case=name, **result, elapsed_seconds=round(time.monotonic()-started,2))
        summary.append(entry)
        print(json.dumps(entry), flush=True)
    if args.report:
        try:
            with args.report.open('x', encoding='utf-8', newline='\n') as handle:
                json.dump(dict(channel=args.channel, cases=summary), handle, indent=2)
                handle.write('\n')
        except OSError:
            print('Could not create the requested summary file.', file=sys.stderr)
            return 1
    return int(any(case['status']!='passed' for case in summary))


if __name__ == '__main__':
    def interrupted(signum, frame):
        raise KeyboardInterrupt()
    signal.signal(signal.SIGTERM, interrupted)
    if hasattr(signal, 'SIGBREAK'):
        signal.signal(signal.SIGBREAK, interrupted)
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print('Interrupted. The active case was stopped.', file=sys.stderr)
        raise SystemExit(130)
