import {test,expect,type Page} from '@playwright/test';

const report=(branch:string,day:string,windowDays:number)=>({
 branch_id:branch,snapshot_date:day,window_days:windowDays,window_end:day==='2026-01-01'?'2026-01-03':day,business_today:'2026-01-01',data_origin:'SYNTHETIC',usage_mode:'DEMO',scenario_date:'2026-01-01',
 quantity_basis:'exact_counted_snapshot',snapshot:{status:'available',latest_available_date:'2026-01-01',is_latest_available:true,lot_count:5,known_ingredient_count:2,catalog_ingredient_count:3,missing_ingredient_ids:['unknown'],age_days:0,temporal_status:'reference_day'},
 journal:{status:'matched',ledger_id:'generated-ledger',version:1,effective_freshness:'unchanged',context_freshness:'unchanged',difference_count:0},actions_ready:true,
 near_expiry:[{ingredient_id:'meat',ingredient_name:'Мясо для бургеров',lot_id:'lot-today',unit:'kg',on_hand_qty:'0.000000001',expiry_date:day,days_until_expiry:0,recipes:[{meal_id:'burger',meal_name:'Бургер с мясом',recipe_version:'v2',recipe_source:'dated_activations'}]},
  {ingredient_id:'sauce',ingredient_name:'Соус',lot_id:'lot-soon',unit:'L',on_hand_qty:'2.5',expiry_date:'2026-01-03',days_until_expiry:2,recipes:[]}],
 expired:[{ingredient_id:'meat',ingredient_name:'Мясо для бургеров',lot_id:'lot-expired',unit:'kg',on_hand_qty:'1',expiry_date:'2025-12-31',days_until_expiry:-1}],
 summary:{near_expiry_lots:2,expired_lots:1,later_expiry_lots:1,zero_quantity_lots:1},unit_totals:[{unit:'kg',near_expiry_qty:'0.000000001',expired_qty:'1'},{unit:'L',near_expiry_qty:'2.5',expired_qty:'0'}],
 recipe_coverage:{mode:'dated_activations',total_meals:2,linked_meals:1,unavailable_meals:1},recipe_issues:[{meal_id:'missing',code:'MISSING_RECIPE'}],warnings:['PARTIAL_INGREDIENT_COVERAGE'],same_date_expiry_usable:true,joint_meal_capacity_supported:false,stock_posted:false,
});
async function install(page:Page,options:{lang?:'kk'|'ru';real?:boolean;error?:boolean;journal?:boolean}={}){
 const state={reads:[] as {branch:string;day:string;window:number}[],mutations:[] as string[],fail:!!options.error,holdSecond:false,release:()=>{}};
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 const context={version:1,mode:options.real?'real_business':'synthetic_fixed',data_origin:options.real?'REAL':'SYNTHETIC',usage_mode:options.real?'TEST':'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:'1',history_start:'2025-09-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:!!options.real,operations_enabled:true,business_date:options.real?'2026-11-11':null,source:null};
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');
  if(request.method()!=='GET'){state.mutations.push(path);return route.fulfill({status:400,json:{detail:{code:'UNEXPECTED_MUTATION'}}})}
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'expiry-user',organization_id:'expiry-org',role:'manager',email:'expiry@example.invalid',branch_ids:['1','2']},csrf_token:'synthetic-expiry-csrf'};
  if(path==='/settings')json={organization:{id:'expiry-org',name:'Generated expiry fixture',timezone:context.timezone,currency:'KZT',status:'active',data_policy:options.real?'real_only':'synthetic_only'},onboarding:{branch_count:2,data_policy:options.real?'real_only':'synthetic_only'},data_context:{...context,branch_id:url.searchParams.get('branch_id')||null}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'Кафе А'},{branch_id:'2',branch_name:'Кафе Б'}],total:2};
  if(path==='/expiry-actions'){
   const branch=url.searchParams.get('branch_id')||'',day=url.searchParams.get('snapshot_date')||'',windowDays=Number(url.searchParams.get('window_days'));state.reads.push({branch,day,window:windowDays});
   if(state.fail)return route.fulfill({status:503,json:{detail:{code:'HTTP_REQUEST_FAILED'}}});
   if(branch==='2'&&state.holdSecond)await new Promise<void>(resolve=>{state.release=resolve});
   json=report(branch,day,windowDays);
   if(day!=='2026-01-01'){
    json.snapshot.status='missing';json.snapshot.lot_count=0;json.snapshot.known_ingredient_count=0;json.snapshot.is_latest_available=false;json.actions_ready=false;
    json.near_expiry=[];json.expired=[];json.unit_totals=[];json.summary={near_expiry_lots:0,expired_lots:0,later_expiry_lots:0,zero_quantity_lots:0};
   }
   if(options.real){json.data_origin='REAL';json.usage_mode='TEST';json.business_today='2026-11-11';json.snapshot.temporal_status='historical_snapshot';json.actions_ready=false}
   if(options.journal){json.journal.status='unresolved';json.journal.effective_freshness='changed';json.journal.difference_count=1;json.actions_ready=false}
   if(branch==='2')json.near_expiry=json.near_expiry.map((lot:any)=>({...lot,ingredient_name:'Другой филиал: '+lot.ingredient_name}));
  }
  await route.fulfill({json});
 });
 return state;
}
const root=(page:Page)=>page.getByTestId('expiry-actions');

