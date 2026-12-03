import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';
import {procurementQuantity} from '../../apps/web/src/procurementShortage';

test('saved shortage quantities retain the strict engine threshold and their visible precision',()=>{
 for(const value of ['0','9.9999999999e-7','0.000001','1.0000000e-6'])expect(procurementQuantity(value)?.aboveTolerance).toBe(false);
 const tiny=procurementQuantity('1.00000000000000000000000001e-6');
 expect(tiny).toMatchObject({aboveTolerance:true,label:'0,00000100000000000000000000000001'});
 expect(tiny?.key).toBe(procurementQuantity('0.00000100000000000000000000000001')?.key);
 expect(procurementQuantity('2e310')).toMatchObject({aboveTolerance:true,label:'2e310'});
 expect(procurementQuantity('1.23349999999999999999999')?.label).toBe('1,233');
 expect(procurementQuantity('1.2335')?.label).toBe('1,234');
});

const contextFor=(branch:string)=>({data_origin:'REAL',usage_mode:'TEST',currency:'KZT',timezone:'Asia/Qyzylorda',
 source:{branch_id:branch,source_id:'test-lead-times',mapping_version:'v1',purpose:'test_fixture',version:1}});
const plan={id:'saved-01',branch_id:'B-1',forecast_id:'forecast-01',version:3,status:'approved',...contextFor('B-1'),
 target_date:'2024-03-01',budget:'1000',total_cost:'0',remaining_budget:'1000',lines:[],strategy:'point',
 constraints_valid:true,input_freshness:'changed',shortage_count:4,
 requirements:[{ingredient_id:'001',ingredient_name:'Мука',unit:'kg',shortage_qty:'2.750'},
  {ingredient_id:'002',ingredient_name:'Масло',unit:'L',shortage_qty:'0.5'},
  {ingredient_id:'003',ingredient_name:'Ровно порог',unit:'L',shortage_qty:'0.000001'},
  {ingredient_id:'004',ingredient_name:'Гвоздика',unit:'kg',shortage_qty:'1.001e-6'},
  {ingredient_id:'005',ingredient_name:'Большая величина',unit:'L',shortage_qty:'2e55'}],
 excluded_offers:[{ingredient_id:'001',supplier_id:'0001',reason:'lead_time'},
  {ingredient_id:'001',supplier_id:'0002',reason:'lead_time'},{ingredient_id:'002',supplier_id:'007',reason:'lead_time'},
  {ingredient_id:'002',supplier_id:'008',reason:'lead_time'},
  {ingredient_id:'003',supplier_id:'0001',reason:'lead_time'}]};
const item={ingredient_id:'001',ingredient_name:'Мука',unit:'kg',shortage_qty:'2.75',supplier_id:'0001',supplier_name:'Склад',
 lead_time_days:1,order_by_date:'2024-02-29'};
const ready={plan_id:plan.id,plan_version:plan.version,forecast_id:plan.forecast_id,branch_id:plan.branch_id,target_date:plan.target_date,
 ...contextFor(plan.branch_id),method:'frozen_offer_lead_days_v1',status:'ready',reason:null,
 items:[item,{...item,supplier_id:'0002',lead_time_days:4,order_by_date:'2024-02-26'},
  {...item,supplier_id:'007',supplier_name:null,ingredient_id:'002',ingredient_name:null,unit:'L',shortage_qty:'0.5',lead_time_days:1000000000,order_by_date:null},
  {...item,supplier_id:'008',supplier_name:null,ingredient_id:'002',ingredient_name:null,unit:'L',shortage_qty:'0.5',lead_time_days:1e64,order_by_date:null}]};
const otherPlan={...plan,...contextFor('B-2'),id:'saved-02',branch_id:'B-2',target_date:'2026-01-01'};
const panel=(page:Page)=>page.locator('.procurement-lead-times');
const expand=(page:Page)=>panel(page).locator('summary').click();
async function setup(page:Page,getAnswer:()=>Promise<unknown>|unknown,lang:'kk'|'ru'='ru',answered?:()=>void){
 const state=fixture('analyst');
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 await page.setViewportSize({width:390,height:844});
 await install(page,state,async(route,req)=>{
  if(req.path==='/settings'){
   const branch=new URL(route.request().url()).searchParams.get('branch_id')||plan.branch_id;
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Кафе',data_policy:'real_only',status:'active',currency:'KZT',timezone:'Asia/Qyzylorda'},
    onboarding:{branch_count:2,data_policy:'real_only'},data_context:{version:1,mode:'real_business',...contextFor(branch),branch_id:branch,
     history_start:'2024-01-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',
     inventory_dates:['2026-01-01'],dates_editable:true,operations_enabled:true,business_date:'2026-01-01'}}});return true;
  }
  if(req.path==='/plans/'+plan.id){await route.fulfill({json:plan});return true}
  if(req.path==='/plans/'+plan.id+'/lead-time-options'){
   expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({});
   try{await route.fulfill({json:await getAnswer()})}finally{answered?.()}return true;
  }
  if(req.path==='/plans'&&new URL(route.request().url()).searchParams.get('branch_id')===otherPlan.branch_id){
   await route.fulfill({json:{items:[otherPlan],total:1,next_cursor:null}});return true;
  }
  if(req.path==='/plans/'+otherPlan.id){await route.fulfill({json:otherPlan});return true}
  if(req.path==='/plans/'+otherPlan.id+'/lead-time-options'){
   await route.fulfill({json:{...ready,...contextFor(otherPlan.branch_id),plan_id:otherPlan.id,branch_id:otherPlan.branch_id,target_date:otherPlan.target_date,items:[]}});return true;
  }
  return false;
 });
 await page.goto('/procurement/'+plan.id);
 return state;
}

