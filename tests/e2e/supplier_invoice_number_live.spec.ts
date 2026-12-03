import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

// Requires a newly created prepare_stock_e2e.py --real-test fixture (without --supplier-order).
test.skip(!process.env.PREDAS_VENDOR_INVOICE_FIXTURE,'Requires a disposable REAL/TEST stock fixture');

test('two suppliers can deliver invoice 00042 and a repeat cannot increase recorded stock',async({page})=>{
 test.setTimeout(120000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_VENDOR_INVOICE_FIXTURE!,'utf8'));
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
 const number='00042';
 async function prepare(supplier:string,qty:string,price:string){
  await form.getByLabel('Основание прихода').selectOption('external_invoice');
  await form.getByLabel('Бизнес-дата операции').fill(f.baseline_date);
  await form.getByLabel('Номер исходного документа').fill(number);
  await form.getByLabel('Причина документа').fill('Приёмка по накладной из тестовой поставки');
  await form.getByLabel('Название поставщика (необязательно)').fill(supplier);
  await form.getByLabel('Ингредиент 1',{exact:true}).selectOption(f.ingredient_id);
  await form.getByLabel('Партия 1',{exact:true}).fill(f.lot_id);
  await form.getByLabel('Срок годности 1',{exact:true}).fill(f.expiry_date);
  await form.getByLabel('Количество 1',{exact:true}).fill(qty);
  await form.getByLabel(/Фактическая цена закупки 1/).fill(price);
  const preview=page.waitForResponse(r=>r.url().endsWith('/stock/movements/preview'));
  await form.getByRole('button',{name:'Проверить документ'}).click();
  return preview;
 }
 const vendors=['Поставщик теста А','Поставщик теста Б'];
 const refs=new Set<string>();
 for(const [index,vendor] of vendors.entries()){
  const checked=await prepare(vendor,String(index+1),String(100+index*20));
  expect(checked.status()).toBe(200);
  const body=await checked.json();
  expect(body).toMatchObject({supplier_invoice_number:number,supplier_name:vendor});
  expect(body.source_reference).toEqual(expect.any(String));
  expect(checked.request().postDataJSON()).not.toHaveProperty('source_reference');
  refs.add(body.source_reference);
  expect(await movements()).toHaveLength(index);
  await expect(panel).toContainText('Номер накладной поставщика: '+number);
  const post=panel.getByRole('button',{name:'Провести документ'});
  await expect(post).toBeDisabled();
  await panel.getByLabel('Я проверил дату, причину, партии и количества.').check();
  const saved=page.waitForResponse(r=>r.url().endsWith('/stock/movements')&&r.request().method()==='POST');
  await post.click();
  const response=await saved;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({supplier_invoice_number:number,source_reference:body.source_reference,supplier_name:vendor});
  await expect(page.getByText('Документ сохранён. Журнал обновлён.')).toBeVisible();
 }
 expect(refs.size).toBe(2);
 const duplicate=await prepare(vendors[0],'1','100');
 expect(duplicate.status()).toBe(409);
 await expect(page.getByRole('alert').filter({hasText:'В журнале уже есть накладная этого поставщика'})).toBeVisible();
 await expect(panel).toHaveCount(0);
 expect(await movements()).toHaveLength(2);
 expect((await stock()).latest.rows.find((row:any)=>row.lot_id===f.lot_id).on_hand_qty).toBe('13');
 await page.locator('[data-stock-task="history"]').click();
 const history=page.locator('#stock-history');
 for(const vendor of vendors)await expect(history.getByRole('row').filter({hasText:vendor})).toContainText(number);
 await page.locator('[data-stock-task="prices"]').click();
 const prices=page.getByRole('region',{name:'Закупочные цены',exact:true});
 await prices.getByLabel('По дату включительно').fill(f.baseline_date);
 for(const vendor of vendors)await expect(prices.getByRole('row').filter({hasText:vendor})).toContainText(number);
});
