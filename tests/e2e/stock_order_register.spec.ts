import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const date='2026-01-01';
const order={plan_id:'PLAN-08',plan_version:3,supplier_id:'mill',supplier_name:'Мельница',target_date:date};
const waiting={...order,status:'no_linked_receipts',active_receipt_count:0,reversed_receipt_count:1,
 ordered_line_count:2,open_line_count:2,extra_line_count:0,remaining:{kg:'2.000000001',L:'0.4'}};
const covered={...waiting,supplier_id:'milk',supplier_name:'Молочный завод',status:'covered',open_line_count:0,
 active_receipt_count:2,reversed_receipt_count:0,remaining:{kg:'0',L:'0'}};
const scope={source_id:'current-register',mapping_version:'v2',branch_id:'B-1',purpose:'test_fixture',version:1};
const source={...origin,data_origin:'REAL',usage_mode:'TEST',source:scope};
const coverage={complete:true,limit_reached:false,unverified_plans:0,unverified_orders:0};
type ApiRow=Record<string,any>;

async function setup(page:Page,options:{role?:string;language?:string;real?:boolean;
 change?:(report:ApiRow)=>ApiRow;detailSource?:ApiRow;empty?:boolean}={}){
 const state=fixture(options.role||'warehouse'),requests:URL[]=[];
 const publicContext=options.real?source:origin;
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.language||'ru');
 await install(page,state,async(route,req)=>{
  const url=new URL(route.request().url()),branch=url.searchParams.get('branch_id')||'B-1';
  if(options.real&&req.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Источники склада',timezone:source.timezone,currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:1},data_context:{...source,branch_id:branch,mode:'real_business',version:1,operations_enabled:true,
    business_date:date,target_date:date,history_start:'2025-01-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',inventory_date:date,inventory_dates:[date],dates_editable:true}}});
   return true;
  }
  if(req.path==='/stock/order-receipt-register'){
   requests.push(url);
   const days=Number(url.searchParams.get('days')),asOf=url.searchParams.get('as_of')!;
   const dateFrom=new Date(Date.parse(asOf+'T00:00:00Z')-(days-1)*86400000).toISOString().slice(0,10);
   const data={branch_id:branch,as_of:asOf,date_from:dateFrom,days,public_context:publicContext,coverage,
    items:branch==='B-1'&&!options.empty?[waiting,covered]:[]};
   await route.fulfill({json:options.change?options.change(data):data});return true;
  }
  if(req.path==='/stock/order-reconciliation'){
   requests.push(url);
   const chosen=url.searchParams.get('supplier_id')==='milk'?covered:waiting;
   await route.fulfill({json:{branch_id:branch,as_of:url.searchParams.get('as_of'),order:chosen,public_context:options.detailSource||publicContext,
    receipts:[{movement_id:'INV-1',source_reference:'INTERNAL-1',supplier_invoice_number:'00042/А',status:'reversed',business_date:date,reversal_date:date}],
    rows:[{ingredient_id:'I-1',ingredient_name:'Мука',unit:'kg',ordered_qty:'2.000000001',received_qty:'0',short_qty:'2.000000001',excess_qty:'0'},
     {ingredient_id:'I-2',ingredient_name:'Масло',unit:'L',ordered_qty:'0.4',received_qty:'0',short_qty:'0.4',excess_qty:'0'}],
    totals:{known_cost_kzt:'0',actual_cost_kzt:'0',unpriced_line_count:0}}});return true;
  }
  return false;
 });
 return {state,requests};
}
const register=(page:Page)=>page.getByTestId('stock-order-register');

