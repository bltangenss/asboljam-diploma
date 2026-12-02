import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_MENU_CHANNEL_FIXTURE,'Requires a new isolated synthetic stock fixture');

test('a manager compares the same dish in two channels from registered receipts and checks the lowest viable price',async({page})=>{
 const f=JSON.parse(readFileSync(process.env.PREDAS_MENU_CHANNEL_FIXTURE!,'utf8'));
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
 async function postStock(endpoint:string,body:object){
  const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
  const route='/api/v1/stock/'+endpoint;
  const preview=await page.request.post(route+'/preview',{data:body,headers});
  expect(preview.status()).toBe(200);
  const posted=await page.request.post(route,{data:{...body,expected_fingerprint:(await preview.json()).preview_fingerprint},
   headers:{...headers,'Idempotency-Key':randomUUID()}});
  expect(posted.status()).toBe(200);
  return posted.json();
 }
 await postStock('recipes',{branch_id:f.branch_id,meal_id:f.meal_id,recipe_version:'channel-fixture',effective_date:f.baseline_date,
  expected_version:0,reason:'Synthetic price comparison fixture',rows:[{ingredient_id:f.ingredient_id,net_qty_per_portion:'0.08'}]});
 await page.goto('/cost-insights');
 const section=page.getByTestId('menu-channels');
 await section.locator(':scope>summary').click();
 for(const [channel,values] of [['hall',['1000','0','0','0']],['delivery',['1100','20','45','5']]] as const){
  const form=section.getByTestId('terms-'+channel);
  for(let i=0;i<values.length;i++) await form.locator('input').nth(i).fill(values[i]);
 }
 const mutations:string[]=[];
 page.on('request',req=>{if(req.url().includes('/api/v1/')&&req.method()!=='GET')mutations.push(req.method())});
 const compare=section.getByRole('button',{name:'Сравнить два канала',exact:true});
 await compare.click();
 await expect(section.getByTestId('channel-results')).toContainText('цена приёмки неизвестна');
 await expect(section.getByTestId('result-hall').getByTestId('channel-threshold')).toHaveText('—');
 await postStock('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Counted synthetic stock'});
 await postStock('movements',{branch_id:f.branch_id,business_date:f.baseline_date,expected_version:1,
  kind:'receipt',receipt_basis:'external_invoice',source_reference:'CHANNEL-TEST',supplier_name:'Fixture market',
  reason:'Synthetic paid price',lines:[{ingredient_id:f.ingredient_id,lot_id:f.lot_id,unit:'kg',expiry_date:f.expiry_date,quantity:'2',unit_cost_kzt:'1500'}]});
 await compare.click();
 const hall=section.getByTestId('result-hall'),delivery=section.getByTestId('result-delivery');
 await expect(hall.getByTestId('channel-remainder')).toHaveText('850.00 ₸');
 await expect(delivery.getByTestId('channel-remainder')).toHaveText('680.00 ₸');
 await expect(delivery.getByTestId('channel-threshold')).toHaveText('250.00 ₸');
 await expect(delivery).toContainText('249.99 ₸');
 await section.locator('.menu-channel-proof>summary').click();
 await expect(section.locator('.menu-channel-proof')).toContainText('Накладная CHANNEL-TEST');
 await section.getByLabel('Желаемый минимальный остаток с порции, ₸').fill('100');
 await expect(section.getByTestId('channel-results')).toHaveCount(0);
 await compare.click();
 await expect(delivery.getByTestId('channel-threshold')).toHaveText('375.00 ₸');
 await page.setViewportSize({width:390,height:844});
 expect(await section.evaluate(e=>e.getBoundingClientRect().width<=window.innerWidth)).toBe(true);
 expect(mutations).toEqual([]);
});
