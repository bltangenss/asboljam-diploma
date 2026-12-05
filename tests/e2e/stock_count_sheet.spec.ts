import {expect,test,type Page} from '@playwright/test';

const basis='2026-01-01',ru='Распечатать лист для пересчёта',kk='Қайта санау парағын басып шығару';
type ReportMode='lots'|'empty'|'large'|'foreign'|'wrong-source'|'incomplete'|'duplicate'|'failure';
async function inventory(page:Page,options:{real?:boolean;lang?:'kk'|'ru';hold?:boolean}={}){
 const state={mode:'lots' as ReportMode,gets:0,writes:[] as string[]};
 await page.addInitScript(({lang,hold})=>{
  localStorage.setItem('asboljam-language',lang);
  const browser=window as typeof window&{stockSheets:any[]};browser.stockSheets=[];
  window.print=()=>{
   const sheet=document.querySelector<HTMLElement>('[data-testid="stock-count-paper"]')!;
   browser.stockSheets.push({text:sheet.textContent,lots:Array.from(sheet.querySelectorAll('tr[data-known-lot]')).map(tr=>
    Array.from(tr.querySelectorAll('th,td')).map(cell=>cell.textContent)),dateLine:sheet.querySelector('.stock-paper-line')?.textContent,
    newRows:Array.from(sheet.querySelectorAll('.stock-count-discovered tbody tr')).map(r=>r.textContent),
    appStyle:getComputedStyle(document.getElementById('root')!).display,tableHead:getComputedStyle(sheet.querySelector('thead')!).display});
   if(!hold)window.dispatchEvent(new Event('afterprint'));
  };
 },{lang:options.lang||'ru',hold:!!options.hold});
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.replace('/api/v1',''),branch=url.searchParams.get('branch_id')||'001';
  if(req.method()!=='GET')state.writes.push(path);
  const source=options.real?{source_id:'fixture-source',mapping_version:'stock-v1',version:1,branch_id:branch,purpose:'test_fixture'}:null;
  const context={branch_id:branch,source,data_origin:options.real?'REAL':'SYNTHETIC',usage_mode:options.real?'TEST':'DEMO'};
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'counter',email:'counter@fixture.invalid',organization_id:'sheet-fixture',role:'warehouse',branch_ids:['001','002']},csrf_token:'generated-csrf'};
  if(path==='/settings')json={organization:{id:'sheet-fixture',name:'Fixture stock',status:'active',timezone:'Asia/Qyzylorda',currency:'KZT',
   data_policy:options.real?'real_only':'synthetic_only'},onboarding:{branch_count:2},data_context:{...context,version:1,timezone:'Asia/Qyzylorda',
   currency:'KZT',mode:options.real?'real_business':'synthetic_fixed',target_date:basis,inventory_date:basis,inventory_dates:[basis],
   forecast_origin:'2025-12-31',history_start:'2025-10-01',history_end:'2025-12-31',operations_enabled:true,business_date:options.real?basis:null}};
  if(path==='/branches')json={items:['001','002'].map(id=>({branch_id:id,branch_name:'Қойма-'+id})),total:2,next_cursor:null};
  if(path==='/inventory')json={...json,...context,items:[{branch_id:branch,lot_id:'VISIBLE',snapshot_date:basis,ingredient_id:'0009',
   ingredient_name:'Виден на полке',expiry_date:basis,data_origin:context.data_origin,unit:'L',on_hand_qty:'98765.432198765'}],total:51,next_cursor:'50'};
  if(path==='/stock/ledger')json={ledger:null,opening:{date:basis,rows:null},latest:{rows:null}};
  if(path==='/stock/catalog')json={ingredients:[],meals:[]};
  if(path==='/stock/count-sheet'){
   ++state.gets;
   expect(url.searchParams.get('snapshot_date')).toBe(basis);expect(url.searchParams.has('cursor')).toBe(false);
   if(state.mode==='large'||state.mode==='failure')return route.fulfill({status:state.mode==='large'?422:503,json:{detail:{code:state.mode==='large'?'STOCK_COUNT_SHEET_TOO_LARGE':'TEST_FAILURE'}}});
   const rows=Array.from({length:205},(_,i)=>({ingredient_id:'0009',ingredient_name:'Кефир',unit:'L',lot_id:'LOT-'+String(i).padStart(4,'0'),
    expiry_date:i===0?'2025-11-11':basis}));
   if(state.mode==='duplicate')rows[1]={...rows[0]};
   if(state.mode==='empty')rows.length=0;
   json={branch_id:state.mode==='foreign'?'OTHER':branch,snapshot_date:basis,total:state.mode==='incomplete'?rows.length+1:rows.length,items:rows,
    public_context:{...context,organization_id:'sheet-fixture',source:state.mode==='wrong-source'?{...source,mapping_version:'prior'}:source}};
  }
  await route.fulfill({json});
 });
 await page.goto('/inventory');const button=page.getByRole('button',{name:options.lang==='kk'?kk:ru,exact:true});await expect(button).toBeEnabled();
 return {state,button};
}
const captures=(page:Page)=>page.evaluate(()=>(window as typeof window&{stockSheets:any[]}).stockSheets);

