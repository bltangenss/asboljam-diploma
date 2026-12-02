import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

test.skip(!process.env.PREDAS_COST_PLAN_FIXTURE,'Requires an isolated synthetic stock fixture and worker');

test('a manager recalculates a cost-based plan after a new receipt and retains the decision on reload',async({page})=>{
 const f=JSON.parse(readFileSync(process.env.PREDAS_COST_PLAN_FIXTURE!,'utf8'));
 expect(f.data_origin).toBe('SYNTHETIC');
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const session=await (await page.request.get('/api/v1/session/me')).json();
 expect(session.user.organization_id).toBe(f.organization_id);
 expect(session.user.branch_ids).toEqual([f.branch_id]);
 async function postDocument(route:string,body:object){
  const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
  const preview=await page.request.post('/api/v1/stock/'+route+'/preview',{data:body,headers});
  expect(preview.status()).toBe(200);
  const posted=await page.request.post('/api/v1/stock/'+route,{headers:{...headers,'Idempotency-Key':randomUUID()},
   data:{...body,expected_fingerprint:(await preview.json()).preview_fingerprint}});
  expect(posted.status()).toBe(200);
  return posted.json();
 }
 async function price(version:number,cost:string){
  return postDocument('movements',{branch_id:f.branch_id,business_date:f.baseline_date,expected_version:version,
   kind:'receipt',receipt_basis:'external_invoice',source_reference:'TEST-'+version,supplier_name:'Fixture market',
   reason:'Synthetic measured receipt',lines:[{ingredient_id:f.ingredient_id,lot_id:f.lot_id,unit:'kg',expiry_date:f.expiry_date,quantity:'2',unit_cost_kzt:cost}]});
 }
 await postDocument('recipes',{branch_id:f.branch_id,meal_id:f.meal_id,recipe_version:'registered-v1',effective_date:f.baseline_date,
  expected_version:0,reason:'Confirmed synthetic recipe',rows:[{ingredient_id:f.ingredient_id,net_qty_per_portion:'0.08'}]});
 await postDocument('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Measured opening stock'});
 await price(1,'1500');
 await page.goto('/forecasts');
 await page.locator('.planning-options summary').click();
 await page.locator('.planning-options select').selectOption('hist_gradient_boosting');
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});
 const calendar=page.getByTestId('production-suggestion'),editor=page.getByTestId('production-editor');
 await calendar.locator(':scope>summary').click();
 await calendar.getByLabel('Лимит кухни, порций').fill('12');
 await calendar.getByLabel('Приоритет').selectOption('receipt_cost');
 async function compare(){
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-cost-comparison');
  await calendar.getByRole('button',{name:'Сравнить варианты'}).click();
  const response=await pending;expect(response.status()).toBe(200);
  const report=await response.json();expect(report.status).toBe('ready');
  return report;
 }
 const first=await compare();
 expect(first.rows[0].ingredient_cost_kzt).toBe('150.00');
 await calendar.getByRole('button',{name:'Применить в черновике'}).click();
 const draft=page.getByTestId('production-planning').getByRole('spinbutton');
 await draft.fill('11');
 await editor.getByLabel('Название варианта',{exact:true}).fill('Утренний план');
 await editor.getByLabel('Почему выбраны эти порции',{exact:true}).fill('Сверили сырьё и возможности кухни');
 const nextReceipt=await price(2,'1600');
 const saved=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-plans'&&r.request().method()==='POST');
 const stale=saved();await editor.getByRole('button',{name:'Сохранить новый вариант'}).click();
 expect((await stale).status()).toBe(409);
 await expect(draft).toHaveValue('11');await expect(editor).toContainText('Повторите сравнение');
 const revised=await compare();
 expect(revised.cost_fingerprint).not.toBe(first.cost_fingerprint);
 expect(revised.rows[0].ingredient_cost_kzt).toBe('160.00');
 await calendar.getByRole('button',{name:'Применить в черновике'}).click();await draft.fill('11');
 const pending=saved();await editor.getByRole('button',{name:'Сохранить новый вариант'}).click();
 const response=await pending;expect(response.status()).toBe(201);
 const document=await response.json();
 expect(document.cost_basis.cost_fingerprint).toBe(revised.cost_fingerprint);
 expect(document.cost_basis.rows[0].components[0].receipt_id).toBe(nextReceipt.movement_id);
 expect(document.portions[0].portions).toBe(11);
 await expect(page.getByTestId('production-saved')).toContainText('План с учётом стоимости сырья');
 await page.reload();
 await page.getByTestId('production-saved').getByText('План с учётом стоимости сырья',{exact:false}).first().click();
 await expect(page.getByTestId('production-saved').getByText('Выбрано порций 11',{exact:true})).toBeVisible();
 const moves=await (await page.request.get('/api/v1/stock/movements?branch_id='+encodeURIComponent(f.branch_id))).json();
 expect(moves.total).toBe(2);
});
