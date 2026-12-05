import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

const file=process.env.PREDAS_PRODUCTION_UNSERVED_FIXTURE;
test.skip(!file,'Requires a fresh isolated REAL/TEST day-close-transfer fixture and a running forecast worker.');
const offset=(day:string,n:number)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);

test('a manager can consult a signed unserved count while entering portions for tomorrow',async({page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(file!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 await page.setViewportSize({width:390,height:844});await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const get=async(path:string)=>{const r=await page.request.get('/api/v1'+path);expect(r.status(),path).toBe(200);return r.json()};
 const me=await get('/session/me'),branch=encodeURIComponent(f.branch_id),day=f.business_date,target=offset(day,1);
 const settings=await get('/settings?branch_id='+branch);expect(settings.data_context).toMatchObject({business_date:day,branch_id:f.branch_id,usage_mode:'TEST'});
 expect(me.user.organization_id).toBe(f.organization_id);
 const base={business_date:day,branch_id:f.branch_id},headers=()=>({Origin:new URL(page.url()).origin,'X-CSRF-Token':me.csrf_token,'Idempotency-Key':randomUUID()});
 const row={meal_id:f.meal_id,state:'sold',units_sold:2,available_portions:2,stockout_flag:1,unserved_portions:7,
  stockout_time:'13:30',replenished_time:'13:55',promo:0,price_kzt:'1500'};
 const draft=await page.request.put('/api/v1/day-close',{headers:headers(),data:{...base,expected_version:0,is_open:1,lines:[row]}});
 expect(draft.status()).toBe(200);
 const close=await page.request.post('/api/v1/day-close/close',{headers:headers(),data:{...base,expected_version:1,
  service_end:{acknowledge_service_finished:true,reason:'Учебная сверка записанных запросов после окончания обслуживания.'}}});
 expect(close.status()).toBe(200);const closed=await close.json();expect(closed.finalization.active).toBe(true);
 const job=await page.request.post('/api/v1/forecasts',{headers:headers(),data:{branch_id:f.branch_id,origin:day,
  model:'seasonal_naive_7',expected_finalization_id:closed.finalization.id}});
 expect(job.status()).toBe(202);const {run_id}=await job.json();let id='';
 await expect.poll(async()=>{const r=await get('/runs/'+run_id);id=r.result_id;return r.status},{timeout:90000,intervals:[250,500,1000]}).toBe('succeeded');
 const forecast=await get('/forecasts/'+id);expect(forecast).toMatchObject({branch_id:f.branch_id,target_date:target,input_freshness:'unchanged'});
 const sale=await get('/sales?branch_id='+branch+'&meal_id='+encodeURIComponent(f.meal_id)+'&date_from='+day+'&date_to='+day);
 expect(sale.items).toHaveLength(1);expect(sale.items[0].units_sold).toBe(2);expect(sale.items[0]).not.toHaveProperty('unserved_portions');
 const reads=new Array<URL>(),writes=new Array<string>();
 page.on('request',r=>{const url=new URL(r.url());if(url.pathname==='/api/v1/kitchen-losses/unserved')reads.push(url);
  if(r.method()!=='GET'&&url.pathname.startsWith('/api/v1/'))writes.push(url.pathname)});
 await page.goto('/forecasts/'+id);const area=page.getByTestId('production-planning');
 const portions=area.getByRole('spinbutton',{name:'Приготовить · '+f.meal_name}),trigger=area.getByRole('button',{name:'Не выдано гостям · '+f.meal_name});
 await portions.fill('6');await expect(trigger).toBeVisible();expect(reads).toHaveLength(0);
 const preflight=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/kitchen-losses/unserved');await trigger.click();
 const response=await preflight;expect(response.status()).toBe(200);
 expect(await response.json()).toMatchObject({branch_id:f.branch_id,meal_id:f.meal_id,before_plan_date:target,
  date_from:offset(day,-27),date_to:day,total_meals:1,coverage:{closed_service_days:1,distinct_stockout_days:1},
  totals:{cases:1,counted_cases:1,zero_cases:0,unknown_cases:0,unserved_from_counted:7}});
 const panel=page.getByRole('dialog');await expect(panel).toContainText('Не выдано порций по подсчитанным случаям · 7');
 await expect(panel.getByRole('region',{name:'Сравнение плана со сменами'})).toContainText('продали 2 · не выдали 7 · не хватило бы как минимум 3 порц.');
 await panel.getByText('Отметки времени по дням').click();
 await expect(panel.locator('details').getByRole('listitem')).toContainText('Закончилось · 13:30. Снова выдавали · 13:55. Между отметками · 25 мин.');
 await panel.getByRole('button',{name:'Закрыть'}).click();await expect(portions).toHaveValue('6');
 // Reopening invalidates the shift signature. The next lookup reads the current closures.
 const reopen=await page.request.post('/api/v1/day-close/reopen',{headers:headers(),data:{...base,expected_version:2,reason:'Учебная сверка источника после повторного открытия.'}});
 expect(reopen.status()).toBe(200);await trigger.click();
 await expect(panel).toContainText('За этот период нет подтверждённых закрытых смен с обслуживанием');
 await page.keyboard.press('Escape');await expect(portions).toHaveValue('6');expect(reads).toHaveLength(2);expect(writes).toEqual([]);
});