test('today expiry warning opens its exact counted date even with an older inventory date selected',async({page})=>{
 const state=await install(page,{real:true});
 const target='2026-11-11';
 await page.route('**/api/v1/workday-tasks?**',route=>route.fulfill({json:{branch_id:'1',business_date:target,items:[{
  id:'expiry-task',code:'LOTS_EXPIRING',branch_id:'1',business_date:target,action_url:'/expiry-actions?branch_id=1&snapshot_date='+target,
  details:{count:4,expired_count:1,due_today_count:1,due_next_two_days_count:2,snapshot_date:target}
 }],readiness:{}}}));
 await page.goto('/dashboard');
 const warning=page.getByTestId('task-LOTS_EXPIRING');
 await expect(warning).toContainText('Просрочено партий — 1. Срок истекает сегодня — 1, в следующие два дня — 2.');
 await warning.getByRole('button',{name:'Проверить партии'}).click();
 await expect(root(page).getByLabel('Дата пересчёта')).toHaveValue(target);
 await expect(root(page).getByRole('button',{name:'Показать'})).toBeVisible();
 await expect.poll(()=>state.reads).toEqual([{branch:'1',day:target,window:2}]);
 expect(state.mutations).toEqual([]);
});

test('wrong-branch or future expiry link requires choosing the current context before reading',async({page})=>{
 const state=await install(page,{real:true,lang:'kk'});
 for(const query of ['branch_id=2&snapshot_date=2026-01-01','branch_id=1&snapshot_date=2026-11-12']){
  await page.goto('/expiry-actions?'+query);
  await expect(page.getByRole('button',{name:'Осы бөлімшенің партияларын ашу'})).toBeVisible();
  expect(state.reads).toHaveLength(0);
 }
 await page.getByRole('button',{name:'Осы бөлімшенің партияларын ашу'}).click();
 await expect(root(page).getByLabel('Қалдық саналған күн')).toHaveValue('2026-01-01');
 await expect.poll(()=>state.reads.length).toBe(1);
});

test('cook can find a dated lot or a dish without hiding expired stock or changing the count',async({page})=>{
 const state=await install(page);await page.goto('/expiry-actions');
 const candidates=page.getByRole('region',{name:'Партии с близким сроком',exact:true});
 const search=candidates.getByRole('searchbox',{name:'Поиск по ингредиенту, партии или блюду'});
 for(const term of ['БУРГЕР   мясом','lot-TODAY','MEAT','burger']){
  await search.fill(term);
  await expect(candidates.getByRole('article')).toHaveCount(1);
  await expect(candidates.getByRole('article')).toContainText('lot-today');
 }
 await search.fill('соус');await expect(candidates.getByRole('article')).toContainText('2.5 L');
 await search.fill('такой партии нет');
 await expect(candidates.getByRole('status')).toContainText('0 / 2');
 await expect(candidates.getByRole('article')).toHaveCount(0);
 await expect(page.locator('.expiry-expired')).toContainText('lot-expired');
 await expect(root(page)).toContainText('Остатки части ингредиентов неизвестны');
 await candidates.getByRole('button',{name:'Очистить поиск',exact:true}).click();
 await expect(search).toBeFocused();await expect(candidates.getByRole('article')).toHaveCount(2);
 await search.fill('lot-today');
 await root(page).getByRole('combobox',{name:'Период вперёд',exact:true}).selectOption('7');
 await root(page).getByRole('button',{name:'Показать',exact:true}).click();
 await expect(search).toHaveValue('');await expect(candidates.getByRole('article')).toHaveCount(2);
 expect(state.reads.map(read=>read.window)).toEqual([2,7]);expect(state.mutations).toEqual([]);
});

test('counted lots show units, expiry, recipe links and unknown coverage without recommending expired food',async({page})=>{
 const state=await install(page);await page.goto('/expiry-actions');
 await expect(root(page).getByRole('heading',{level:1})).toHaveText('Что использовать первым');
 await expect(root(page)).toContainText('На дату пересчёта: 01.01.2026');await expect(root(page)).toContainText('Остатки части ингредиентов неизвестны');
 await expect(root(page)).toContainText('0.000000001 kg');await expect(root(page)).toContainText('2.5 L');await expect(root(page)).toContainText('не рассчитывает порции');
 await expect(page.locator('.expiry-expired')).toContainText('lot-expired');await expect(page.locator('.expiry-expired .expiry-recipes')).toHaveCount(0);
 await expect(page.locator('.expiry-expired')).not.toContainText('Бургер с мясом');await expect(page.locator('.expiry-recipes').first()).toContainText('рецепт v2');
 await expect(root(page).getByRole('button',{name:'Открыть планирование кухни',exact:true})).toBeVisible();
 expect(state.reads).toEqual([{branch:'1',day:'2026-01-01',window:2}]);expect(state.mutations).toEqual([]);
 await page.screenshot({path:'.cache/night-expiry-mock-desktop.png',fullPage:true});
});

