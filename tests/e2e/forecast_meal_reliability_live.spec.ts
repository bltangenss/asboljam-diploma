import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';

// Run only against a new disposable prepare_stock_e2e.py database and its own
// worker. Neither historical artifact nor API responses are mocked.
test.skip(!process.env.PREDAS_RELIABILITY_FIXTURE,'Requires an isolated SYNTHETIC stock fixture');
test('Результаты фактического HGB и базового расчёта сохраняются и читаются с экрана выбранного блюда',async({page})=>{
 test.setTimeout(180000);
 page.setDefaultTimeout(15000);
 const errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message.slice(0,200)));
 page.on('console',message=>{if(message.type()==='error')errors.push(message.text().slice(0,200))});
 const fixture=JSON.parse(readFileSync(process.env.PREDAS_RELIABILITY_FIXTURE!,'utf8'));
 expect(fixture.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect(fixture.data_origin).toBe('SYNTHETIC');expect(fixture.usage_mode).toBe('DEMO');
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(fixture.email);
 await page.locator('input[type=password]').fill(fixture.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const me=await (await page.request.get('/api/v1/session/me')).json();
 expect(me.user.organization_id).toBe(fixture.organization_id);expect(me.user.branch_ids).toEqual([fixture.branch_id]);
 for(const model of ['hist_gradient_boosting','seasonal_naive_7']){
  await page.goto('/forecasts');await expect.poll(async()=>await page.locator('.planning-options summary').count()?'ready':errors.at(-1)||'loading').toBe('ready');
  await page.locator('.planning-options summary').click();await page.locator('.planning-options select').selectOption(model);
  const queued=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/forecasts'&&response.request().method()==='POST');
  await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();expect((await queued).status()).toBe(202);
  await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});
  const id=new URL(page.url()).pathname.split('/').at(-1)!;
  const response=await page.request.get('/api/v1/forecasts/'+id);expect(response.status()).toBe(200);const forecast=await response.json();
  const saved=forecast.metadata.meal_backtest;expect(saved.model).toBe(model);expect(saved.data_hash).toBe(forecast.metadata.data_hash);
  const expected=saved.meals.find((row:any)=>row.meal_id===fixture.meal_id);expect(expected.observations).toBe(28);expect(expected.mae).toBeGreaterThanOrEqual(0);
  await page.reload();await page.locator('.planning-chart-disclosure>summary').click();
  await page.getByLabel('Блюдо на графике').selectOption(fixture.meal_id);const panel=page.getByTestId('meal-reliability');
  const formatter=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}),mean=expected.mae>0&&expected.mae<0.1?'< 0,1':formatter.format(expected.mae);
  await expect(panel.getByTestId('meal-mae')).toHaveText(mean);
  await expect(panel.getByTestId('meal-above')).toHaveText((model==='hist_gradient_boosting'?expected.interval.above_p90_days:expected.underpredicted_days)+' из 28 дней');
  await expect(panel).toContainText('SYNTHETIC');await panel.locator('summary').click();
  if(model==='hist_gradient_boosting')await expect(panel).toContainText(expected.interval.covered_days+' из 28 дней');
  else{expect(expected.interval).toBeNull();await expect(panel).toContainText('точечный прогноз');await expect(panel).not.toContainText('верхнюю границу')}
 }
});
