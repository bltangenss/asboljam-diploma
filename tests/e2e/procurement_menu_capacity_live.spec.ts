import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_MENU_CAPACITY_FIXTURE,'Requires a fresh synthetic --supplier-order fixture with a worker');

test('one purchased pack covers nine portions; without delivery the frozen five-portion booking cannot be met',async({page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_MENU_CAPACITY_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect([f.data_origin,f.usage_mode,f.supplier_order.supplier_id]).toEqual(['SYNTHETIC','DEMO','stock-test-supplier']);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function get(route:string){const r=await page.request.get('/api/v1'+route);expect(r.status(),route).toBe(200);return r.json()}
 const session=await get('/session/me');
 expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 async function post(route:string,body:object,status:number){
  const r=await page.request.post('/api/v1'+route,{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token,'Idempotency-Key':randomUUID()},data:body});
  expect(r.status(),route+' '+await r.text()).toBe(status);return r.json();
 }
 async function result(run:string){
  let id='';
  await expect.poll(async()=>{const r=await get('/runs/'+run);id=r.result_id;expect(r.status).not.toBe('failed');return r.status},
    {timeout:90000,intervals:[400,700,1000]}).toBe('succeeded');
  return id;
 }
 const forecast=await result((await post('/forecasts',{branch_id:f.branch_id,origin:f.forecast_origin,model:'hist_gradient_boosting'},202)).run_id);
 const scope=new URLSearchParams({branch_id:f.branch_id,forecast_id:forecast});
 const makePlan=(basis?:object)=>post('/production-plans',{branch_id:f.branch_id,forecast_id:forecast,
  name:basis?'23 порции, включая подтверждённый заказ':'23 порции без выделенной брони',
  reason:'Управляющий выбрал порции для проверки доступного сырья',portions:[{meal_id:f.meal_id,portions:23}],...(basis?{suggestion_basis:basis}:{})},201);
 async function procurement(id:string,budget:string){
  const job=await post('/procurement',{branch_id:f.branch_id,forecast_id:forecast,production_plan_id:id,budget,strategy:'point'},202);
  return get('/plans/'+await result(job.run_id));
 }
 const first=await makePlan(),withPack=await procurement(first.id,'500');
 expect([withPack.demand_basis,withPack.status,withPack.production_plan_evidence.id,withPack.shortage_count]).toEqual(['production_plan','ready',first.id,1]);
 expect(Number(withPack.total_cost)).toBe(500);
 expect(withPack.lines).toHaveLength(1);expect(Number(withPack.lines[0].purchased_qty)).toBe(0.5);
 expect(Number(withPack.requirements.find((r:{ingredient_id:string})=>r.ingredient_id===f.ingredient_id).usable_stock)).toBe(0.4);
 // The reservation is created after the first immutable plan. That plan must never inherit its minimum.
 await page.goto('/meal-reservations?date='+f.baseline_date);
 await page.getByRole('button',{name:'Добавить заказ',exact:true}).click();
 await page.getByLabel('Код заказа',{exact:true}).fill('CAP-'+randomUUID().slice(0,8));
 await page.getByRole('combobox',{name:'Блюдо 1',exact:true}).selectOption(f.meal_id);
 await page.getByLabel('Количество порций 1',{exact:true}).fill('5');
 const booked=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/meal-reservations'&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Подтвердить заказ',exact:true}).click();
 expect((await booked).status()).toBe(201);
 const suggestion=await get('/production-suggestion?'+scope+'&capacity=23&priority=balanced');
 expect(suggestion.confirmed_total).toBe(5);expect(suggestion.reservations_fingerprint).toMatch(/^[a-f0-9]{64}$/);
 const reserved=await makePlan({capacity:23,priority:'balanced',reservations_fingerprint:suggestion.reservations_fingerprint});
 expect(reserved.suggestion_basis).toMatchObject({confirmed_total:5,reservations_fingerprint:suggestion.reservations_fingerprint});
 const noPack=await procurement(reserved.id,'0');expect(noPack.lines).toEqual([]);expect(noPack.shortage_count).toBe(1);

 const documents=['/plans/'+withPack.id,'/plans/'+noPack.id,'/production-plans/'+first.id,'/production-plans/'+reserved.id,
  '/stock/movements?branch_id='+f.branch_id,'/stock/receivable-orders?'+new URLSearchParams({branch_id:f.branch_id,business_date:f.baseline_date}),
  '/meal-reservations?'+new URLSearchParams({branch_id:f.branch_id,service_date:f.baseline_date})];
 const before=await Promise.all(documents.map(get));
 const reads:string[]=[],writes:string[]=[];
 page.on('request',r=>{const p=new URL(r.url()).pathname;if(!p.startsWith('/api/v1/'))return;
  if(p.endsWith('/kitchen-capacity'))reads.push(p);if(r.method()!=='GET')writes.push(p)});
 async function open(id:string){
  await page.goto('/procurement/'+id);
  const area=page.getByRole('region',{name:'Чего не хватит',exact:true});
  const panel=area.locator('.procurement-menu-capacity');
  await expect(panel.locator(':scope>summary')).toHaveText('Сколько порций получится с этой закупкой?');
  const url='/api/v1/plans/'+id+'/kitchen-capacity';
  expect(reads).not.toContain(url);
  const res=page.waitForResponse(r=>new URL(r.url()).pathname===url);
  await panel.locator(':scope>summary').click();const response=await res;expect(response.status()).toBe(200);
  expect(new URL(response.url()).searchParams.get('branch_id')).toBe(f.branch_id);
  return {panel,report:await response.json()};
 }
 const available=await open(withPack.id);
 expect(available.report).toMatchObject({status:'ready',plan_id:withPack.id,plan_version:withPack.version,production_plan_id:first.id,
  forecast_id:forecast,requested_total:23,allocated_total:9,bookings_basis:'not_recorded',total_optimal:true});
 expect(available.report.rows[0]).toMatchObject({meal_id:f.meal_id,requested_portions:23,allocated_portions:9,reduction_portions:14,confirmed_minimum:null});
 await expect(available.panel).toContainText('9 / 23');
 await expect(available.panel).toContainText('брони отдельно не зафиксированы');
 await expect(available.panel.getByRole('row',{name:/Artificial stock meal/})).toContainText('14');
 await available.panel.getByText('Баланс ингредиентов',{exact:true}).click();
 const rice=available.report.ingredients.find((i:{ingredient_id:string})=>i.ingredient_id===f.ingredient_id);
 expect([rice.usable_stock,rice.planned_delivery,rice.available_qty,rice.used_qty].map(Number)).toEqual([0.4,0.5,0.9,0.9]);
 await expect(available.panel.getByRole('row',{name:/Artificial stock ingredient/})).toContainText('0,9');
 const blocked=await open(noPack.id);
 expect(blocked.report).toMatchObject({status:'minima_infeasible',plan_id:noPack.id,production_plan_id:reserved.id,
  forecast_id:forecast,bookings_basis:'frozen',requested_total:23,allocated_total:null});
 expect(blocked.report.rows[0]).toMatchObject({meal_id:f.meal_id,confirmed_minimum:5,allocated_portions:null,reduction_portions:null});
 const shortage=blocked.report.ingredients.find((i:{ingredient_id:string})=>i.ingredient_id===f.ingredient_id);
 expect([shortage.usable_stock,shortage.minimum_required_qty,shortage.minimum_short_qty].map(Number)).toEqual([0.4,0.5,0.1]);
 await expect(blocked.panel).toContainText('Даже зафиксированные заказы не помещаются');
 await expect(blocked.panel.getByRole('columnheader',{name:'Не хватает на заказы',exact:true})).toBeVisible();
 await expect(blocked.panel.getByRole('row',{name:/Artificial stock ingredient/})).toContainText('0,1');
 await expect(blocked.panel.getByRole('heading',{name:'Порции, которые помещаются в расчёт'})).toHaveCount(0);
 expect(await Promise.all(documents.map(get))).toEqual(before);expect(reads).toHaveLength(2);expect(writes).toEqual([]);
});