test('date and window selection is explicit, and missing counts never carry forward or display zero totals',async({page})=>{
 const state=await install(page);await page.goto('/expiry-actions');await expect(page.locator('.expiry-lot').first()).toBeVisible();
 await root(page).getByLabel('Дата пересчёта',{exact:true}).fill('2025-12-30');await root(page).getByRole('combobox',{name:'Период вперёд',exact:true}).selectOption('7');
 expect(state.reads).toHaveLength(1);await root(page).getByRole('button',{name:'Показать',exact:true}).click();
 await expect(root(page).getByRole('alert')).toContainText('На эту дату нет посчитанного остатка');await expect(page.locator('.expiry-lot')).toHaveCount(0);await expect(page.locator('.expiry-summary')).toHaveCount(0);
 await expect(root(page).getByRole('button',{name:'Открыть планирование кухни',exact:true})).toHaveCount(0);
 expect(state.reads.at(-1)).toEqual({branch:'1',day:'2025-12-30',window:7});expect(state.mutations).toEqual([]);
});

test('latest available REAL historical snapshot remains dated evidence with recount action',async({page})=>{
 const state=await install(page,{real:true});await page.goto('/expiry-actions');
 await expect(root(page).getByLabel('Дата пересчёта',{exact:true})).toHaveValue('2026-01-01');await expect(root(page).getByLabel('Дата пересчёта',{exact:true})).toHaveAttribute('max','2026-11-11');
 await expect(root(page).getByRole('alert')).toContainText('Даже последний доступный срез не подтверждает сегодняшний запас');
 await expect(root(page)).toContainText('11.11.2026');await expect(root(page).getByRole('button',{name:'Открыть планирование кухни',exact:true})).toHaveCount(0);
 await root(page).getByRole('button',{name:'Проверить на складе',exact:true}).click();await expect(page).toHaveURL(/\/inventory\?task=reconciliation$/);expect(state.mutations).toEqual([]);
});

test('journal disagreement suppresses cooking action while preserving clearly dated counts',async({page})=>{
 const state=await install(page,{journal:true});await page.goto('/expiry-actions');
 await expect(root(page).getByRole('alert')).toContainText('Сначала разберите расхождения');await expect(root(page)).toContainText('Актуальность основы журнала: изменился');
 await expect(page.locator('.expiry-lot').first()).toContainText('0.000000001 kg');await expect(root(page).getByRole('button',{name:'Открыть планирование кухни',exact:true})).toHaveCount(0);expect(state.mutations).toEqual([]);
});

test('branch switch hides prior counts while another branch reply is pending',async({page})=>{
 const state=await install(page);await page.goto('/expiry-actions');await expect(page.locator('.expiry-lot').first()).toBeVisible();state.holdSecond=true;
 await page.locator('.cabinet-switch select').selectOption('2');await expect.poll(()=>state.reads.some(row=>row.branch==='2')).toBe(true);
 await expect(page.locator('.expiry-lot')).toHaveCount(0);state.release();await expect(page.locator('.expiry-lot').first()).toContainText('Другой филиал:');expect(state.mutations).toEqual([]);
});

test('failed read is retryable and no previous lot is shown as current',async({page})=>{
 const state=await install(page,{error:true});await page.goto('/expiry-actions');await expect(root(page).getByRole('alert')).toContainText('Не удалось загрузить');await expect(page.locator('.expiry-lot')).toHaveCount(0);
 state.fail=false;await root(page).getByRole('button',{name:'Повторить',exact:true}).click();await expect(page.locator('.expiry-lot').first()).toBeVisible();expect(state.mutations).toEqual([]);
});

test('Kazakh expiry review fits a 390px screen and keeps unknown stock explicit',async({page})=>{
 await page.setViewportSize({width:390,height:844});const state=await install(page,{lang:'kk'});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/expiry-actions');await expect(root(page).getByRole('heading',{level:1})).toHaveText('Алдымен нені пайдалану керек');
 await expect(root(page)).toContainText('Кейбір ингредиенттердің қалдығы белгісіз');await expect(page.locator('.expiry-expired')).toContainText('Мерзімі өткен');
 await page.getByRole('searchbox',{name:'Ингредиент, партия немесе тағам бойынша іздеу'}).fill('lot-soon');
 await expect(root(page).getByRole('status')).toContainText('1 / 2');
 await expect(page.locator('.expiry-expired')).toContainText('lot-expired');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);expect(state.mutations).toEqual([]);
 await page.screenshot({path:'.cache/night-expiry-mock-mobile-kk.png',fullPage:true});await page.screenshot({path:'.cache/night-expiry-mock-mobile-viewport.png'});
});
