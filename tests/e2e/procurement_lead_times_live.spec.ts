import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_LEAD_TIME_FIXTURE, 'Requires an isolated lead-time fixture and a running worker');

test('an actual forecast and shortage keep early-order dates separate from approved purchases', async ({page}) => {
  test.setTimeout(180000);
  const fixture = JSON.parse(readFileSync(process.env.PREDAS_LEAD_TIME_FIXTURE!, 'utf8'));
  expect(path.resolve(fixture.database).startsWith(path.resolve('.cache') + path.sep)).toBe(true);
  expect([fixture.data_origin, fixture.usage_mode, fixture.next_count_date]).toEqual(['REAL', 'TEST', '2026-09-02']);
  await page.addInitScript(() => localStorage.setItem('asboljam-language', 'ru'));
  await page.goto('/');
  await page.locator('input[type=email]').fill(fixture.email);
  await page.locator('input[type=password]').fill(fixture.password);
  await page.getByRole('button', {name: 'Войти в систему', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Сегодня', exact: true})).toBeVisible();

  async function get(route: string) {
    const response = await page.request.get('/api/v1' + route);
    expect(response.status(), route).toBe(200);
    return response.json();
  }
  const session = await get('/session/me');
  expect(session.user.organization_id).toBe(fixture.organization_id);
  const headers = {Origin: new URL(page.url()).origin, 'X-CSRF-Token': session.csrf_token};
  async function calculate(route: string, data: object) {
    const submitted = await page.request.post('/api/v1' + route, {data, headers});
    expect(submitted.status(), route).toBe(202);
    const {run_id} = await submitted.json();
    let resultId = '';
    await expect.poll(async () => {
      const run = await get('/runs/' + run_id);
      expect(run.status).not.toBe('failed');
      resultId = run.result_id;
      return run.status;
    }, {timeout: 90000, intervals: [300, 600, 1000]}).toBe('succeeded');
    return resultId;
  }
  const forecast = await calculate('/forecasts', {
    branch_id: fixture.branch_id, origin: fixture.forecast_origin, model: 'seasonal_naive_7',
  });
  const id = await calculate('/procurement', {
    branch_id: fixture.branch_id, forecast_id: forecast, budget: '0', strategy: 'point',
  });
  const before = await get('/plans/' + id);
  expect(before).toMatchObject({status: 'ready', shortage_count: 1, lines: []});
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'GET' && new URL(req.url()).pathname.startsWith('/api/v1/')) writes.push(req.method());
  });
  await page.goto('/procurement/' + id);
  const read = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/plans/' + id + '/lead-time-options');
  await page.getByText('Какие предложения требовали раннего заказа?', {exact: true}).click();
  const response = await read;
  expect(response.status()).toBe(200);
  const detail = await response.json();
  expect(detail).toMatchObject({plan_id: id, plan_version: before.version, forecast_id: forecast,
    target_date: fixture.next_count_date, data_origin: 'REAL', usage_mode: 'TEST', status: 'ready', source: fixture.source});
  expect(detail.items.map((row: {supplier_id: string, lead_time_days: number, order_by_date: string}) =>
    [row.supplier_id, row.lead_time_days, row.order_by_date])).toEqual([
    ['early-two', 2, '2026-08-31'], ['early-five', 5, '2026-08-28'],
  ]);
  await expect(page.getByText('Two-day test supplier', {exact: true})).toBeVisible();
  await expect(page.getByText('Five-day test supplier', {exact: true})).toBeVisible();
  for (const day of ['2026-08-31', '2026-08-28']) await expect(page.locator('time[datetime="' + day + '"]')).toBeVisible();
  await expect(page.getByText('Unavailable test supplier', {exact: true})).toHaveCount(0);
  expect(writes).toEqual([]);
  const after = await get('/plans/' + id);
  expect([after.status, after.version, after.lines, after.requirements]).toEqual(
    [before.status, before.version, before.lines, before.requirements]);
});
