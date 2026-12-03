import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

test.skip(!process.env.PREDAS_SUPPLIER_COMPARISON_FIXTURE,'Requires a disposable REAL/TEST stock fixture with --supplier-order');

test('compare invoiced and market prices using weighted quantities, missing prices and dated reversals',async({page})=>{
 test.setTimeout(150000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_SUPPLIER_COMPARISON_FIXTURE!,'utf8'));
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
 const shift=(days:number)=>new Date(Date.parse(f.baseline_date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
 const nameA='Поставщик А',nameB='Рынок Б';
 async function command(path:string,data:Record<string,unknown>,confirmation:Record<string,unknown>={}){
  const url='/api/v1/stock/'+path;
  const preview=await page.request.post(url+'/preview',{headers,data});
  expect(preview.status()).toBe(200);
  const response=await page.request.post(url,{headers:{...headers,'Idempotency-Key':randomUUID()},
   data:{...data,...confirmation,expected_fingerprint:(await preview.json()).preview_fingerprint}});
  expect(response.status()).toBe(200);
  return response.json();
 }
 const opening=await command('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Generated opening count for supplier comparison'});
 let version=opening.version;
 function line(lot:string,quantity:string,price?:string,other=false){
  return {ingredient_id:other?f.supplier_order.extra_ingredient_id:f.ingredient_id,lot_id:lot,unit:other?'L':'kg',
   expiry_date:shift(30),quantity,...(price===undefined?{}:{unit_cost_kzt:price})};
 }
 async function receive(offset:number,id:string,vendor:string|null,basis:string|null,lines:ReturnType<typeof line>[]){
  const paper=basis==='external_invoice'&&vendor!==null;
  const body={branch_id:f.branch_id,kind:'receipt',expected_version:version,business_date:shift(offset),
   reason:'Generated supplier price evidence',lines,...(vendor===null?{}:{supplier_name:vendor}),...(basis===null?{}:{receipt_basis:basis}),
   ...(paper?{supplier_invoice_number:id}:{source_reference:id})};
  const response=await command('movements',body,basis==='internal_market_record'?{confirm_internal_receipt:true}:{});
  version=response.version;
  return response.movement_id;
 }
 // The earliest price belongs to the day before the seven-day reporting window.
 await receive(0,'00010',nameA,'external_invoice',[line('prior','100','1')]);
 await receive(1,'00011',nameA,'external_invoice',[line('rice1','1','100'),line('unknown','2'),line('unrelated','99','999',true)]);
 const next=await receive(2,'00012',nameA,'external_invoice',[line('rice2','3','200')]);
 await receive(3,'MARKET-1',nameB,'internal_market_record',[line('market','2','150')]);
 await receive(4,'LEGACY-1',null,null,[line('legacy','1','0')]);
 await command('movements',{branch_id:f.branch_id,kind:'reversal',expected_version:version,business_date:shift(8),
  source_reference:'REV-00012',reason:'Generated later cancellation',reverses_id:next});
 const endpoint='/api/v1/stock/supplier-price-comparison';
 const params={branch_id:f.branch_id,ingredient_id:f.ingredient_id,as_of:shift(7),days:'7'};
 async function compare(overrides:Record<string,string>={}){
  const response=await page.request.get(endpoint,{params:{...params,...overrides}});
  expect(response.status()).toBe(200);
  return response.json();
 }
 const day7=await compare();
 expect(day7).toMatchObject({ingredient_id:f.ingredient_id,unit:'kg',days:7,date_from:shift(1),as_of:shift(7),total_groups:3,coverage:{status:'complete'}});
 const a=day7.items.find((row:any)=>row.supplier_name===nameA);
 expect(a).toMatchObject({document_count:2,last_date:shift(2),basis_document_counts:{external_invoice:2}});
 for(const [key,value] of Object.entries({quantity:6,priced_quantity:4,unpriced_quantity:2,weighted_unit_cost_kzt:175,min_unit_cost_kzt:100,max_unit_cost_kzt:200,priced_value_kzt:700})){
  expect(typeof a[key]).toBe('string');expect(Number(a[key])).toBe(value);
 }
 const legacy=day7.items.find((row:any)=>row.supplier_name===null);
 expect(legacy.weighted_unit_cost_kzt).not.toBeNull();expect(Number(legacy.weighted_unit_cost_kzt)).toBe(0);
 const market=await compare({receipt_basis:'internal_market_record'});
 expect(market.items).toHaveLength(1);expect(market.items[0].supplier_name).toBe(nameB);
 expect(Number(market.items[0].weighted_unit_cost_kzt)).toBe(150);
 const day8=await compare({as_of:shift(8),days:'14'});
 const after=day8.items.find((row:any)=>row.supplier_name===nameA);
 // Window now includes the 100 kg purchase at one tenge. The later reversal removes the 3 kg at 200.
 expect(after.document_count).toBe(2);expect(Number(after.priced_quantity)).toBe(101);expect(Number(after.priced_value_kzt)).toBe(200);
 await page.goto('/inventory?task=prices&compare=suppliers');
 const prices=page.getByRole('region',{name:'Закупочные цены',exact:true});
 await prices.getByLabel('По дату включительно').fill(shift(7));
 await page.getByRole('combobox',{name:'Ингредиент для сравнения'}).selectOption(f.ingredient_id);
 await page.getByRole('combobox',{name:'Период сравнения'}).selectOption('7');
 const returned=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&new URL(r.url()).searchParams.get('as_of')===shift(7));
 await page.getByRole('button',{name:'Показать сравнение'}).click();
 expect((await returned).status()).toBe(200);
 const report=page.getByRole('region',{name:'Цены по поставщикам',exact:true});
 await expect(report.getByRole('row').filter({has:page.getByRole('rowheader',{name:nameA,exact:true})})).toContainText('175');
 await expect(report.getByRole('row').filter({has:page.getByRole('rowheader',{name:nameB,exact:true})})).toContainText('150');
 await expect(report.getByRole('rowheader',{name:'Поставщик не указан',exact:true})).toBeVisible();
});
