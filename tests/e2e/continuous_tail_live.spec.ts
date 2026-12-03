import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

// A new --real-test --supplier-order fixture, isolated API and worker.
test.skip(!process.env.PREDAS_CONTINUOUS_TAIL_FIXTURE,'Requires a generated REAL/TEST branch with a counted ingredient shortage.');

test('a manager can use an unbroken recent history after an old gap and review the resulting purchase',async({page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_CONTINUOUS_TAIL_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 const shift=(d:string,n:number)=>new Date(Date.parse(d+'T00:00:00Z')+86400000*n).toISOString().slice(0,10);
 const origin=shift(f.forecast_origin,-1),target=f.baseline_date,oldDay=shift(origin,-105);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);
 await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const api='/api/v1',get=async(path:string)=>{
  const response=await page.request.get(api+path);
  expect(response.status()).toBe(200);
  return response.json();
 };
 const session=await get('/session/me');
 expect(session.user.organization_id).toBe(f.organization_id);
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
 const csv='date,branch_id,meal_id,units_sold,available_portions,stockout_flag,is_open,promo,price_kzt,data_origin\n'+
  [oldDay,f.branch_id,f.meal_id,170,180,0,1,0,1500,'REAL'].join(',')+'\n';
 const inspected=await page.request.post(api+'/imports/preview',{headers,data:{kind:'daily_sales',csv_text:csv,source:f.source}});
 expect(inspected.status()).toBe(200);
 const batch=await inspected.json();
 expect(batch.valid).toBe(true);
 const committed=await page.request.post(api+'/imports/'+batch.id+'/commit',{headers:{...headers,'Idempotency-Key':randomUUID()}});
 expect(committed.status()).toBe(200);expect((await committed.json()).inserted_rows).toBe(1);

 await page.goto('/forecasts');
 await page.locator('.composer-row input[type=date]').fill(origin);
 const calculate=page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true});
 const forecastPost=()=>page.waitForResponse(r=>new URL(r.url()).pathname===api+'/forecasts'&&r.request().method()==='POST');
 const declined=forecastPost();await calculate.click();
 const first=await declined;expect(first.status()).toBe(422);
 expect(first.request().postDataJSON()).not.toHaveProperty('history_window');
 const reason=(await first.json()).detail;
 expect(reason.code).toBe('DATA_HISTORY_INCOMPLETE');
 expect(reason.coverage.meals[0]).toMatchObject({meal_id:f.meal_id,status:'gap',continuous_days_through_origin:84});
 const choose=page.getByRole('button',{name:'Использовать непрерывную историю',exact:true});
 await choose.click();
 expect((await get('/forecasts?branch_id='+f.branch_id)).items).toHaveLength(0);
 const queued=forecastPost();await calculate.click();
 const accepted=await queued;expect(accepted.status()).toBe(202);
 expect(accepted.request().postDataJSON()).toMatchObject({origin,branch_id:f.branch_id,history_window:'continuous_tail'});
 await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:100000});
 const forecastId=new URL(page.url()).pathname.split('/').at(-1)!;
 const forecast=await get('/forecasts/'+forecastId);
 expect(forecast).toMatchObject({target_date:target,input_freshness:'unchanged',
  predictions:[{meal_id:f.meal_id,point_forecast:24}],
  metadata:{history_window:{mode:'continuous_tail',origin,meal_count:1,used_observations:84,omitted_observations:1,
   meals:[{meal_id:f.meal_id,start:shift(origin,-83),end:origin,used_days:84,omitted_observations:1}]}}});
 // A forecast never approves a purchase. Create a procurement job and inspect its draft.
 expect((await get('/plans?branch_id='+f.branch_id)).items).toHaveLength(0);
 const order=await page.request.post(api+'/procurement',{headers,data:{forecast_id:forecastId,branch_id:f.branch_id,budget:'15000',strategy:'point'}});
 expect(order.status()).toBe(202);const runId=(await order.json()).run_id;
 await expect.poll(async()=>(await get('/runs/'+runId)).status,{timeout:90000,intervals:[300,700]}).toBe('succeeded');
 const planId=(await get('/runs/'+runId)).result_id;
 const plan=await get('/plans/'+planId);
 expect(plan).toMatchObject({target_date:target,branch_id:f.branch_id,status:'ready',constraints_valid:true});
 expect(plan.lines).toEqual([expect.objectContaining({supplier_id:f.supplier_order.supplier_id,ingredient_id:f.ingredient_id,packs:4})]);
 expect(Number(plan.lines[0].purchased_qty)).toBe(2);
 await page.goto('/procurement/'+planId);
 await expect(page.getByRole('button',{name:'Утвердить план',exact:true})).toBeVisible();
 expect((await get('/plans/'+planId)).status).toBe('ready');
});
