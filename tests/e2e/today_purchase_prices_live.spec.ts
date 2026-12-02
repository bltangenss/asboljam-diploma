import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

// New --real-test fixture in a disposable API. All purchases below are generated records.
test.skip(!process.env.PREDAS_TODAY_PRICE_FIXTURE,'Requires an isolated generated REAL/TEST branch');

test('today shows only the latest comparable rise and opens prices at the exact business day',async({page})=>{
 const f=JSON.parse(readFileSync(process.env.PREDAS_TODAY_PRICE_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect(f.data_origin).toBe('REAL');expect(f.usage_mode).toBe('TEST');
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const identity=await (await page.request.get('/api/v1/session/me')).json();expect(identity.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 const settings=await (await page.request.get('/api/v1/settings?branch_id='+f.branch_id)).json();const day=settings.data_context.business_date;
 const shift=(value:string,n:number)=>new Date(Date.parse(value+'T00:00:00Z')+86400000*n).toISOString().slice(0,10);
 const yesterday=shift(day,-1);expect(yesterday>=f.baseline_date).toBe(true);
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':identity.csrf_token};
 async function command(path:string,body:any){
  const preview=await page.request.post('/api/v1/stock/'+path+'/preview',{headers,data:body});expect(preview.status()).toBe(200);
  const posted=await page.request.post('/api/v1/stock/'+path,{headers:{...headers,'Idempotency-Key':randomUUID()},data:{...body,expected_fingerprint:(await preview.json()).preview_fingerprint}});
  expect(posted.status()).toBe(200);return posted.json();
 }
 const initial=await command('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Generated count for workday price verification'});
 const menuId='price-impact-lunch';
 const imported=await page.request.post('/api/v1/imports/preview',{headers,data:{kind:'meals',
  source:{source_id:f.source.source_id,mapping_version:f.source.mapping_version},
  csv_text:'meal_id,meal_name,base_price_kzt,data_origin\n'+menuId+',Fixture lunch,1500,REAL\n'}});
 expect(imported.status()).toBe(200);const batch=await imported.json();expect(batch.valid).toBe(true);
 const posted=await page.request.post('/api/v1/imports/'+batch.id+'/commit',{headers:{...headers,'Idempotency-Key':randomUUID()}});
 expect(posted.status()).toBe(200);expect((await posted.json()).inserted_rows).toBe(1);
 await command('recipes',{branch_id:f.branch_id,meal_id:menuId,recipe_version:'kitchen-v1',effective_date:day,expected_version:0,
   reason:'Generated dated portion recipe',rows:[{ingredient_id:f.ingredient_id,net_qty_per_portion:'0.08'}]});
 let version=initial.version;
 async function buy(reference:string,when:string,price:string){
  const receipt=await command('movements',{branch_id:f.branch_id,kind:'receipt',business_date:when,expected_version:version,source_reference:reference,
   receipt_basis:'external_invoice',supplier_name:'Тестовый рынок',reason:'Generated paid-price fixture',lines:[{ingredient_id:f.ingredient_id,lot_id:'price-lot',unit:'kg',expiry_date:shift(day,5),quantity:'4',unit_cost_kzt:price}]});
  version=receipt.version;return receipt;
 }
 async function dashboard(){
  const signal=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/workday/purchase-price-rises');
  await page.goto('/dashboard');const response=await signal;expect(response.status()).toBe(200);return response.json();
 }
 await buy('PAST-1',yesterday,'100');await buy('PAST-2',yesterday,'120');
 const before=await dashboard();expect(before).toMatchObject({business_date:day,data_origin:'REAL',usage_mode:'TEST',total:0,items:[]});
 const card=page.getByTestId('today-price-rises');await expect(card).toHaveCount(0);
 await buy('TODAY-1',day,'180');const current=await dashboard();
 expect(current.items).toHaveLength(1);expect(current.items[0]).toMatchObject({source_reference:'TODAY-1',previous_source_reference:'PAST-2',previous_business_date:yesterday,unit_cost_kzt:'180.00',previous_unit_cost_kzt:'120.00',delta_kzt:'60.00',quantity:'4',additional_cost_kzt:'240.00',change_pct:'50'});
 await expect(card).toContainText('Тестовый рынок');await expect(card).toContainText('+240.00 ₸');await expect(card).toContainText('REAL / TEST');
 const impactResponse=page.waitForResponse(r=>new URL(r.url()).searchParams.get('include_recipe_impact')==='true');
 await card.getByRole('button',{name:'Какие блюда подорожали?'}).click();
 const withRecipe=await (await impactResponse).json();
 expect(withRecipe.items[0].recipe_impact).toMatchObject({menu_meals:2,assessed_meals:1,unassessed_meals:1,affected_total:1,
  meals:[{meal_id:menuId,recipe_version:'kitchen-v1',net_qty_per_portion:'0.08',yield_factor:'0.8',delta_per_portion_kzt:'6.00'}]});
 await expect(card.getByRole('row',{name:/kitchen-v1/})).toContainText('+6,00 ₸');
 await card.getByRole('button',{name:'История цен филиала'}).click();const prices=page.getByRole('region',{name:'Закупочные цены',exact:true});
 await expect(prices.getByLabel('По дату включительно')).toHaveValue(day);await expect(prices.getByRole('row').filter({hasText:'TODAY-1'})).toContainText('180.00');
 const drop=await buy('TODAY-2',day,'150');expect((await dashboard()).total).toBe(0);await expect(card).toHaveCount(0);
 await command('movements',{branch_id:f.branch_id,kind:'reversal',expected_version:version,business_date:day,source_reference:'REV-TODAY-2',reason:'Generated duplicate stock receipt',reverses_id:drop.movement_id});
 const restored=await dashboard();expect(restored.items[0].source_reference).toBe('TODAY-1');await expect(card).toContainText('+240.00 ₸');
});
