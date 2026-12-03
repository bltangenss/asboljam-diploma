import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';

// A fresh prepare_stock_e2e.py --real-test --auto-history --portion-history
// fixture, its API, worker and web server. No tenant data is read from a default DB.
test.skip(!process.env.PREDAS_PORTION_ADJUSTMENT_FIXTURE,'Requires its own generated stock fixture and worker');

type Sale={date:string;units_sold:number;stockout_flag:number|null};
const previousWeek=(iso:string)=>new Date(Date.parse(iso+'T00:00:00Z')-7*86400000).toISOString().slice(0,10);

test('the manager checks a three-portion adjustment against dated sales without changing the plan',async({page})=>{
 test.setTimeout(180000);
 page.setDefaultTimeout(18000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_PORTION_ADJUSTMENT_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function get(path:string){
  const response=await page.request.get('/api/v1'+path);
  expect(response.status(),path).toBe(200);
  return response.json();
 }
 const me=await get('/session/me');
 expect(me.user).toMatchObject({organization_id:f.organization_id,role:'admin',branch_ids:[f.branch_id]});
 const job=await page.request.post('/api/v1/forecasts',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':me.csrf_token},
  data:{branch_id:f.branch_id,origin:f.forecast_origin,model:'seasonal_naive_7'}});
 expect(job.status()).toBe(202);
 const {run_id}=await job.json();
 let id='';
 await expect.poll(async()=>{
  const run=await get('/runs/'+run_id);id=run.result_id;
  expect(run.status).not.toBe('failed');return run.status;
 },{timeout:90000,intervals:[250,500,1000]}).toBe('succeeded');
 const forecast=await get('/forecasts/'+id),scope='branch_id='+encodeURIComponent(f.branch_id);
 expect(forecast.metadata.portion_adjustment).toMatchObject({version:1,status:'ready',test_days:28});
 const allSales=await get('/sales?'+scope+'&meal_id='+encodeURIComponent(f.meal_id)+'&limit=200');
 expect(allSales.total).toBe(112);
 const rows:Sale[]=allSales.items;
 const history=new Map(rows.map(row=>[row.date,row.units_sold]));
 const dates=rows.filter(row=>row.date>=forecast.selected_model_metrics.test_start&&row.date<=forecast.selected_model_metrics.test_end);
 expect(dates).toHaveLength(28);
 expect(dates.some(row=>row.stockout_flag===1)).toBe(true);
 function measure(sample:Sale[],delta:number){
  const result={under_portions:0,over_portions:0,score:0,below_days:0,equal_days:0,above_days:0};
  for(const row of sample){
   const baseline=history.get(previousWeek(row.date));
   expect(Number.isInteger(baseline)).toBe(true);
   const difference=Math.max(0,baseline!+delta)-row.units_sold;
   if(difference<0){result.under_portions-=difference;result.below_days++}
   else if(difference>0){result.over_portions+=difference;result.above_days++}
   else result.equal_days++;
  }
  result.score=3*result.under_portions+result.over_portions;
  return result;
 }
 const writes:string[]=[];
 page.on('request',request=>{
  if(request.method()!=='GET'&&new URL(request.url()).pathname.startsWith('/api/v1/'))writes.push(request.method()+' '+new URL(request.url()).pathname);
 });
 await page.goto('/forecasts/'+id);
 const action=page.locator('summary').filter({hasText:'Проверить поправку к порциям'});
 await action.click();
 const sheet=page.locator('details[open]').filter({has:action}).last();
 await sheet.getByRole('spinbutton',{name:'Поправка, порций',exact:true}).fill('3');
 await sheet.getByRole('combobox',{name:'Вес ошибки',exact:true}).selectOption('3:1');
 const response=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/portion-adjustment'));
 await sheet.getByRole('button',{name:'Сравнить на прошлых продажах'}).click();
 const saved=await response;
 expect(saved.status()).toBe(200);
 const report=await saved.json();
 const point=forecast.predictions.find((r:{meal_id:string})=>r.meal_id===f.meal_id).point_forecast;
 expect(report).toMatchObject({forecast_id:id,branch_id:f.branch_id,meal_id:f.meal_id,model:'seasonal_naive_7',data_origin:'REAL',usage_mode:'TEST',
  data_hash:forecast.metadata.data_hash,observations:28,delta:3,underage_weight:3,overage_weight:1,
  baseline_target_portions:Math.floor(point+0.5),adjusted_target_portions:Math.floor(point+0.5)+3});
 expect(report.source).toMatchObject(f.source);
 for(const [key,sample] of Object.entries({all:dates,no_stockout:dates.filter(r=>r.stockout_flag===0),stockout:dates.filter(r=>r.stockout_flag===1),unknown:dates.filter(r=>r.stockout_flag==null)})){
  const group=report.cohorts.find((r:{cohort:string})=>r.cohort===key);
  expect(group).toMatchObject({observations:sample.length,baseline:sample.length?measure(sample,0):null,adjusted:sample.length?measure(sample,3):null});
 }
 const output=sheet.getByTestId('portion-adjustment-result');
 await expect(output).toBeVisible();
 await expect(output.locator('.portion-target dd')).toHaveText([report.baseline_target_portions,report.adjusted_target_portions].map(n=>new RegExp('^'+n+'(?:\\s|$)')));
 await expect(output).toContainText('28');
 expect((await get('/production-plans?'+scope+'&forecast_id='+id)).items).toHaveLength(0);
 expect((await get('/plans?'+scope)).items).toHaveLength(0);
 expect((await get('/forecasts/'+id)).predictions).toEqual(forecast.predictions);
 expect(writes).toEqual([]);
});