test('receiving opens the register on request, keeps kg and L separate and attaches exactly the chosen supplier',async({page})=>{
 const {state,requests}=await setup(page);
 await page.goto('/inventory?task=receipt');
 await expect(page.getByRole('button',{name:'Выбрать утверждённую заявку'})).toBeVisible();
 expect(requests).toHaveLength(0);
 await page.getByRole('button',{name:'Выбрать утверждённую заявку'}).click();
 const panel=register(page),row=panel.getByRole('row').filter({hasText:'Мельница'});
 await expect(page.getByLabel(/Сверить на дату/)).toBeDisabled();
 await expect(page.getByLabel(/Сверить на дату/)).toHaveValue(date);
 await expect(row.locator('td').nth(1)).toHaveText('2,000000001');await expect(row.locator('td').nth(2)).toHaveText('0,4');
 await expect(row).toContainText('Сторно · 1');await expect(panel.getByText('Молочный завод')).toHaveCount(0);
 await panel.getByLabel('Период заявок').selectOption('14');await expect(panel).toContainText('19.12.2025');
 await panel.getByLabel('Поставщик или номер заявки').fill('мель');
 await row.getByRole('button',{name:/Сверить заявку/}).click();
 const detail=page.getByTestId('order-reconciliation');
 await expect(detail.getByRole('heading')).toContainText('Мельница');
 await detail.locator('summary').filter({hasText:'Связанные накладные'}).click();
 await expect(detail).toContainText('00042/А');await expect(detail).not.toContainText('INTERNAL-1');
 const request=requests.find(u=>u.pathname.endsWith('/order-reconciliation'))!;
 expect(Object.fromEntries(request.searchParams)).toMatchObject({branch_id:'B-1',as_of:date,plan_id:'PLAN-08',plan_version:'3',supplier_id:'mill'});
 await page.getByRole('button',{name:'Вернуться к списку заявок'}).click();
 await expect(panel.getByLabel('Период заявок')).toHaveValue('14');
 await expect(panel.getByLabel('Поставщик или номер заявки')).toHaveValue('мель');
 await row.getByRole('button').click();await page.getByTestId('attach-stock-order').click();
 await expect(page.getByTestId('attached-stock-order')).toContainText('PLAN-08');
 await expect(page.locator('#stock-document').getByLabel('Количество 1',{exact:true})).toHaveValue('');
 expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});

test('warehouse may filter covered requests, choose a different branch, and see incomplete inspection in Kazakh',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {state}=await setup(page,{language:'kk',change:data=>({...data,coverage:{complete:false,limit_reached:true,unverified_plans:1,unverified_orders:2}})});
 await page.goto('/inventory?task=orders');
 const panel=register(page);
 await expect(panel).toContainText('Деректердің бір бөлігі ғана тексерілді');
 await expect(panel).toContainText('Тексерілмеген өтінімдер — 2');
 await panel.getByLabel('Көрсету').selectOption('all');
 await expect(panel.getByRole('row').filter({hasText:'Молочный завод'})).toContainText('Мөлшері толық тіркелген');
 await expect(panel.getByRole('row').filter({hasText:'Молочный завод'})).toContainText('Қолданыстағы кірістер · 2');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
 await page.getByLabel('Бөлімше',{exact:true}).selectOption('B-2');
 await expect(panel.getByText('Мельница',{exact:true})).toHaveCount(0);
 await expect(panel).toContainText('Тексерілген өтінімдер әзірге жоқ');
 expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});

const inconsistent={
 'wrong source':(r:ApiRow)=>({...r,public_context:{...source,source:{...scope,mapping_version:'v1'}}}),
 'mixed date':(r:ApiRow)=>({...r,items:[{...waiting,target_date:'2025-08-02'}]}),
 'invalid zero remainder':(r:ApiRow)=>({...r,items:[{...waiting,remaining:{kg:'0',L:'0'}}]}),
 'unverified complete':(r:ApiRow)=>({...r,coverage:{...coverage,unverified_plans:1}}),
};
for(const [condition,change] of Object.entries(inconsistent)){
 test('register withholds unsupported order status for '+condition,async({page})=>{
  const {state}=await setup(page,{real:true,change});
  await page.goto('/inventory?task=orders');
  const panel=register(page);await expect(panel.getByRole('alert')).toContainText('Не удалось проверить остаток по заявкам');
  await expect(panel.getByRole('table')).toHaveCount(0);
  expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
 });
}

test('an older source with the same approved key cannot open its receiving form',async({page})=>{
 const {state}=await setup(page,{real:true,detailSource:{...source,source:{...scope,mapping_version:'previous'}}});
 await page.goto('/inventory?task=orders');
 await expect(page.getByLabel(/Сверить на дату/)).toBeEnabled();
 await register(page).getByRole('button',{name:/Сверить заявку Мельница/}).click();
 await expect(page.getByText('Сверка заявки недоступна.')).toBeVisible();
 await expect(page.getByTestId('attach-stock-order')).toHaveCount(0);
 expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});
