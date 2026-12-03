'use strict';
const fs = require('node:fs'), path = require('node:path'), { fork } = require('node:child_process');
const { performance } = require('node:perf_hooks'), { setTimeout: pause } = require('node:timers/promises');
const root = process.cwd();
function check(ok, code) {
    if (!ok) throw new Error(code);
}
function safeError(e) { return /^[A-Z_0-9]{1,70}$/.test(e.message) ? e.message : e.name; }
async function sessionProcess(config) {
    const { base, expectedOrg, phase, built } = config;
    const { NativeSession } = require(path.join(built, 'apps/mobile/src/session.js'));
    let nextId = 0, lastAccess = '', ttl = 0, writes = 0, clears = 0, refreshes = 0, loginCalls = 0, requests = 0;
    const pending = new Map();
    process.on('message', reply => {
        if (reply.type !== 'answer') return;
        const resolve = pending.get(reply.id);
        pending.delete(reply.id);
        resolve(reply.value);
    });
    const storage = (method, value) => new Promise(resolve => {
        const id = ++nextId;
        pending.set(id, resolve);
        process.send({ type: 'store', id, method, value });
    });
    const store = {
        read: () => storage('read'),
        write: async (value) => { writes++; await storage('write', value); },
        clear: async () => { clears++; await storage('clear'); },
    };
    const rawFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (url, options) => {
        const suffix = String(url).slice(base.length);
        check(String(url).startsWith(base + '/') && options.credentials === 'omit', 'ONLY_LOCAL_NATIVE_HTTP');
        requests++;
        const response = await rawFetch(url, options);
        if (suffix === '/auth/token' || suffix === '/auth/refresh') {
            if (suffix === '/auth/token')
                loginCalls++;
            else
                refreshes++;
            if (response.ok) {
                const result = await response.clone().json();
                lastAccess = result.access_token;
                ttl = result.expires_in;
                check(typeof lastAccess === 'string' && lastAccess.length > 0, 'NO_ACCESS_ISSUED');
            }
        }
        return response;
    };
    const session = new NativeSession(base, store);
    if (phase === 1)
        await session.login(config.email, config.password);
    else
        await session.restore();
    check(session.user?.organization_id === expectedOrg, 'SESSION_ORG_WRONG');
    check(ttl === 900 && loginCalls === (phase === 1 ? 1 : 0) && refreshes === (phase === 1 ? 0 : 1) && writes === 1, 'INITIAL_ROTATION_COUNT');
    const me = await session.request('/session/me');
    check(me.user.id === session.user.id && me.user.organization_id === expectedOrg, 'INITIAL_ME_WRONG');
    const memo = JSON.parse(await store.read());
    check(Object.keys(memo).sort().join(',') === 'base,refresh_token' && memo.base === base && memo.refresh_token !== lastAccess, 'REFRESH_ONLY_STORE');
    let previous = lastAccess;
    const beforeCalls = requests, beforeRefresh = refreshes, beforeWrites = writes;
    const started = new Date(), monotonicStart = performance.now(), idleMs = 902000;
    const announced = { phase, expires_in_s: ttl, idle_started_utc: started.toISOString(), due_utc: new Date(started.getTime() + idleMs).toISOString() };
    process.send({ type: 'idle', data: announced });
    await pause(idleMs);
    const elapsed = Math.floor(performance.now() - monotonicStart);
    check(elapsed >= 900000 && requests === beforeCalls, 'REQUEST_DURING_IDLE');
    async function directStatus(access) {
        const resp = await rawFetch(base + '/session/me', { headers: { Authorization: 'Bearer ' + access }, credentials: 'omit', signal: AbortSignal.timeout(15000) });
        await resp.arrayBuffer();
        return resp.status;
    }
    const expired = await directStatus(previous);
    check(expired === 401, 'OLD_ACCESS_STILL_WORKS');
    const [first, same, settings] = await Promise.all([session.request('/session/me'), session.request('/session/me'), session.request('/settings')]);
    check(first.user.id === session.user.id && same.user.id === first.user.id && first.user.organization_id === expectedOrg && settings.organization.id === expectedOrg, 'CONCURRENT_READ_SCOPE');
    check(refreshes - beforeRefresh === 1 && writes - beforeWrites === 1 && requests - beforeCalls === 4, 'CONCURRENT_ROTATIONS');
    const now = JSON.parse(await store.read());
    check(now.refresh_token !== memo.refresh_token && lastAccess !== previous, 'TOKENS_NOT_ROTATED');
    previous = '';
    const result = { ...announced, finished_utc: new Date().toISOString(), idle_ms: elapsed, idle_http_requests: 0, old_access_http: expired,
        concurrent_reads_ok: 3, concurrent_refresh_posts: refreshes - beforeRefresh, concurrent_store_writes: writes - beforeWrites,
        settings_org_matched: true, only_refresh_persisted: true, process_entry: phase === 1 ? 'fresh_login' : 'fresh_process_restore',
        entry_password_logins: loginCalls, entry_refreshes: beforeRefresh };
    if (phase === 2) {
        const beforeClear = clears;
        await session.logout();
        const afterLogoutCalls = requests;
        let code = '';
        try {
            await session.request('/settings');
        }
        catch (e) {
            code = e.code;
        }
        check(session.user === null && await store.read() === null && clears - beforeClear === 1 && code === 'AUTH_REQUIRED' && requests === afterLogoutCalls, 'LOGOUT_NOT_CLEAN');
        const revoked = await directStatus(lastAccess);
        lastAccess = '';
        check(revoked === 401, 'LOGOUT_ACCESS_NOT_REVOKED');
        result.logout = { store_empty: true, public_user_empty: true, local_unauthenticated: true, subsequent_client_http: 0, logged_out_access_http: revoked };
    }
    process.send({ type: 'result', data: result });
}
async function parent() {
    let input = '';
    for await (const block of process.stdin)
        input += block;
    const auth = JSON.parse(input);
    input = '';
    const { base, directory, expectedOrg } = auth;
    check(new URL(base).hostname === '127.0.0.1', 'NOT_LOCAL');
    const built = path.join(directory, 'compiled'), ts = require('typescript');
    for (const name of ['packages/api-client/index.ts', 'apps/mobile/src/session.ts']) {
        const source = fs.readFileSync(path.join(root, name), 'utf8'), out = path.join(built, name.replace(/\.ts$/, '.js'));
        const res = ts.transpileModule(source, { fileName: name, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
        check(!res.diagnostics?.length, 'SOURCE_COMPILE_DIAGNOSTIC');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, res.outputText, { flag: 'wx' });
    }
    let value = null;
    async function stage(phase) {
        return new Promise((resolve, reject) => {
            let result, error;
            const child = fork(__filename, ['--session'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
            child.on('error', reject);
            child.on('message', msg => {
                if (msg.type === 'store') {
                    if (msg.method === 'write')
                        value = msg.value;
                    if (msg.method === 'clear')
                        value = null;
                    child.send({ type: 'answer', id: msg.id, value: msg.method === 'read' ? value : null });
                }
                if (msg.type === 'idle') {
                    console.log('Idle interval ' + JSON.stringify(msg.data));
                }
                if (msg.type === 'result' || msg.type === 'failure') {
                    result = msg.data;
                    error = msg.error;
                    child.disconnect();
                }
            });
            child.on('exit', (code, signal) => {
                if (code !== 0 || signal || error || !result) reject(new Error(error || 'CHILD_EXIT'));
                else resolve(result);
            });
            child.send({ type: 'go', config: { phase, base, expectedOrg, built, ...(phase === 1 ? { email: auth.email, password: auth.password } : {}) } });
        });
    }
    const first = await stage(1);
    check(value !== null, 'NOTHING_TO_RESTORE');
    console.log('First session ' + JSON.stringify(first));
    auth.email = '';
    auth.password = '';
    const second = await stage(2);
    check(value === null, 'STORE_NOT_EMPTY');
    const results = { status: 'passed', runtime: { node: process.version, ts: ts.version, store: 'parent process memory, shared via private IPC', api: 'loopback FastAPI, generated SYNTHETIC org', clock: 'unmodified', metro: false }, first, second, restarted_process: true };
    fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(results, null, 2), { flag: 'wx' });
    console.log('Native run ' + JSON.stringify(results));
}
if (process.argv.includes('--session')) {
    process.once('message', msg => sessionProcess(msg.config).catch(e => { process.send({ type: 'failure', error: safeError(e) }); }));
}
else {
    parent().catch(e => { console.log('Drill failed: ' + safeError(e)); process.exitCode = 1; });
}
