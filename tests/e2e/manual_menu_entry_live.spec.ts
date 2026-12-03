import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {navigate, ru} from './ownerPriceNavigation';

test.skip(!process.env.PREDAS_MENU_ENTRY_FIXTURE, 'Requires a new artificial REAL/TEST menu fixture');

test('an administrator enters two dishes on a phone and explicitly commits them before closing a shift', async ({page}) => {
  const fixture = JSON.parse(readFileSync(process.env.PREDAS_MENU_ENTRY_FIXTURE!, 'utf8'));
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
  const before = await get('/meals?limit=200');
  await navigate(page, ru, 'data');
  await page.getByRole('link', {name: /Добавить блюда в меню/}).click();
  const form = page.getByRole('region', {name: 'Ручной ввод меню'});
  const first = form.getByRole('group', {name: 'Блюдо 1', exact: true});
  await first.getByLabel('Код блюда в кассе').fill('00017');
  await first.getByLabel('Название в меню').fill('Бауырдақ, "Үй"');
  await first.getByLabel('Цена в меню, ₸').fill('1590,50');
  await form.getByRole('button', {name: 'Добавить строку'}).click();
  const second = form.getByRole('group', {name: 'Блюдо 2', exact: true});
  await second.getByLabel('Код блюда в кассе').fill('00017');
  await second.getByLabel('Название в меню').fill('Дегустация');
  await second.getByLabel('Цена в меню, ₸').fill('0');
  await expect(form.getByRole('alert')).toContainText('свой код');
  await expect(form.getByRole('button', {name: 'Проверить меню'})).toBeDisabled();
  await second.getByLabel('Код блюда в кассе').fill('00018');
  await page.getByRole('group', {name: 'Способ ввода меню'}).getByRole('button', {name: 'Файл CSV'}).click();
  await page.getByRole('dialog').getByRole('button', {name: 'Остаться на странице'}).click();
  await expect(first.getByLabel('Название в меню')).toHaveValue('Бауырдақ, "Үй"');
  const preview = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/imports/preview' && r.request().method() === 'POST');
  await form.getByRole('button', {name: 'Проверить меню'}).click();
  const response = await preview;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({kind: 'meals', counts: {new: 2}, can_commit: true});
  expect(response.request().postDataJSON().source).toMatchObject(fixture.source);
  const previewed = await get('/meals?limit=200');
  expect([previewed.total, previewed.items]).toEqual([before.total, before.items]);
  const review = page.locator('.import-review');
  await review.getByRole('button', {name: 'Импортировать', exact: true}).click();
  await expect(review.getByRole('heading', {name: 'Данные сохранены'})).toBeVisible();
  const after = await get('/meals?limit=200');
  expect(after.total).toBe(before.total + 2);
  expect(after.items).toEqual(expect.arrayContaining([
    expect.objectContaining({meal_id: '00017', meal_name: 'Бауырдақ, "Үй"', base_price_kzt: '1590.50', data_origin: 'REAL'}),
    expect.objectContaining({meal_id: '00018', meal_name: 'Дегустация', base_price_kzt: '0', data_origin: 'REAL'}),
  ]));
  expect((await get('/sales?branch_id=' + fixture.branch_id + '&meal_id=00017')).total).toBe(0);
  await review.getByRole('button', {name: 'Перейти к заполнению смены'}).click();
  await expect(page).toHaveURL(/\/day-close$/);
  const shift = await get('/day-close?branch_id=' + fixture.branch_id);
  const entered = shift.meals.filter((entry: {meal_id: string}) => ['00017', '00018'].includes(entry.meal_id));
  expect(entered).toHaveLength(2);
  expect(entered.every((entry: {entry: unknown}) => entry.entry === null)).toBe(true);
  expect(shift.status).not.toBe('closed');
});
