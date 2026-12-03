import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const path='/stock/supplier-price-comparison';
const form=(page:Page)=>page.locator('#stock-supplier-comparison-form');
const table=(page:Page)=>form(page).getByRole('region',{name:'Цены по поставщикам'});
const show=(page:Page)=>form(page).getByRole('button',{name:'Показать сравнение'});
type Report=Record<string,any>;

function item(supplier_name:string|null,value:string|null='100'){
 return {supplier_name,document_count:1,quantity:'1',priced_quantity:value===null?'0':'1',unpriced_quantity:value===null?'1':'0',
  priced_value_kzt:value,weighted_unit_cost_kzt:value,min_unit_cost_kzt:value,max_unit_cost_kzt:value,last_date:'2026-01-01',
  basis_document_counts:{external_invoice:1,internal_market_record:0,legacy:0}};
}
function example(q:URLSearchParams):Report{
 const asOf=q.get('as_of')!,days=Number(q.get('days'));
 const start=new Date(asOf+'T00:00:00Z');start.setUTCDate(start.getUTCDate()-days+1);
 const from=start.toISOString().slice(0,10);
 const a={...item('Базар'),quantity:'3',priced_quantity:'2',unpriced_quantity:'1',priced_value_kzt:'185',
  min_unit_cost_kzt:'0',max_unit_cost_kzt:'185',weighted_unit_cost_kzt:'92.5',document_count:3,
  basis_document_counts:{external_invoice:1,internal_market_record:2,legacy:0},last_date:asOf};
 const b={...item('базар','0'),last_date:asOf};
 const unnamed={...item(null,null),quantity:'4.5',unpriced_quantity:'4.5',
  basis_document_counts:{external_invoice:0,internal_market_record:0,legacy:1},last_date:asOf};
 return {branch_id:q.get('branch_id'),ingredient_id:q.get('ingredient_id'),ingredient_name:'Fixture',
  unit:q.get('ingredient_id')==='I-1'?'kg':'L',as_of:asOf,date_from:from,days,receipt_basis:q.get('receipt_basis'),
  public_context:origin,cursor:Number(q.get('cursor')),limit:25,next_cursor:null,total_groups:3,
  coverage:{status:'complete',reason:null,ledger_opening_date:'2025-10-01',covered_from:from,covered_through:asOf,unverified_documents:0,limit_reached:false},
  items:[a,b,unnamed],totals:{quantity:'8.5',priced_quantity:'3',unpriced_quantity:'5.5',priced_value_kzt:'185',
   document_count:5,last_date:asOf,max_unit_cost_kzt:'185',min_unit_cost_kzt:'0',weighted_unit_cost_kzt:'61.666666667',
   basis_document_counts:{external_invoice:2,internal_market_record:2,legacy:1}}};
}
async function setup(page:Page,modify:(r:Report,q:URLSearchParams)=>void=()=>{},options:{ru?:boolean;real?:boolean;deep?:boolean}={}){
 const state=fixture('analyst'),calls:URLSearchParams[]=[];
 const branchSource=(branch:string)=>({source_id:'catering-source',mapping_version:'v1',purpose:'test_fixture',branch_id:branch,version:1});
 if(options.ru!==false)await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,state,async(route,req)=>{
  const q=new URL(route.request().url()).searchParams;
  const branch=q.get('branch_id')||'B-1',realContext={...origin,data_origin:'REAL',usage_mode:'TEST',source:branchSource(branch)};
  if(options.real&&req.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Склад',currency:'KZT',timezone:origin.timezone,status:'active',data_policy:'real_only',provenance:'registered'},
    onboarding:{branch_count:2},data_context:{...realContext,version:1,branch_id:branch,mode:'real_business',operations_enabled:true,
     business_date:'2026-01-01',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:true}}});return true;
  }
  if(req.path==='/stock/purchase-prices'){
   await route.fulfill({json:{branch_id:branch,as_of:q.get('as_of'),items:[],next_cursor:null}});return true;
  }
  if(req.path!==path)return false;
  calls.push(q);const data=example(q);
  if(options.real)data.public_context=realContext;
  modify(data,q);await route.fulfill({json:data});return true;
 });
 await page.goto('/inventory?task=prices'+(options.deep===false?'':'&compare=suppliers'));
 return {state,calls};
}
async function selectFlour(page:Page){await form(page).getByLabel('Ингредиент для сравнения').selectOption('I-1')}

