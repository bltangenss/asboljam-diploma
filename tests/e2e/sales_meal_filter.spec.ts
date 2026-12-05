import {expect,test,type Page} from '@playwright/test';

const day='2025-12-31';
type Issue='ok'|'duplicate'|'wrong-origin'|'changed-total'|'partial'|'cap'|'wrong-source'|'timeout'|'network';
async function openSales(page:Page,options:{real?:boolean;role?:string;issue?:Issue}={}){
 const state={issue:options.issue??'ok' as Issue,menus:[] as string[],sales:[] as string[],writes:[] as string[],lastPage:false,
  release:()=>{},wait:Promise.resolve()};
 state.wait=new Promise<void>(resolve=>{state.release=resolve});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 const demo=!options.real,org='meal-lookup',origin=demo?'SYNTHETIC':'REAL',usage=demo?'DEMO':'TEST';
 const meals=Array.from({length:200},(_,i)=>({meal_id:'F-'+String(i).padStart(3,'0'),meal_name:'Блюдо '+i,data_origin:origin}))
  .concat([{meal_id:'7',meal_name:'Яблоко',data_origin:origin},{meal_id:'00007',meal_name:'Ячневая каша',data_origin:origin}]);
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.replace('/api/v1',''),branch=url.searchParams.get('branch_id')||'001';
  if(req.method()!=='GET')state.writes.push(path);
  const source=demo?null:{branch_id:branch,source_id:'school',mapping_version:'v1',purpose:'test_fixture',version:1};
  let json:any={items:[],total:0,next_cursor:null,data_origin:origin,usage_mode:usage};
  if(path==='/session/me')json={user:{id:'sales-user',organization_id:org,role:options.role||'analyst',email:'sales@fixture.invalid',branch_ids:['001','002']},csrf_token:'generated-sales-fixture'};
  if(path==='/branches')json={...json,total:2,items:['001','002'].map(id=>({branch_id:id,branch_name:'Branch '+id,data_origin:origin}))};
  if(path==='/settings'){
   json={organization:{id:org,timezone:'Asia/Qyzylorda',currency:'KZT',data_policy:demo?'synthetic_only':'real_only',status:'active'},
    onboarding:{branch_count:2},data_context:{version:1,mode:demo?'synthetic_fixed':'real_business',data_origin:origin,usage_mode:usage,branch_id:branch,
    source:options.real&&state.lastPage&&state.issue==='wrong-source'?{...source,mapping_version:'v2'}:source,
    timezone:'Asia/Qyzylorda',currency:'KZT',history_start:'2025-12-01',history_end:day,forecast_origin:day,target_date:'2026-01-01',
    inventory_dates:[],dates_editable:!demo,operations_enabled:true,business_date:demo?null:'2026-01-01'}};
  }
  if(path==='/meals'){
   const cursor=Number(url.searchParams.get('cursor'));expect(url.searchParams.get('limit')).toBe('200');state.menus.push(branch+'/'+cursor);
   const items=meals.slice(cursor,cursor+200).map(m=>({...m,meal_name:branch==='002'?'Другой '+m.meal_name:m.meal_name}));
   if(cursor){
    state.lastPage=true;
    if(state.issue==='timeout')await state.wait;
    if(state.issue==='network')return route.abort('failed');
    if(state.issue==='duplicate')items[0]={...meals[0]};
    if(state.issue==='wrong-origin')items[0].data_origin=demo?'REAL':'SYNTHETIC';
    if(state.issue==='partial')items.pop();
   }
   json={...json,items,total:state.issue==='cap'?10001:state.issue==='changed-total'&&cursor?204:meals.length,next_cursor:cursor?null:'200'};
  }
  if(path==='/sales'){
   const id=url.searchParams.get('meal_id');state.sales.push(id||'*');
   const rows=[{meal_id:'00007',branch_id:branch,date:day,units_sold:9,available_portions:9,is_open:1,stockout_flag:0,price_kzt:'115',data_origin:origin}];
   const items=rows.filter(row=>!id||row.meal_id===id);
   json={...json,items,total:items.length};
  }
  await route.fulfill({json});
 });
 await page.goto('/sales');return state;
}
const filter=(page:Page)=>page.getByTestId('sales-meal-filter');
const choices=(page:Page)=>filter(page).getByRole('combobox');
const search=(page:Page)=>filter(page).getByRole('searchbox');

