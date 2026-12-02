import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

test.skip(!process.env.PREDAS_CASH_COMPARISON_FIXTURE,'Requires new REAL/TEST prepare_stock_e2e.py data on isolated API and Vite');
test('Аналитик сопоставляет реальные кассовые отчёты по дням недели, сохраняя раздельные итоги всей кассы',async({page,browser})=>{
 test.setTimeout(120000);page.setDefaultTimeout(15000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_CASH_COMPARISON_FIXTURE!,'utf8')),base=new URL(test.info().project.use.baseURL as string).origin;
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 const logged=await page.request.post('/api/v1/session/login',{headers:{Origin:base},data:{email:f.email,password:f.password}});expect(logged.status()).toBe(200);
 const me=await (await page.request.get('/api/v1/session/me')).json();expect(me.user.organization_id).toBe(f.organization_id);expect(me.user.branch_ids).toEqual([f.branch_id]);
 const headers={Origin:base,'X-CSRF-Token':me.csrf_token},settings=await (await page.request.get('/api/v1/settings?branch_id='+f.branch_id)).json();
 const today=settings.data_context.business_date,day=(n:number)=>new Date(Date.parse(today+'T00:00:00Z')+86400000*n).toISOString().slice(0,10);
 async function record(n:number,checks:number,sales:string,refunds:string,source='z_report'){
  const resp=await page.request.post('/api/v1/cash-day',{headers:{...headers,'Idempotency-Key':randomUUID()},data:{branch_id:f.branch_id,business_date:day(n),expected_version:0,
   source_kind:source,source_reference:'REGISTER-'+day(n),currency:'KZT',all_registers_included:true,sale_receipt_count:checks,sales_amount_kzt:sales,refund_amount_kzt:refunds}});
  expect(resp.status()).toBe(200);
 }
 // Four weekdays on either side. Two pairs comparable, one source type differs, one missing.
 await record(-10,3,'30','5');await record(-3,1,'30','40');
 await record(-9,1,'70','5');await record(-2,3,'210','0');
 await record(-8,4,'400','0','pos_daily_summary');await record(-1,1,'999','0');
 await record(0,1,'1','0');
 const email='analyst-'+randomUUID()+'@fixture.invalid',password=randomUUID();
 expect((await page.request.post('/api/v1/users',{headers,data:{email,password,role:'analyst',branch_ids:[f.branch_id]}})).status()).toBe(201);
 const context=await browser.newContext({baseURL:base});
 try{
  const a=await context.newPage();a.setDefaultTimeout(15000);await a.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await a.goto('/');await a.locator('input[type=email]').fill(email);await a.locator('input[type=password]').fill(password);await a.getByRole('button',{name:'Войти в систему'}).click();await expect(a.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  await a.goto('/sales?cash_day='+today);const cash=a.getByTestId('cash-day');await expect(cash).toContainText('REAL / TEST');await cash.getByText('Касса за период',{exact:true}).click();
  await cash.getByLabel('Начало периода',{exact:true}).fill(day(-3));const received=a.waitForResponse(r=>r.url().includes('/cash-days?')&&new URL(r.url()).searchParams.get('compare_weekdays')==='true');
  await cash.getByLabel('Сравнить с предыдущими такими же днями недели').check();const response=await received;expect(response.status()).toBe(200);const report=await response.json();expect(report.observed_totals.net_turnover_kzt).toBe('1200.00');expect(report.comparison.current_totals.net_turnover_kzt).toBe('200.00');
  const section=cash.getByTestId('cash-day-comparison');await expect(section).toContainText('2 из 4 пар дат');
  const values=section.getByTestId('cash-weekday-values');await expect(values.locator('[data-metric=net_turnover_kzt] td')).toHaveText(['90.00','200.00','+110.00']);
  await expect(values.locator('[data-metric=sale_receipt_count] td')).toHaveText(['4','4','0']);
  await expect(values.locator('[data-metric=average_sale_receipt_kzt] td')).toHaveText(['25.00','60.00','+35.00']);
  await section.locator('summary').click();const pairs=section.getByTestId('cash-weekday-pairs');await expect(pairs.locator('tbody tr')).toHaveCount(4);
  await expect(pairs.locator('tbody tr').nth(2)).toContainText('Разные типы первичного отчёта');await expect(pairs.locator('tbody tr').last()).toContainText('Нет двух действующих сводок');
  await a.reload();await cash.getByText('Касса за период',{exact:true}).click();await expect(cash.getByLabel('Сравнить с предыдущими такими же днями недели')).not.toBeChecked();
 }finally{await context.close()}
});
