import {test,expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {planningFixture} from './todayPlanningFixture';

function calculatedIngredients(portions:Record<string,number>){
 const context={data_origin:'REAL',usage_mode:'TEST',timezone:'Asia/Qyzylorda',currency:'KZT',
  source:{source_id:'generated-first-shift',mapping_version:'fixture-v1',branch_id:'first',purpose:'test_fixture',version:1}};
 const rice={ingredient_id:'0007',unit:'kg',ingredient_catalog:{ingredient_id:'0007',ingredient_name:'Рис',unit:'kg',data_origin:'REAL'}},
       water={ingredient_id:'009',unit:'L',ingredient_catalog:{ingredient_id:'009',ingredient_name:'Вода',unit:'L',data_origin:'REAL'}};
 return {branch_id:'first',business_date:'2026-11-11',public_context:context,portions,
  versions:Object.fromEntries(Object.keys(portions).map(id=>[id,'v-'+id])),
  requirements:[{ingredient_id:'0007',unit:'kg',gross_required:'2.800000001'},...(portions['002']?[{ingredient_id:'009',unit:'L',gross_required:'0.25'}]:[])],
  recipe_evidence:{version:'recipe-stock-v1',rounding:'ceil_9_decimal_places_after_ingredient_aggregation',
   dated_recipes:{version:'dated-recipes-v1',organization_id:'first-week-fixture',branch_id:'first',effective_date:'2026-11-11',data_context:context,
    activations:Object.keys(portions).map(id=>({meal_id:id,recipe_version:'v-'+id,effective_date:'2026-11-10',rows:id==='002'?[rice,water]:[rice]}))}}};
}

async function addRecipeMeal(panel:ReturnType<Page['getByTestId']>,meal:string,portions:string){
 await panel.getByRole('combobox',{name:'Блюдо из меню'}).selectOption(meal);
 await panel.getByRole('button',{name:'Добавить блюдо'}).click();
 await panel.getByRole('textbox',{name:new RegExp('Порции .+ '+meal+'$')}).fill(portions);
}

test('manual portions on a REAL first shift return exact gross kilos and litres without posting stock or creating a forecast',async({page})=>{
 const requests=await install(page,{days:0});
 const panel=page.getByTestId('manual-recipe-requirements'),calculations:unknown[]=[];
 expect(requests.some(r=>r.path==='/meals')).toBe(false);
 await page.route('**/api/v1/stock/recipe-requirements',route=>{
  const body=route.request().postDataJSON();calculations.push(body);
  return route.fulfill({json:calculatedIngredients(body.portions)});
 });
 await panel.getByRole('button',{name:'Посчитать сырьё по своим порциям'}).click();
 await expect(panel).toContainText('11.11.2026');await expect(panel).toContainText('Первое кафе');
 await addRecipeMeal(panel,'001','4');await addRecipeMeal(panel,'002','2');
 await panel.getByRole('button',{name:'Рассчитать ингредиенты'}).click();
 await expect(panel.getByRole('table')).toContainText('2.800000001 kg');
 await expect(panel.getByRole('table')).toContainText('0.25 L');
 await panel.getByText('Порции и версии рецептов',{exact:true}).click();
 await expect(panel).toContainText('4 порц. · v-001 (с 10.11.2026)');
 expect(calculations).toEqual([{branch_id:'first',business_date:'2026-11-11',portions:{'001':4,'002':2}}]);
 await panel.getByRole('textbox',{name:/Порции .+ 001$/}).fill('0');
 await expect(panel.getByRole('table')).toHaveCount(0);await expect(panel.getByRole('button',{name:'Рассчитать ингредиенты'})).toBeDisabled();
 expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('manual recipe lookup refuses missing dates, unverified recipe evidence and changed source at submit',async({page})=>{
 await install(page,{days:84,ready:true,role:'admin'});
 const panel=page.getByTestId('manual-recipe-requirements');await panel.getByRole('button').click();
 await addRecipeMeal(panel,'001','3');
 let calls=0;
 await page.route('**/api/v1/stock/recipe-requirements',route=>{
  ++calls;
  if(calls===1)return route.fulfill({status:409,json:{detail:{code:'STOCK_RECIPE_NOT_ACTIVE'}}});
  const json=calculatedIngredients(route.request().postDataJSON().portions);
  json.recipe_evidence.dated_recipes.organization_id='other';return route.fulfill({json});
 });
 const run=panel.getByRole('button',{name:'Рассчитать ингредиенты'});
 await run.click();await expect(panel.getByRole('alert')).toContainText('нужен полный активный');
 await expect(panel.getByRole('button',{name:'Проверить рецепты'})).toBeVisible();
 await run.click();await expect(panel.getByRole('alert')).toContainText('Ответ не соответствует');
 await page.route('**/api/v1/settings?branch_id=first',route=>route.fulfill({json:{organization:{id:'first-week-fixture'},
  data_context:{branch_id:'first',business_date:'2026-11-12',operations_enabled:true}}}));
 await run.click();await expect(panel.getByRole('alert')).toContainText('Дата смены или источник изменились');
 await expect(panel.getByRole('table')).toHaveCount(0);expect(calls).toBe(2);
});

test('manual portions clear late answers on edit and on branch switch',async({page})=>{
 await install(page,{branches:true});
 const panel=page.getByTestId('manual-recipe-requirements');await panel.getByRole('button').click();
 await addRecipeMeal(panel,'001','3');
 let received=false,release!:()=>void;
 const waitForEdit=new Promise<void>(resolve=>{release=resolve});
 await page.route('**/api/v1/stock/recipe-requirements',async route=>{
  received=true;const body=route.request().postDataJSON();await waitForEdit;
  await route.fulfill({json:calculatedIngredients(body.portions)}).catch(()=>{});
 });
 await panel.getByRole('button',{name:'Рассчитать ингредиенты'}).click();
 await expect.poll(()=>received).toBe(true);
 await panel.getByRole('textbox',{name:/Порции .+ 001$/}).fill('4');release();
 await expect(panel.getByRole('button',{name:'Рассчитать ингредиенты'})).toBeEnabled();
 await page.locator('.cabinet-switch select').selectOption('second');
 await expect(page.locator('.day-context')).toContainText('Второе кафе');await expect(panel.getByRole('table')).toHaveCount(0);
 await expect(panel.getByRole('textbox',{name:/Порции .+ 001$/})).toHaveCount(0);
});

test('manual amounts fit a Kazakh mobile shift and stay outside analyst, warehouse and unknown-source views',async({page})=>{
 await page.setViewportSize({width:375,height:800});await install(page,{days:0,lang:'kk'});
 const panel=page.getByTestId('manual-recipe-requirements');
 await panel.getByRole('button',{name:'Өз порцияларыңыз бойынша шикізатты есептеу'}).click();
 await panel.getByRole('combobox',{name:'Мәзірден тағам'}).selectOption('001');await panel.getByRole('button',{name:'Тағам қосу'}).click();
 await expect(panel.getByRole('textbox',{name:/Порция саны/})).toBeVisible();
 expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 for(const variant of [{role:'analyst'},{role:'warehouse'},{unknownSource:true}]){
  await page.unrouteAll({behavior:'wait'});await install(page,variant);await expect(panel).toHaveCount(0);
 }
});

// Generated REAL/TEST responses only. Never an enterprise history or measured benefit.
const today='2026-11-11',yesterday='2026-11-10';
type Options={days?:number;ready?:boolean;stock?:boolean;role?:string;lang?:string;taskFailure?:boolean;wrongDay?:boolean;synthetic?:boolean;branches?:boolean;forecast?:boolean;unknownSource?:boolean};
async function install(page:Page,options:Options={}){
 const requests:{path:string;method:string;query:URLSearchParams}[]=[],days=options.days??7;
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1',''),branch=url.searchParams.get('branch_id')||'first';
  requests.push({path,method:request.method(),query:url.searchParams});
  const synthetic=!!options.synthetic,origin=synthetic?'2025-12-31':yesterday,reference=synthetic?'2026-01-01':today;
  const metadata={data_origin:synthetic?'SYNTHETIC':'REAL',usage_mode:synthetic?'DEMO':'TEST',timezone:'Asia/Qyzylorda'};
  const ready=branch==='second'||!!options.ready;
  const context={version:1,mode:synthetic?'synthetic_fixed':'real_business',...metadata,currency:'KZT',branch_id:branch,
   history_start:days?'2026-11-04':null,history_end:days?origin:null,forecast_origin:days?origin:null,target_date:days?reference:null,
   inventory_date:yesterday,inventory_dates:options.stock?[yesterday,today]:[yesterday],dates_editable:!synthetic,operations_enabled:true,
   business_date:synthetic?null:today,max_forecast_origin:origin,current_finalization:null,source:synthetic||options.unknownSource?null:{source_id:'generated-first-shift',mapping_version:'fixture-v1',branch_id:branch,purpose:'test_fixture',version:1}};
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'manager-fixture',organization_id:'first-week-fixture',email:'fixture@example.invalid',role:options.role||'manager',branch_ids:options.branches?['first','second']:['first']},csrf_token:'fixture-only'};
  if(path==='/settings')json={organization:{id:'first-week-fixture',name:'Generated café fixture',status:'active',timezone:metadata.timezone,currency:'KZT',data_policy:synthetic?'synthetic_only':'real_only'},onboarding:{branch_count:options.branches?2:1,data_policy:synthetic?'synthetic_only':'real_only'},data_context:{...context,branch_id:url.searchParams.get('branch_id')}};
  if(path==='/branches')json={items:[{branch_id:'first',branch_name:'Первое кафе'},...(options.branches?[{branch_id:'second',branch_name:'Второе кафе'}]:[])],total:options.branches?2:1};
  if(path==='/meals')json={items:[{meal_id:'001',meal_name:'Суп',data_origin:metadata.data_origin},{meal_id:'002',meal_name:'Каша',data_origin:metadata.data_origin}],...metadata,total:2,next_cursor:null};
  if(path==='/dashboard')json={as_of:days?origin:null,...metadata,sold_portions:days?7:null,revenue:days?'8750.70':null,history:[],top_meals:[],inventory_known:true,inventory_date:yesterday,warnings:[{code:'EXPIRING_LOTS',count:1}],latest_forecast:options.forecast?{id:'existing',branch_id:branch,target_date:reference,input_freshness:'changed',predictions:[]}:null,latest_plans:[]};
  if(path==='/dashboard')Object.assign(json,{branch_id:branch,planning_basis:planningFixture(context,'first-week-fixture',json.latest_forecast)});
  if(path==='/workday-tasks'){
   if(options.taskFailure)return route.fulfill({status:503,json:{code:'UNAVAILABLE'}});
   json={branch_id:branch,business_date:options.wrongDay?yesterday:reference,...metadata,items:[
    {id:'close-'+branch,code:'DAY_NEEDS_CLOSE',business_date:synthetic?reference:yesterday,action_url:'/day-close?date='+(synthetic?reference:yesterday),details:{status:'missing'},expires_at:null,viewed:false},
    ...(!ready?[{id:'history-'+branch,code:'HISTORY_INCOMPLETE',business_date:reference,action_url:'/sales',details:{required_days:84,ready_meals:0,total_meals:1},expires_at:null,viewed:false}]:[])],
    readiness:{history:{status:ready?'available':'incomplete',required_days:84,ready_meals:ready?1:0,meals:days?[{meal_id:'generated-meal',status:ready?'ready':'too_short',continuous_days_through_origin:days}]:[],missing_meal_ids:days?[]:['generated-meal']},closure:{status:'missing',date:synthetic?reference:yesterday}}};
  }
  if(path==='/stock/ledger')json={ledger:null,version:null,baseline_freshness:'unknown',context_freshness:'unknown'};
  if(path==='/stock/catalog')json={ingredients:[],meals:[],...metadata};
  if(path==='/kitchen-losses')json={branch_id:branch,date_from:'2026-11-05',date_to:today,...metadata,
   coverage:{calendar_days:7,closed_days:0,draft_days:0,missing_days:7,closed_without_service_days:0,offered_meal_days:0,measured_meal_days:0,unmeasured_meal_days:0,excluded_meal_days:0},
   totals:null,waste_per_100_sold:null,days:[],meals:[],reasons:[],issues:[],issue_count:0,quantity_unit:'cooked_portion',stock_posted:false};
  await route.fulfill({json});
 });
 await page.goto('/');await expect(page.locator('.today-page')).toBeVisible();
 return requests;
}

