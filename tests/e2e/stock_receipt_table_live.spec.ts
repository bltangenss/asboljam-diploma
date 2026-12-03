import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

// Requires a newly created prepare_stock_e2e.py --real-test fixture with --supplier-order.
test.skip(!process.env.PREDAS_RECEIPT_TABLE_FIXTURE,'Requires a disposable REAL/TEST stock fixture');

test('Excel receipt preserves exact lot quantities and only posts after human confirmation',async({page})=>{
 test.setTimeout(120000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_RECEIPT_TABLE_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const session=await (await page.request.get('/api/v1/session/me')).json();
 expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
 const scope=new URLSearchParams({branch_id:f.branch_id});
 async function get(path:string){
  const response=await page.request.get('/api/v1/stock/'+path);
  expect(response.status()).toBe(200);
  return response.json();
 }
 const stock=async()=>get('ledger?'+scope+'&opening_date='+f.baseline_date);
 const movements=async()=>(await get('movements?'+scope)).items;
 const opening={branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Opening count for generated invoice test'};
 const openPreview=await page.request.post('/api/v1/stock/open/preview',{headers,data:opening});
 expect(openPreview.status()).toBe(200);
 const checked=await openPreview.json();
 const opened=await page.request.post('/api/v1/stock/open',{headers:{...headers,'Idempotency-Key':randomUUID()},data:{...opening,expected_fingerprint:checked.preview_fingerprint}});
 expect(opened.status()).toBe(200);
 await page.goto('/inventory?task=receipt');
 const form=page.locator('#stock-document'),panel=page.getByRole('region',{name:'Проверка перед проведением'});

 const vendor='Тестовая поставка риса и масла';
 const extra=f.supplier_order.extra_ingredient_id;
 await form.getByLabel('Основание прихода').selectOption('external_invoice');
 await form.getByLabel('Бизнес-дата операции').fill(f.baseline_date);
 await form.getByLabel('Номер исходного документа').fill('00065');
 await form.getByLabel('Причина документа').fill('Приёмка смешанной накладной в тестовом филиале');
 await form.getByLabel('Название поставщика (необязательно)').fill(vendor);
 await form.getByLabel('Ингредиент 1',{exact:true}).selectOption(f.ingredient_id);
 await form.getByLabel('Партия 1',{exact:true}).fill('MANUAL-1');
 await form.getByLabel('Количество 1',{exact:true}).fill('1');
 await form.getByLabel('Срок годности 1',{exact:true}).fill(f.expiry_date);
 const paste=form.getByTestId('stock-receipt-paste');
 await paste.locator('summary').filter({hasText:'Вставить таблицу из Excel'}).click();
 const input=paste.getByRole('textbox',{name:'Строки накладной из Excel'});
 const append=paste.getByRole('button',{name:'Добавить строки в черновик'});
 const preview=form.getByRole('button',{name:'Проверить документ'});
 function table(oilUnit:string){
  return [
   ['Ингредиент коды','Код партии','Өлшем бірлігі','Срок годности','Қабылданған мөлшер','Цена за единицу, ₸'],
   [f.ingredient_id,'00042','кг',f.expiry_date.split('-').reverse().join('.'),'1,125000001','1 250,10'],
   [extra,'00003',oilUnit,f.expiry_date,'2,5',''],
  ].map(row=>row.join('\t')).join('\n');
 }
 await input.fill(table('кг'));
 await expect(paste.getByRole('alert')).toContainText('Строка 3');
 await expect(append).toBeDisabled();
 await expect(preview).toBeDisabled();
 expect(await movements()).toHaveLength(0);
 await input.fill(table('л'));
 await expect(append).toBeEnabled();
 await expect(preview).toBeDisabled();
 await append.click();
 for(const [index,lot] of ['MANUAL-1','00042','00003'].entries())
  await expect(form.getByLabel('Партия '+(index+1),{exact:true})).toHaveValue(lot);
 const checkedResponse=page.waitForResponse(r=>r.url().endsWith('/stock/movements/preview'));
 await preview.click();
 const checkedDoc=await checkedResponse;
 expect(checkedDoc.status()).toBe(200);
 expect(checkedDoc.request().postDataJSON().lines).toEqual([
  {ingredient_id:f.ingredient_id,lot_id:'MANUAL-1',unit:'kg',expiry_date:f.expiry_date,quantity:'1'},
  {ingredient_id:f.ingredient_id,lot_id:'00042',unit:'kg',expiry_date:f.expiry_date,quantity:'1.125000001',unit_cost_kzt:'1250.10'},
  {ingredient_id:extra,lot_id:'00003',unit:'L',expiry_date:f.expiry_date,quantity:'2.5'},
 ]);
 expect(await movements()).toHaveLength(0);
 const before=(await stock()).latest.rows;
 expect(before.find((row:any)=>row.lot_id===f.lot_id).on_hand_qty).toBe('0.4');
 expect(before.some((row:any)=>['MANUAL-1','00042','00003'].includes(row.lot_id))).toBe(false);
 const save=panel.getByRole('button',{name:'Провести документ'});
 await expect(save).toBeDisabled();
 await panel.getByLabel('Я проверил дату, причину, партии и количества.').check();
 const savedResponse=page.waitForResponse(r=>r.url().endsWith('/stock/movements')&&r.request().method()==='POST');
 await save.click();
 const saved=await savedResponse;
 expect(saved.status()).toBe(200);
 expect(await saved.json()).toMatchObject({supplier_invoice_number:'00065',supplier_name:vendor});
 await expect(page.getByText('Документ сохранён. Журнал обновлён.')).toBeVisible();
 expect(await movements()).toHaveLength(1);
 const after=(await stock()).latest.rows;
 for(const [lot,on_hand_qty,unit] of [['MANUAL-1','1','kg'],['00042','1.125000001','kg'],['00003','2.5','L']])
  expect(after.find((r:any)=>r.lot_id===lot)).toMatchObject({on_hand_qty,unit});
 const prices=(await get('purchase-prices?'+scope+'&as_of='+f.baseline_date)).items;
 expect(prices).toHaveLength(3);
 for(const [lot_id,unit_cost_kzt] of [['00042','1250.10'],['00003',null],['MANUAL-1',null]])
  expect(prices.find((r:any)=>r.lot_id===lot_id)).toMatchObject({unit_cost_kzt,supplier_invoice_number:'00065',supplier_name:vendor});
});
