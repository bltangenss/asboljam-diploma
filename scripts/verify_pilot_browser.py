"""Run live pilot or operations browser checks against separately generated throwaway organizations."""
import argparse
from contextlib import contextmanager, ExitStack, redirect_stderr, redirect_stdout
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

if __package__:
    from .legacy_browser_cases import PRIVATE
    from .operations_browser_cases import CASES as OPERATIONS
    from .pilot_browser_cases import CASES as PILOT, CaseFailure, test_results
    from .service_browser_cases import HISTORY, SERVICE
else:
    from legacy_browser_cases import PRIVATE
    from operations_browser_cases import CASES as OPERATIONS
    from pilot_browser_cases import CASES as PILOT, CaseFailure, test_results
    from service_browser_cases import HISTORY, SERVICE

ROOT = Path(__file__).resolve().parents[1]
SUITES = {"pilot": PILOT, "operations": OPERATIONS, "service": SERVICE, "history": HISTORY,
          "isolated": {name: profile.case for name, profile in PRIVATE.items()}}
CASES = {name: case for catalog in SUITES.values() for name, case in catalog.items()}

# Vite middleware serves the actual project config and API proxy. The OS assigns the port
# to this listener directly; neither it nor the API ever races to reuse a released port.
SERVE_WEB = """
import { createServer as createVite } from 'vite';
import { createServer as createHttp } from 'node:http';
import { once } from 'node:events';
import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const [folder, target] = process.argv.slice(1);
const server = createHttp();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
const vite = await createVite({
  envDir: false, cacheDir: join(folder, 'vite-cache'), logLevel: 'error',
  server: { middlewareMode: true, hmr: { server, clientPort: port }, proxy: { '/api': target } }
});
server.on('request', vite.middlewares);
const file = join(folder, 'web.port');
writeFileSync(file + '.tmp', String(port));
renameSync(file + '.tmp', file);
"""


BUILD_WEB = """
import { build } from 'vite';
const [output] = process.argv.slice(1);
await build({envDir:false, logLevel:'error', build:{outDir:output, emptyOutDir:false}});
"""

