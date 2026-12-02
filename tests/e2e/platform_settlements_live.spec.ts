import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

test.skip(!process.env.PREDAS_SETTLEMENT_FIXTURE,'Requires a disposable REAL/TEST prepare_stock_e2e.py branch');
test('Отчёт площадки с неполным переводом, двумя подтверждёнными операциями, исправлением и историей аналитика',async({browser,page})=>{
 test.setTimeout(130000);page.setDefaultTimeout(15000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_SETTLEMENT_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 const base=new URL(test.info().project.use.baseURL as string).origin;
 async function login(p:Page,email:string,password:string){
  p.setDefaultTimeout(15000);await p.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await p.goto(base);await p.locator('input[type=email]').fill(email);await p.locator('input[type=password]').fill(password);await p.getByRole('button',{name:'Войти в систему',exact:true}).click();await expect(p.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  const me=await (await p.request.get(base+'/api/v1/session/me')).json();expect(me.user.organization_id).toBe(f.organization_id);expect(me.user.branch_ids).toEqual([f.branch_id]);return me;
 }
 const admin=await login(page,f.email,f.password),pass=randomUUID(),suffix=randomUUID(),headers={Origin:base,'X-CSRF-Token':admin.csrf_token};
 for(const role of ['manager','analyst']){
  const res=await page.request.post(base+'/api/v1/users',{headers,data:{role,email:role+suffix+'@fixture.invalid',password:pass,branch_ids:[f.branch_id]}});expect(res.status()).toBe(201);
 }
 const manager=await browser.newContext({baseURL:base}),analyst=await browser.newContext({baseURL:base});
 try{
  const m=await manager.newPage();expect((await login(m,'manager'+suffix+'@fixture.invalid',pass)).user.role).toBe('manager');
  async function open(p:Page){await p.goto('/sales');const box=p.getByTestId('platform-settlements');await box.locator(':scope>summary').click();await expect(box).toContainText('REAL / TEST');return box}
  const area=await open(m);await area.getByRole('button',{name:'Внести отчёт площадки'}).click();
  const form=area.getByTestId('settlement-form'),ref='AGG-115';
  await form.getByLabel('Код площадки').fill('wolt');await form.getByLabel('Номер отчёта площадки').fill(ref);
  const fields=['Продажи после скидок','Возвраты','Комиссия площадки','Другие удержания','Компенсация площадки'];
  for(const [index,value] of ['50000.40','60000.50','2500','499.90','1000'].entries())await form.getByLabel(fields[index],{exact:true}).fill(value);
  await expect(form).toContainText('-12000.00 ₸');await form.getByLabel('Я проверил все суммы отчёта площадки.').check();
  async function save(voiding=false){
   const response=m.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/api/v1/platform-settlements')&&r.request().method()==='POST');
   await form.getByRole('button',{name:voiding?'Подтвердить аннулирование':'Сохранить отчёт площадки',exact:true}).click();
   const res=await response;expect(res.status()).toBe(200);const doc=await res.json();await expect(form).toHaveCount(0);return doc;
  }
  const first=await save();expect(first.report).toMatchObject({bank_match:'unmatched',match_status:'awaiting_transfer',expected_payout_kzt:'-12000.00',actual_transfer_kzt:null,discrepancy_kzt:null});
  await m.reload();await area.locator(':scope>summary').click();await area.getByRole('button',{name:'WOLT · '+ref}).click();
  const rec=area.getByTestId('settlement-record');await expect(rec).toContainText('Ещё не сверено');
  await rec.getByRole('button',{name:'Исправить отчёт'}).click();await form.getByLabel('Состояние переводов').selectOption('exclusive_complete');
  await form.getByLabel('Сумма, ₸ 1',{exact:true}).fill('-12000');await form.getByLabel('Внутренний номер операции 1').fill('BANK-D1');await form.getByRole('button',{name:'Добавить перевод'}).click();
  await form.getByLabel('Сумма, ₸ 2',{exact:true}).fill('100.25');await form.getByLabel('Внутренний номер операции 2').fill('BANK-C2');
  await form.getByLabel('Причина исправления').fill('Получены все банковские операции');await form.getByLabel('Я проверил все суммы отчёта площадки.').check();
  await expect(form.getByRole('button',{name:'Сохранить отчёт площадки'})).toBeDisabled();await form.getByLabel('Я проверил, что перечислены все переводы и каждый относится только к этому отчёту.').check();
  const corrected=await save();expect(corrected.version).toBe(2);expect(corrected.report).toMatchObject({match_status:'difference',actual_transfer_kzt:'-11899.75',discrepancy_kzt:'100.25'});
  const a=await analyst.newPage();expect((await login(a,'analyst'+suffix+'@fixture.invalid',pass)).user.role).toBe('analyst');
  const read=await open(a);await read.getByRole('button',{name:'WOLT · '+ref}).click();
  await expect(read.getByTestId('settlement-outcomes')).toContainText('100.25 ₸');await expect(read.getByRole('button',{name:'Исправить отчёт'})).toHaveCount(0);await expect(read.getByRole('button',{name:'Внести отчёт площадки'})).toHaveCount(0);
  await read.getByRole('button',{name:'История версий отчёта'}).click();await expect(read.locator('.cash-history>li')).toHaveCount(2);
  await rec.getByRole('button',{name:'Аннулировать отчёт'}).click();await form.getByLabel('Причина аннулирования').fill('Площадка отозвала отчёт');const canceled=await save(true);expect(canceled).toMatchObject({version:3,status:'voided',report:null});
  await expect(rec).toContainText('Площадка отозвала отчёт');await rec.getByRole('button',{name:'История версий отчёта'}).click();await expect(rec.locator('.cash-history>li')).toHaveCount(3);
  const series=await m.request.get('/api/v1/cash-day?branch_id='+encodeURIComponent(f.branch_id)+'&business_date='+first.period_end);
  expect((await series.json()).status).toBe('missing');
 }finally{await analyst.close();await manager.close()}
});
