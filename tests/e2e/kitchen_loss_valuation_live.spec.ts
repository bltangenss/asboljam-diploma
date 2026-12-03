import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_LOSS_FIXTURE, 'Requires a fresh local synthetic fixture');

test('two measured wasted portions use the activated recipe and actual receipt price', async ({page}) => {
 const fixture = JSON.parse(readFileSync(process.env.PREDAS_LOSS_FIXTURE!, 'utf8'));
 expect(fixture.data_origin).toBe('SYNTHETIC');
 expect(path.resolve(fixture.database).startsWith(path.resolve('.cache') + path.sep)).toBeTruthy();
 await page.addInitScript(() => localStorage.setItem('asboljam-language', 'ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(fixture.email);
 await page.locator('input[type=password]').fill(fixture.password);
 await page.getByRole('button', {name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading', {name:'Сегодня', exact:true})).toBeVisible();
 const session = await (await page.request.get('/api/v1/session/me')).json();
 expect(session.user.organization_id).toBe(fixture.organization_id);
 const headers = {Origin:new URL(page.url()).origin, 'X-CSRF-Token':session.csrf_token};
 const branch = fixture.branch_id, day = fixture.baseline_date;
 async function write(method: 'POST'|'PUT', route: string, data: object) {
  const reply = await page.request.fetch('/api/v1/' + route, {method, headers:{...headers,'Idempotency-Key':crypto.randomUUID()}, data});
  expect(reply.ok(), route + ' ' + (await reply.text()).slice(0, 380)).toBe(true);
  return reply.json();
 }
 async function previewAndPost(route: string, body: object) {
  const preview = await write('POST', route + '/preview', body);
  return write('POST', route, {...body, expected_fingerprint:preview.preview_fingerprint});
 }
 await previewAndPost('stock/recipes', {branch_id:branch, meal_id:fixture.meal_id, recipe_version:'kitchen-v1',
  effective_date:day, expected_version:0, reason:'Approved recipe for synthetic service',
  rows:[{ingredient_id:fixture.ingredient_id, net_qty_per_portion:'0.08'}]});
 await previewAndPost('stock/open', {branch_id:branch, baseline_date:day, reason:'Counted synthetic opening stock'});
 const receipt = await previewAndPost('stock/movements', {branch_id:branch, kind:'receipt', expected_version:1,
  business_date:day, source_reference:'TEST-IN-51', supplier_name:'Fixture market', reason:'Measured test purchase',
  lines:[{ingredient_id:fixture.ingredient_id, lot_id:fixture.lot_id, expiry_date:fixture.expiry_date,
   quantity:'2',unit:'kg',unit_cost_kzt:'1500'}]});
 const draft = await write('PUT', 'day-close', {branch_id:branch, business_date:day, expected_version:0, is_open:1,
  lines:[{meal_id:fixture.meal_id, state:'sold', units_sold:8, available_portions:10, stockout_flag:0, promo:0,
   price_kzt:'1500',kitchen:{opening_portions:0,prepared_portions:10,leftover_portions:0,waste_portions:2,
    staff_portions:0,other_out_portions:0,waste_reason:null,
    waste_breakdown:[{reason:'overproduction',portions:1},{reason:'quality',portions:1}]}}]});
 await write('POST', 'day-close/close', {branch_id:branch,business_date:day,expected_version:draft.version});
 await page.goto('/kitchen-losses?date_from='+day+'&date_to='+day);
 const panel = page.getByRole('region', {name:'Стоимость сырья', exact:true});
 const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/kitchen-loss-valuation');
 await panel.getByRole('button', {name:'Рассчитать стоимость'}).click();
 const response = await pending;
 expect(response.status()).toBe(200);
 const result = await response.json();
 expect(result.summary).toMatchObject({observed_waste_portions:2,fully_valued_portions:2,estimated_total_kzt:'300.00'});
 expect(result.by_reason).toHaveLength(2);
 for(const reason of ['overproduction','quality']){
  expect(result.by_reason.find((r:{reason:string})=>r.reason===reason)).toMatchObject({portions:1,
   fully_valued_portions:1,partially_valued_portions:0,unvalued_portions:0,fully_valued_cost_kzt:'150.00',
   partial_known_cost_kzt:null,estimated_total_kzt:'150.00'});
 }
 expect(result.items[0].ingredients[0]).toMatchObject({receipt_id:receipt.movement_id,unit:'kg'});
 await expect(panel).toContainText('Стоимость сырья по зарегистрированным списаниям · 300.00 ₸');
 const causes = panel.getByRole('region',{name:'Стоимость сырья по причинам'});
 for(const name of ['Приготовили слишком много','Не устроило качество']){
  const row=causes.getByRole('row').filter({has:page.getByRole('rowheader',{name,exact:true})});
  await expect(row.getByRole('cell').first()).toContainText('150.00 ₸');
 }
 await panel.getByText('Состав и цены',{exact:true}).click();
 await expect(panel).toContainText('1500.00 ₸/kg');
 const movements = await (await page.request.get('/api/v1/stock/movements?branch_id='+encodeURIComponent(branch))).json();
 expect(movements.total).toBe(1);
});
