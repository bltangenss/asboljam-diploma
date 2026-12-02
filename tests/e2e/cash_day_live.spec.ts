import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

// Set the path from a NEW prepare_stock_e2e.py --real-test fixture on an isolated API.
test.skip(!process.env.PREDAS_CASH_DAY_FIXTURE,'Requires an isolated generated REAL/TEST branch');
test('manager records, corrects, voids and replaces cash with explicit zero; analyst reviews weighted totals',async({browser,page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_CASH_DAY_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 const base=new URL(test.info().project.use.baseURL as string).origin;
 async function login(p:Page,email:string,password:string){
  await p.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await p.goto(base);await p.locator('input[type=email]').fill(email);await p.locator('input[type=password]').fill(password);await p.getByRole('button',{name:'Войти в систему'}).click();
  await expect(p.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  const identity=await (await p.request.get(base+'/api/v1/session/me')).json();
  expect(identity.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});return identity;
 }
 const admin=await login(page,f.email,f.password);const headers={Origin:base,'X-CSRF-Token':admin.csrf_token};
 const suffix=randomUUID(),password=randomUUID();
 for(const role of ['manager','analyst']){
  const res=await page.request.post(base+'/api/v1/users',{headers,data:{email:role+'-'+suffix+'@fixture.invalid',password,role,branch_ids:[f.branch_id]}});expect(res.status()).toBe(201);
 }
 const ctx=await (await page.request.get(base+'/api/v1/settings?branch_id='+f.branch_id)).json();
 const day=ctx.data_context.business_date,shift=(n:number)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
 const seed=await page.request.post(base+'/api/v1/cash-day',{headers:{...headers,'Idempotency-Key':randomUUID()},data:{branch_id:f.branch_id,business_date:shift(-1),expected_version:0,source_kind:'z_report',source_reference:'YESTERDAY',currency:'KZT',all_registers_included:true,sale_receipt_count:3,sales_amount_kzt:'9000',refund_amount_kzt:'100'}});
 expect(seed.status()).toBe(200);
 const manager=await browser.newContext({baseURL:base}),reader=await browser.newContext({baseURL:base});
 try{
  const m=await manager.newPage();expect((await login(m,'manager-'+suffix+'@fixture.invalid',password)).user.role).toBe('manager');
  await m.goto('/day-close?date='+day);await m.getByRole('button',{name:'Кассовая сводка за этот день'}).click();
  const area=m.getByTestId('cash-day');await expect(area.getByLabel('Дата кассовой сводки')).toHaveValue(day);await expect(area).toContainText('REAL / TEST');
  const all='Я проверил, что учтены все кассы филиала за эту дату.';
  const value=(p:ReturnType<Page['getByTestId']>,label:string)=>p.locator('.cash-values').first().locator('div').filter({hasText:label}).locator('dd');
  async function save(mode='save'){
   const endpoint=mode==='void'?'/api/v1/cash-day/void':'/api/v1/cash-day';
   const capture=m.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='POST');
   await area.getByRole('button',{name:mode==='void'?'Подтвердить аннулирование':'Сохранить кассовую сводку'}).click();
   const res=await capture;expect(res.status()).toBe(200);return res.json();
  }
  async function fill(ref:string,count:string,sales:string,refunds:string){
   await area.getByLabel('Источник сводки').selectOption('z_report');await area.getByLabel('Номер отчёта').fill(ref);
   await area.getByLabel('Количество чеков продаж').fill(count);await area.getByLabel('Оплаченные продажи после скидок, ₸').fill(sales);await area.getByLabel('Денежные возвраты за эту дату, ₸').fill(refunds);
  }
  await area.getByRole('button',{name:'Внести сводку'}).click();await fill('SHIFT-Z', '1','1000,00','0');
  await expect(area.getByRole('button',{name:'Сохранить кассовую сводку'})).toBeDisabled();await area.getByLabel(all).check();
  const made=await save();expect(made).toMatchObject({version:1,status:'reported',day_closed:false,report:{sale_receipt_count:1,average_sale_receipt_kzt:'1000.00'}});
  await m.reload();await expect(area.getByText('Z-отчёт кассы · SHIFT-Z')).toBeVisible();await expect(value(area,'Средний чек продажи')).toHaveText('1000.00 ₸');
  await area.getByRole('button',{name:'Исправить сводку'}).click();await area.getByLabel('Оплаченные продажи после скидок, ₸').fill('2000');await area.getByLabel('Денежные возвраты за эту дату, ₸').fill('5000');await area.getByLabel(all).check();
  await expect(area.getByRole('button',{name:'Сохранить кассовую сводку'})).toBeDisabled();await area.getByLabel('Причина исправления').fill('Уточнены выплаты по кассовому отчёту');expect((await save()).report.net_turnover_kzt).toBe('-3000.00');
  const analyst=await reader.newPage();expect((await login(analyst,'analyst-'+suffix+'@fixture.invalid',password)).user.role).toBe('analyst');await analyst.goto('/sales?cash_day='+day);
  const view=analyst.getByTestId('cash-day');await expect(value(view,'Оборот за вычетом возвратов')).toHaveText('-3000.00 ₸');
  await expect(view.getByRole('button',{name:'Исправить сводку'})).toHaveCount(0);await expect(view.getByRole('button',{name:'Аннулировать сводку'})).toHaveCount(0);
  const period=view.locator('.cash-period');await period.locator('summary').first().click();await period.getByLabel('Начало периода').fill(shift(-2));
  await expect(period).toContainText('2 / 3');await expect(value(period,'Средний чек продажи')).toHaveText('2750.00 ₸');await expect(period).toContainText('Дни без действующей сводки');
  await period.getByLabel('Начало периода').fill(shift(-30));await expect(period).toContainText('2 / 31');await expect(value(period,'Средний чек продажи')).toHaveText('2750.00 ₸');
  await period.getByLabel('Начало периода').fill(shift(-31));await expect(period).toContainText('Выберите от 1 до 31 дня');
  await view.getByLabel('Дата кассовой сводки').fill(shift(-1));await expect(view).toContainText('YESTERDAY');
  await area.getByRole('button',{name:'Аннулировать сводку'}).click();await area.getByLabel('Причина аннулирования').fill('Дублирующий отчёт за смену');expect((await save('void')).status).toBe('voided');
  await expect(area).toContainText('Сводка аннулирована');await area.getByRole('button',{name:'История изменений'}).click();await expect(area.locator('.cash-history')).toContainText('Дублирующий отчёт');await expect(area.locator('.cash-history')).toContainText('Уточнены выплаты');
  await area.getByRole('button',{name:'Внести сводку'}).click();await fill('ZERO-Z','0','0','250');await area.getByLabel(all).check();await area.getByLabel('Причина исправления').fill('Получен нулевой отчёт продаж');
  const zero=await save();expect(zero).toMatchObject({version:4,report:{sale_receipt_count:0,average_sale_receipt_kzt:null,net_turnover_kzt:'-250.00'}});
  await m.reload();await expect(value(area,'Средний чек продажи')).toContainText('Не определён');await expect(value(area,'Оборот за вычетом возвратов')).toHaveText('-250.00 ₸');
 }finally{await manager.close();await reader.close()}
});
