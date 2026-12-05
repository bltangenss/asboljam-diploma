import {expect,test,type Page} from '@playwright/test';

const day='2026-01-01';
type Lot={ingredient_id:string;ingredient_name:string;lot_id:string;expiry_date:string|null;on_hand_qty:string|null;unit:string};
function lot(lot_id:string,expiry_date:string|null,on_hand_qty:string|null,extra:Partial<Lot>={}):Lot{
 return {ingredient_id:'0001',ingredient_name:'Рис',unit:'kg',lot_id,expiry_date,on_hand_qty,...extra};
}
async function shelf(page:Page,missingTotal=false){
 const writes:string[]=[];
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 const first=[lot('same-day',day,'1E-9'),lot('two-days','2026-01-03','1.2'),lot('expired','2025-12-31','9'),
  lot('bad-date','2026-02-30','44'),lot('missing',null,'11'),lot('valid-liquid','2026-02-01','0',{unit:'L'}),
  lot('missing-amount','2026-01-05',null,{ingredient_id:'002',ingredient_name:'Перец'}),
  ...Array.from({length:43},(_,i)=>lot('filler-'+i,'2026-01-15','1',{ingredient_id:'003',ingredient_name:'Мука'}))];
 const second=[lot('next-page','2026-12-01','75'),lot('later-unknown',null,'3',{ingredient_id:'002',ingredient_name:'Перец'})];
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname.replace('/api/v1',''),branch=url.searchParams.get('branch_id')||'001';
  if(req.method()!=='GET')writes.push(p);
  const context={branch_id:branch,data_origin:'SYNTHETIC',usage_mode:'DEMO',source:null};
  let json:any={items:[],total:0,next_cursor:null};
  if(p==='/session/me')json={user:{id:'shelf',email:'shelf@fixture.invalid',organization_id:'shelf-fixture',role:'warehouse',branch_ids:['001','002']},csrf_token:'shelf-test'};
  if(p==='/settings')json={organization:{id:'shelf-fixture',name:'Shelf',status:'active',timezone:'Asia/Qyzylorda',currency:'KZT',data_policy:'synthetic_only'},
   onboarding:{branch_count:2},data_context:{...context,version:1,timezone:'Asia/Qyzylorda',currency:'KZT',mode:'synthetic_fixed',target_date:day,
   inventory_date:day,inventory_dates:[day],forecast_origin:'2025-12-31',history_start:'2025-09-01',history_end:'2025-12-31',operations_enabled:true,business_date:null}};
  if(p==='/branches')json={items:['001','002'].map(id=>({branch_id:id,branch_name:'Склад '+id})),total:2,next_cursor:null};
  if(p==='/inventory'){
   expect(url.searchParams.get('date_from')).toBe(day);expect(url.searchParams.get('date_to')).toBe(day);
   const later=url.searchParams.get('cursor')==='50',rows=branch==='002'?[lot('other-branch','2027-01-01','4')]:later?second:first;
   json={...context,total:missingTotal?undefined:branch==='002'?1:52,next_cursor:branch==='002'||later?null:'50',
    items:rows.map(r=>({...r,branch_id:branch,data_origin:'SYNTHETIC',snapshot_date:day}))};
  }
  if(p==='/stock/ledger')json={ledger:null,opening:{date:day,rows:null},latest:{rows:null}};
  if(p==='/stock/catalog')json={ingredients:[],meals:[]};
  await route.fulfill({json});
 });
 await page.goto('/inventory');const panel=page.locator('.stock-shelf');await expect(panel).toBeVisible();
 return {writes,panel};
}
test('an ingredient split across pages has page-scoped sums and filters reset for the next page and branch',async({page})=>{
 const {writes,panel}=await shelf(page);
 await expect(panel.locator('.stock-shelf-meta')).toContainText('50 из 52');
 const rice=panel.locator('.stock-shelf-item').filter({hasText:'same-day'});
 await expect(rice.locator('.stock-shelf-qty')).toHaveText('1.200000001 kg годный остаток на этой странице');
 await panel.getByRole('button',{name:/Срок неизвестен/}).click();
 await expect(rice).toContainText('Партий с неизвестным сроком: 2');
 await expect(panel.locator('.stock-shelf-item').filter({hasText:'Мука'})).toHaveCount(0);
 await page.getByRole('button',{name:'Next page',exact:true}).click();
 await expect(panel.locator('.stock-shelf-meta')).toContainText('2 из 52');
 await expect(panel.getByRole('button',{name:/Все на странице/})).toHaveAttribute('aria-pressed','true');
 await expect(panel.locator('.stock-shelf-item').filter({hasText:'next-page'}).locator('.stock-shelf-qty')).toHaveText('75 kg годный остаток на этой странице');
 await page.locator('.cabinet-switch select').selectOption('002');
 await expect(panel.locator('.stock-shelf-meta')).toContainText('1 из 1');
 await expect(panel.locator('.stock-shelf-qty')).toHaveText('4 kg годный остаток');
 await expect(panel).not.toContainText('next-page');expect(writes).toEqual([]);
});
test('invalid and absent expiries stay unknown in both views; expired, zero and missing quantities remain distinct',async({page})=>{
 const {writes,panel}=await shelf(page),rice=panel.locator('.stock-shelf-item').filter({hasText:'same-day'});
 await expect(rice.locator('.stock-shelf-expired')).toContainText('9 kg');await expect(rice.locator('.stock-shelf-lots .is-unknown')).toHaveCount(2);
 await expect(rice.locator('.stock-shelf-lots .is-unknown').filter({hasText:'bad-date'})).toContainText('44 kg');
 await expect(panel.locator('.stock-shelf-item').filter({hasText:'missing-amount'}).locator('.stock-shelf-qty span')).toHaveText('—');
 await expect(panel.locator('.stock-shelf-item').filter({hasText:'valid-liquid'}).locator('.stock-shelf-qty')).toHaveText('0 L годный остаток на этой странице');
 await panel.getByRole('button',{name:'Таблица',exact:true}).click();
 const row=(id:string)=>panel.getByRole('row').filter({has:page.getByRole('cell',{name:id,exact:true})});
 for(const id of ['bad-date','missing']){await expect(row(id)).toContainText('Неизвестно');await expect(row(id).getByRole('cell').nth(5)).toHaveText('—')}
 await expect(row('same-day').getByRole('cell').nth(6)).toHaveText(await row('two-days').getByRole('cell').nth(6).innerText());
 await expect(row('same-day').getByRole('cell').nth(6)).not.toHaveText(await row('expired').getByRole('cell').nth(6).innerText());
 expect(writes).toEqual([]);
});
test('a response without a total cannot be labelled a complete shelf',async({page})=>{
 const {writes,panel}=await shelf(page,true);
 await expect(panel.locator('.stock-shelf-meta')).toContainText('всего неизвестно');
 await expect(panel.locator('.stock-shelf-qty').first()).toContainText('на этой странице');
 expect(writes).toEqual([]);
});
