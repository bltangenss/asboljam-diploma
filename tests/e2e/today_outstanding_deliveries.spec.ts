import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const day='2026-01-01',start='2025-12-26';
const unmarked={state:'unmarked',version:0,actor_id:null,business_date:null,recorded_at:null,reason:null};
const stopped={state:'stopped',version:1,actor_id:'test-manager',business_date:day,recorded_at:day+'T12:30:00+05:00',reason:'Довоза не будет'};
const source={...origin,data_origin:'REAL',usage_mode:'TEST',source:{branch_id:'B-1',source_id:'kitchen_test',mapping_version:'v2',purpose:'test_fixture',version:2}};
const complete={complete:true,limit_reached:false,unverified_plans:0,unverified_orders:0};
const item=(id:string,expectation:unknown)=>({plan_id:id,plan_version:1,supplier_id:'S-1',supplier_name:'Мельница',target_date:day,
 status:'partial',active_receipt_count:1,reversed_receipt_count:0,ordered_line_count:2,open_line_count:1,extra_line_count:0,
 remaining:{kg:'0.000000001',L:'0'},expectation});
const rows=[item('A',unmarked),item('B',stopped),item('C',undefined),item('D',{...stopped,business_date:'2025-12-31'}),
 {...item('E',stopped),open_line_count:0,remaining:{kg:'0',L:'0'},status:'covered'}];
const panel=(p:Page)=>p.getByTestId('today-outstanding-deliveries');
type FixtureOptions={role?:string;lang?:string;real?:boolean;holdFirst?:Promise<void>;body?:(payload:any,call:number)=>any};
async function mount(page:Page,options:FixtureOptions={}){
 const state=fixture(options.role||'manager'),queries:URLSearchParams[]=[];
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 await install(page,state,async(route,r)=>{
  const params=new URL(route.request().url()).searchParams,branch=params.get('branch_id')||'B-1';
  if(options.real&&r.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Kitchen test',timezone:source.timezone,currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:2},data_context:{...source,branch_id:'B-1',mode:'real_business',version:1,operations_enabled:true,
     business_date:'2026-04-17',target_date:'2026-04-18',history_start:'2025-12-20',history_end:'2026-04-16',
     forecast_origin:'2026-04-16',inventory_date:day,inventory_dates:[day],dates_editable:true}}});return true;
  }
  if(r.path!=='/stock/order-receipt-register')return false;
  queries.push(params);
  if(queries.length===1&&options.holdFirst){await options.holdFirst;await route.abort().catch(()=>{});return true}
  const payload={branch_id:branch,as_of:options.real?'2026-04-17':day,date_from:options.real?'2026-04-11':start,
   days:7,public_context:options.real?source:origin,coverage:complete,items:branch==='B-1'?rows:[]};
  await route.fulfill({json:options.body?options.body(payload,queries.length):payload});return true;
 });
 await page.goto('/dashboard');return {state,queries};
}

