import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const target='2026-01-01';
const order={plan_id:'P-01',plan_version:3,supplier_id:'mill',supplier_name:'Мельница',target_date:target};
const direct='/inventory?task=orders&branch_id=B-1&receipt_plan=P-01&receipt_version=3&receipt_supplier=mill';
const receiptPanel=(page:Page)=>page.getByTestId('receipt-discrepancy');
function model(){
 const flour={ingredient_id:'I-1',ingredient_name:'Мука',unit:'kg',extra_item:false,ordered_qty:'10',received_qty:'2.000000001',
  short_qty:'7.999999999',excess_qty:'0',unpriced_qty:'1',known_cost_kzt:'10.00000001',actual_cost_kzt:null};
 const oil={ingredient_id:'I-2',ingredient_name:'Масло',unit:'L',extra_item:true,ordered_qty:'0',received_qty:'0.125',
  short_qty:'0',excess_qty:'0.125',unpriced_qty:'0',known_cost_kzt:'0',actual_cost_kzt:'0'};
 const doc=(id:string)=>({movement_id:'M'+id,supplier_invoice_number:'000'+id,source_reference:'INTERNAL-'+id,
  business_date:target,status:'active',reversal_id:null,reversal_reference:null,reversal_date:null});
 const activeA={...doc('1'),lines:[{ingredient_id:'I-1',lot_id:'L1',unit:'kg',qty:'1.000000001',unit_cost_kzt:'10.00'}]};
 const activeB={...doc('2'),lines:[{ingredient_id:'I-1',lot_id:'L1',unit:'kg',qty:'1',unit_cost_kzt:null},
  {ingredient_id:'I-2',lot_id:'O2',unit:'L',qty:'0.125',unit_cost_kzt:'0.00'}]};
 const reversed={...doc('3'),status:'reversed',reversal_id:'R1',reversal_reference:'REV-6',reversal_date:target,
  lines:[{ingredient_id:'I-1',lot_id:'L3',unit:'kg',qty:'8',unit_cost_kzt:'20.00'}]};
 return {branch_id:'B-1',as_of:target,order,public_context:origin,rows:[flour,oil],receipts:[activeA,activeB,reversed],
  totals:{known_cost_kzt:'10.00000001',actual_cost_kzt:null,unpriced_line_count:1}};
}

async function mount(page:Page,lang:'ru'|'kk',change?:(report:Record<string,any>)=>void){
 const state=fixture('analyst');
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 await install(page,state,async(route,req)=>{
  if(req.path!=='/stock/order-reconciliation')return false;
  const report=model();change?.(report);
  await route.fulfill({json:report});return true;
 });
 await page.goto(direct);
 return state;
}

test('акт сверяет одинаковые ингредиенты в разных накладных, сохраняет девять знаков, сторно и отдельный литраж',async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
  writeText:async(value:string)=>{document.body.dataset.copied=value}
 }}));
 const state=await mount(page,'ru'),panel=receiptPanel(page);
 await panel.getByRole('button',{name:'Лист расхождений по заявке'}).click();
 const field=panel.getByRole('textbox',{name:'Текст сверки'}),message=await field.inputValue();
 expect(message).toContain('Сверено на дату · 01.01.2026');
 expect(message).toContain('Лист расхождений по заявке P-01 · v3');
 expect(message).toContain('Поставщик · Мельница [mill]');expect(message).toContain('SYNTHETIC / DEMO');
 expect(message).toContain('Осталось получить\nМука [I-1] — 7,999999999 кг');
 expect(message).toContain('Принято сверх заявки\nМасло [I-2] — 0,125 л (вне заявки)');
 expect(message).toContain('Количество без цены в накладных\nМука [I-1] — 1 кг');
 expect(message).toContain('Полная стоимость по связанным приходам неизвестна.');
 expect(message).toContain('Сумма строк с известной ценой · 10,00000001 ₸');
 expect(message).toContain('0003 · 01.01.2026 · сторно REV-6 · 01.01.2026');
 expect(message).not.toContain('INTERNAL-');
 await expect(field).toHaveJSProperty('readOnly',true);
 expect(await page.locator('body').getAttribute('data-copied')).toBeNull();
 await panel.getByRole('button',{name:'Скопировать лист'}).click();
 await expect(panel.getByRole('status')).toHaveText('Лист скопирован.');
 expect(await page.locator('body').getAttribute('data-copied')).toBe(message);
 await page.getByTitle('Переключить язык').click();
 await expect(panel.getByRole('button',{name:'Өтінім бойынша айырмалар'})).toHaveAttribute('aria-expanded','false');
 await expect(panel.getByRole('textbox')).toHaveCount(0);await expect(panel.getByRole('status')).toHaveCount(0);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('полностью полученная бесплатная поставка подтверждается по связанным приходам, на телефоне есть ручная копия',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:undefined}));
 const state=await mount(page,'kk',r=>{
  r.receipts=[r.receipts[0]];r.receipts[0].lines[0].unit_cost_kzt='0.00';
  r.rows=[{...r.rows[0],ordered_qty:'1.000000001',received_qty:'1.000000001',short_qty:'0',unpriced_qty:'0',known_cost_kzt:'0',actual_cost_kzt:'0'}];
  r.totals={known_cost_kzt:'0',actual_cost_kzt:'0',unpriced_line_count:0};
 });
 const panel=receiptPanel(page);await panel.getByRole('button',{name:'Өтінім бойынша айырмалар'}).click();
 const field=panel.getByRole('textbox',{name:'Салыстыру мәтіні'}),text=await field.inputValue();
 expect(text).toContain('Байланысқан кірістердегі мөлшер өтінімге сәйкес.');
 expect(text).toContain('Жүкқұжаттардағы сома · 0 ₸');expect(text).not.toContain('толық құны белгісіз');
 await panel.getByRole('button',{name:'Парақты көшіру'}).click();
 await expect(panel.getByRole('status')).toContainText('Мәтін таңдалды');
 expect(await field.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd,el===document.activeElement])).toEqual([0,text.length,true]);
 await page.getByLabel('Бөлімше',{exact:true}).selectOption('B-2');
 await expect(receiptPanel(page)).toHaveCount(0);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('после полного сторно лист снова показывает весь заказ, без итоговой суммы и активных приходов',async({page})=>{
 await mount(page,'ru',r=>{
  r.receipts=[r.receipts[2]];
  r.rows=[{...r.rows[0],received_qty:'0',short_qty:'10',unpriced_qty:'0',known_cost_kzt:'0',actual_cost_kzt:'0'}];
  r.totals={known_cost_kzt:'0',actual_cost_kzt:'0',unpriced_line_count:0};
 });
 const panel=receiptPanel(page);
 await panel.getByRole('button',{name:'Лист расхождений по заявке'}).click();
 const message=await panel.getByRole('textbox',{name:'Текст сверки'}).inputValue();
 expect(message).toContain('Все связанные приходы сторнированы.');
 expect(message).toContain('Осталось получить\nМука [I-1] — 10 кг');expect(message).not.toContain('₸');
});

