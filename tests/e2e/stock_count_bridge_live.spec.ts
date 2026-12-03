import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

// New, isolated scripts/prepare_stock_e2e.py --real-test --count-bridge fixture.
test.skip(!process.env.PREDAS_COUNT_BRIDGE_FIXTURE,'Requires a fresh isolated count reconciliation fixture');

test('compare accepted counts and inspect movements for one lot without changing the stock journal',async({page})=>{
 const f=JSON.parse(readFileSync(process.env.PREDAS_COUNT_BRIDGE_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.getByRole('textbox',{name:'Электронная почта'}).fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const identity=await (await page.request.get('/api/v1/session/me')).json();
 expect(identity.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':identity.csrf_token};
 async function command(path:string,body:any,confirmation:Record<string,boolean>={}){
  const preview=await page.request.post('/api/v1/stock/'+path+'/preview',{headers,data:body});
  expect(preview.status(),await preview.text()).toBe(200);
  const fingerprint=(await preview.json()).preview_fingerprint;
  const receipt=await page.request.post('/api/v1/stock/'+path,{headers:{...headers,'Idempotency-Key':randomUUID()},
   data:{...body,expected_fingerprint:fingerprint,...confirmation}});
  expect(receipt.status(),await receipt.text()).toBe(200);
  return receipt.json();
 }
 const opened=await command('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Fixture opening count'});
 function movement(kind:string,day:string,version:number,reference:string,quantity:string,supplier?:string){
  return command('movements',{branch_id:f.branch_id,kind,business_date:day,expected_version:version,
   ...(supplier?{receipt_basis:'external_invoice',supplier_invoice_number:reference,supplier_name:supplier}:{source_reference:reference}),
   reason:'Fixture journal record',lines:[{ingredient_id:f.ingredient_id,lot_id:f.lot_id,
    unit:'kg',expiry_date:f.expiry_date,quantity}]});
 }
 function accept(day:string,version:number){
  return command('count-anchors',{branch_id:f.branch_id,count_date:day,expected_version:version,
   reason:'Fixture physical recount'},{acknowledge_differences:true});
 }
 const invoiceNumber='00017/А';
 const firstReceipt=await movement('receipt',f.baseline_date,opened.version,invoiceNumber,'0.75','Поставщик Алма');
 const secondReceipt=await movement('receipt',f.baseline_date,firstReceipt.version,invoiceNumber,'0.5','Поставщик Дән');
 expect(firstReceipt.source_reference).toBeTruthy();
 expect(firstReceipt.source_reference).not.toEqual(secondReceipt.source_reference);
 const first=await accept(f.next_count_date,secondReceipt.version);
 const waste=await movement('waste',f.next_count_date,first.version,'BRIDGE-WASTE-002','0.125');
 const finalDay=new Date(Date.parse(f.next_count_date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
 await accept(finalDay,waste.version);
 const requests:string[]=[];
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/v1/stock/count-bridge')requests.push(request.method())});
 await page.goto('/inventory?task=reconciliation');
 const bridge=page.locator('#stock-count-bridge');
 await expect(bridge.getByRole('heading',{name:'Сверка пересчётов'})).toBeVisible();
 expect(requests).toEqual([]);
 await bridge.getByRole('button',{name:'Сравнить остатки'}).click();
 const start=bridge.getByLabel('Начальный пересчёт');
 const end=bridge.getByLabel('Конечный пересчёт');
 const baseline=start.getByRole('option',{name:/Начальный остаток/});
 const initialId=await baseline.getAttribute('value');expect(initialId).toBeTruthy();
 const originalEnd=await end.inputValue();
 await start.selectOption(initialId!);
 await expect(bridge.getByRole('region',{name:'Сверка по партиям'})).toHaveCount(0);
 await expect(end).toHaveValue(originalEnd);
 await bridge.getByRole('button',{name:'Сравнить остатки'}).click();
 const row=bridge.getByRole('row').filter({has:page.getByRole('button',{name:new RegExp(f.lot_id)})});
 await expect(row.getByRole('cell',{name:'11.125 kg',exact:true})).toBeVisible();
 await expect(row.getByRole('cell',{name:'9.625 kg',exact:true})).toBeVisible();
 await expect(row.getByRole('cell',{name:'-1.5 kg',exact:true})).toBeVisible();
 await row.getByRole('button').click();
 const sameNumber=bridge.getByRole('listitem').filter({hasText:invoiceNumber});
 await expect(sameNumber).toHaveCount(2);
 await expect(sameNumber.filter({hasText:'Поставщик Алма'})).toContainText('0.75 kg');
 await expect(sameNumber.filter({hasText:'Поставщик Дән'})).toContainText('0.5 kg');
 await expect(bridge).not.toContainText(firstReceipt.source_reference);
 await expect(bridge).not.toContainText(secondReceipt.source_reference);
 await expect(bridge.getByText('BRIDGE-WASTE-002',{exact:true})).toBeVisible();
 await expect(bridge.getByText(/Промежуточных пересчётов 1/)).toContainText('0.75 kg');
 await expect(bridge.getByText(/Промежуточных пересчётов 1/)).toContainText('-2.25 kg');
 await bridge.getByLabel('Ингредиент или партия').fill('LIQ-007');
 const liquid=bridge.getByRole('row').filter({has:page.getByRole('button',{name:/LIQ-007/})});
 await expect(liquid.getByRole('cell',{name:'0.500001 L',exact:true})).toBeVisible();
 await expect(liquid).toContainText('Недостаточно данных');
 await bridge.getByLabel('Только расхождения и неполные данные').check();
 await expect(liquid).toBeVisible();
 expect(requests).toEqual(['GET','GET']);
 const movementList=await page.request.get('/api/v1/stock/movements',{params:{branch_id:f.branch_id}});
 const anchorList=await page.request.get('/api/v1/stock/count-anchors',{params:{branch_id:f.branch_id}});
 expect((await movementList.json()).total).toBe(3);expect((await anchorList.json()).total).toBe(2);
});
