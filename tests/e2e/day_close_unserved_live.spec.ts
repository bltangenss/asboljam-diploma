import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';

const fixtureFile=process.env.PREDAS_DAY_CLOSE_UNSERVED_FIXTURE;
test.skip(!fixtureFile,'Requires a fresh prepare_stock_e2e.py --real-test --day-close-transfer fixture.');

test('a manager records outstanding requested portions separately from observed sales on a REAL/TEST phone shift',async({page})=>{
  expect(path.resolve(fixtureFile!)).toContain(path.sep+'.cache'+path.sep);
  const f=JSON.parse(readFileSync(fixtureFile!,'utf8'));
  expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
  expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await page.goto('/');
  await page.getByRole('textbox',{name:'Электронная почта'}).fill(f.email);
  await page.locator('input[type=password]').fill(f.password);
  await page.getByRole('button',{name:'Войти в систему'}).click();
  await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  async function get(endpoint:string){
    const r=await page.request.get('/api/v1'+endpoint);expect(r.status(),endpoint).toBe(200);return r.json();
  }
  const branch=encodeURIComponent(f.branch_id),day=f.business_date;
  const settings=await get('/settings?branch_id='+branch), session=await get('/session/me');
  expect(settings.data_context).toMatchObject({data_origin:'REAL',usage_mode:'TEST',business_date:day,branch_id:f.branch_id});
  expect(session.user.organization_id).toBe(f.organization_id);
  const dayPath=(date:string)=>'/day-close?branch_id='+branch+'&business_date='+date;
  const salesPath='/sales?branch_id='+branch+'&date_from='+day+'&date_to='+day;
  expect((await get(dayPath(day))).status).toBe('none');
  expect((await get(salesPath)).total).toBe(0);
  await page.goto('/day-close?date='+day);
  await page.getByRole('button',{name:'Да, работало',exact:true}).click();
  const line=page.locator('[data-menu-meal]').filter({hasText:f.meal_name});
  await line.getByRole('button',{name:'Продавалось',exact:true}).click();
  await line.getByLabel('Продано, порций',{exact:true}).fill('2');
  await line.getByLabel('Было готово, порций',{exact:true}).fill('2');
  await line.getByRole('group',{name:'Закончилось?',exact:true}).getByRole('button',{name:'Да',exact:true}).click();
  await line.getByLabel('Когда закончилось',{exact:true}).fill('13:30');
  await line.getByLabel('Пополнили',{exact:true}).fill('13:55');
  const unserved=line.getByLabel('Запрошено, но не выдано, порций',{exact:true});
  await expect(unserved).toHaveValue('');
  await unserved.fill('7');
  await page.getByRole('button',{name:'Акций не было',exact:true}).click();
  await page.getByRole('button',{name:'Цены по меню',exact:true}).click();
  const save=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/day-close'&&r.request().method()==='PUT');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  expect((await save).status()).toBe(200);
  const entered={state:'sold',units_sold:2,available_portions:2,stockout_flag:1,unserved_portions:7,stockout_time:'13:30',replenished_time:'13:55'};
  expect((await get(dayPath(day))).meals[0].entry).toMatchObject(entered);
  expect((await get(salesPath)).total).toBe(0);
  await page.reload();
  await expect(unserved).toHaveValue('7');
  await page.getByRole('button',{name:'Проверить',exact:true}).click();
  const review=page.locator('.day-close-review');
  await expect(review.locator('.day-unserved-list')).toContainText(f.meal_name+' · 7 порц.');
  await review.getByRole('checkbox',{name:/Обслуживание этой даты завершено/}).check();
  await review.getByLabel('Основание завершения обслуживания').fill('Тестовый управляющий сверил журнал смены.');
  const closing=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/day-close/close'&&r.request().method()==='POST');
  await review.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true}).click();
  const receipt=await closing;expect(receipt.status()).toBe(200);
  await expect(page.locator('.is-closed .day-unserved-list')).toContainText(f.meal_name+' · 7 порц.');
  const headers=await receipt.request().allHeaders();
  const repeat=await page.request.post('/api/v1/day-close/close',{data:receipt.request().postDataJSON(),
    headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token,'Idempotency-Key':headers['idempotency-key']}});
  expect(repeat.status()).toBe(200);
  expect((await repeat.json()).finalization.id).toBe((await receipt.json()).finalization.id);
  const archive=await get(dayPath(day));
  expect(archive).toMatchObject({version:2,status:'closed',finalization:{active:true}});
  expect(archive.meals[0].entry).toMatchObject(entered);
  const sales=await get(salesPath);expect(sales.total).toBe(1);
  expect(sales.items[0]).toMatchObject({data_origin:'REAL',meal_id:f.meal_id,units_sold:2,stockout_flag:1});
  expect(sales.items[0]).not.toHaveProperty('unserved_portions');
  expect(f.baseline_date).not.toBe(day);
  expect((await get(dayPath(f.baseline_date))).meals[0].entry).toBeNull();
  await page.goto('/kitchen-losses?date_from='+day+'&date_to='+day);
  const period=page.getByTestId('unserved-period');
  const reading=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/kitchen-losses/unserved');
  await period.locator(':scope>summary').click();
  const periodResponse=await reading;
  expect(periodResponse.status()).toBe(200);
  const report=await periodResponse.json();
  expect(report).toMatchObject({branch_id:f.branch_id,date_from:day,date_to:day,data_origin:'REAL',usage_mode:'TEST',
    coverage:{calendar_days:1,closed_service_days:1,distinct_stockout_days:1,excluded_closed_days:0},
    totals:{cases:1,counted_cases:1,zero_cases:0,unknown_cases:0,unserved_from_counted:7}});
  expect(report.meals[0].observations).toEqual([{business_date:day,closure_version:archive.version,unserved_portions:7,
   stockout_time:'13:30',replenished_time:'13:55',recorded_interval_minutes:25}]);
  await expect(period.getByText(/Не выдано по подсчитанным случаям/)).toContainText('7 порц.');
  await period.locator('.unserved-meal-report summary').filter({hasText:f.meal_name}).click();
  await expect(period.getByText(/Между отметками · 25 мин/)).toBeVisible();
  const archivedDate=period.getByRole('link',{name:day.split('-').reverse().join('.')});
  await expect(archivedDate).toHaveAttribute('href','/day-close?date='+day);
  await archivedDate.click();
  await expect(page.locator('.is-closed .day-unserved-list')).toContainText(f.meal_name+' · 7 порц.');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