test('до первой связанной накладной листа расхождений нет',async({page})=>{
 await mount(page,'ru',r=>{r.receipts=[]});
 await expect(page.getByTestId('order-reconciliation-lines')).toBeVisible();
 await expect(receiptPanel(page)).toHaveCount(0);
});

test('повреждённая строка накладной оставляет доступной страницу без выдачи ложной сверки',async({page})=>{
 await mount(page,'ru',r=>{r.receipts[1].lines=[null]});
 await expect(page.getByRole('alert').filter({hasText:'Сверка заявки недоступна'})).toBeVisible();
 await expect(receiptPanel(page)).toHaveCount(0);
});

test('при смене даты прошлый текст и статус копирования исчезают до получения новой сверки',async({page})=>{
 const state=fixture('analyst'),last='2026-01-02';
 const source={source_id:'open-orders',mapping_version:'v1',branch_id:'B-1',purpose:'test_fixture',version:1};
 const ctx={...origin,data_origin:'REAL',usage_mode:'TEST',source};
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve});
 await install(page,state,async(route,r)=>{
  const url=new URL(route.request().url());
  if(r.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'TEST',timezone:ctx.timezone,currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:1},data_context:{...ctx,branch_id:'B-1',mode:'real_business',version:1,operations_enabled:true,
     business_date:last,target_date:last,history_start:'2025-01-01',history_end:target,forecast_origin:target,inventory_date:last,inventory_dates:[last],dates_editable:true}}});
   return true;
  }
  if(r.path!=='/stock/order-reconciliation')return false;
  const asOf=url.searchParams.get('as_of');
  if(asOf===target)await held;
  await route.fulfill({json:{...model(),as_of:asOf,public_context:ctx}});return true;
 });
 await page.goto(direct);
 const panel=receiptPanel(page);
 await panel.getByRole('button',{name:'Лист расхождений по заявке'}).click();
 await expect(panel.getByRole('textbox')).toHaveValue(/Сверено на дату · 02.01.2026/);
 await panel.getByRole('button',{name:'Скопировать лист'}).click();
 await expect(panel.getByRole('status')).toBeVisible();
 await page.getByLabel(/Сверить на дату/).fill(target);
 try{await expect(panel).toHaveCount(0)}finally{release()}
 await expect(panel.getByRole('button',{name:'Лист расхождений по заявке'})).toHaveAttribute('aria-expanded','false');
 await expect(panel.getByRole('status')).toHaveCount(0);
 await panel.getByRole('button',{name:'Лист расхождений по заявке'}).click();
 await expect(panel.getByRole('textbox')).toHaveValue(/Сверено на дату · 01.01.2026/);
 await expect(panel.getByRole('textbox')).toHaveValue(/Данные тестового режима/);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

for(const [reason,change] of Object.entries({
 'неучтённая строка накладной':(r:Record<string,any>)=>{r.receipts[0].lines[0].qty='3'},
 'подменённый остаток':(r:Record<string,any>)=>{r.rows[0].short_qty='1'},
 'повторённая накладная':(r:Record<string,any>)=>{r.receipts.push(r.receipts[0])},
 'неизвестная стоимость заменена нулём':(r:Record<string,any>)=>{r.totals.actual_cost_kzt='0'},
 'сторно позже даты среза':(r:Record<string,any>)=>{r.receipts[2].reversal_date='2026-01-02'},
})){
 test('лист недоступен, если '+reason,async({page})=>{
  await mount(page,'ru',change);
  const panel=receiptPanel(page);await panel.getByRole('button',{name:'Лист расхождений по заявке'}).click();
  await expect(panel.getByRole('alert')).toContainText('Не удалось подтвердить данные');
  await expect(panel.getByRole('textbox')).toHaveCount(0);await expect(panel.getByRole('button',{name:'Скопировать лист'})).toHaveCount(0);
 });
}
