import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

// A new prepare_stock_e2e.py --supplier-order database has 0.4 kg of rice, half-kilogram packs at 1000 ₸/kg.
test.skip(!process.env.PREDAS_BUDGET_RECOVERY_FIXTURE,'Requires a new dedicated supplier-order fixture with its own worker');
test('the suggested budget opens an unsubmitted draft and funds either the original stress scenario or the human portions',async({page})=>{
 test.setTimeout(240000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_BUDGET_RECOVERY_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode,f.supplier_order.supplier_id]).toEqual(['SYNTHETIC','DEMO','stock-test-supplier']);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function read(route:string){
  const reply=await page.request.get('/api/v1'+route);
  expect(reply.status(),route).toBe(200);
  return reply.json();
 }
 const session=await read('/session/me');
 expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
 const fcRun=await page.request.post('/api/v1/forecasts',{headers,
  data:{branch_id:f.branch_id,origin:f.forecast_origin,model:'hist_gradient_boosting'}});
 expect(fcRun.status()).toBe(202);
 const fcJob=(await fcRun.json()).run_id;
 let forecastId='';
 await expect.poll(async()=>{
  const run=await read('/runs/'+fcJob);expect(run.status).not.toBe('failed');forecastId=run.result_id;
  return run.status;
 },{timeout:90000,intervals:[300,600,1000]}).toBe('succeeded');
 const manual=await page.request.post('/api/v1/production-plans',{headers:{...headers,'Idempotency-Key':randomUUID()},data:{
  branch_id:f.branch_id,forecast_id:forecastId,name:'Ручной план на 31 порцию',reason:'Управляющий выбрал объём на эту смену',
  portions:[{meal_id:f.meal_id,portions:31}]}});
 expect(manual.status()).toBe(201);
 const manualId=(await manual.json()).id;
 const jobs='/runs?'+new URLSearchParams({branch_id:f.branch_id,kind:'procurement',limit:'50'});
 const plans='/plans?'+new URLSearchParams({branch_id:f.branch_id,limit:'50'});
 const posts:Record<string,unknown>[]=[];
 page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/v1/procurement')posts.push(r.postDataJSON())});
 const calculate=page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true});
 async function calculateAndRead(){
  const submitted=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/procurement');
  await calculate.click();expect((await submitted).status()).toBe(202);
  await expect(page).toHaveURL(/\/procurement\/[a-f0-9]+$/,{timeout:90000});
  return read('/plans/'+new URL(page.url()).pathname.split('/').at(-1));
 }
 for(const requested of [
  {strategy:'p90_stress',production:'',recommended:'2000.00',orderedPacks:4},
  {strategy:'point',production:manualId,recommended:'3000.00',orderedPacks:6},
 ]){
  const params=new URLSearchParams({forecast:forecastId});
  if(requested.production)params.set('production_plan_id',requested.production);
  await page.goto('/procurement?'+params);
  const budget=page.getByRole('spinbutton',{name:'Бюджет, ₸',exact:true});
  await budget.fill('0');
  const scenario=page.getByLabel('Сценарий планирования',{exact:true});
  if(requested.production){
   await expect(page.getByLabel('Основание потребности',{exact:true})).toHaveValue(manualId);
   await expect(scenario).toHaveCount(0);
  }else{
   await page.locator('.planning-options>summary').click();
   await scenario.selectOption(requested.strategy);
  }
  const original=await calculateAndRead();
  expect(original).toMatchObject({forecast_id:forecastId,status:'ready',input_freshness:'unchanged',budget:'0',strategy:requested.strategy,
   shortage_count:1,budget_recovery:{method:'minimum_pack_budget_v1',status:'covered',currency:'KZT',
    budget_to_enter_kzt:requested.recommended}});
  expect(Number(original.requirements[0].shortage_qty)).toBeGreaterThan(0);
  const before={calls:posts.length,jobs:(await read(jobs)).total,plans:(await read(plans)).total};
  const panel=page.getByRole('region',{name:'Бюджет и условия поставки',exact:true});
  await expect(panel).toContainText('Минимальный бюджет');
  await panel.getByRole('button',{name:'Открыть новый расчёт с этим бюджетом',exact:true}).click();
  await expect(page).toHaveURL(/\/procurement\?/);
  const address=new URL(page.url()).searchParams;
  expect(Object.fromEntries(address)).toMatchObject({budget:requested.recommended,strategy:requested.strategy,
   branch_id:f.branch_id,forecast:forecastId});
  expect(address.get('production_plan_id')||'').toBe(requested.production);
  await expect.poll(async()=>Number(await budget.inputValue())).toBe(Number(requested.recommended));
  if(requested.production){
   await expect(page.getByLabel('Основание потребности',{exact:true})).toHaveValue(manualId);
   await expect(scenario).toHaveCount(0);
  }else{
   await expect(scenario).toHaveValue(requested.strategy);
  }
  await expect(calculate).toBeEnabled();
  expect(posts).toHaveLength(before.calls);
  expect((await read(jobs)).total).toBe(before.jobs);
  expect((await read(plans)).total).toBe(before.plans);
  const replacement=await calculateAndRead();
  expect(posts).toHaveLength(before.calls+1);
  expect(posts.at(-1)).toMatchObject({branch_id:f.branch_id,forecast_id:forecastId,strategy:requested.strategy});
  expect(Number(posts.at(-1)!.budget)).toBe(Number(requested.recommended));
  expect(posts.at(-1)!.production_plan_id||'').toBe(requested.production);
  expect(replacement.id).not.toBe(original.id);
  expect(replacement).toMatchObject({forecast_id:forecastId,status:'ready',input_freshness:'unchanged',version:1,strategy:requested.strategy,
   shortage_count:0,constraints_valid:true});
  if(requested.production)expect(replacement.production_plan_evidence.id).toBe(manualId);
  expect(Number(replacement.budget)).toBe(Number(requested.recommended));
  expect(replacement.lines).toHaveLength(1);
  expect(replacement.lines[0].packs).toBe(requested.orderedPacks);
  expect(Number(replacement.requirements[0].shortage_qty)).toBe(0);
  expect(await read('/plans/'+original.id)).toEqual(original);
 }
});