SERVE_BUILT = """
import { preview } from 'vite';
import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const [folder, target, output] = process.argv.slice(1);
const server = await preview({envDir:false, logLevel:'error', build:{outDir:output},
  preview:{host:'127.0.0.1',port:0,strictPort:true,proxy:{'/api':target}}});
const file = join(folder,'web.port');
writeFileSync(file+'.tmp',String(server.httpServer.address().port));
renameSync(file+'.tmp',file);
"""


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
def process(command, env, *, stdout=subprocess.DEVNULL, cwd=None):
    options = ({'creationflags': subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
               if os.name=='nt' else {'start_new_session': True})
    child = subprocess.Popen(command, cwd=cwd or ROOT, env=env, stdin=subprocess.DEVNULL,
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


def serve_api(listener, env, use_poster_fixture_reader=False):
    # Spawn passes the bound socket handle on Windows and Unix. Import the application
    # only after the generated SQLite URI and exact browser origin have been installed.
    os.environ.clear()
    os.environ.update(env)
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    with open(os.devnull, 'w') as quiet, redirect_stdout(quiet), redirect_stderr(quiet):
        import uvicorn
        app = 'apps.api.main:app'
        if use_poster_fixture_reader:
            sys.path.insert(0, str(ROOT/'tests/e2e/fixtures'))
            app = 'poster_read_app:build'
        server = uvicorn.Server(uvicorn.Config(app, factory=use_poster_fixture_reader, access_log=False, log_level='warning'))
        server.run(sockets=[listener])


@contextmanager
def api_process(listener, env, use_poster_fixture_reader=False):
    child = multiprocessing.get_context('spawn').Process(target=serve_api, args=(listener, env, use_poster_fixture_reader))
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


def build_production_web(node, output):
    env = environment(output.parent, output.parent / 'unused.sqlite')
    try:
        with process([node, '--input-type=module', '-e', BUILD_WEB, str(output)], env) as child:
            return child.wait(timeout=240) == 0 and (output / 'index.html').is_file()
    except (OSError, subprocess.TimeoutExpired):
        return False


def run_case(name, node, channel, folder, *, built_web=None):
    case = CASES[name]
    folder = folder.resolve()
    if folder.parent != (ROOT/'.cache').resolve() or not folder.is_dir() or any(folder.iterdir()):
        raise CaseFailure('new_private_fixture_workspace_required')
    profile = PRIVATE.get(name)
    # Older scenarios write relative screenshots. Keep those outputs below this
    # disposable working directory, and pass every scenario its own absolute fixture path.
    data_folder = folder/'.cache' if profile else folder
    data_folder.mkdir(exist_ok=True)
    database = data_folder/'pilot.sqlite'
    fixture = data_folder/'fixture.json'
    env = environment(folder, database)
    env[case.fixture_variable] = str(fixture)
    env.update(case.environment)
    setup = profile.prepare if profile else ('prepare_onboarding_e2e.py' if case.empty_organization else 'prepare_stock_e2e.py')
    prepare = [sys.executable, str(ROOT/'scripts'/setup), '--database', str(database),
               '--credentials-file', str(fixture)]
    if not case.empty_organization:
        if name in PILOT:
            prepare.append('--real-test')
        prepare.extend(case.flags)
    with process(prepare, env) as child:
        if child.wait(timeout=120) or not fixture.is_file():
            raise CaseFailure('fixture_preparation_failed')
    filename = (case.spec_name or name) + '_live.spec.ts'
    with ExitStack() as owned:
        listener = owned.enter_context(socket.socket())
        listener.bind(('127.0.0.1', 0))
        listener.listen(128)
        api_url = 'http://127.0.0.1:' + str(listener.getsockname()[1])
        serve = [SERVE_WEB, str(folder), api_url] if built_web is None else [SERVE_BUILT, str(folder), api_url, str(built_web)]
        web = owned.enter_context(process([node,'--input-type=module','-e',*serve], env))
        port = wait_until(lambda:int((folder/'web.port').read_text()), lambda:web.poll() is None, 'vite_startup_failed')
        origin = f'http://127.0.0.1:{port}'
        env['ALLOWED_ORIGINS'] = origin
        api = owned.enter_context(api_process(listener,env,bool(profile and profile.use_poster_fixture_reader)))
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
        with process(playwright,env,stdout=subprocess.PIPE,cwd=folder if profile else ROOT) as child:
            # Some older live tests explicitly allow up to five minutes for the worker.
            report, _ = child.communicate(timeout=60 + case.expected_tests * (300 if profile else 180))
        return test_results(report,filename,child.returncode,case.expected_titles)


def write_progress(path, suite, channel, selected, summary, status, *, first=False, web_mode='development'):
    if path is None:
        return
    contents = json.dumps(dict(suite=suite, channel=channel, web_mode=web_mode, status=status, cases=summary,
                               pending_cases=selected[len(summary):]), indent=2) + '\n'
    if first:
        with path.open('x', encoding='utf8', newline='\n') as stream:
            stream.write(contents)
        return
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name+'.', suffix='.tmp', delete=False) as temp:
            temporary = Path(temp.name)
            temp.write(contents.encode('utf8'))
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def main():
    with ExitStack() as resources:
        return run_checks(resources)


def run_checks(resources):
    parser = argparse.ArgumentParser(description=__doc__,
        epilog='Requires installed Python requirements, npm ci and the selected browser. '
               'Runs sequentially on loopback. A skipped or failed selected test returns nonzero.')
    parser.add_argument('--suite', choices=SUITES, default='pilot',
                        help='pilot uses REAL/TEST; operations, service and history use SYNTHETIC/DEMO; '
                             'isolated supports older scenarios in disposable private working directories')
    parser.add_argument('--list', action='store_true', help='list supported case names in the selected suite')
    parser.add_argument('--case', choices=CASES, action='append', help='repeat to select cases; default: the whole selected suite')
    parser.add_argument('--channel', choices=('chromium','chrome'), default='chromium',
                        help='Playwright Chromium or installed Google Chrome; default: chromium')
    parser.add_argument('--report', type=Path, help='also create a new JSON summary with case statuses only')
    parser.add_argument('--production-web', action='store_true',
                        help='build the web app once into a temporary directory and serve those assets for every case')
    parser.add_argument('--pause-file', type=Path,
                        help='stop before the next case if this marker exists; completed cases remain in the report')
    args = parser.parse_args()
    catalog = SUITES[args.suite]
    if args.case and any(name not in catalog for name in args.case):
        parser.error('one or more requested cases belong to a different --suite')
    if args.list:
        print('\n'.join(catalog))
        return 0
    if args.report and args.report.exists():
        parser.error('the report path already exists; choose a new file')
    if args.report and args.pause_file and args.report.resolve() == args.pause_file.resolve():
        parser.error('the pause marker must differ from the report')
    selected = list(dict.fromkeys(args.case or catalog))
    node = shutil.which('node')
    installed = node and all((ROOT/p).is_file() for p in ('node_modules/vite/package.json','node_modules/@playwright/test/cli.js'))
    cache = ROOT/'.cache'
    cache.mkdir(exist_ok=True)
    summary = []
    bundle = None
    def checkpoint(status, *, first=False):
        try:
            write_progress(args.report,args.suite,args.channel,selected,summary,status,first=first,
                           web_mode='production' if args.production_web else 'development')
        except OSError:
            parser.exit(1, 'Could not update the requested summary file.\n')
    checkpoint('running',first=True)
    for name in selected:
        if args.pause_file and args.pause_file.is_file():
            checkpoint('paused')
            print(f'Paused at a case boundary. {len(summary)} completed; {len(selected) - len(summary)} pending.',flush=True)
            return 2
        if args.production_web and bundle is None:
            workspace = Path(resources.enter_context(tempfile.TemporaryDirectory(dir=cache, prefix='pilot-assets-')))
            bundle = workspace / 'web'
            if not installed or not build_production_web(node, bundle):
                checkpoint('build_failed')
                print('The private production build failed; no browser case started.', flush=True)
                return 1
        print('Running '+name,flush=True)
        started = time.monotonic()
        try:
            if not installed:
                raise CaseFailure('node_or_installed_project_dependencies_missing')
            with tempfile.TemporaryDirectory(dir=cache, prefix='pilot-browser-') as workspace:
                if bundle is None:
                    result = run_case(name,node,args.channel,Path(workspace))
                else:
                    result = run_case(name,node,args.channel,Path(workspace),built_web=bundle)
        except CaseFailure as exc:
            result = dict(status='failed', reason=str(exc))
        except subprocess.TimeoutExpired:
            result = dict(status='failed', reason='process_timeout')
        except (OSError, KeyError, TypeError, ValueError, RuntimeError):
            result = dict(status='failed', reason='fixture_or_process_error')
        entry = {'case':name, 'expected_tests':CASES[name].expected_tests, **result,
                 'elapsed_seconds':round(time.monotonic()-started,2)}
        summary.append(entry)
        checkpoint('completed' if len(summary)==len(selected) else 'running')
        print(json.dumps(entry), flush=True)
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