test('a full blind sheet includes old and second-page lots, blank case fields and space for new lots',async({page})=>{
 const {state,button}=await inventory(page);
 await page.emulateMedia({media:'print'});await button.click();
 await expect.poll(async()=>(await captures(page)).length).toBe(1);
 const [copy]=await captures(page);expect(copy.lots).toHaveLength(205);expect(copy.lots[0].slice(1)).toEqual(['LOT-0000','11.11.2025','L','','']);
 expect(copy.lots.at(-1)[1]).toBe('LOT-0204');expect(copy.lots.every((r:string[])=>r[4]===''&&r[5]==='')).toBe(true);
 expect(copy.text).toContain('SYNTHETIC / DEMO');expect(copy.text).toContain('партии, привезённые после даты среза');expect(copy.text).not.toContain('98765');
 expect(copy.dateLine).toBe('');expect(copy.newRows).toEqual(['','','','']);expect(copy.appStyle).toBe('none');expect(copy.tableHead).toBe('table-header-group');
 expect(state.gets).toBe(1);expect(state.writes).toEqual([]);await expect(page.getByTestId('stock-count-paper')).toHaveCount(0);
});

test('empty, oversized, failed and mixed provenance responses never become a printable sheet',async({page})=>{
 const {state,button}=await inventory(page,{real:true});
 for(const [mode,notice] of [
  ['empty','В срезе за выбранную дату нет записанных партий.'],['large','В срезе больше 1000 партий. Полный лист подготовить не удалось.'],
  ['failure','Не удалось подготовить лист. Попробуйте ещё раз.'],['foreign','Не удалось подтвердить полный список партий и его источник.'],
  ['incomplete','Не удалось подтвердить полный список партий и его источник.'],['duplicate','Не удалось подтвердить полный список партий и его источник.'],
  ['wrong-source','Не удалось подтвердить полный список партий и его источник.'],
 ] as const){
  state.mode=mode;await button.click();await expect(page.locator('.stock-count-sheet-action')).toContainText(notice);await expect(button).toBeEnabled();
 }
 expect(await captures(page)).toEqual([]);expect(state.writes).toEqual([]);
 state.mode='lots';await button.click();await expect.poll(async()=>(await captures(page)).length).toBe(1);
 expect((await captures(page))[0].text).toContain('REAL / TEST');
 expect((await captures(page))[0].text).toContain('fixture-source / stock-v1');
});

test('Kazakh branch changes close a prepared copy when the print dialog omits afterprint',async({page})=>{
 const {state,button}=await inventory(page,{lang:'kk',real:true,hold:true});
 await button.click();await expect.poll(async()=>(await captures(page)).length).toBe(1);
 await expect(button).toBeDisabled();expect((await captures(page))[0].text).toContain('Нақты санақ күні');
 expect((await captures(page))[0].text).toContain('Жасанды сынақ деректері.');
 await page.locator('.cabinet-switch select').selectOption('002');await expect(page.getByTestId('stock-count-paper')).toHaveCount(0);
 await expect(button).toBeEnabled();await button.click();await expect.poll(async()=>(await captures(page)).length).toBe(2);
 expect((await captures(page))[1].text).toContain('Қойма-002');await page.getByRole('button',{name:'Баспа нұсқасын жабу'}).click();
 await expect(page.getByTestId('stock-count-paper')).toHaveCount(0);expect(state.writes).toEqual([]);
});