test('manager can distinguish weighted prices, a zero recorded price and an unknown vendor on a small screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {state,calls}=await setup(page,undefined,{deep:false});
 await page.getByRole('button',{name:'Сравнить поставщиков'}).click();
 await expect(show(page)).toBeDisabled();expect(calls).toHaveLength(0);
 await selectFlour(page);await expect(show(page)).toBeEnabled();expect(calls).toHaveLength(0);
 await show(page).click();
 const named=table(page).getByRole('row').filter({has:page.getByRole('rowheader',{name:'Базар',exact:true})});
 await expect(named.getByRole('cell',{name:'92,5',exact:true})).toBeVisible();
 await expect(named).toContainText('0 – 185');await expect(named).toContainText('2');
 const zero=table(page).getByRole('row').filter({has:page.getByRole('rowheader',{name:'базар',exact:true})});
 await expect(zero.getByRole('cell').first()).toHaveText('0');
 const unknown=table(page).getByRole('row').filter({has:page.getByRole('rowheader',{name:'Поставщик не указан'})});
 await expect(unknown).toContainText('Цена неизвестна');await expect(unknown).toContainText('4,5');
 await expect(form(page)).toContainText('документов 5 · с ценой 3 кг · без цены 5,5 кг');
 expect(calls.map(q=>Object.fromEntries(q))).toEqual([{branch_id:'B-1',ingredient_id:'I-1',as_of:'2026-01-01',days:'7',cursor:'0',limit:'25'}]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('explicit submission carries the date and document basis across pages without filtering to one named supplier',async({page})=>{
 const {calls}=await setup(page,(r,q)=>{
  const basis=q.get('receipt_basis')||'external_invoice',count=26;
  const rows=Array.from({length:count},(_,i)=>({...item('Источник '+String(i+1).padStart(2,'0')),last_date:r.as_of,
   basis_document_counts:{external_invoice:0,internal_market_record:0,legacy:0,[basis]:1}}));
  Object.assign(r,{total_groups:count,items:rows.slice(r.cursor,r.cursor+25),next_cursor:r.cursor===0?25:null,
   totals:{...rows[0],document_count:count,quantity:'26',priced_quantity:'26',priced_value_kzt:'2600',basis_document_counts:{external_invoice:0,internal_market_record:0,legacy:0,[basis]:count}}});
 });
 await page.getByLabel('Точное название поставщика').fill('Только для истории');await page.getByRole('button',{name:'Применить фильтр'}).click();
 await selectFlour(page);await show(page).click();await expect(table(page).getByRole('rowheader')).toHaveCount(25);
 await form(page).getByRole('button',{name:'Следующие поставщики'}).click();await expect(table(page).getByRole('rowheader')).toHaveText(['Источник 26']);
 expect(calls.at(-1)?.get('cursor')).toBe('25');
 await form(page).getByLabel('Период сравнения').selectOption('28');await expect(table(page)).toHaveCount(0);
 await page.getByLabel('По дату включительно').fill('2025-12-28');
 await page.getByRole('region',{name:'Закупочные цены',exact:true}).getByLabel('Основание прихода').selectOption('unspecified');
 await form(page).getByLabel('Ингредиент для сравнения').selectOption('I-2');expect(calls).toHaveLength(2);
 await show(page).click();await expect(table(page).getByRole('columnheader',{name:'С ценой, л'})).toBeVisible();
 expect(Object.fromEntries(calls.at(-1)!)).toEqual({branch_id:'B-1',ingredient_id:'I-2',as_of:'2025-12-28',days:'28',cursor:'0',limit:'25',receipt_basis:'legacy'});
 await page.getByLabel('Филиал',{exact:true}).selectOption('B-2');await expect(page.getByRole('rowheader',{name:'Источник 01'})).toHaveCount(0);
});

test('incomplete or unavailable periods explain coverage and never imply the full interval had no purchases',async({page})=>{
 let stage=0;await setup(page,r=>{
  if(stage===0){Object.assign(r.coverage,{status:'partial',reason:'period_before_opening',ledger_opening_date:r.as_of,covered_from:r.as_of});return}
  const reason=stage===1?'scan_limit':'ledger_missing';
  Object.assign(r,{total_groups:null,totals:null,items:[],coverage:{status:'unavailable',reason,ledger_opening_date:stage===1?'2025-10-01':null,
   limit_reached:stage===1,unverified_documents:stage===1?null:0,covered_from:null,covered_through:null}});
 });
 await selectFlour(page);await show(page).click();await expect(table(page)).toBeVisible();
 await expect(form(page).getByRole('status')).toContainText('Журнал содержит данные с 01.01.2026');
 stage++;await show(page).click();await expect(form(page).getByRole('status')).toContainText('предел проверки');await expect(table(page)).toHaveCount(0);
 stage++;await show(page).click();await expect(form(page).getByRole('status')).toContainText('складской журнал ещё не открыт');
 await expect(form(page)).not.toContainText('приходов по этим условиям нет');
});

test('mismatched branch, ingredient, dates, unit, currency, source mapping and malformed totals conceal all figures',async({page})=>{
 const edits=[(r:Report)=>{r.branch_id='B-2'},(r:Report)=>{r.ingredient_id='I-2'},(r:Report)=>{r.date_from=r.as_of},
  (r:Report)=>{r.unit='L'},(r:Report)=>{r.public_context.currency='USD'},(r:Report)=>{r.public_context.source.mapping_version='other'},
  (r:Report)=>{r.items[0].priced_quantity='300'},(r:Report)=>{r.items[0].weighted_unit_cost_kzt='50'},
  (r:Report)=>{r.items[2].weighted_unit_cost_kzt='0'}];
 let index=-1;await setup(page,r=>{if(index>=0)edits[index](r)},{real:true});
 await selectFlour(page);await show(page).click();await expect(table(page)).toBeVisible();
 for(index=0;index<edits.length;index++){
  const response=page.waitForResponse(res=>res.url().includes(path));await show(page).click();await response;
  await expect(form(page).getByRole('alert')).toContainText('Не удалось подтвердить данные');
  await expect(table(page)).toHaveCount(0);await expect(form(page)).not.toContainText('Базар');
 }
});

test('Kazakh labels and read-only comparison also work for an empty verified period',async({page})=>{
 await setup(page,r=>Object.assign(r,{items:[],total_groups:0,totals:{...item(null,null),document_count:0,
  quantity:'0',priced_quantity:'0',unpriced_quantity:'0',last_date:null,basis_document_counts:{external_invoice:0,internal_market_record:0,legacy:0}}}),{ru:false});
 await form(page).getByLabel('Салыстырылатын ингредиент').selectOption('I-1');
 await form(page).getByRole('button',{name:'Салыстыруды көрсету'}).click();await expect(form(page)).toContainText('сәйкес кірістер жоқ');
});

test('a recorded name matching the missing-supplier label remains distinct from documents with no supplier',async({page})=>{
 await setup(page,r=>{r.items[0].supplier_name='Поставщик не указан'});
 await selectFlour(page);await show(page).click();
 const named=table(page).getByRole('row').filter({has:page.getByRole('rowheader',{name:/Название из документа/})});
 const unassigned=table(page).getByRole('row').filter({has:page.getByRole('rowheader',{name:'Поставщик не указан',exact:true})});
 await expect(named.getByRole('cell').first()).toHaveText('92,5');
 await expect(unassigned.getByRole('cell').first()).toHaveText('Цена неизвестна');
});
