import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

// All mutations target a fresh prepare_stock_e2e.py fixture with a unique organization.
test.skip(!process.env.PREDAS_MARKET_RECEIPT_FIXTURE,'Requires a disposable isolated stock fixture');

test('record a market purchase, compare it to a legacy receipt and trace its reversal',async({page})=>{
 test.setTimeout(150000);
 const fixture=JSON.parse(readFileSync(process.env.PREDAS_MARKET_RECEIPT_FIXTURE!,'utf8'));
 expect(fixture.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect(fixture.data_origin).toBe('SYNTHETIC');
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.getByRole('textbox',{name:'Электронная почта'}).fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const identity=await (await page.request.get('/api/v1/session/me')).json();
 expect(identity.user).toMatchObject({organization_id:fixture.organization_id,branch_ids:[fixture.branch_id]});
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':identity.csrf_token};
 const scope='branch_id='+encodeURIComponent(fixture.branch_id),day=fixture.baseline_date;
 async function read(path:string){const response=await page.request.get('/api/v1/stock/'+path);expect(response.status()).toBe(200);return response.json()}
 async function post(path:string,body:any,key=false){const response=await page.request.post('/api/v1/stock/'+path,{data:body,headers:{...headers,...(key?{'Idempotency-Key':randomUUID()}:{})}});expect(response.status()).toBe(200);return response.json()}
 const opening={branch_id:fixture.branch_id,baseline_date:day,reason:'Counted synthetic opening'};
 const openingChecked=await post('open/preview',opening);const ledger=await post('open',{...opening,expected_fingerprint:openingChecked.preview_fingerprint},true);
 const old={kind:'receipt',branch_id:fixture.branch_id,expected_version:ledger.version,business_date:day,source_reference:'LEGACY-01',supplier_name:'Рынок, ряд 5',reason:'Artificial earlier receipt',lines:[{ingredient_id:fixture.ingredient_id,lot_id:fixture.lot_id,unit:'kg',expiry_date:fixture.expiry_date,quantity:'1',unit_cost_kzt:'400'}]};
 const oldChecked=await post('movements/preview',old);await post('movements',{...old,expected_fingerprint:oldChecked.preview_fingerprint},true);
 await page.goto('/inventory?task=receipt');const form=page.locator('#stock-document');
 await form.getByLabel('Основание прихода').selectOption('internal_market_record');
 await form.getByLabel('Номер внутренней записи').fill('MARKET-18');await form.getByLabel('Причина документа').fill('Свежая поставка с утреннего рынка');await form.getByLabel('Торговая точка или продавец').fill('Рынок, ряд 5');
 await form.getByLabel('Ингредиент 1',{exact:true}).selectOption(fixture.ingredient_id);await form.getByLabel('Партия 1',{exact:true}).fill(fixture.lot_id);
 await form.getByLabel('Срок годности 1',{exact:true}).fill(fixture.expiry_date);await form.getByLabel('Количество 1',{exact:true}).fill('2');await form.getByLabel(/Фактическая цена закупки 1/).fill('475,20');
 const previewResponse=page.waitForResponse(r=>r.url().endsWith('/stock/movements/preview'));await form.getByRole('button',{name:'Проверить документ'}).click();
 const response=await previewResponse;expect(response.status()).toBe(200);expect(await response.json()).toMatchObject({receipt_basis:'internal_market_record',internal_number:'MARKET-18'});expect(response.request().postDataJSON()).not.toHaveProperty('confirm_internal_receipt');
 expect((await read('movements?'+scope)).items).toHaveLength(1);
 const panel=page.getByRole('region',{name:'Проверка перед проведением'});await panel.getByLabel('Я проверил дату, причину, партии и количества.').check();
 const commit=panel.getByRole('button',{name:'Провести документ'});await expect(commit).toBeDisabled();await panel.getByLabel(/Подтверждаю приход по внутренней записи/).check();
 const posted=page.waitForResponse(r=>r.url().endsWith('/stock/movements')&&r.request().method()==='POST');await commit.click();
 const saved=await posted;expect(saved.status()).toBe(200);expect(saved.request().postDataJSON().confirm_internal_receipt).toBe(true);
 const savedReceipt=await saved.json();expect(savedReceipt).toMatchObject({receipt_basis:'internal_market_record',internal_number:'MARKET-18'});
 await expect(page.getByText('Документ сохранён. Журнал обновлён.')).toBeVisible();
 await page.locator('[data-stock-task="prices"]').click();const prices=page.getByRole('region',{name:'Закупочные цены',exact:true});
 const market=prices.getByRole('row').filter({hasText:'MARKET-18'});await expect(market).toContainText('Внутренняя запись о покупке на рынке');await expect(market).toContainText(/\+18\.80?%/);
 await prices.getByLabel('Основание прихода').selectOption('unspecified');await expect(prices.getByRole('row').filter({hasText:'LEGACY-01'})).toContainText('Основание не указано');await expect(market).toHaveCount(0);
 await page.locator('[data-stock-task="history"]').click();const history=page.locator('#stock-history');await history.getByLabel('Основание прихода').selectOption('internal_market_record');
 await expect(history.getByRole('row').filter({hasText:'LEGACY-01'})).toHaveCount(0);
 await history.getByRole('row').filter({hasText:'MARKET-18'}).getByRole('button').click();
 await form.getByLabel(/Номер исходного документа|Номер первичного документа/i).fill('REV-18');await form.getByLabel('Причина документа').fill('Повторная запись одной доставки');
 await form.getByRole('button',{name:'Проверить документ'}).click();await panel.getByLabel('Я проверил дату, причину, партии и количества.').check();await panel.getByRole('button',{name:'Провести документ'}).click();await expect(page.getByText('Документ сохранён. Журнал обновлён.')).toBeVisible();
 await page.locator('[data-stock-task="history"]').click();await history.getByLabel('Основание прихода').selectOption('');
 const reversal=history.getByRole('row').filter({hasText:'REV-18'});await expect(reversal).toContainText('Основание исходного прихода');await expect(reversal).toContainText('MARKET-18');
 await history.getByLabel('Основание прихода').selectOption('internal_market_record');await expect(history.getByRole('row').filter({hasText:'MARKET-18'})).toContainText('Сторнирован');
 const current=await read('purchase-prices?'+scope+'&as_of='+day+'&receipt_basis=internal_market_record');expect(current.items).toEqual([]);
 const final=await read('ledger?'+scope+'&opening_date='+day);expect(final.latest.rows.find((row:any)=>row.lot_id===fixture.lot_id).on_hand_qty).toBe('11');
});
