import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

test.skip(!process.env.PREDAS_CASH_DRAWER_FIXTURE,'Requires an isolated fresh REAL/TEST organization');
test('physical cash is entered, counted and corrected independently of turnover; the analyst reviews the two versions',async({browser,page})=>{
 const fixture=JSON.parse(readFileSync(process.env.PREDAS_CASH_DRAWER_FIXTURE!,'utf8'));
 expect(fixture.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([fixture.data_origin,fixture.usage_mode]).toEqual(['REAL','TEST']);
 const base=new URL(test.info().project.use.baseURL as string).origin;
 async function login(p:Page,email:string,password:string){
  await p.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));await p.goto(base);
  await p.locator('input[type=email]').fill(email);await p.locator('input[type=password]').fill(password);
  await p.getByRole('button',{name:'Войти в систему'}).click();await expect(p.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  const session=await (await p.request.get('/api/v1/session/me')).json();expect(session.user.organization_id).toBe(fixture.organization_id);return session;
 }
 const admin=await login(page,fixture.email,fixture.password),headers={Origin:base,'X-CSRF-Token':admin.csrf_token};
 const ctx=await (await page.request.get('/api/v1/settings?branch_id='+fixture.branch_id)).json(),day=ctx.data_context.business_date;
 const api='/api/v1/cash-drawer-day',ordinary='/api/v1/cash-day',scope={branch_id:fixture.branch_id,business_date:day};
 const seeded=await page.request.post(ordinary,{headers:{...headers,'Idempotency-Key':randomUUID()},data:{...scope,expected_version:0,currency:'KZT',
  all_registers_included:true,source_kind:'z_report',source_reference:'ALL-PAYMENTS-TEST',sale_receipt_count:20,sales_amount_kzt:'85000',refund_amount_kzt:'0'}});
 expect(seeded.status()).toBe(200);
 const suffix=randomUUID(),password=randomUUID(),managerEmail='manager-'+suffix+'@drawer-fixture.invalid',analystEmail='analyst-'+suffix+'@drawer-fixture.invalid';
 for(const [role,email] of [['manager',managerEmail],['analyst',analystEmail]]){
  expect((await page.request.post('/api/v1/users',{headers,data:{role,branch_ids:[fixture.branch_id],email,password}})).status()).toBe(201);
 }
 expect((await page.request.post('/api/v1/session/logout',{headers})).ok()).toBe(true);
 expect((await login(page,managerEmail,password)).user.role).toBe('manager');
 const url='/sales?cash_day='+day;
 await page.goto(url);const cash=page.getByTestId('cash-day');await expect(cash).toContainText('85000.00 ₸');
 await cash.getByRole('button',{name:'Сверить наличность на конец дня'}).click();
 const drawer=page.getByTestId('cash-drawer-day');await expect(drawer).toContainText('Сумма пересчёта и расхождение неизвестны.');await expect(drawer).not.toContainText('85000');
 const submit=async()=>{
  const waiting=page.waitForResponse(r=>new URL(r.url()).pathname===api&&r.request().method()==='POST');
  await drawer.getByRole('button',{name:'Сохранить сверку наличности',exact:true}).click();const response=await waiting;expect(response.status()).toBe(200);return response.json();
 };
 await drawer.getByRole('button',{name:'Внести сверку',exact:true}).click();
 const form=drawer.locator('form'),group=(title:string)=>form.getByRole('group',{name:title,exact:true});
 const counted=group('Пересчёт на конец дня');
 await counted.getByLabel('Фактически пересчитано наличных, ₸',{exact:true}).fill('11550');
 await counted.getByLabel('Внутренний номер документа').fill('COUNT-1');
 const partial=await submit();expect(partial).toMatchObject({status:'incomplete',version:1,report:{counted:{amount_kzt:'11550.00'},expected_kzt:null,difference_kzt:null}});
 await expect(drawer).toContainText('Не хватает данных');await drawer.getByRole('button',{name:'Исправить сверку',exact:true}).click();
 const opening=group('Остаток на начало дня'),tender=group('Отчёт по наличным оплатам'),moves=group('Движения денег в кассах');
 await opening.getByLabel('Наличные на начало дня, ₸').fill('10000');await opening.getByLabel('Внутренний номер документа').fill('START-1');
 await tender.getByLabel('Тип источника оплат').selectOption('cash_tender_report');await tender.getByLabel('Продажи за наличные до вычета возвратов, ₸').fill('5300');
 await tender.getByLabel('Возвраты наличными, ₸').fill('200');await tender.getByLabel('Внутренний номер документа').fill('CASH-TENDER-1');
 await moves.getByLabel('Отдельно внесено в кассы, ₸').fill('1000');await moves.getByLabel('Выдано из касс без инкассации, ₸').fill('500');
 await moves.getByLabel('Передано на инкассацию, ₸').fill('4000');await moves.getByLabel('Внутренний номер документа').fill('MOVES-1');
 await form.getByLabel('Причина исправления').fill('Собраны документы со всех ящиков');
 await expect(form).toContainText('По введённым документам ожидается 11600,00 ₸. Разница с пересчётом · −50,00 ₸.');
 const complete=await submit();expect(complete).toMatchObject({status:'reconciled',version:2,report:{expected_kzt:'11600.00',difference_kzt:'-50.00',missing_fields:[]}});
 await expect(drawer).toContainText('−50,00 ₸');await page.reload();await expect(drawer).toContainText('11600,00 ₸');
 const observer=await browser.newContext({baseURL:base});
 try{
  const p=await observer.newPage();expect((await login(p,analystEmail,password)).user.role).toBe('analyst');await p.goto(url+'&cash_view=drawer');const view=p.getByTestId('cash-drawer-day');
  await expect(view).toContainText('−50,00 ₸');await expect(view.getByRole('button',{name:'Исправить сверку'})).toHaveCount(0);
  await view.getByRole('button',{name:'История сверки'}).click();const history=view.locator('ol');
  await expect(history.locator('li')).toHaveCount(2);await history.getByText('Версия 1 · Данные неполные',{exact:true}).click();await expect(history).toContainText('Не хватает данных');
  await p.getByRole('button',{name:'Вернуться к сводке по всем оплатам'}).click();await expect(p.getByTestId('cash-day')).toContainText('85000.00 ₸');
 }finally{await observer.close()}
 const existing=await (await page.request.get(ordinary,{params:scope})).json();expect(existing.version).toBe(1);expect(existing.report.sales_amount_kzt).toBe('85000.00');
});
