import {expect,test,type Page} from '@playwright/test';
import {confirm,doc,fixture,install,origin,preview,receipt,task} from './stockLedgerFixture';

const order={plan_id:'PLAN-A',plan_version:2,supplier_id:'S-A',supplier_name:'Поставщик А',target_date:'2026-01-01'};
const direct='/inventory?task=receipt&branch_id=B-1&receipt_plan=PLAN-A&receipt_version=2&receipt_supplier=S-A';
const partialFlour={ingredient_id:'I-1',unit:'kg',ordered_qty:'10',received_qty:'2.000000001',short_qty:'7.999999999',excess_qty:'0',extra_item:false};
const partialOil={ingredient_id:'I-2',unit:'L',ordered_qty:'4.6',received_qty:'4',short_qty:'0.6',excess_qty:'0',extra_item:false};
async function setup(page:Page,role='warehouse',mismatch=false,reconciliationRows?:Record<string,unknown>[]){
 const state=fixture(role);
 await install(page,state,async(route,r)=>{
  const u=new URL(route.request().url());
  if(r.path==='/stock/receivable-orders'){
   const next=u.searchParams.get('cursor')==='opaque-token';
   await route.fulfill({json:{branch_id:'B-1',business_date:u.searchParams.get('business_date'),public_context:origin,items:next?[order]:[],next_cursor:next?null:'opaque-token'}});return true;
  }
  if(r.path==='/stock/order-reconciliation'){
   const receipts=state.movements.filter(row=>row.purchase_order?.plan_id===order.plan_id);
   await route.fulfill({json:{branch_id:'B-1',as_of:u.searchParams.get('as_of'),order,public_context:origin,
    rows:reconciliationRows??[{ingredient_id:'I-1',ingredient_name:'Flour fixture',unit:'kg',ordered_qty:'10',received_qty:receipts.length?'2.000000001':'0',short_qty:receipts.length?'7.999999999':'10',excess_qty:'0',extra_item:false}],
    receipts:receipts.map(row=>({movement_id:row.id,business_date:row.business_date,source_reference:row.source_reference,supplier_invoice_number:row.supplier_invoice_number,status:'active'})),
    totals:{known_cost_kzt:'0',actual_cost_kzt:receipts.length?null:'0',unpriced_line_count:receipts.length?1:0}}});return true;
  }
  if(r.path==='/stock/movements/preview'&&r.body.purchase_order){
   await route.fulfill({json:{operation:'movement',receipt_basis:r.body.receipt_basis,supplier_name:order.supplier_name,
    source_reference:r.body.supplier_invoice_number?'FIXTURE-INTERNAL':r.body.source_reference,supplier_invoice_number:r.body.supplier_invoice_number,
    purchase_order:{...order,plan_version:mismatch?3:2},order_warnings:r.body.lines.filter((x:any)=>x.ingredient_id==='I-2').map((x:any)=>({code:'ORDER_EXTRA_ITEM',ingredient_id:x.ingredient_id,unit:x.unit})),
    preview_fingerprint:'e'.repeat(64),entries:r.body.lines.map((line:any)=>({...line,quantity_delta:line.quantity})),balances_before:[],balances_after:[]}});return true;
  }
  return false;
 });
 return state;
}

test('кладовщик переносит остатки, отмечает полученное и вручную подтверждает фактическую накладную',async({page})=>{
 const rows=[partialFlour,partialOil,
  {...partialFlour,ingredient_id:'fully-received',received_qty:'10',short_qty:'0'},
  {...partialOil,ingredient_id:'extra',extra_item:true,ordered_qty:'0',short_qty:'0',excess_qty:'4'}];
 const state=await setup(page,'warehouse',false,rows);
 await page.goto(direct);
 await page.getByTestId('prepare-outstanding-lines').click();
 const form=doc(page),first=form.locator('#stock-line-0'),second=form.locator('#stock-line-1');
 await expect(form.locator('.stock-line')).toHaveCount(2);
 await expect(form.getByLabel('Ингредиент 1',{exact:true})).toHaveValue('I-1');
 await expect(form.getByLabel('Ингредиент 2',{exact:true})).toHaveValue('I-2');
 for(const n of [1,2]){
  await expect(form.getByLabel('Мөлшер '+n,{exact:true})).toHaveValue('');
  await expect(form.getByLabel('Партия '+n,{exact:true})).toHaveValue('');
  await expect(form.getByLabel('Жарамдылық мерзімі '+n,{exact:true})).toHaveValue('');
 }
 await expect(first.getByRole('button',{name:/7,999999999 kg/})).toBeVisible();
 await expect(second.getByRole('button',{name:/0,6 L/})).toBeVisible();
 await first.getByRole('button',{name:/7,999999999 kg/}).click();
 await expect(form.getByLabel('Мөлшер 1',{exact:true})).toHaveValue('7.999999999');
 await form.getByLabel('Мөлшер 2',{exact:true}).fill('0.25');
 for(const n of [1,2]){
  await form.getByLabel('Партия '+n,{exact:true}).fill('AF-'+n);
  await form.getByLabel('Жарамдылық мерзімі '+n,{exact:true}).fill('2026-01-31');
 }
 await form.getByLabel('Бастапқы құжат нөмірі',{exact:true}).fill('ACTUAL-01');
 await form.getByLabel('Құжаттың себебі',{exact:true}).fill('Checked actual delivery');
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
 await preview(page);
 expect(state.postCount).toBe(0);
 await confirm(page);
 await expect(page.getByTestId('attached-stock-order')).toHaveCount(0);
 await expect(page.getByTestId('order-reconciliation-lines')).toBeVisible();
 expect(state.movements[0].lines).toEqual([
  {ingredient_id:'I-1',unit:'kg',quantity:'7.999999999',lot_id:'AF-1',expiry_date:'2026-01-31'},
  {ingredient_id:'I-2',unit:'L',quantity:'0.25',lot_id:'AF-2',expiry_date:'2026-01-31'}]);
 expect(state.movements[0].purchase_order).toEqual({plan_id:'PLAN-A',plan_version:2,supplier_id:'S-A'});
});

