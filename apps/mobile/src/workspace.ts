import type {WorkspaceDataContext} from '../../../packages/api-client';

export interface NativeSettings {
  organization: {id: string};
  data_context: WorkspaceDataContext;
  scenario_date: string | null;
}

export type NativeWorkspace = {
  organization: string;
  branch: string;
  origin: 'REAL' | 'SYNTHETIC' | null;
  usage: 'TEST' | 'PILOT' | 'DEMO' | null;
  date: string | null;
  inventoryDate: string | null;
  source: WorkspaceDataContext['source'];
};

function calendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = new Date(value + 'T00:00:00Z');
  return Number.isFinite(instant.valueOf()) && instant.toISOString().slice(0, 10) === value;
}

export function readWorkspace(settings: NativeSettings, organization: string, branch: string): NativeWorkspace | null {
  const ctx = settings?.data_context;
  if (settings?.organization?.id !== organization || ctx?.version !== 1 || ctx.branch_id !== (branch || null)) return null;
  const base = {organization, branch, origin: ctx.data_origin, usage: ctx.usage_mode, source: ctx.source};
  if (ctx.mode === 'unconfigured' && !ctx.operations_enabled && ctx.data_origin === null && ctx.usage_mode === null && ctx.source === null) {
    return {...base, date: null, inventoryDate: null};
  }
  if (!ctx.operations_enabled || !Array.isArray(ctx.inventory_dates)) return null;
  if (ctx.inventory_date !== null && !calendarDay(ctx.inventory_date)) return null;
  const inventoryDate = ctx.inventory_dates.includes(ctx.inventory_date ?? '') ? ctx.inventory_date : null;
  if (ctx.mode === 'synthetic_fixed' && ctx.data_origin === 'SYNTHETIC' && ctx.usage_mode === 'DEMO' &&
      ctx.source === null && calendarDay(settings.scenario_date) && (!branch || ctx.target_date === settings.scenario_date)) {
    return {...base, date: settings.scenario_date, inventoryDate};
  }
  if (ctx.mode !== 'real_business' || ctx.data_origin !== 'REAL' || !['PILOT', 'TEST'].includes(ctx.usage_mode ?? '') ||
      settings.scenario_date !== null || !calendarDay(ctx.business_date)) return null;
  const source = ctx.source;
  if (!source || !source.source_id || !source.mapping_version || !source.branch_id ||
      (branch && source.branch_id !== branch) || source.purpose !== (ctx.usage_mode === 'PILOT' ? 'pilot' : 'test_fixture') ||
      !Number.isSafeInteger(source.version) || Number(source.version) < 1) return null;
  return {...base, date: ctx.business_date, inventoryDate};
}

export function workspaceLabel(workspace: NativeWorkspace, language: 'kk' | 'ru'): string {
  const labels = language === 'kk'
    ? {DEMO: 'Демо · жасанды деректер', TEST: 'Тест · тексеру деректері', PILOT: 'Пилот · кәсіпорын деректері', unknown: 'Дерек көзі бапталмаған'}
    : {DEMO: 'Демо · синтетические данные', TEST: 'Тест · проверочные данные', PILOT: 'Пилот · данные предприятия', unknown: 'Источник данных не настроен'};
  if (!workspace.usage || !workspace.date) return labels.unknown;
  const day = workspace.date.split('-').reverse().join('.');
  return labels[workspace.usage] + ' · ' + day;
}

// Operational REAL/TEST and REAL/PILOT routes belong to web sessions on this server.
export function nativeOperations(workspace: NativeWorkspace | null) {
  return workspace?.origin === 'SYNTHETIC' && workspace.usage === 'DEMO';
}

export function inventoryPath(workspace: NativeWorkspace, cursor?: string | null): string | null {
  if (!nativeOperations(workspace) || !workspace.branch || !workspace.inventoryDate) return null;
  const query = 'branch_id=' + encodeURIComponent(workspace.branch) + '&limit=50&date_from=' +
    workspace.inventoryDate + '&date_to=' + workspace.inventoryDate;
  return '/inventory?' + query + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
}

export function canDecide(workspace: NativeWorkspace | null, plan: Record<string, any>, action: 'approve' | 'reject') {
  if (!workspace || !nativeOperations(workspace) || !workspace.branch || plan.branch_id !== workspace.branch || plan.status !== 'ready' ||
      plan.data_origin !== workspace.origin || plan.usage_mode !== workspace.usage) return false;
  const saved = plan.execution_context;
  if (saved && (saved.organization_id !== workspace.organization || saved.branch_id !== workspace.branch ||
      saved.data_origin !== workspace.origin || saved.usage_mode !== workspace.usage)) return false;
  if (saved?.source) return false;
  return action === 'reject' || (plan.constraints_valid === true && plan.input_freshness === 'unchanged');
}

export function samePageScope(previous: NativeWorkspace | null, current: NativeWorkspace) {
  return previous?.organization === current.organization && previous.branch === current.branch &&
    previous.usage === current.usage && previous.origin === current.origin && previous.inventoryDate === current.inventoryDate &&
    previous.source?.source_id === current.source?.source_id && previous.source?.version === current.source?.version &&
    previous.source?.mapping_version === current.source?.mapping_version;
}
