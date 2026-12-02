import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';

// Run twice against fresh synthetic DBs. For 112 days add --auto-history to
// prepare_stock_e2e.py. For 84 days use its default fixed historical fixture.
test.skip(!process.env.PREDAS_AUTO_HISTORY_FIXTURE,'Requires a new isolated API, worker and synthetic sales fixture');

test('automatic choice travels through the normal forecast form and persists the actual model and its evidence',async({page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_AUTO_HISTORY_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['SYNTHETIC','DEMO']);
 const historyDays=Number(process.env.PREDAS_AUTO_HISTORY_DAYS);
 expect([84,112]).toContain(historyDays);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 async function get(path:string){const response=await page.request.get('/api/v1'+path);expect(response.status()).toBe(200);return response.json()}
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 expect((await get('/session/me')).user.organization_id).toBe(f.organization_id);
 await page.goto('/forecasts');await page.locator('.planning-options summary').click();
 await page.locator('.planning-options select').selectOption('auto_history');
 const queued=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/forecasts'&&r.request().method()==='POST');
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 const response=await queued;expect(response.status()).toBe(202);
 expect(response.request().postDataJSON()).toMatchObject({model:'auto_history',branch_id:f.branch_id,origin:'2025-12-31'});
 await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});
 const forecastId=new URL(page.url()).pathname.split('/').at(-1)!;
 const forecast=await get('/forecasts/'+forecastId),evidence=forecast.metadata.auto_selection;
 expect(forecast).toMatchObject({branch_id:f.branch_id,target_date:'2026-01-01',input_freshness:'unchanged'});
 expect(evidence).toMatchObject({requested_model:'auto_history',selected_model:forecast.model,criterion:'mae',
  required_days_per_meal:112,shortest_history_days:historyDays,meal_count:1,evaluation_start:'2025-12-04',evaluation_end:'2025-12-31'});
 expect(forecast.selected_model_metrics).toMatchObject({model:forecast.model,test_start:evidence.evaluation_start,test_end:evidence.evaluation_end});
 const phase=page.getByRole('region',{name:'Автоматический выбор метода',exact:true});
 await expect(phase.getByRole('heading',{name:'Почему выбран этот метод',exact:true})).toBeVisible();
 const humanPlans='/production-plans?branch_id='+encodeURIComponent(f.branch_id)+'&forecast_id='+forecastId;
 expect((await get(humanPlans)).items).toEqual([]);
 expect((await get('/plans?branch_id='+encodeURIComponent(f.branch_id))).items).toEqual([]);
 await page.reload();
 await expect(phase.getByRole('heading',{name:'Почему выбран этот метод',exact:true})).toBeVisible();
 expect((await get('/forecasts/'+forecastId)).metadata.auto_selection).toEqual(evidence);
 if(historyDays===84){
  expect(evidence).toMatchObject({status:'fallback',reason:'insufficient_common_history',selected_model:'hist_gradient_boosting',
   validation_start:null,validation_end:null,selection_train_end:null,scores:[],validation_observations:0});
  await expect(phase).toContainText('Истории всех блюд не хватило');
  await expect(phase).toContainText('84 / 112');
  await expect(phase.getByText('Посмотреть сравнение методов')).toHaveCount(0);
  for(const p of forecast.predictions){
   expect(typeof p.p10).toBe('number');expect(p.p50).toBeGreaterThanOrEqual(p.p10);expect(p.p90).toBeGreaterThanOrEqual(p.p50);
  }
 }else{
  expect(evidence).toMatchObject({status:'selected',selected_model:'seasonal_naive_7',validation_observations:28,
   validation_start:'2025-11-06',validation_end:'2025-12-03'});
  expect(evidence.selection_train_end<evidence.validation_start).toBe(true);
  expect(evidence.validation_end<evidence.evaluation_start).toBe(true);
  expect(evidence.scores.map((s:any)=>s.model).sort()).toEqual(['hist_gradient_boosting','rolling_mean_28','seasonal_naive_7']);
  expect(evidence.scores.find((s:any)=>s.model==='seasonal_naive_7')).toMatchObject({mae:0,n_observations:28});
  expect(forecast.selected_model_metrics.mae).toBe(0);
  expect(forecast.predictions).toHaveLength(1);expect(forecast.predictions[0]).toMatchObject({meal_id:f.meal_id,point_forecast:20,p10:null,p50:null,p90:null});
  await phase.getByText('Посмотреть сравнение методов',{exact:true}).click();
  await expect(phase.getByRole('listitem')).toHaveCount(3);
  await expect(phase).toContainText('06.11.2025 – 03.12.2025');
  await expect(phase).toContainText('04.12.2025 – 31.12.2025');
  await page.goto('/procurement?forecast='+forecastId);
  const calculate=page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true});
  await expect(calculate).toBeEnabled();
  const sent=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/procurement'&&r.request().method()==='POST');
  await calculate.click();const purchasing=await sent;expect(purchasing.status()).toBe(202);
  expect(purchasing.request().postDataJSON()).toMatchObject({forecast_id:forecastId,strategy:'point',branch_id:f.branch_id});
  expect(purchasing.request().postDataJSON()).not.toHaveProperty('production_plan_id');
  await expect(page).toHaveURL(/\/procurement\/[a-f0-9]+$/,{timeout:90000});
  const procurement=await get('/plans/'+new URL(page.url()).pathname.split('/').at(-1));
  expect(procurement).toMatchObject({forecast_id:forecastId,strategy:'point',target_date:'2026-01-01'});
  expect(procurement.status).not.toBe('approved');
  expect((await get(humanPlans)).items).toEqual([]);
 }
 expect(errors).toEqual([]);
});
