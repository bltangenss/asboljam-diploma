import {expect, test} from '@playwright/test';
import {fixture, install} from './stockLedgerFixture';

test('Kazakh manual menu retains long decimal strings and the original source codes in its preview', async ({page}) => {
  const state = fixture();
  await install(page, state, async (route, req) => {
    if (req.path !== '/imports/preview') return false;
    await route.fulfill({status: 503, json: {detail: 'Controlled preview interruption'}});
    return true;
  });
  await page.goto('/imports?kind=meals&entry=menu');
  const form = page.getByRole('region', {name: 'Мәзірді қолмен енгізу'});
  const validate = form.getByRole('button', {name: 'Мәзірді тексеру'});
  const code = form.getByLabel('Кассадағы код'), price = form.getByLabel('Мәзір бағасы, ₸');
  await code.fill('0017');
  await form.getByLabel('Мәзірдегі атауы').fill('Тауық, "гриль"');
  await price.fill('1000000000000.000000001');
  await expect(validate).toBeDisabled();
  await price.fill('999999999999,123456789');
  await code.fill('код/17');
  await expect(validate).toBeDisabled();
  await code.fill('0017');
  await validate.click();
  await expect.poll(() => state.requests.filter(r => r.path === '/imports/preview').length).toBe(1);
  const body = state.requests.find(r => r.path === '/imports/preview')!.body;
  expect(body).toMatchObject({kind: 'meals', mode: 'append', source: {source_id: 'manual_menu', mapping_version: 'canonical-v1'}});
  expect(body.csv_text).toBe('meal_id,meal_name,base_price_kzt,data_origin\n0017,"Тауық, ""гриль""",999999999999.123456789,SYNTHETIC\n');
  await expect(code).toHaveValue('0017');
  await expect(price).toHaveValue('999999999999,123456789');
  expect(state.requests.filter(r => r.method !== 'GET').map(r => r.path)).toEqual(['/imports/preview']);
});

for (const role of ['manager', 'analyst', 'warehouse']) {
  test(role + ' cannot use the administrator menu editor through a deep link', async ({page}) => {
    const state = fixture(role);
    await install(page, state);
    await page.goto('/imports?kind=meals&entry=menu');
    await expect(page.locator('.import-builder')).toBeVisible();
    await expect(page.getByRole('region', {name: 'Мәзірді қолмен енгізу'})).toHaveCount(0);
    await expect(page.locator('.import-builder select').first().locator('option[value="meals"]')).toHaveCount(0);
    expect(state.requests.filter(r => r.method !== 'GET')).toEqual([]);
  });
}
