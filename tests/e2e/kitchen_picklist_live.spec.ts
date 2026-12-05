import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// Requires a fresh isolated --menu-launch fixture and an API, worker and web server pointed at it.
test.skip(!process.env.PREDAS_PICKLIST_FIXTURE,'Requires a dedicated FEFO fixture');

test('saved kitchen and warehouse views reconcile shared raw material after a receipt, consumption and reversal',async({page,browser})=>{
 test.setTimeout(150000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_PICKLIST_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode,f.baseline_date]).toEqual(['SYNTHETIC','DEMO','2026-01-01']);
 const origin=new URL(test.info().project.use.baseURL as string).origin;
 const headers=new Map<Page,Record<string,string>>();
 const errors:string[]=[];
 async function read(p:Page,url:string){
  const response=await p.request.get('/api/v1'+url);
  expect(response.status(),url).toBe(200);return response.json();
 }
 async function post(p:Page,url:string,body:object,status=200){
  const response=await p.request.post('/api/v1'+url,{headers:{...headers.get(p),'Idempotency-Key':randomUUID()},data:body});
  expect(response.status(),url).toBe(status);return response.json();
 }
 async function login(p:Page,email:string,password:string,role:string,lang='ru'){
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),lang);
  await p.goto('/');await p.locator('input[type=email]').fill(email);await p.locator('input[type=password]').fill(password);
  await p.getByRole('button',{name:lang==='kk'?'Жүйеге кіру':'Войти в систему',exact:true}).click();
  await expect(p.locator('input[type=password]')).toHaveCount(0);
  const session=await read(p,'/session/me');
  expect(session.user).toMatchObject({role,organization_id:f.organization_id,branch_ids:[f.branch_id]});
  headers.set(p,{Origin:origin,'X-CSRF-Token':session.csrf_token});
 }
 async function stock(p:Page,url:string,body:object){
  const preview=await post(p,url+'/preview',body);
  return post(p,url,{...body,expected_fingerprint:preview.preview_fingerprint});
 }
 await login(page,f.email,f.password,'admin');
 const warehouse=await browser.newContext({baseURL:origin}),manager=await browser.newContext({baseURL:origin});
 try{
  const p=await manager.newPage(),w=await warehouse.newPage();
  for(const [actor,role,lang] of [[p,'manager','ru'],[w,'warehouse','kk']] as const){
   const email=randomUUID()+'@fixture.invalid',password=randomUUID();
   await post(page,'/users',{branch_ids:[f.branch_id],role,email,password},201);
   await login(actor,email,password,role,lang);
  }
  const branch=f.branch_id,day=f.baseline_date;
  const run=await post(p,'/forecasts',{branch_id:branch,model:'seasonal_naive_7',origin:f.forecast_origin},202);
  let forecastId='';
  await expect.poll(async()=>{const row=await read(p,'/runs/'+run.run_id);forecastId=row.result_id;return row.status},{timeout:90000}).toBe('succeeded');
  const forecast=await read(p,'/forecasts/'+forecastId);
  const portions=forecast.predictions.map((r:{meal_id:string})=>({meal_id:r.meal_id,portions:[f.meal_id,'launch-analogue'].includes(r.meal_id)?60:0}));
  expect(portions.filter((r:{portions:number})=>r.portions>0)).toHaveLength(2);
  const plan=await post(p,'/production-plans',{branch_id:branch,forecast_id:forecastId,name:'Обед двух блюд',
   reason:'Управляющий выбрал по 60 порций каждого блюда',portions},201);
  await post(p,'/working-plan',{branch_id:branch,production_plan_id:plan.id,expected_version:0,reason_code:'other',reason:'Кухня готовит этот вариант'},201);
  await p.goto('/forecasts/'+forecastId+'?production_plan_id='+plan.id);
  const kitchen=p.getByTestId('kitchen-picklist');
  await kitchen.locator('summary').first().click();
  await expect(kitchen).toContainText('активируйте на эту дату');
  await stock(w,'/stock/open',{branch_id:branch,baseline_date:day,reason:'Проверенный утренний остаток'});
  for(const meal_id of [f.meal_id,'launch-analogue'])await stock(p,'/stock/recipes',{branch_id:branch,meal_id,effective_date:day,
   recipe_version:'kitchen-v1',expected_version:0,reason:'Утверждённая карта кухни',rows:[{ingredient_id:f.ingredient_id,net_qty_per_portion:'0.08'}]});
  const refresh=kitchen.getByRole('button',{name:'Обновить остатки'});
  await refresh.click();await expect(kitchen).toContainText('Сырья не хватает');
  await expect(kitchen.getByRole('row').last()).toContainText('2 кг');
  const uses=kitchen.getByText('Для каких блюд?',{exact:true});
  await uses.click();
  const dishUses=uses.locator('..');
  await expect(dishUses.getByRole('listitem')).toHaveCount(2);
  await expect(dishUses.getByRole('listitem').filter({hasText:'Сырьё на блюдо · 6 кг'})).toHaveCount(2);
  await expect(dishUses).toContainText('Общий дефицит на перечисленные блюда · 2 кг');
  await expect(dishUses).toContainText('kitchen-v1');
  const firstLot=kitchen.getByRole('checkbox',{name:/^Партия собрана/});
  await firstLot.check();
  await expect(kitchen).toContainText('Отмечено партий · 1 / 1');
  await refresh.click();await expect(firstLot).toBeChecked();
  await kitchen.getByLabel('Только оставшиеся партии и дефицит').check();
  await expect(kitchen.getByRole('row').last()).toContainText('2 кг');
  await expect(kitchen.getByRole('row').last()).toContainText('Все доступные партии отмечены.');
  await w.goto('/inventory');
  const wh=w.getByTestId('warehouse-picklist');
  await wh.locator('summary').first().click();await expect(wh).toContainText('Жарамды қор толық жетпейді');
  await expect(wh.getByRole('checkbox',{name:/^Партия жиналды/})).not.toBeChecked();
  const path='/production-plans/'+plan.id+'/picklist?branch_id='+branch;
  let report=await read(w,path);
  expect(report).toMatchObject({status:'shortage',rows:[{gross_required:'12',short_qty:'2',pick_qty:'10'}]});
  const stockRow={ingredient_id:f.ingredient_id,lot_id:'PICK-FIRST',unit:'kg',expiry_date:day};
  await stock(w,'/stock/movements',{branch_id:branch,kind:'receipt',expected_version:1,business_date:day,source_reference:'delivery-01',
    reason:'Проверено при получении',lines:[{...stockRow,quantity:'3'}]});
  await wh.getByRole('button',{name:'Қалдықты жаңарту'}).click();await expect(wh).toContainText('Тіркелген қалдық жоспардағы порцияларға жеткілікті');
  await refresh.click();await expect(kitchen).toContainText('По учтённым остаткам сырья хватает');
  await expect(kitchen).toContainText('Отмечено партий · 0 / 2');
  report=await read(w,path);expect(report.rows[0].lots.map((l:{lot_id:string;pick_qty:string})=>[l.lot_id,l.pick_qty])).toEqual([['PICK-FIRST','3'],[f.lot_id,'9']]);
  const movement=await stock(w,'/stock/movements',{branch_id:branch,kind:'recipe_usage',expected_version:2,business_date:day,
    source_reference:'kitchen-1',reason:'Приготовлена одна порция',recipe_usage:{portions:{[f.meal_id]:1}},lines:[{...stockRow,quantity:'0.1'}]});
  await refresh.click();await expect(kitchen).toContainText('Расход по блюдам плана уже проведён');await expect(kitchen.getByRole('table')).toHaveCount(0);
  await stock(p,'/stock/movements',{branch_id:branch,kind:'reversal',expected_version:3,business_date:day,source_reference:'return-1',
    reason:'Отменена ошибочная запись расхода',reverses_id:movement.movement_id});
  await refresh.click();await expect(kitchen).toContainText('По учтённым остаткам сырья хватает');
  expect((await read(p,'/stock/movements?branch_id='+branch)).total).toBe(3);
  await p.goto('/inventory?task=recipes');
  const recipes=p.locator('#stock-active-recipes');
  await expect(recipes).toHaveAttribute('open','');
  await recipes.getByRole('combobox').first().selectOption(f.meal_id);
  const batch=p.getByTestId('recipe-batch');await batch.locator('summary').click();
  await batch.getByLabel('Количество порций').fill('25');
  await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
  await expect(batch).toContainText('kitchen-v1');
  await expect(batch.getByRole('row').last()).toContainText('2,5 kg');
  expect((await read(p,'/stock/movements?branch_id='+branch)).total).toBe(3);
  expect(errors).toEqual([]);
 }finally{await manager.close();await warehouse.close()}
});
