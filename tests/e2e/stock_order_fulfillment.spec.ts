import {expect,test,type Page} from '@playwright/test';
import {confirm,doc,fixture,install,origin,preview,receipt,task} from './stockLedgerFixture';

const order={plan_id:'PLAN-A',plan_version:2,supplier_id:'S-A',supplier_name:'Поставщик А',target_date:'2026-01-01'};
const direct='/inventory?task=receipt&branch_id=B-1&receipt_plan=PLAN-A&receipt_version=2&receipt_supplier=S-A';
async function setup(page:Page,role='warehouse',mismatch=false){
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
    rows:[{ingredient_id:'I-1',ingredient_name:'Flour fixture',unit:'kg',ordered_qty:'10',received_qty:receipts.length?'2.000000001':'0',short_qty:receipts.length?'7.999999999':'10',excess_qty:'0',extra_item:false}],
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
