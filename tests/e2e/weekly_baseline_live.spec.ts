import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_WEEKLY_BASELINE_FIXTURE,'Requires a fresh synthetic fixture with a real API and worker');
test('manager reads the actual archived weekly baseline and a different issued method on one closed artificial day',async({page})=>{
 test.setTimeout(150000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_WEEKLY_BASELINE_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode,f.baseline_date]).toEqual(['SYNTHETIC','DEMO','2026-01-01']);
 const base=new URL(test.info().project.use.baseURL as string).origin,branch=f.branch_id,day=f.baseline_date;
 async function login(email:string,password:string){
  await page.goto(base);await page.locator('input[type=email]').fill(email);await page.locator('input[type=password]').fill(password);
  await page.getByRole('button',{name:'Войти в систему'}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  const session=await (await page.request.get('/api/v1/session/me')).json();expect(session.user.organization_id).toBe(f.organization_id);return session;
 }
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 let session=await login(f.email,f.password);
 async function command(method:'POST'|'PUT',route:string,data:object,status=200){
  const response=await page.request.fetch('/api/v1'+route,{method,headers:{Origin:base,'X-CSRF-Token':session.csrf_token,'Idempotency-Key':randomUUID()},data});
  expect(response.status(),route).toBe(status);return response.json();
 }
 const email=randomUUID()+'@weekly-fixture.invalid',password=randomUUID();
 await command('POST','/users',{email,password,role:'manager',branch_ids:[branch]},201);
 await command('POST','/session/logout',{});session=await login(email,password);expect(session.user.role).toBe('manager');
 const run=await command('POST','/forecasts',{branch_id:branch,origin:f.forecast_origin,model:'rolling_mean_28'},202);
 let forecastId='';await expect.poll(async()=>{const job=await (await page.request.get('/api/v1/runs/'+run.run_id)).json();forecastId=job.result_id;return job.status},{timeout:70000}).toBe('succeeded');
 const before=await (await page.request.get('/api/v1/forecasts/'+forecastId)).json();
 expect(before.predictions.find((r:any)=>r.meal_id===f.meal_id).point_forecast).toBe(23);
 await command('PUT','/day-close',{branch_id:branch,business_date:day,expected_version:0,is_open:1,lines:[
  {meal_id:f.meal_id,state:'sold',units_sold:22,available_portions:50,stockout_flag:0,promo:0,price_kzt:'1500'}]});
 await command('POST','/day-close/close',{branch_id:branch,business_date:day,expected_version:1});
 const writes:string[]=[];page.on('request',r=>{if(r.method()!=='GET'&&new URL(r.url()).pathname.startsWith('/api/v1/'))writes.push(r.url())});
 await page.goto('/dashboard');
 await page.getByTestId('forecast-review').getByText('Сравнить блюда и период',{exact:false}).first().click();
 const area=page.getByTestId('weekly-baseline');await area.locator(':scope>summary').click();
 await area.getByLabel('Длина периода').selectOption('1');
 const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/forecast-review/weekly-baseline');
 await area.getByRole('button',{name:'Сравнить два подхода'}).click();
 const report=await (await response).json();
 expect(report).toMatchObject({status:'available',mode:'synthetic_replay',data_origin:'SYNTHETIC',summary:{pairs:1,day_count:1,model_mae:1,baseline_mae:2,mae_difference:-1,model_better_days:1,baseline_better_days:0,tied_days:0}});
 expect(report.days[0]).toMatchObject({date:day,baseline_date:'2025-12-25',forecast_id:forecastId,rows:[{meal_id:f.meal_id,model_point:23,baseline_units:20,actual_units:22}]});
 const displayed=area.getByTestId('weekly-baseline-result');await expect(displayed).toContainText('SYNTHETIC / DEMO');
 await expect(displayed.locator('dd')).toHaveText(['1 порц.','2 порц.']);
 await displayed.getByText('Проверить по дням и блюдам').click();await expect(displayed.locator('tbody td')).toHaveText(['22','23','20','1','2']);
 const after=await (await page.request.get('/api/v1/forecasts/'+forecastId)).json();expect(after.predictions).toEqual(before.predictions);expect(writes).toEqual([]);
});