test('one register read counts only verified outstanding orders, including an unknown decision and nine-decimal remainder',async({page})=>{
 const {state,queries}=await mount(page);
 await expect(panel(page).getByRole('button',{name:'Заявки к проверке · 3'})).toBeVisible();
 await expect(panel(page).getByRole('button',{name:'Больше не ждём поставку · 1'})).toBeVisible();
 await expect(panel(page)).toContainText('с неподтверждённым решением об ожидании · 2');
 await expect(panel(page)).toContainText('26.12.2025 — 01.01.2026 · SYNTHETIC / DEMO');
 expect(queries.map(p=>Object.fromEntries(p))).toEqual([{branch_id:'B-1',as_of:day,days:'7'}]);
 expect(state.requests.filter(r=>r.path==='/stock/order-reconciliation')).toHaveLength(0);
 await panel(page).getByRole('button',{name:'Заявки к проверке · 3'}).click();
 const register=page.getByTestId('stock-order-register');
 await expect(register.getByLabel('Показать')).toHaveValue('waiting');
 await expect(register.locator('tbody tr')).toHaveCount(3);
 await expect(register.getByText('0,000000001',{exact:true})).toHaveCount(3);
});
for(const [filter,button,count] of [['stopped','Больше не ждём поставку · 1',1],['open','Все заявки с остатком',4]] as const){
 test('dashboard opens the corresponding register filter: '+filter,async({page})=>{
  await mount(page);
  await panel(page).getByRole('button',{name:button}).click();
  await expect(page).toHaveURL(new RegExp('receipt_date='+day+'&receipt_filter='+filter));
  const register=page.getByTestId('stock-order-register');
  await expect(register.getByLabel('Показать')).toHaveValue(filter);
  await expect(register.locator('tbody tr')).toHaveCount(count);
 });
}
test('a stopped-only day has a separate count and all outstanding records remain reachable',async({page})=>{
 await mount(page,{body:p=>({...p,items:[rows[1]]})});
 await expect(panel(page).getByRole('heading')).toHaveText('Поставки по заявкам');
 await expect(panel(page).getByRole('button',{name:'Больше не ждём поставку · 1'})).toBeVisible();
 await expect(panel(page).getByRole('button',{name:/Заявки к проверке/})).toHaveCount(0);
 await expect(panel(page).getByRole('button',{name:'Все заявки с остатком'})).toBeVisible();
});
test('partial register without verified rows still discloses its limit and omissions',async({page})=>{
 await mount(page,{body:p=>({...p,items:[],coverage:{complete:false,limit_reached:true,unverified_plans:2,unverified_orders:3}})});
 await expect(panel(page).getByRole('status')).toContainText('Проверена только часть данных. Достигнут предел проверки документов. Непроверенных планов · 2. Непроверенных заявок · 3.');
 await expect(panel(page).getByRole('button')).toHaveCount(1);
});
test('warehouse can review in Kazakh on a phone and changing branch removes the previous result',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {queries,state}=await mount(page,{lang:'kk',role:'warehouse'});
 await expect(page.getByTestId('warehouse-today')).toContainText('Оқу күні · 01.01.2026');
 await expect(panel(page)).toContainText('Аяқталмаған жеткізілімдерді тексеру');
 await expect(panel(page)).toContainText('Күту туралы шешімі расталмаған өтінімдер · 2');
 expect(await panel(page).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await page.getByLabel('Бөлімше',{exact:true}).selectOption('B-2');
 await expect.poll(()=>queries.at(-1)?.get('branch_id')).toBe('B-2');
 await expect(panel(page)).toHaveCount(0);
 expect(state.requests.filter(r=>['/dashboard','/workday-tasks','/forecast-review','/workday/purchase-price-rises'].includes(r.path))).toHaveLength(0);
});
test('warehouse can open receiving, balances, business-day expiry and cooking without reading finance or writing stock',async({page})=>{
 const {state}=await mount(page,{role:'warehouse',real:true,body:p=>({...p,items:[]})});
 const home=page.getByTestId('warehouse-today');
 await expect(home).toContainText('Дата смены · 17.04.2026');
 await expect(home).toContainText('TEST · тестовые данные.');
 for(const [label,path] of [
  ['Оформить приход','/inventory?task=receipt'],['Проверить остатки','/inventory?task=balance'],
  ['Проверить сроки годности','/expiry-actions?branch_id=B-1&snapshot_date=2026-04-17'],['Открыть очередь готовки','/cooking']
 ]){
  await home.getByRole('button',{name:label,exact:true}).click();
  await expect.poll(()=>{const u=new URL(page.url());return u.pathname+u.search}).toBe(path);
  await page.goto('/dashboard');
  await expect(home).toBeVisible();
 }
 expect(state.requests.filter(r=>r.path==='/dashboard'||r.method!=='GET')).toHaveLength(0);
});
test('workspace business date determines the entire window regardless of inventory and forecast dates',async({page})=>{
 const {queries}=await mount(page,{real:true,role:'analyst',body:p=>({...p,items:[{...item('REAL-1',unmarked),target_date:'2026-04-11'}]})});
 await expect(panel(page)).toContainText('11.04.2026 — 17.04.2026 · REAL / TEST · kitchen_test');
 expect(queries[0].get('as_of')).toBe('2026-04-17');
});
for(const [name,invalid] of Object.entries({
 branch:(p:any)=>({...p,branch_id:'B-2'}),window:(p:any)=>({...p,date_from:'2025-12-25'}),
 source:(p:any)=>({...p,public_context:source}),duplicate:(p:any)=>({...p,items:[rows[0],rows[0]]}),
 quantity:(p:any)=>({...p,items:[{...rows[0],remaining:{kg:'0',L:'0'}}]})
})){
 test('unverifiable register is not counted and a fresh read recovers: '+name,async({page})=>{
  await mount(page,{body:(p,n)=>n===1?invalid(p):p});
  const warning=page.getByTestId('today-deliveries-unavailable');await expect(warning).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await warning.getByRole('button').click();
  await expect(panel(page).getByRole('button',{name:'Заявки к проверке · 3'})).toBeVisible();
 });
}
test('a link from a different business day or branch cannot select the stopped filter',async({page})=>{
 await mount(page);
 for(const [branch,date] of [['B-2',day],['B-1','2025-12-31']]){
  await page.goto('/inventory?task=orders&branch_id='+branch+'&receipt_date='+date+'&receipt_filter=stopped');
  await expect(page.getByTestId('stock-order-register').getByLabel('Показать')).toHaveValue('waiting');
 }
});

test('slow register leaves other daily actions usable, times out after 30 seconds and retries when back online',async({page})=>{
 await page.clock.install();
 let release!:()=>void;
 const firstRead=new Promise<void>(resolve=>{release=resolve});
 try{
  const {queries}=await mount(page,{holdFirst:firstRead});
  const loading=page.getByText('Проверяем незавершённые поставки…',{exact:true});
  await expect(loading).toBeVisible();
  await expect.poll(()=>queries.length).toBe(1);
  await page.locator('.day-focus').getByRole('button').first().click({trial:true});
  await page.clock.fastForward(31000);
  const warning=page.getByTestId('today-deliveries-unavailable');
  await expect(warning).toBeVisible();
  await expect(loading).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
  const retry=warning.getByRole('button');
  await expect(retry).toBeDisabled();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await retry.click();
  await expect(panel(page).getByRole('button',{name:'Заявки к проверке · 3'})).toBeVisible();
  expect(queries).toHaveLength(2);
 }finally{release()}
});