test('сверка остатков защищает начатый документ и скрывает подсказку для другой даты или нескольких партий',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 const state=await setup(page,'warehouse',false,[partialFlour]);
 await page.goto(direct);
 const form=doc(page),prepare=page.getByTestId('prepare-outstanding-lines');
 const reason=form.getByLabel('Причина документа',{exact:true});
 await reason.fill('Введено раньше');await expect(prepare).toBeDisabled();
 await expect(reason).toHaveValue('Введено раньше');
 await reason.fill('');await prepare.click();
 const suggested=form.getByRole('button',{name:'Принят весь остаток · 7,999999999 kg'});
 await expect(suggested).toBeVisible();
 const day=form.locator('input[type="date"]').first();
 await day.fill('2026-01-02');await expect(suggested).toHaveCount(0);
 await day.fill(order.target_date);await expect(suggested).toBeVisible();
 await form.locator('button').filter({hasText:'Добавить строку'}).click();
 await form.getByLabel('Ингредиент 2',{exact:true}).selectOption('I-1');
 await expect(suggested).toHaveCount(0);
 await expect(prepare).toBeDisabled();
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

for(const rows of [
 [{...partialFlour,short_qty:'10'}],
 [partialFlour,{...partialOil,unit:'kg'}],
 [partialFlour,partialFlour],
 [{...partialFlour,received_qty:'10',short_qty:'0'}]
]){
 test('нет автозаполнения для неверной или уже закрытой позиции '+JSON.stringify(rows.map(r=>[r.ingredient_id,r.unit,r.short_qty])),async({page})=>{
  await setup(page,'warehouse',false,rows);
  await page.goto(direct);await expect(page.getByTestId('order-reconciliation')).toBeVisible();
  await expect(page.getByTestId('prepare-outstanding-lines')).toHaveCount(0);
 });
}

test('Кладовщик выбирает заявку, сверяет частичную поставку и явно проводит фактическую накладную',async({page})=>{
 const state=await setup(page);
 await page.goto('/inventory');await task(page,'receipt');
 await expect(doc(page).getByLabel('Кіріс негізі')).toBeVisible();
 expect(state.requests.some(x=>x.path==='/stock/receivable-orders')).toBe(false);
 await task(page,'orders');await page.getByRole('button',{name:'Бұрынғы өтінімдерді іздеу'}).click();
 await page.getByRole('button',{name:'Келесі өтінімдер'}).click();
 await page.getByTestId('stock-order-select').selectOption({index:1});
 await expect(page.getByTestId('order-reconciliation-lines').locator('tbody tr')).toContainText('10');
 await page.getByTestId('attach-stock-order').click();
 await expect(doc(page).getByLabel('Кіріс негізі')).toHaveValue('external_invoice');
 await expect(doc(page).getByLabel('Мөлшер 1',{exact:true})).toHaveValue('');
 await expect(doc(page).getByLabel('Бастапқы құжат нөмірі',{exact:true})).toHaveValue('');
 expect(state.postCount).toBe(0);
 await receipt(page);await preview(page);
 const estimate=page.getByTestId('preview-purchase-order');
 await expect(estimate.locator('tbody tr')).toHaveText('Flour fixturekg102.0000000017.9999999990');
 await confirm(page);await expect(page.getByTestId('order-reconciliation-lines').locator('tbody tr')).toHaveText('Flour fixturekg102.0000000017.9999999990');
 await expect(page.getByTestId('order-reconciliation')).toContainText('Толық құны белгісіз');
 expect(state.movements[0].purchase_order).toEqual({plan_id:'PLAN-A',plan_version:2,supplier_id:'S-A'});
 expect(state.movements[0].supplier_name).toBe(order.supplier_name);expect(state.postCount).toBe(1);
 await expect(page.getByTestId('attached-stock-order')).toHaveCount(0);
});

test('Прямая ссылка на другую страницу списка открывает сверку аналитику без формы приёмки',async({page})=>{
 const state=await setup(page,'analyst');await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto(direct);await expect(page.getByTestId('order-reconciliation')).toContainText('Действующих приходов по заявке нет');
 await expect(page.getByTestId('order-reconciliation')).toContainText('SYNTHETIC / DEMO');await expect(page.getByTestId('attach-stock-order')).toHaveCount(0);
 await expect(doc(page)).toHaveCount(0);
 await expect(page.getByTestId('prepare-outstanding-lines')).toHaveCount(0);
 await page.goto(direct.replace('branch_id=B-1','branch_id=B-2'));await expect(page.getByText('Филиал или версия в ссылке не совпадают.',{exact:false})).toBeVisible();
 await expect(page.getByTestId('order-reconciliation')).toHaveCount(0);
 expect(state.requests.filter(r=>r.path.startsWith('/plans/'))).toHaveLength(0);
});

test('Партии одного продукта сравниваются вместе, дополнительный товар в литрах отдельно',async({page})=>{
 const state=await setup(page);
 await page.goto(direct);await page.getByTestId('attach-stock-order').click();await receipt(page);
 const form=doc(page);
 for(const [n,ingredient,qty] of [[2,'I-1','8.000000001'],[3,'I-2','0.35']] as const){
  await form.getByRole('button',{name:'Жол қосу'}).click();
  await form.getByLabel('Ингредиент '+n,{exact:true}).selectOption(ingredient);
  await form.getByLabel('Партия '+n,{exact:true}).fill('LOT-'+n);
  await form.getByLabel('Жарамдылық мерзімі '+n,{exact:true}).fill('2026-01-31');
  await form.getByLabel('Мөлшер '+n,{exact:true}).fill(qty);
 }
 await preview(page);const comparison=page.getByTestId('preview-purchase-order');
 await expect(comparison.getByTestId('order-extra-warning')).toContainText('Oil fixture (L)');
 await expect(comparison.locator('tbody tr').nth(0).locator('td')).toHaveText(['kg','10','10.000000002','0','0.000000002']);
 await expect(comparison.locator('tbody tr').nth(1).locator('td')).toHaveText(['L','0','0.35','0','0.35']);
 expect(state.postCount).toBe(0);
});

test('Отказ при подменённой версии preview и явное отвязывание для рынка',async({page})=>{
 const state=await setup(page,'warehouse',true);await page.goto(direct);
 await page.getByTestId('attach-stock-order').click();await receipt(page);
 await doc(page).getByRole('button',{name:'Құжатты алдын ала тексеру'}).click();
 await expect(page.getByRole('alert').filter({hasText:'Тексерілген өтінім таңдалған нұсқаға сәйкес келмеді.'})).toBeVisible();
 await expect(page.getByTestId('preview-purchase-order')).toHaveCount(0);
 await doc(page).getByLabel('Кіріс негізі').selectOption('internal_market_record');await expect(page.getByTestId('attached-stock-order')).toHaveCount(0);
 await expect(doc(page).getByLabel('Мөлшер 1',{exact:true})).toHaveValue('2.000000001');
 expect(state.postCount).toBe(0);
});

for(const lang of ['ru','kk']){
 test('linked invoices show which lots were received and which delivery was reversed in '+lang,async({page})=>{
  await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
  await page.setViewportSize({width:390,height:844});
  const state=fixture('warehouse'),date='2026-01-01';
  await install(page,state,async(route,r)=>{
   if(r.path!=='/stock/order-reconciliation')return false;
   await route.fulfill({json:{branch_id:'B-1',order,as_of:date,public_context:origin,
    rows:[{ingredient_id:'I-1',ingredient_name:'Мука',unit:'kg',ordered_qty:'10',received_qty:'2.000000001',
     short_qty:'7.999999999',excess_qty:'0'}],
    totals:{actual_cost_kzt:null,known_cost_kzt:'0',unpriced_line_count:2},
    receipts:[{movement_id:'active',supplier_invoice_number:'00018/А',business_date:date,status:'active',
      lines:[{ingredient_id:'I-1',lot_id:'LOT-A',unit:'kg',qty:'1.750000000'},
       {ingredient_id:'I-1',lot_id:'LOT-B',unit:'kg',qty:'0.250000001'}]},
     {movement_id:'old',supplier_invoice_number:'00017/А',business_date:date,status:'reversed',
      reversal_reference:'REV-17',reversal_date:date,lines:[{ingredient_id:'I-1',lot_id:'LOT-C',unit:'kg',qty:'8.0'}]}]}});
   return true;
  });
  await page.goto(direct);
  const detail=page.getByTestId('order-reconciliation');
  await detail.locator('summary').filter({hasText:lang==='kk'?'Байланысқан жүкқұжаттар':'Связанные накладные'}).click();
  await detail.locator('summary').filter({hasText:'00018/А'}).click();
  const active=detail.getByRole('region',{name:/00018\/А/});
  await expect(active.locator('tbody tr').nth(0).locator('td')).toHaveText(['LOT-A','1.75 kg']);
  await expect(active.locator('tbody tr').nth(1).locator('td')).toHaveText(['LOT-B','0.250000001 kg']);
  await detail.locator('summary').filter({hasText:'00017/А'}).click();
  await expect(detail.getByText(/REV-17/)).toContainText(lang==='kk'?'қабылданған көлемнен шегерілді':'исключено из принятого');
  await expect(detail.getByRole('region',{name:/00017\/А/}).locator('tbody tr td')).toHaveText(['LOT-C','8 kg']);
  await expect(detail.getByTestId('order-reconciliation-lines').locator('tbody td')).toHaveText(['kg','10','2.000000001','7.999999999','0']);
  expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
 });
}

for(const scenario of ['full','wrong-approved-total','wrong-invoice-total','partial','partial-with-breakdown'] as const){
 test('order detail compares differently priced packs only with reconciled evidence: '+scenario,async({page})=>{
  const state=fixture('warehouse'),partial=scenario.startsWith('partial');
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await install(page,state,async(route,r)=>{
   if(r.path!=='/stock/order-reconciliation')return false;
   const approved=scenario==='wrong-approved-total'?'72':'73';
   const billed=scenario==='wrong-invoice-total'?'100':'84';
   const difference=String(Number(billed)-Number(approved));
   const breakdown=[{qty:'2',unit_cost_kzt:'11'},{qty:'3',unit_cost_kzt:'17'}];
   const compared={ingredient_id:'I-1',unit:'kg',status:partial?'order_price_unknown':'comparable',
    compared_qty:partial?'0':'5',uncovered_qty:partial?'2':'0',approved_unit_cost_kzt:null,
    approved_cost_kzt:partial?null:approved,invoice_cost_kzt:partial?null:billed,difference_kzt:partial?null:difference,
    ...(!partial?{approved_price_breakdown:breakdown}:scenario==='partial-with-breakdown'?{approved_price_breakdown:{invalid:true}}:{})};
   const actual=partial?'29':'84';
   await route.fulfill({json:{branch_id:'B-1',order,as_of:order.target_date,public_context:origin,
    rows:[{ingredient_id:'I-1',ingredient_name:'Мука',unit:'kg',extra_item:false,
     ordered_qty:'5',received_qty:partial?'2':'5',short_qty:partial?'3':'0',excess_qty:'0',unpriced_qty:'0',
     known_cost_kzt:actual,actual_cost_kzt:actual}],
    totals:{known_cost_kzt:actual,actual_cost_kzt:actual,unpriced_line_count:0},
    receipts:[{movement_id:'A',supplier_invoice_number:'002',status:'active',business_date:order.target_date}],
    price_comparison:{method:'received_quantity_at_approved_rate_v1',status:partial?'unavailable':'complete',
     approved_cost_kzt:compared.approved_cost_kzt,invoice_cost_kzt:compared.invoice_cost_kzt,difference_kzt:compared.difference_kzt,rows:[compared]}}});
   return true;
  });
  await page.goto(direct);
  const comparison=page.getByTestId('order-reconciliation').locator('.stock-price-comparison');
  await comparison.locator('summary').click();
  if(scenario==='full'){
   await expect(comparison).toContainText('Разница между накладной и заявкой +11 ₸');
   await expect(comparison).toContainText('Сопоставленный объём по ценам заявки 73 ₸ · по накладной 84 ₸');
   const row=comparison.getByRole('row').filter({hasText:'Мука'});
   await expect(row).toContainText('Полная поставка');
   await expect(row.getByRole('listitem')).toHaveText(['2 kg × 11 ₸/kg','3 kg × 17 ₸/kg']);
  }else if(scenario==='partial'){
   await expect(comparison).toContainText('Цена заявки не подтверждена');
   await expect(comparison.getByText('Полная поставка',{exact:true})).toHaveCount(0);
  }else{
   await expect(comparison.getByRole('status')).toHaveText('Данные для сравнения цен не подтверждены.');
  }
  expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
 });
}