test('all menu pages supply exact sales IDs and labels; search alone never changes chart, table or export',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const state=await openSales(page);
 await expect(search(page)).toBeEnabled();expect([...new Set(state.menus)]).toEqual(['001/0','001/200']);
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
 for(const control of [search(page),choices(page)]){
  const box=await control.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(391);
 }
 await expect(choices(page).locator('option')).toHaveCount(101);await expect(filter(page)).toContainText('Найдено блюд: 202');
 await search(page).fill('Ячневая');await expect(choices(page).locator('option')).toHaveCount(2);
 expect(await choices(page).inputValue()).toBe('');expect(state.sales.every(id=>id==='*')).toBe(true);
 await choices(page).selectOption('00007');await expect(page.getByRole('link',{name:'Скачать CSV'})).toHaveAttribute('href',/meal_id=00007/);
 await expect(page.locator('.sales-coverage-row').first()).toContainText('Ячневая каша');
 await expect(page.locator('.sales-rows tbody')).toContainText('Ячневая каша');
 const calls=state.sales.length;await search(page).fill('Яблоко');await expect(choices(page)).toHaveValue('00007');
 await expect(choices(page).locator('option[value="7"]')).toContainText('Яблоко');
 await expect(choices(page).locator('option[value="00007"]')).toContainText('Ячневая каша');expect(state.sales).toHaveLength(calls);
 await page.getByRole('button',{name:'Сбросить фильтр',exact:true}).click();
 await expect(search(page)).toHaveValue('');await expect(choices(page)).toHaveValue('');expect(state.writes).toEqual([]);
});

test('partial, duplicate, wrong-source and oversized menus expose no partially loaded choices and recover',async({page})=>{
 const state=await openSales(page,{real:true,issue:'duplicate'});
 for(const issue of ['duplicate','wrong-origin','changed-total','partial','wrong-source','network'] as const){
  state.issue=issue;
  if(issue!=='duplicate')await filter(page).getByRole('button',{name:'Загрузить меню заново'}).click();
  await expect(filter(page)).toContainText(issue==='network'?'Не удалось загрузить меню':'Страницы меню или источник данных не совпали');
  await expect(choices(page).locator('option')).toHaveCount(1);await expect(search(page)).toBeDisabled();
 }
 state.issue='ok';await filter(page).getByRole('button',{name:'Загрузить меню заново'}).click();
 await expect(search(page)).toBeEnabled();await search(page).fill('00007');await choices(page).selectOption('00007');
 await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
 await expect(filter(page)).toContainText('Подключитесь к сети');await expect(choices(page)).toHaveValue('00007');
 state.issue='cap';const before=state.menus.length;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(filter(page)).toContainText('больше 10 000 блюд');await expect(choices(page)).toHaveValue('00007');
 expect(state.menus.slice(before)).toEqual(['001/0']);await expect(page.getByRole('link',{name:'Скачать CSV'})).toHaveAttribute('href',/meal_id=00007/);
 expect(state.writes).toEqual([]);
});

test('a slow page times out after 30 seconds; a late response cannot replace a different branch menu',async({page})=>{
 await page.clock.install();const state=await openSales(page,{issue:'timeout'});
 await expect.poll(()=>state.lastPage).toBeTruthy();await page.clock.fastForward(30001);
 await expect(filter(page)).toContainText('Время загрузки меню истекло');await expect(choices(page).locator('option')).toHaveCount(1);
 state.issue='ok';await page.locator('.cabinet-switch select').selectOption('002');
 await expect(search(page)).toBeEnabled();await search(page).fill('00007');
 await expect(choices(page).locator('option[value="00007"]')).toContainText('Другой Ячневая каша');
 state.release();await expect(choices(page).locator('option[value="00007"]')).toContainText('Другой Ячневая каша');
 expect(state.writes).toEqual([]);
});

test('warehouse role reads no menu on a direct sales URL',async({page})=>{
 const state=await openSales(page,{role:'warehouse'});await expect(page.getByTestId('role-route-unavailable')).toBeVisible();
 await expect(filter(page)).toHaveCount(0);expect(state.menus).toEqual([]);expect(state.writes).toEqual([]);
});
