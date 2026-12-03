import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

test.skip(!process.env.PREDAS_FOOD_COST_TARGET_FIXTURE,'Requires a newly generated REAL/TEST stock fixture');

test('the manager checks a food-cost target against an offer, a received price and its cancellation',async({page})=>{
 test.setTimeout(150000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_FOOD_COST_TARGET_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const session=await (await page.request.get('/api/v1/session/me')).json();
 expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
 async function command(path:string,data:Record<string,unknown>){
  const url='/api/v1/stock/'+path;
  const preview=await page.request.post(url+'/preview',{headers,data});
  expect(preview.status()).toBe(200);
  const saved=await page.request.post(url,{headers:{...headers,'Idempotency-Key':randomUUID()},
   data:{...data,expected_fingerprint:(await preview.json()).preview_fingerprint}});
  expect(saved.status()).toBe(200);
  return saved.json();
 }
 const opened=await command('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Opening count for food cost test'});
 const received=await command('movements',{branch_id:f.branch_id,kind:'receipt',expected_version:opened.version,
  business_date:f.baseline_date,supplier_invoice_number:'00035',receipt_basis:'external_invoice',supplier_name:'Тестовый поставщик',
  reason:'Generated purchase for menu cost comparison',lines:[{ingredient_id:f.ingredient_id,lot_id:'T35',unit:'kg',
  expiry_date:f.expiry_date,quantity:'1',unit_cost_kzt:'2200.01'}]});
 await page.goto('/cost-insights');
 const root=page.getByTestId('cost-insights');
 await root.getByLabel('Дата действия рецепта',{exact:true}).fill(f.baseline_date);
 await root.getByRole('button',{name:'Показать',exact:true}).click();
 async function target(first=false){
  const percent=root.getByLabel('Целевая доля сырья, %');
  if(first){await root.locator('summary').filter({hasText:'Проверить целевой фудкост'}).click();await percent.fill('10')}
  else await expect(percent).toHaveValue('10');
  const confirmation=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/cost-insights'&&new URL(r.url()).searchParams.has('ingredient_cost_target_pct'));
  await root.getByRole('button',{name:'Проверить меню'}).click();
  const response=await confirmation;
  expect(response.status()).toBe(200);const data=await response.json();
  expect(data).toMatchObject({branch_id:f.branch_id,recipe_date:f.baseline_date,source:{source_id:f.source.source_id},ingredient_cost_target_pct:'10.00'});
  const meal=data.meals.find((row:any)=>row.meal_id===f.meal_id);
  expect(Number(meal.catalog_price_kzt)).toBe(1500);
  return meal.ingredient_cost_target;
 }
 const results=root.getByRole('region',{name:'Сравнение меню с целью'});
 // Recipe gross quantity is 0.08 / 0.8 = 0.1 kg. Current offer: 1000 KZT/kg.
 expect(await target(true)).toEqual({status:'within',allowed_ingredient_cost_kzt:'150.00',remaining_ingredient_budget_kzt:'50.00',minimum_menu_price_kzt:'1000.00'});
 await expect(results.getByRole('row',{name:/Artificial stock meal/})).toContainText('Ниже цели');
 await root.getByLabel('Источник цен').selectOption('last_receipt');
 const current=await target();
 expect(current).toEqual({status:'above',allowed_ingredient_cost_kzt:'150.00',remaining_ingredient_budget_kzt:'-70.00',minimum_menu_price_kzt:'2200.01'});
 await expect(results.getByRole('row',{name:/Artificial stock meal/})).toContainText('2200,01');
 await command('movements',{branch_id:f.branch_id,kind:'reversal',expected_version:received.version,business_date:f.baseline_date,
  source_reference:'REV-T35',reason:'Generated correction for unknown food cost',reverses_id:received.movement_id});
 const refresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/cost-insights'&&new URL(r.url()).searchParams.has('ingredient_cost_target_pct'));
 await root.getByRole('button',{name:'Проверить меню'}).click();
 const cleared=await (await refresh).json();
 expect(cleared.meals.find((row:any)=>row.meal_id===f.meal_id).ingredient_cost_target).toEqual({
  status:'unknown',allowed_ingredient_cost_kzt:'150.00',remaining_ingredient_budget_kzt:null,minimum_menu_price_kzt:null});
 await expect(results.getByRole('row',{name:/Artificial stock meal/})).toContainText('Недостаточно данных');
});