test('menu-only REAL café starts with actual shift facts and keeps yesterday remediation separate',async({page})=>{
 const requests=await install(page,{days:0});const panel=page.getByTestId('first-week-actions');
 await expect(panel).toBeVisible();await expect(panel).toContainText('84 полных дней подряд по каждому блюду');
 await expect(panel).toContainText('0 из 1');await expect(page.locator('.day-context')).toContainText('Дата смены · 11.11.2026');
 await expect(page.locator('.day-pipeline')).toHaveCount(0);await expect(page.getByTestId('task-HISTORY_INCOMPLETE')).toBeVisible();
 await expect(page.getByTestId('task-DAY_NEEDS_CLOSE')).toContainText('10.11.2026');
 await mkdir('.cache',{recursive:true});await panel.screenshot({path:'.cache/night-first-week-ru-desktop.png'});
 await panel.getByRole('button',{name:'Учесть сегодняшнюю смену',exact:true}).click();
 await expect(page).toHaveURL(/\/day-close\?date=2026-11-11$/);
 expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('seven days never suggest running a ready forecast; today and missed day have different dates',async({page})=>{
 const requests=await install(page);await expect(page.getByTestId('first-week-actions')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Узнайте, сколько продастся',exact:true})).toHaveCount(0);
 await page.locator('.day-close-entry').click();await expect(page).toHaveURL(/date=2026-11-11$/);
 await page.goto('/');await page.getByTestId('task-DAY_NEEDS_CLOSE').getByRole('button',{name:'Закрыть день',exact:true}).click();
 await expect(page).toHaveURL(/date=2026-11-10$/);expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('first-day purchase opens explicit portions without importing sales or queuing a calculation',async({page})=>{
 const requests=await install(page,{days:0});const panel=page.getByTestId('first-week-actions');
 await expect(panel).toContainText('Можно до накопления истории продаж');
 await panel.getByRole('button',{name:'Закупка по своим порциям',exact:true}).click();
 const url=new URL(page.url());expect(url.pathname).toBe('/procurement');
 expect(Object.fromEntries(url.searchParams)).toEqual({basis:'manual',branch_id:'first'});
 expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('expiry entry selects the actual today count rather than the previously viewed yesterday',async({page})=>{
 const requests=await install(page,{stock:true});const panel=page.getByTestId('first-week-actions');
 await expect(panel).toContainText('фактически посчитанному срезу на 11.11.2026');
 await panel.getByRole('button',{name:'Что использовать первым',exact:true}).click();
 await expect(page).toHaveURL(/\/expiry-actions$/);
 await expect.poll(()=>requests.filter(row=>row.path==='/expiry-actions').length).toBeGreaterThan(0);
 expect(requests.filter(row=>row.path==='/expiry-actions').every(row=>row.query.get('snapshot_date')===today)).toBe(true);
 expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('without a today count, startup asks for a recount and never treats yesterday as today',async({page})=>{
 const requests=await install(page);const panel=page.getByTestId('first-week-actions');
 await expect(panel).toContainText('фактически посчитанные остатки на начало 11.11.2026');
 await panel.getByRole('button',{name:'Внести остатки на начало дня',exact:true}).click();await expect(page).toHaveURL(/\/imports\?kind=inventory_lots&entry=count$/);
 expect(requests.some(row=>row.path==='/expiry-actions')).toBe(false);expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('confirmed ready history and existing forecasts keep the ordinary planning flow',async({page})=>{
 await install(page,{ready:true,days:84});await expect(page.getByTestId('workday-tasks')).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);await expect(page.locator('.day-pipeline')).toBeVisible();
 await page.unrouteAll({behavior:'wait'});await install(page,{forecast:true});await expect(page.getByTestId('workday-tasks')).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);await expect(page.locator('.day-pipeline')).toBeVisible();
});

test('unknown or wrong-date tasks retain warning fallback without inventing onboarding readiness',async({page})=>{
 await install(page,{taskFailure:true});await expect(page.getByRole('alert').filter({hasText:'Задачи дня не загрузились'})).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);await expect(page.locator('.day-task-list')).toContainText('По срезу на 10.11.2026');
 await page.unrouteAll({behavior:'wait'});await install(page,{wrongDay:true});await expect(page.getByTestId('workday-tasks')).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);
});

test('branch switch cannot reuse the previous café incomplete-history panel',async({page})=>{
 await install(page,{branches:true});await expect(page.getByTestId('first-week-actions')).toBeVisible();
 await page.locator('.cabinet-switch select').selectOption('second');await expect(page.getByTestId('workday-tasks')).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);await expect(page.locator('.day-context')).toContainText('Второе кафе');
});

test('read-only analyst and fixed synthetic dates never receive the REAL first-shift action',async({page})=>{
 await install(page,{role:'analyst'});await expect(page.getByTestId('workday-tasks')).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);await expect(page.locator('.day-close-entry')).toHaveCount(0);
 await page.unrouteAll({behavior:'wait'});await install(page,{synthetic:true});await expect(page.getByTestId('workday-tasks')).toBeVisible();
 await expect(page.getByTestId('first-week-actions')).toHaveCount(0);await expect(page.locator('.day-close-entry')).toHaveText('Закрыть день');
 await expect(page.locator('.day-context')).toContainText('01.01.2026');
});

test('Kazakh first shift is usable at 390 pixels and links to recipe and kitchen review',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,{lang:'kk',stock:true});
 const panel=page.getByTestId('first-week-actions');await expect(panel).toBeVisible();await expect(panel).toContainText('84 толық күн');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await panel.locator('.first-week-history').scrollIntoViewIfNeeded();await expect(panel.locator('.first-week-history')).toBeInViewport();
 await mkdir('.cache',{recursive:true});await panel.screenshot({path:'.cache/night-first-week-kk390.png',style:'nav,.app-header{visibility:hidden!important}'});
 await panel.getByRole('button',{name:'Рецепт құнын тексеру',exact:true}).click();await expect(page).toHaveURL(/\/cost-insights$/);
 await page.goto('/');await page.getByTestId('first-week-actions').getByRole('button',{name:'Асүйдегі шығынды қарау',exact:true}).click();await expect(page).toHaveURL(/\/kitchen-losses$/);
});

test('first kitchen report offers today accounting without changing explicit correction dates',async({page})=>{
 await install(page,{days:0});await page.goto('/kitchen-losses');
 await page.getByRole('button',{name:'Начать учёт',exact:true}).click();await expect(page).toHaveURL(/\/day-close\?date=2026-11-11$/);
 await page.goto('/kitchen-losses');await page.getByRole('button',{name:'Закрыть сегодня',exact:true}).click();await expect(page).toHaveURL(/\/day-close\?date=2026-11-11$/);
});

test('opening count entry preserves branch, forecast and manual production return context',async({page})=>{
 const requests=await install(page);await page.goto('/inventory?forecast=forecast-01&production_plan_id=manual-01');
 await page.getByRole('button',{name:'Внести остатки на начало дня',exact:true}).click();
 const url=new URL(page.url());expect(url.pathname).toBe('/imports');
 expect(Object.fromEntries(url.searchParams)).toEqual({kind:'inventory_lots',return:'inventory',return_branch:'first',forecast:'forecast-01',production_plan_id:'manual-01',entry:'count'});
 expect(requests.filter(row=>row.method!=='GET')).toEqual([]);
});

test('unknown REAL source and analyst never enable a manual opening-count entry',async({page})=>{
 const scenario:Options={unknownSource:true};await install(page,scenario);await expect(page.getByTestId('first-week-actions').getByRole('button',{name:'Внести остатки на начало дня',exact:true})).toBeDisabled();
 await expect(page.getByTestId('first-week-actions').getByRole('button',{name:'Закупка по своим порциям',exact:true})).toBeDisabled();
 await page.goto('/inventory');await expect(page.locator('.reference-inventory')).toBeVisible();await expect(page.getByRole('button',{name:'Внести остатки на начало дня',exact:true})).toHaveCount(0);
 Object.assign(scenario,{unknownSource:false,role:'analyst'});await page.goto('/inventory');await expect(page.locator('.reference-inventory')).toBeVisible();
 await expect(page.getByRole('button',{name:'Внести остатки на начало дня',exact:true})).toHaveCount(0);
});
