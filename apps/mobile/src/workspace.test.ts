import assert from 'node:assert/strict';
import {test} from 'node:test';
import {canDecide, inventoryPath, nativeOperations, readWorkspace, samePageScope, workspaceLabel, type NativeSettings} from './workspace';

const source = {branch_id: '001', source_id: 'fixture', mapping_version: 'v1', purpose: 'test_fixture', version: 2};
const base: NativeSettings = {
  organization: {id: 'org'}, scenario_date: null,
  data_context: {
    version: 1, mode: 'real_business', data_origin: 'REAL', usage_mode: 'TEST', timezone: 'Asia/Qyzylorda',
    currency: 'KZT', branch_id: '001', history_start: null, history_end: null, forecast_origin: null, target_date: null,
    inventory_date: '2026-09-02', inventory_dates: ['2026-08-30', '2026-09-02'], dates_editable: true,
    operations_enabled: true, business_date: '2026-09-03', source,
  },
};

test('a TEST business day comes from the selected branch and PILOT requires a matching source', () => {
  const real = readWorkspace(base, 'org', '001')!;
  assert.equal(nativeOperations(real), false);
  assert.equal(inventoryPath(real), null);
  assert.equal(workspaceLabel(real, 'ru'), 'Тест · проверочные данные · 03.09.2026');
  const pilot = structuredClone(base);
  pilot.data_context.usage_mode = 'PILOT';
  assert.equal(readWorkspace(pilot, 'org', '001'), null);
  pilot.data_context.source!.purpose = 'pilot';
  assert.match(workspaceLabel(readWorkspace(pilot, 'org', '001')!, 'kk'), /Пилот.*03\.09\.2026/);
  assert.equal(readWorkspace(base, 'neighbor', '001'), null);
  assert.equal(readWorkspace(base, 'org', '002'), null);
  const missing = structuredClone(base);
  missing.data_context.business_date = '2026-02-31';
  assert.equal(readWorkspace(missing, 'org', '001'), null);
});

test('synthetic scenario and unconfigured workspace remain distinct with no guessed clock or counts', () => {
  const demo = structuredClone(base);
  Object.assign(demo.data_context, {data_origin: 'SYNTHETIC', usage_mode: 'DEMO', mode: 'synthetic_fixed',
    source: null, target_date: '2026-01-01', business_date: null, inventory_date: '2026-01-01', inventory_dates: []});
  demo.scenario_date = '2026-01-01';
  const context = readWorkspace(demo, 'org', '001')!;
  assert.match(workspaceLabel(context, 'ru'), /синтетические данные · 01\.01\.2026/);
  assert.equal(inventoryPath(context), null);
  demo.scenario_date = '2026-01-02';
  assert.equal(readWorkspace(demo, 'org', '001'), null);
  const empty = structuredClone(base);
  Object.assign(empty.data_context, {mode: 'unconfigured', data_origin: null, usage_mode: null,
    source: null, operations_enabled: false, branch_id: null});
  assert.equal(workspaceLabel(readWorkspace(empty, 'org', '')!, 'ru'), 'Источник данных не настроен');
});

test('only the exact confirmed inventory date is paginated and prior scope cannot supply the next page', () => {
  const current = {...readWorkspace(base, 'org', '001')!, origin: 'SYNTHETIC' as const, usage: 'DEMO' as const, source: null};
  assert.equal(inventoryPath(current, '50'), '/inventory?branch_id=001&limit=50&date_from=2026-09-02&date_to=2026-09-02&cursor=50');
  assert.equal(samePageScope(current, {...current}), true);
  assert.equal(samePageScope(current, {...current, inventoryDate: '2026-09-05'}), false);
  assert.equal(samePageScope(current, {...current, source: {...source, version: 3}}), false);
  const uncounted = structuredClone(base);
  uncounted.data_context.inventory_date = '2026-09-01';
  assert.equal(inventoryPath(readWorkspace(uncounted, 'org', '001')!), null);
});

test('approval needs fresh evidence and the exact source, and a stale plan in scope can still be rejected', () => {
  const real = readWorkspace(base, 'org', '001')!;
  const scope = {...real, origin: 'SYNTHETIC' as const, usage: 'DEMO' as const, source: null};
  const execution = {organization_id: 'org', branch_id: '001', data_origin: 'SYNTHETIC', usage_mode: 'DEMO', source: null};
  const plan = {branch_id: '001', data_origin: 'SYNTHETIC', usage_mode: 'DEMO', status: 'ready', constraints_valid: true,
    input_freshness: 'unchanged', execution_context: execution};
  assert.equal(canDecide(scope, plan, 'approve'), true);
  for (const state of ['changed', 'unknown', undefined]) {
    const stale = {...plan, input_freshness: state};
    assert.equal(canDecide(scope, stale, 'approve'), false);
    assert.equal(canDecide(scope, stale, 'reject'), true);
  }
  for (const action of ['approve', 'reject'] as const) {
    assert.equal(canDecide(null, plan, action), false);
    assert.equal(canDecide(real, {...plan, data_origin: 'REAL', usage_mode: 'TEST', execution_context: {...execution, data_origin: 'REAL', usage_mode: 'TEST', source}}, action), false);
    assert.equal(canDecide(scope, {...plan, branch_id: '002'}, action), false);
    assert.equal(canDecide(scope, {...plan, execution_context: {...execution, source: {...source, version: 1}}}, action), false);
  }
});
