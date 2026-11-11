import {test,expect,type Page} from '@playwright/test';

// Artificial API fixtures exercise real module loading; no operational API is contacted.
const dayCloseModule=/\/(?:src\/DayClose\.tsx|assets\/DayClose-[\w-]+\.js)(?:\?.*)?$/;
const dataWorkspaceModule=/\/(?:src\/DataWorkspace\.tsx|assets\/DataWorkspace-[\w-]+\.js)(?:\?.*)?$/;
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done});return {promise,resolve}}
async function install(page:Page,lang:'ru'|'kk'='ru'){
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 const state={signedIn:true,reads:[] as string[],mutations:[] as string[]};
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1',''),branch=url.searchParams.get('branch_id');
  if(request.method()!=='GET')state.mutations.push(path);
  if(path==='/session/logout'){state.signedIn=false;return route.fulfill({status:204})}
  if(!state.signedIn)return route.fulfill({status:401,json:{detail:{code:'AUTH_REQUIRED'}}});
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'module-fixture',organization_id:'module-org',email:'module@example.invalid',role:'manager',branch_ids:['one','two']},csrf_token:'artificial-module-csrf'};
  if(path==='/settings')json={organization:{id:'module-org',name:'Artificial module fixture',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only'},onboarding:{branch_count:2,data_policy:'synthetic_only'},data_context:{version:1,mode:'synthetic_fixed',data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:branch,history_start:'2025-09-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:false,operations_enabled:true}};
  if(path==='/branches')json={items:[{branch_id:'one',branch_name:'Первый филиал'},{branch_id:'two',branch_name:'Второй филиал'}],total:2};
  if(path==='/dashboard')json={as_of:null,history:[],top_meals:[],warnings:[],latest_forecast:null,latest_plans:[],inventory_known:false};
  if(path==='/day-close'){
   state.reads.push(branch||'');
   json={branch_id:branch,business_date:'2026-01-01',default_date:'2026-01-01',data_origin:'SYNTHETIC',closable:true,status:'none',version:0,is_open:null,meals:[{meal_id:'one-meal',meal_name:'Meal '+branch,base_price_kzt:'1000',entry:null,recorded:null,reference:{}}],completeness:{complete:false},batch_ids:[]};
  }
  await route.fulfill({json});
 });return state;
}
async function holdDayClose(page:Page){
 const started=deferred(),release=deferred();
 await page.route(dayCloseModule,async route=>{started.resolve();await release.promise;await route.continue()});
 return {started,release};
}
const workday=(page:Page)=>page.getByRole('navigation',{name:'Рабочий день',exact:true});

test('dashboard first paint does not request secondary route modules',async({page})=>{
 await install(page);const modules:string[]=[];
 page.on('request',request=>{if(/\/(?:src\/(?:DayClose|Planning|Imports|DataPages|CostInsights|Profile)\.tsx|assets\/(?:DayClose|Planning|Imports|DataPages|CostInsights|Profile)-[\w-]+\.js)/.test(request.url()))modules.push(request.url())});
 await page.goto('/dashboard');await expect(page.locator('.today-page')).toBeVisible();
 await expect(workday(page)).toBeVisible();expect(modules).toEqual([]);
});

test('a delayed route keeps navigation available and cannot appear after leaving',async({page})=>{
 const state=await install(page),gate=await holdDayClose(page);
 try{
  await page.goto('/day-close',{waitUntil:'domcontentloaded'});await gate.started.promise;
  const loading=page.getByRole('status').filter({has:page.getByRole('heading',{name:'Открываем раздел…',exact:true})});
  await expect(loading).toHaveAttribute('aria-busy','true');await expect(workday(page)).toBeVisible();
  await workday(page).getByRole('button',{name:'Сегодня',exact:true}).click();await expect(page.locator('.today-page')).toBeVisible();
  gate.release.resolve();await page.waitForResponse(response=>dayCloseModule.test(response.url()));
  await expect(page.locator('.day-close-page')).toHaveCount(0);expect(state.reads).toEqual([]);expect(state.mutations).toEqual([]);
 }finally{gate.release.resolve()}
});

