import {expect,test,type Page} from '@playwright/test';

const today='2026-12-06',past='2026-12-04',branch='001';
type Role='manager'|'warehouse'|'analyst';
type Mode='empty'|'missing'|'unverified'|'error'|'paged';
async function inventory(page:Page,role:Role,mode:Mode,lang:'ru'|'kk'='ru'){
 const requests:string[]=[],writes:string[]=[];
 const state={mode,release:null as null|(()=>void),holdToday:false};
 await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
 await page.route('**/api/v1/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname.slice('/api/v1'.length),q=url.searchParams;
  if(route.request().method()!=='GET')writes.push(path);
  let json:any={items:[],total:0,next_cursor:null};
  const origin={data_origin:'REAL',usage_mode:'TEST'};
  if(path==='/session/me')json={user:{id:'stock-reader',role,organization_id:'O',email:'tester@fixture.invalid',branch_ids:[branch]},csrf_token:'fixture-token'};
  if(path==='/branches')json={items:[{branch_id:branch,branch_name:'Асхана Алатау'}],total:1,next_cursor:null};
  if(path==='/settings')json={organization:{id:'O',name:'Fixture',status:'active',data_policy:'real_only',timezone:'Asia/Qyzylorda',currency:'KZT'},
   onboarding:{branch_count:1},data_context:{version:1,branch_id:branch,...origin,mode:'real_business',
    source:{source_id:'typed',mapping_version:'v1',branch_id:branch,version:1,purpose:'test_fixture'},
    timezone:'Asia/Qyzylorda',currency:'KZT',operations_enabled:true,dates_editable:true,business_date:today,
    forecast_origin:null,target_date:null,history_start:null,history_end:null,inventory_date:state.mode==='missing'?null:past,
    inventory_dates:state.mode==='missing'?[]:[past,today]}};
  if(path==='/ingredients')json={...origin,items:[{ingredient_id:'07',ingredient_name:'Мука',unit:'kg',data_origin:'REAL'}],total:1,next_cursor:null};
  if(path==='/stock/ledger')json={ledger:null,opening:{date:null,rows:null},latest:{rows:null}};
  if(path==='/stock/catalog')json={ingredients:[],meals:[],...origin};
  if(path==='/inventory'){
   const day=q.get('date_from');requests.push(url.search);
   expect(q.get('branch_id')).toBe(branch);expect(q.get('date_to')).toBe(day);
   if(day===today&&state.holdToday)await new Promise<void>(resolve=>{state.release=resolve});
   if(state.mode==='error')return route.fulfill({status:503,json:{detail:{code:'COUNT_READ_FAILED',message:'Ошибка чтения среза'}}});
   const data={branch_id:branch,ingredient_id:'07',ingredient_name:'Мука',lot_id:'LOT-ZERO',unit:'kg',
    on_hand_qty:'0',expiry_date:today,snapshot_date:day,data_origin:'REAL'};
   if(state.mode==='unverified')json={...json,...origin,usage_mode:'PILOT'};
   else if(state.mode==='paged')json=q.get('cursor')==='50'?{...json,...origin,total:1}:{...origin,items:[data],total:51,next_cursor:'50'};
   else json=day===today?{...origin,items:[data],total:1,next_cursor:null}:{...json,...origin};
  }
  await route.fulfill({json});
 });
 await page.goto('/inventory');
 return {state,requests,writes,empty:page.getByTestId('stock-count-empty'),panel:page.locator('.stock-counted-task')};
}

test('a manager can record a count for the exact reviewed date on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {empty,panel,writes}=await inventory(page,'manager','empty');
 await expect(empty).toContainText('За эту дату партии не записаны');
 await expect(empty).toContainText('Асхана Алатау (001)');await expect(empty.locator('time')).toHaveAttribute('datetime',past);
 await expect(empty).toContainText('Фактический остаток неизвестен');
 await expect(panel.locator('.stock-count-sheet-action,.pagination,.stock-shelf')).toHaveCount(0);
 const action=page.getByRole('button',{name:'Внести остатки на начало дня',exact:true});
 await expect(action).toHaveCount(1);await action.scrollIntoViewIfNeeded();
 const box=await action.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(390);
 await panel.screenshot({path:'.cache/inventory-empty-390-dec06.png'});
 await action.click();const query=new URL(page.url()).searchParams;
 expect(query.get('return_branch')).toBe(branch);expect(query.get('count_day')).toBe(past);
 await expect(page.getByLabel('Дата начального остатка')).toHaveValue(past);
 await page.goto('/imports?kind=inventory_lots&entry=count&return=inventory&return_branch=other&count_day='+past);
 await expect(page.getByLabel('Дата начального остатка')).toHaveValue(today);
 expect(writes).toEqual([]);
});

test('a warehouse worker can start a first count in Kazakh without inventing a previous date',async({page})=>{
 const {empty,panel,requests,writes}=await inventory(page,'warehouse','missing','kk');
 await expect(empty).toContainText('Қалдықты санау күні әлі тіркелмеген');await expect(empty.locator('time')).toHaveCount(0);
 await expect(empty).toContainText('қалдық белгісіз');await expect(panel.locator('.stock-count-sheet-action,.pagination')).toHaveCount(0);
 const action=page.getByRole('button',{name:'Күн басындағы қалдықты енгізу',exact:true});
 await expect(action).toHaveCount(1);await action.click();
 await expect(page.getByLabel('Бастапқы қалдық күні')).toHaveValue(today);
 expect(new URL(page.url()).searchParams.has('count_day')).toBe(false);
 expect(requests).toEqual([]);expect(writes).toEqual([]);
});

test('an analyst sees unknown stock, then an explicit recorded zero only after the selected day loads',async({page})=>{
 const {state,empty,panel,writes}=await inventory(page,'analyst','empty');
 await expect(empty).toBeVisible();
 await expect(page.getByRole('button',{name:'Внести остатки на начало дня',exact:true})).toHaveCount(0);
 state.holdToday=true;
 await page.locator('.filters select').selectOption(today);
 await expect.poll(()=>!!state.release).toBe(true);await expect(empty).toHaveCount(0);
 await expect(panel.locator('.stock-count-sheet-action')).toHaveCount(0);
 state.release!();await expect(panel).toContainText('LOT-ZERO');
 await expect(panel.locator('.stock-shelf-qty')).toContainText('0 kg');
 await panel.getByRole('button',{name:'Таблица',exact:true}).click();
 await expect(panel.getByRole('cell',{name:'0',exact:true})).toBeVisible();
 await expect(panel.locator('.stock-count-sheet-action')).toBeVisible();expect(writes).toEqual([]);
});

test('an unverified or unreadable response offers a read retry, and a missing page can return to the first',async({page})=>{
 const {state,empty,panel,writes}=await inventory(page,'analyst','unverified');
 await expect(empty).toContainText('Данные об остатках не подтверждены');await expect(empty).not.toContainText('За эту дату партии не записаны');
 state.mode='error';await empty.getByRole('button',{name:'Проверить остатки ещё раз'}).click();
 await expect(panel.getByRole('alert')).toBeVisible();await expect(empty).toHaveCount(0);
 state.mode='paged';await panel.getByRole('alert').getByRole('button').click();await expect(panel).toContainText('LOT-ZERO');
 await panel.getByRole('button',{name:'Next page'}).click();
 await expect(empty).toContainText('На этой странице нет партий');await expect(panel.locator('.stock-count-sheet-action')).toHaveCount(0);
 await empty.getByRole('button',{name:'Открыть первую страницу'}).click();await expect(panel).toContainText('LOT-ZERO');
 expect(writes).toEqual([]);
});
