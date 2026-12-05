import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

// Run with a NEW prepare_stock_e2e.py --supplier-order database, its worker and web server.
test.skip(!process.env.PREDAS_SUPPLIER_ORDER_FIXTURE,'Requires an isolated receiving fixture and worker');

test('an approved supplier order reconciles measured partial receipts, excess, extras and a reversal',async({browser,page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_SUPPLIER_ORDER_FIXTURE!,'utf8'));
 const base=new URL(test.info().project.use.baseURL as string).origin;
 const supplier=f.supplier_order.supplier_id,oil=f.supplier_order.extra_ingredient_id;
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode,f.baseline_date]).toEqual(['SYNTHETIC','DEMO','2026-01-01']);
 const scope=new URLSearchParams({branch_id:f.branch_id,business_date:f.baseline_date});
 async function login(actor:Page,email:string,password:string,role:string){
  await actor.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await actor.goto('/');
  await actor.locator('input[type=email]').fill(email);
  await actor.locator('input[type=password]').fill(password);
  await actor.getByRole('button',{name:'Войти в систему',exact:true}).click();
  await expect(actor.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  const session=await read(actor,'/session/me');
  expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id],role});
  return {Origin:base,'X-CSRF-Token':session.csrf_token as string};
 }
 async function read(actor:Page,route:string){
  const response=await actor.request.get('/api/v1'+route);
  expect(response.status(),route).toBe(200);
  return response.json();
 }
 async function post(actor:Page,headers:Record<string,string>,route:string,data:object,status=200){
  const response=await actor.request.post('/api/v1'+route,{headers,data});
  expect(response.status(),route).toBe(status);
  return response.json();
 }
 async function result(actor:Page,runId:string){
  let id='';
  await expect.poll(async()=>{
   const run=await read(actor,'/runs/'+runId);
   expect(run.status).not.toBe('failed');
   id=run.result_id;
   return run.status;
  },{timeout:90000,intervals:[200,400,800]}).toBe('succeeded');
  return id;
 }
 const adminHeaders=await login(page,f.email,f.password,'admin');
 const suffix=randomUUID(),password=randomUUID();
 const email=(role:string)=>role+'-'+suffix+'@fixture.invalid';
 for(const role of ['manager','warehouse','analyst']){
  await post(page,adminHeaders,'/users',{role,email:email(role),password,branch_ids:[f.branch_id]},201);
 }
 const manager=await browser.newContext({baseURL:base}),warehouse=await browser.newContext({baseURL:base}),analyst=await browser.newContext({baseURL:base});
 try{
  const m=await manager.newPage(),w=await warehouse.newPage(),a=await analyst.newPage();
  const warehouseReads:string[]=[];
  w.on('request',req=>{if(req.method()==='GET')warehouseReads.push(new URL(req.url()).pathname)});
  const managerHeaders=await login(m,email('manager'),password,'manager');
  const whHeaders=await login(w,email('warehouse'),password,'warehouse');
  await login(a,email('analyst'),password,'analyst');
  const opening={branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Counted rice before delivery'};
  const openingPreview=await post(w,whHeaders,'/stock/open/preview',opening);
  await post(w,{...whHeaders,'Idempotency-Key':randomUUID()},'/stock/open',{...opening,expected_fingerprint:openingPreview.preview_fingerprint});
  const run=await post(m,managerHeaders,'/forecasts',{branch_id:f.branch_id,origin:f.forecast_origin,model:'seasonal_naive_7'},202);
  const forecastId=await result(m,run.run_id);
  const planning=await post(m,managerHeaders,'/procurement',{branch_id:f.branch_id,forecast_id:forecastId,budget:'10000',strategy:'point'},202);
  const planId=await result(m,planning.run_id),draft=await read(m,'/plans/'+planId);
  expect(draft.status).toBe('ready');
  expect(draft.lines).toHaveLength(1);
  expect(draft.lines[0]).toMatchObject({ingredient_id:f.ingredient_id,supplier_id:supplier,unit:'kg',packs:4});
  expect(Number(draft.lines[0].purchased_qty)).toBe(2);
  const receivable='/stock/receivable-orders?'+scope;
  expect((await read(w,receivable)).items).toHaveLength(0);
  await m.goto('/procurement/'+planId);
  const supplierGroup=(actor:Page)=>actor.locator('.supplier-order-group').filter({hasText:'Artificial supplier'});
  await expect(supplierGroup(m)).toBeVisible();
  await expect(supplierGroup(m).getByRole('button',{name:'Принять на склад'})).toHaveCount(0);
  await expect(supplierGroup(m).getByRole('button',{name:/Текст для поставщика/})).toHaveCount(0);
  await post(m,{...managerHeaders,'Idempotency-Key':randomUUID()},'/plans/'+planId+'/approve',
   {expected_version:draft.version,reason:'Manager confirmed four half-kilogram packs',acknowledge_shortage:true});
  const approved=await read(m,'/plans/'+planId);
  expect(approved.status).toBe('approved');
  const order={plan_id:planId,plan_version:approved.version,supplier_id:supplier};
  const candidates=await read(w,receivable);
  expect(candidates.items).toHaveLength(1);
  expect(candidates.items[0]).toMatchObject({...order,target_date:f.baseline_date});
  const orderFile=await m.request.get('/api/v1/plans/'+planId+'/supplier-order',{params:{supplier_id:supplier,version:approved.version,language:'ru'}});
  expect(orderFile.status()).toBe(200);
  const savedCsv=await orderFile.text();
  expect(savedCsv).toContain('Artificial supplier');
  await m.reload();
  const supplierText=supplierGroup(m).getByRole('button',{name:/Текст для поставщика/});
  const messageResponse=m.waitForResponse(resp=>{
   const u=new URL(resp.url());
   return u.pathname==='/api/v1/plans/'+planId+'/supplier-order'&&u.searchParams.get('format')==='text';
  });
  await supplierText.click();
  const reply=await messageResponse;expect(reply.status()).toBe(200);
  const savedText=await reply.text();
  expect(savedText).toContain('SYNTHETIC / DEMO');expect(savedText).toContain('Версия '+approved.version);
  expect(savedText).toContain(supplier);expect(savedText).toMatch(/4 уп\. × 0\.5\d* kg = 2(?:\.0+)? kg/);
  await expect(supplierGroup(m).getByRole('textbox',{name:'Проверьте перед передачей'})).toHaveValue(savedText);
  await supplierText.click();
  const contactPath='/suppliers/'+encodeURIComponent(supplier)+'/contact?branch_id='+encodeURIComponent(f.branch_id);
  expect((await read(m,contactPath)).state).toBe('absent');
  expect((await w.request.get('/api/v1'+contactPath)).status()).toBe(403);
  expect((await a.request.get('/api/v1'+contactPath)).status()).toBe(403);
  await page.goto('/procurement/'+planId);
  const contactButton=(actor:Page)=>actor.getByRole('button',{name:/^Контакт поставщика ·/});
  const contactPanel=(actor:Page)=>actor.getByRole('region',{name:/^Контакт поставщика ·/});
  await contactButton(page).click();
  await expect(contactPanel(page)).toContainText('Для этого филиала контакт ещё не указан.');
  await contactPanel(page).getByRole('button',{name:'Добавить контакт'}).click();
  await contactPanel(page).getByLabel('Рабочая почта',{exact:true}).fill('order-desk@example.invalid');
  await contactPanel(page).getByLabel('Рабочий телефон',{exact:true}).fill('+7 (000) 000-00-01');
  await contactPanel(page).getByRole('button',{name:'Сохранить контакт'}).click();
  await expect(contactPanel(page)).toContainText('Карточка проверена.');
  await contactButton(m).click();
  await expect(contactPanel(m).getByLabel('Рабочая почта',{exact:true})).toHaveValue('order-desk@example.invalid');
  await expect(contactPanel(m).getByRole('button',{name:'Изменить контакт'})).toHaveCount(0);
  // Simulate a device denying clipboard access; selecting still leaves the actual transfer to the operator.
  await m.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('Denied')}}}));
  await contactPanel(m).getByRole('button',{name:'Скопировать · Рабочая почта'}).click();
  await expect(contactPanel(m)).toContainText('Текст выделен.');
  expect(await contactPanel(m).getByLabel('Рабочая почта',{exact:true}).evaluate((e:HTMLInputElement)=>e.value.slice(e.selectionStart!,e.selectionEnd!))).toBe('order-desk@example.invalid');
  for(const [format,original] of [['text',savedText],['csv',savedCsv]]){
   const frozen=await m.request.get('/api/v1/plans/'+planId+'/supplier-order',{params:{supplier_id:supplier,version:approved.version,language:'ru',format}});
   expect(await frozen.text()).toBe(original);
  }
  const reportPath='/stock/order-reconciliation?'+new URLSearchParams({branch_id:f.branch_id,as_of:f.baseline_date,
   plan_id:planId,plan_version:String(approved.version),supplier_id:supplier});
  const reports=async()=>read(w,reportPath);
  const initial=await reports();
  expect(initial.receipts).toHaveLength(0);
  expect(initial.rows[0]).toMatchObject({ingredient_id:f.ingredient_id,unit:'kg',ordered_qty:'2',received_qty:'0',short_qty:'2',excess_qty:'0'});
  const historyPath='/stock/movements?branch_id='+f.branch_id;
  expect((await read(w,historyPath)).total).toBe(0);
  async function openFromApproved(actor:Page,role:'manager'|'analyst'){
   await actor.goto('/procurement/'+planId);
   await supplierGroup(actor).getByRole('button',{name:role==='manager'?'Принять на склад':'Сверить приёмку',exact:true}).click();
   await expect(actor).toHaveURL(/\/inventory\?/);
   const params=Object.fromEntries(new URL(actor.url()).searchParams);
   expect(params).toMatchObject({task:role==='manager'?'receipt':'orders',branch_id:f.branch_id,
    receipt_plan:planId,receipt_version:String(approved.version),receipt_supplier:supplier});
   await expect(actor.getByTestId('order-reconciliation')).toBeVisible();
  }
  await openFromApproved(m,'manager');
  await contactButton(m).click();await expect(contactPanel(m).getByLabel('Рабочий телефон',{exact:true})).toHaveValue('+7 (000) 000-00-01');
  await contactButton(m).click();
  await checkRow(m,f.ingredient_id,['2','0','2','0']);
  await expect(m.getByTestId('attach-stock-order')).toBeEnabled();
  expect((await read(m,historyPath)).total).toBe(0);
  // Open the receiving screen with a warehouse account, choose the document and check actuals.
  await w.goto('/dashboard');
  const warehouseHome=w.getByTestId('warehouse-today');
  await expect(warehouseHome.getByRole('button',{name:'Оформить приход'})).toBeVisible();
  await expect(w.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button')).toHaveText(['Сегодня','Склад','Данные']);
  await w.getByRole('navigation',{name:'Навигация раздела'}).getByRole('link',{name:'Банкеты и заказы'}).click();
  await expect.poll(()=>warehouseReads.includes('/api/v1/meal-reservations')).toBe(true);
  await w.goto('/procurement/'+planId);
  await expect(w.getByTestId('role-route-unavailable')).toContainText('Этот раздел недоступен для вашей роли.');
  expect(warehouseReads).not.toContain('/api/v1/plans/'+planId);
  expect((await w.request.get('/api/v1/plans/'+planId)).status()).toBe(403);
  await w.getByRole('button',{name:'Перейти на «Сегодня»'}).click();
  await warehouseHome.getByRole('button',{name:/Заявки к проверке/}).click();
  expect(warehouseReads).not.toContain('/api/v1/dashboard');
  expect(warehouseReads).toContain('/api/v1/stock/order-receipt-register');
  const registerRow=(actor:Page)=>actor.getByTestId('stock-order-register').getByRole('row').filter({hasText:planId});
  await expect(registerRow(w)).toContainText('Нет действующих приходов');
  await expect(registerRow(w).locator('td').nth(1)).toHaveText('2');
  await expect(registerRow(w).locator('td').nth(2)).toHaveText('0');
  await registerRow(w).getByRole('button').click();
  const evidence=w.getByTestId('order-reconciliation');
  await expect(evidence).toBeVisible();
  async function checkRow(actor:Page,id:string,quantities:string[]){
   const row=actor.locator('[data-testid="order-reconciliation-lines"] [data-ingredient="'+id+'"]');
   await expect(row).toBeVisible();
   await expect(row.locator('td').last()).toHaveText(quantities[3]);
   const amounts=await row.locator('td').allTextContents();
   expect(amounts.slice(-4)).toEqual(quantities);
  }
  async function receive(reference:string,price:string,withExtra:boolean){
   await w.getByTestId(withExtra?'prepare-outstanding-lines':'attach-stock-order').click();
   const form=w.locator('#stock-document');
   await expect(form.getByLabel('Основание прихода')).toHaveValue('external_invoice');
   await expect(form.getByLabel('Количество 1',{exact:true})).toHaveValue('');
   if(withExtra){
    await expect(form.getByLabel('Ингредиент 1',{exact:true})).toHaveValue(f.ingredient_id);
    await expect(form.getByLabel('Партия 1',{exact:true})).toHaveValue('');
    await expect(form.getByLabel(/Фактическая цена закупки 1/)).toHaveValue('');
    await form.getByRole('button',{name:'Принят весь остаток · 0,75 kg'}).click();
    await expect(form.getByLabel('Количество 1',{exact:true})).toHaveValue('0.75');
    expect((await reports()).rows[0].short_qty).toBe('0.75');
   }
   await form.getByLabel('Номер исходного документа',{exact:true}).fill(reference);
   await form.getByLabel('Причина документа').fill('Измерены фактические партии этой поставки');
   async function line(n:number,id:string,lot:string,amount:string){
    await form.getByLabel('Ингредиент '+n,{exact:true}).selectOption(id);
    await form.getByLabel('Партия '+n,{exact:true}).fill(lot);
    await form.getByLabel('Срок годности '+n,{exact:true}).fill(f.expiry_date);
    await form.getByLabel('Количество '+n,{exact:true}).fill(amount);
   }
   await line(1,f.ingredient_id,f.lot_id,'1.25');
   await form.getByLabel(/Фактическая цена закупки 1/).fill(price);
   if(withExtra){
    await form.getByRole('button',{name:'Добавить строку'}).click();
    await line(2,oil,'test-new-oil','0.375');
    await expect(form.getByLabel(/Фактическая цена закупки 2/)).toHaveValue('');
   }
   await form.getByRole('button',{name:'Проверить документ'}).click();
   await expect(w.getByTestId('preview-purchase-order')).toContainText(planId);
   if(withExtra){
    await expect(w.getByTestId('preview-purchase-order').getByRole('status')).toContainText('эта накладная дороже заявки. +125 ₸');
    expect((await reports()).price_comparison.difference_kzt).toBe('-249.6');
   }
   if(withExtra)await expect(w.getByTestId('order-extra-warning')).toContainText('Вне заявки');
   const preview=w.getByRole('region',{name:'Проверка перед проведением'});
   await preview.getByLabel('Я проверил дату, причину, партии и количества.').check();
   const response=w.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/stock/movements'&&r.request().method()==='POST');
   await preview.getByRole('button',{name:'Провести документ'}).click();
   const receipt=await response;
   expect(receipt.status()).toBe(200);
   expect(receipt.request().postDataJSON().purchase_order).toEqual(order);
   const document=await receipt.json();
   expect(document.purchase_order).toMatchObject(order);
   expect(document.supplier_invoice_number).toBe(reference);
   expect(document.source_reference).toBeTruthy();
   expect(document.source_reference).not.toBe(reference);
   return document;
  }
  await checkRow(w,f.ingredient_id,['2','0','2','0']);
  const first=await receive('00042/А','800.32',false);
  await checkRow(w,f.ingredient_id,['2','1.25','0.75','0']);
  const partial=await reports();
  async function changeExpectation(action:string,reason:string,state:string,version:number){
   await openFromApproved(m,'manager');
   const decision=m.getByTestId('delivery-expectation');
   await decision.getByRole('button',{name:action,exact:true}).click();
   await decision.getByLabel('Причина решения').fill(reason);
   const saved=m.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/stock/order-expectation'&&response.request().method()==='POST');
   await decision.getByRole('button',{name:/Сохранить решение/}).click();
   expect((await saved).status()).toBe(201);
   await expect(decision).toContainText(reason);
   expect((await reports()).expectation).toMatchObject({state,version,reason,business_date:f.baseline_date});
  }
  await changeExpectation('Больше не ждём поставку','Поставщик подтвердил отказ от довоза','stopped',1);
  expect((await reports()).rows[0].short_qty).toBe('0.75');
  expect((await read(w,historyPath)).total).toBe(1);
  await m.goto('/dashboard');
  const today=m.getByTestId('today-outstanding-deliveries');
  await today.getByRole('button',{name:/Больше не ждём поставку/}).click();
  await expect(m.getByTestId('stock-order-register').getByLabel('Показать')).toHaveValue('stopped');
  await expect(registerRow(m)).toContainText('0,75');
  await w.getByRole('button',{name:'Вернуться к списку заявок'}).click();
  await expect(registerRow(w)).toHaveCount(0);
  await w.getByTestId('stock-order-register').getByLabel('Показать').selectOption('stopped');
  await expect(registerRow(w)).toContainText('0,75');
  await registerRow(w).getByRole('button').click();
  await expect(w.getByTestId('delivery-expectation')).toContainText('Поставку больше не ждём');
  expect(partial.totals).toMatchObject({known_cost_kzt:'1000.4',actual_cost_kzt:'1000.4',unpriced_line_count:0});
  expect(partial.price_comparison).toMatchObject({status:'complete',approved_cost_kzt:'1250',invoice_cost_kzt:'1000.4',difference_kzt:'-249.6'});
  const invoiceComparison=evidence.locator('.stock-price-comparison');
  await invoiceComparison.locator('summary').click();
  await expect(invoiceComparison).toContainText('-249,6 ₸');
  const second=await receive('00043/А','1100',true);
  expect(second.source_reference).not.toBe(first.source_reference);
  await checkRow(w,f.ingredient_id,['2','2.5','0','0.5']);
  await checkRow(w,oil,['0','0.375','0','0.375']);
  await expect(evidence).toContainText('Полная стоимость неизвестна');
  const excess=await reports();
  expect(excess.rows.find((row:{ingredient_id:string})=>row.ingredient_id===oil)).toMatchObject({
   extra_item:true,unit:'L',actual_cost_kzt:null,unpriced_qty:'0.375'});
  expect(excess.totals).toMatchObject({known_cost_kzt:'2375.4',actual_cost_kzt:null,unpriced_line_count:1});
  expect(excess.price_comparison).toMatchObject({status:'partial',approved_cost_kzt:'2500',invoice_cost_kzt:'2375.4',difference_kzt:'-124.6'});
  if(await invoiceComparison.getAttribute('open')===null)await invoiceComparison.locator('summary').click();
  await expect(invoiceComparison).toContainText('Разница рассчитана только для части поставки');
  await expect(invoiceComparison).toContainText('-124,6 ₸');
  const reverse={branch_id:f.branch_id,kind:'reversal',business_date:f.baseline_date,expected_version:3,
   source_reference:'TEST-REVERSE-1',reason:'Повторно сверена первая накладная',reverses_id:first.movement_id};
  const denied=await w.request.post('/api/v1/stock/movements/preview',{headers:whHeaders,data:reverse});
  expect(denied.status()).toBe(403);
  const reversePreview=await post(m,managerHeaders,'/stock/movements/preview',reverse);
  const reversal=await post(m,{...managerHeaders,'Idempotency-Key':randomUUID()},'/stock/movements',
   {...reverse,expected_fingerprint:reversePreview.preview_fingerprint});
  const final=await reports();
  expect(final.receipts).toHaveLength(2);
  expect(final.receipts.find((row:{movement_id:string})=>row.movement_id===first.movement_id)).toMatchObject({
   status:'reversed',supplier_invoice_number:'00042/А',reversal_id:reversal.movement_id,reversal_reference:reverse.source_reference});
  expect(final.totals).toMatchObject({known_cost_kzt:'1375',actual_cost_kzt:null,unpriced_line_count:1});
  expect(final.price_comparison.difference_kzt).toBe('125');
  expect(final.expectation).toMatchObject({state:'stopped',version:1});
  await changeExpectation('Снова ждём поставку','Поставщик и управляющий договорились о довозе','resumed',2);
  expect((await read(w,historyPath)).total).toBe(3);
  await m.goto('/dashboard');
  await today.getByRole('button',{name:/Заявки к проверке/}).click();
  await expect(m.getByTestId('stock-order-register').getByLabel('Показать')).toHaveValue('waiting');
  await expect(registerRow(m)).toContainText('Снова ждём поставку');
  await openFromApproved(a,'analyst');
  await checkRow(a,f.ingredient_id,['2','1.25','0.75','0']);
  await checkRow(a,oil,['0','0.375','0','0.375']);
  await a.getByRole('button',{name:'Лист расхождений по заявке'}).click();
  const note=a.getByRole('textbox',{name:'Текст сверки'});
  await expect(note).toHaveValue(/0,75 кг/);
  const noteText=await note.inputValue();
  expect(noteText).toContain('0,375 л (вне заявки)');
  expect(noteText).toContain('Полная стоимость по связанным приходам неизвестна.');
  expect(noteText).toContain('сторно TEST-REVERSE-1');expect(noteText).toContain('00043/А');
  expect(noteText).toContain(f.data_origin+' / '+f.usage_mode);
  expect(noteText).toContain('Демонстрационные данные.');
  await expect(a.getByTestId('attach-stock-order')).toHaveCount(0);
  await expect(a.locator('#stock-document')).toHaveCount(0);
  await a.getByRole('button',{name:'Вернуться к списку заявок'}).click();
  await expect(registerRow(a)).toContainText('Часть количества учтена');
  await expect(registerRow(a)).toContainText('Сторно · 1');
  await expect(registerRow(a)).toContainText('Позиций вне заявки · 1');
  await expect(registerRow(a).locator('td').nth(1)).toHaveText('0,75');
  await expect(registerRow(a).locator('td').nth(2)).toHaveText('0');
  const ledger=await read(a,'/stock/ledger?branch_id='+f.branch_id+'&opening_date='+f.baseline_date);
  const physical=(id:string)=>ledger.latest.rows.find((row:{ingredient_id:string})=>row.ingredient_id===id);
  expect(physical(f.ingredient_id)).toMatchObject({unit:'kg',on_hand_qty:'1.65'});
  expect(physical(oil)).toMatchObject({unit:'L',on_hand_qty:'0.375'});
  expect(await read(m,'/plans/'+planId)).toMatchObject({status:'approved',version:approved.version,lines:approved.lines});
 }finally{
  await analyst.close();
  await warehouse.close();
  await manager.close();
 }
});