test('branch changed during module loading is the only scope fetched after resolution',async({page})=>{
 const state=await install(page),gate=await holdDayClose(page);
 try{
  await page.goto('/day-close',{waitUntil:'domcontentloaded'});await gate.started.promise;
  await page.getByLabel('Филиал',{exact:true}).selectOption('two');await expect(page.getByLabel('Филиал',{exact:true})).toHaveValue('two');
  gate.release.resolve();await expect(page.getByRole('heading',{name:'Закрыть день',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Да, работало',exact:true}).click();await expect(page.locator('.day-close-meal')).toContainText('Meal two');
  expect(state.reads.length).toBeGreaterThan(0);expect(state.reads.every(branch=>branch==='two')).toBeTruthy();expect(state.mutations).toEqual([]);
 }finally{gate.release.resolve()}
});

test('signing out while a module loads never mounts the previous session route',async({page})=>{
 const state=await install(page),gate=await holdDayClose(page);
 try{
  await page.goto('/day-close',{waitUntil:'domcontentloaded'});await gate.started.promise;
  await page.locator('.user-menu-trigger').click();await page.locator('.user-menu-panel').getByRole('menuitem').last().click();
  await expect(page.locator('.login-form')).toBeVisible();gate.release.resolve();
  await page.waitForResponse(response=>dayCloseModule.test(response.url()));
  await expect(page.locator('.day-close-page')).toHaveCount(0);expect(state.reads).toEqual([]);expect(state.mutations).toEqual(['/session/logout']);
 }finally{gate.release.resolve()}
});

test('failed module shows scoped recovery and home remains usable without automatic retry',async({page})=>{
 const state=await install(page);let attempts=0;
 await page.route(dayCloseModule,async route=>{++attempts;await route.abort('failed')});
 await page.goto('/day-close');const failure=page.getByRole('alert').filter({has:page.getByRole('heading',{name:'Не удалось открыть раздел',exact:true})});
 await expect(failure).toBeVisible();await expect(workday(page)).toBeVisible();expect(attempts).toBe(1);
 await failure.getByRole('button',{name:'На главную',exact:true}).click();await expect(page.locator('.today-page')).toBeVisible();
 expect(attempts).toBe(1);expect(state.mutations).toEqual([]);
});

test('explicit reload retries a failed module without replaying any command',async({page})=>{
 const state=await install(page);let attempts=0;
 await page.route(dayCloseModule,async route=>{if(++attempts===1)await route.abort('failed');else await route.continue()});
 await page.goto('/day-close');await page.getByRole('button',{name:'Обновить страницу',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Закрыть день',exact:true})).toBeVisible();expect(attempts).toBe(2);expect(state.mutations).toEqual([]);
});

test('Kazakh recovery fits a phone and keeps a visible main landmark',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,'kk');
 await page.route(dayCloseModule,route=>route.abort('failed'));
 await page.goto('/day-close');await expect(page.getByRole('main')).toBeVisible();await expect(page.getByRole('heading',{name:'Бөлімді ашу мүмкін болмады',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Бетті жаңарту',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Басты бетке',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
 await page.screenshot({path:test.info().outputPath('route-recovery-phone.png'),fullPage:true});
});

test('dirty navigation is confirmed before fetching or mounting another route',async({page})=>{
 const state=await install(page);let destinationRequests=0;
 page.on('request',request=>{if(dataWorkspaceModule.test(request.url()))++destinationRequests});
 await page.goto('/day-close');await page.getByRole('button',{name:'Да, работало',exact:true}).click();
 await workday(page).getByRole('button',{name:'Данные',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
 expect(destinationRequests).toBe(0);await expect(page.locator('.day-close-page')).toBeVisible();
 await dialog.getByRole('button',{name:'Отменить изменения и перейти',exact:true}).click();await expect(page.locator('.data-workspace')).toBeVisible();
 expect(destinationRequests).toBe(1);expect(state.mutations).toEqual([]);
});
