import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {navigate, ru} from './ownerPriceNavigation';

test.skip(!process.env.PREDAS_INGREDIENT_ENTRY_FIXTURE, 'Requires a new artificial REAL/TEST kitchen');

test('an administrator adds mass and volume ingredients and previews their exact recipe yields', async ({page}) => {
  const fixture = JSON.parse(readFileSync(process.env.PREDAS_INGREDIENT_ENTRY_FIXTURE!, 'utf8'));
  expect(path.resolve(fixture.database).startsWith(path.resolve('.cache') + path.sep)).toBe(true);
  expect([fixture.data_origin, fixture.usage_mode]).toEqual(['REAL', 'TEST']);
  await page.setViewportSize({width: 390, height: 844});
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
  const before = await get('/ingredients?limit=200');
  const inventoryRoute = '/inventory?limit=200&branch_id=' + fixture.branch_id;
  const stockBefore = await get(inventoryRoute);
  await navigate(page, ru, 'data');
  await page.getByText('Справочники и первая загрузка', {exact: true}).click();
  await page.getByRole('link', {name: /Добавить ингредиенты вручную/}).click();
  const form = page.getByRole('region', {name: 'Ручной ввод ингредиентов'});
  const raw = form.getByRole('group', {name: 'Ингредиент 1', exact: true});
  await raw.getByLabel('Код ингредиента').fill('00081');
  await raw.getByLabel('Название ингредиента').fill('Сәбіз, "мытый"');
  await raw.getByLabel('Единица учёта').selectOption('kg');
  await raw.getByLabel('Справочная цена за единицу, ₸').fill('245,50');
  await raw.getByLabel('Срок хранения, дней').fill('7');
  await raw.getByLabel('Выход после обработки, %').fill('80');
  await raw.getByLabel('Вместимость хранения (кг)').fill('12,75');
  await form.getByRole('button', {name: 'Добавить ингредиент', exact: true}).click();
  const oil = form.getByRole('group', {name: 'Ингредиент 2', exact: true});
  await oil.getByLabel('Код ингредиента').fill('00082');
  await oil.getByLabel('Название ингредиента').fill('Май');
  await oil.getByLabel('Единица учёта').selectOption('L');
  await oil.getByLabel('Справочная цена за единицу, ₸').fill('810,25');
  await oil.getByLabel('Срок хранения, дней').fill('15');
  await oil.getByLabel('Выход после обработки, %').fill('100');
  await oil.getByLabel('Вместимость хранения (л)').fill('3');
  const incoming = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/imports/preview' && r.request().method() === 'POST');
  await form.getByRole('button', {name: 'Проверить ингредиенты'}).click();
  const response = await incoming;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({kind: 'ingredients', counts: {new: 2}, can_commit: true});
  expect(response.request().postDataJSON().source).toMatchObject(fixture.source);
  expect((await get('/ingredients?limit=200')).items).toEqual(before.items);
  const review = page.locator('.import-review');
  await review.getByRole('button', {name: 'Импортировать', exact: true}).click();
  await expect(review.getByRole('heading', {name: 'Данные сохранены'})).toBeVisible();
  const after = await get('/ingredients?limit=200');
  expect(after.total).toBe(before.total + 2);
  expect(after.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ingredient_id: '00081', ingredient_name: 'Сәбіз, "мытый"', unit: 'kg',
      reference_cost_kzt: '245.50', shelf_life_days: 7, yield_factor: '0.8', storage_capacity: '12.75'}),
    expect.objectContaining({ingredient_id: '00082', unit: 'L', reference_cost_kzt: '810.25', yield_factor: '1'}),
  ]));
  expect((await get(inventoryRoute)).items).toEqual(stockBefore.items);
  await review.getByRole('button', {name: 'Перейти к рецептам'}).click();
  await expect(page).toHaveURL(/\/recipes$/);
  const identity = await get('/session/me');
  const preview = await page.request.post('/api/v1/stock/recipes/preview', {
    headers: {Origin: new URL(page.url()).origin, 'X-CSRF-Token': identity.csrf_token},
    data: {branch_id: fixture.branch_id, meal_id: fixture.meal_id, recipe_version: 'kitchen-preview',
      effective_date: fixture.next_count_date, expected_version: 0, reason: 'Generated kitchen fixture',
      rows: [{ingredient_id: '00081', net_qty_per_portion: '0.08'}, {ingredient_id: '00082', net_qty_per_portion: '0.01'}]},
  });
  expect(preview.status()).toBe(200);
  expect((await preview.json()).rows).toMatchObject([
    {ingredient_id: '00081', unit: 'kg', captured_yield_factor: '0.8', net_qty_per_portion: '0.08'},
    {ingredient_id: '00082', unit: 'L', captured_yield_factor: '1', net_qty_per_portion: '0.01'},
  ]);
});
