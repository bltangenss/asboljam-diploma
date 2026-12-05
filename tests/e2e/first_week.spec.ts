import {test,expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {planningFixture} from './todayPlanningFixture';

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
 await page.goto('/inventory');await expect(page.locator('.reference-inventory')).toBeVisible();await expect(page.getByRole('button',{name:'Внести остатки на начало дня',exact:true})).toHaveCount(0);
 Object.assign(scenario,{unknownSource:false,role:'analyst'});await page.goto('/inventory');await expect(page.locator('.reference-inventory')).toBeVisible();
 await expect(page.getByRole('button',{name:'Внести остатки на начало дня',exact:true})).toHaveCount(0);
});