test('analyst reads historical offer-specific calendar dates on mobile only after expanding the shortage',async({page})=>{
 const state=await setup(page,()=>ready);
 await expect(panel(page).locator('summary')).toHaveText('Какие предложения требовали раннего заказа?');
 expect(state.requests.filter(r=>r.path.endsWith('/lead-time-options'))).toHaveLength(0);
 const shortages=page.getByRole('region',{name:'Чего не хватит',exact:true}).locator(':scope>ul>li');
 await expect(shortages).toHaveCount(4);
 await expect(shortages.filter({hasText:'Ровно порог'})).toHaveCount(0);
 await expect(shortages.filter({hasText:'Гвоздика'})).toContainText('0,000001001 kg');
 await expect(shortages.filter({hasText:'Большая величина'})).toContainText('2e55 L');
 await panel(page).locator('summary').focus();await page.keyboard.press('Enter');
 await expect(panel(page)).toHaveJSProperty('open',true);
 const flour=panel(page).getByRole('table',{name:'Мука'}),oil=panel(page).getByRole('table',{name:'002'});
 await expect(flour.getByRole('row',{name:/0001/})).toContainText('29.02.2024');
 await expect(flour.getByRole('row',{name:/0002/})).toContainText('26.02.2024');
 const billion=oil.getByRole('row').filter({has:page.getByRole('rowheader',{name:'007',exact:true})});
 await expect(billion).toContainText('1000000000');await expect(billion).toContainText('За пределами календаря');
 await expect(oil.getByRole('row').filter({has:page.getByRole('rowheader',{name:'008',exact:true})})).toContainText('Более 9 007 199 254 740 991');
 await expect(panel(page)).toContainText('Не хватает 2,75 кг');await expect(panel(page)).toContainText('Не хватает 0,5 л');
 await expect(panel(page)).toContainText('календарных днях');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('an unavailable archive is distinct from a checked empty result and a substituted response',async({page})=>{
 let reply:unknown={...ready,items:[]};
 const state=await setup(page,()=>reply,'kk');
 await expand(page);await expect(panel(page)).toContainText('қолжетімді қаптамалары бар ұсыныс сақталмаған');
 for(const [next,expected] of [
  [{...ready,status:'unavailable',reason:'snapshot_unavailable',items:[]},'бастапқы ұсыныстары толық сақталмаған'],
  [{...ready,plan_version:2},'сәйкес келмеді'],
  [{...ready,branch_id:'B-2'},'сәйкес келмеді'],
  [{...ready,source:{...ready.source,mapping_version:'other'}},'сәйкес келмеді'],
  [{...ready,items:[{...item,order_by_date:'2024-02-28'}]},'сәйкес келмеді'],
  [{...ready,items:[{...item,lead_time_days:1e64}]},'сәйкес келмеді'],
  [{...ready,items:[{...item,lead_time_days:1.5}]},'сәйкес келмеді'],
  [{...ready,items:[{...item,supplier_id:'another'}]},'сәйкес келмеді'],
  [{...ready,items:[{...item,ingredient_id:'003',unit:'L',shortage_qty:'0.000001'}]},'сәйкес келмеді'],
 ] as const){
  await expand(page);await expect(panel(page).getByRole('status')).toHaveCount(0);reply=next;await expand(page);
  await expect(panel(page).getByRole('status')).toContainText(expected);await expect(panel(page).getByRole('table')).toHaveCount(0);
 }
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('switching branch while the calendar is loading discards the response from the old purchase',async({page})=>{
 let finish!:()=>void,answered!:()=>void;
 const pending=new Promise<void>(resolve=>{finish=resolve});
 const delivered=new Promise<void>(resolve=>{answered=resolve});
 const state=await setup(page,async()=>{await pending;return ready},'ru',answered);
 const requested=page.waitForRequest(req=>new URL(req.url()).pathname.endsWith('/lead-time-options'));
 await expand(page);await requested;
 const selector=page.locator('.cabinet-switch select');
 try{
  await selector.selectOption('B-2');
  await expect(page).toHaveURL(/\/procurement$/);
  await expect(selector).toHaveValue('B-2');
  await page.getByRole('button',{name:'Открыть закупку дня'}).click();
  await expect(page).toHaveURL(new RegExp('/procurement/'+otherPlan.id+'$'));
  await expand(page);await expect(panel(page)).toContainText('в расчёте нет предложений');
 }finally{finish()}
 await delivered;
 await expect(panel(page).getByRole('table')).toHaveCount(0);
 await expect(panel(page)).toContainText('в расчёте нет предложений');
 expect(state.requests.filter(r=>r.path.endsWith('/lead-time-options'))).toHaveLength(2);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
