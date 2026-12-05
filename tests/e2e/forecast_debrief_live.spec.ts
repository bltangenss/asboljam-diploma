import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// Opt in only on a NEW standard prepare_stock_e2e.py fixture and its dedicated API/worker.
test.skip(!process.env.PREDAS_DEBRIEF_FIXTURE,'Requires a fresh synthetic shift, API and worker');

test('manager keeps distinct post-shift observations and hypotheses and analyst sees a corrected fact',async({browser,page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_DEBRIEF_FIXTURE!,'utf8')),base=new URL(test.info().project.use.baseURL as string).origin;
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['SYNTHETIC','DEMO']);
 const day=f.baseline_date,branch=f.branch_id,meal=f.meal_id,errors:string[]=[],headers=new Map<Page,Record<string,string>>();
 async function get(p:Page,route:string){
  const r=await p.request.get('/api/v1'+route);expect(r.status(),route).toBe(200);return r.json();
 }
 async function command(p:Page,method:'POST'|'PUT',route:string,data:object,status=200){
  const r=await p.request.fetch('/api/v1'+route,{method,headers:{...headers.get(p),'Idempotency-Key':randomUUID()},data});
  expect(r.status(),route).toBe(status);return r.json();
 }
 async function login(p:Page,email:string,password:string,role:string,lang:string){
  p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),lang);
  await p.goto('/');await p.locator('input[type=email]').fill(email);await p.locator('input[type=password]').fill(password);
  await p.getByRole('button',{name:lang==='ru'?'Войти в систему':'Жүйеге кіру',exact:true}).click();await expect(p.locator('input[type=password]')).toHaveCount(0);
  const session=await get(p,'/session/me');expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[branch],role});
  headers.set(p,{Origin:base,'X-CSRF-Token':session.csrf_token});
 }
 async function open(p:Page){
  await p.goto('/dashboard');const review=p.getByTestId('forecast-review');await review.locator('summary').first().click();
  const tool=p.getByTestId('forecast-debrief');await tool.locator('summary').first().click();return tool;
 }
 await login(page,f.email,f.password,'admin','ru');
 const manager=await browser.newContext({baseURL:base}),analyst=await browser.newContext({baseURL:base});
 try{
  const m=await manager.newPage(),a=await analyst.newPage();
  for(const [actor,role,lang] of [[m,'manager','ru'],[a,'analyst','kk']] as const){
   const email=randomUUID()+'@fixture.invalid',password=randomUUID();
   await command(page,'POST','/users',{role,email,password,branch_ids:[branch]},201);await login(actor,email,password,role,lang);
  }
  const run=await command(m,'POST','/forecasts',{branch_id:branch,model:'seasonal_naive_7',origin:f.forecast_origin},202);
  let saved='';
  await expect.poll(async()=>{const job=await get(m,'/runs/'+run.run_id);saved=job.result_id;return job.status},{timeout:90000}).toBe('succeeded');
  const forecastBefore=await get(m,'/forecasts/'+saved),body={branch_id:branch,business_date:day};
  const line={meal_id:meal,state:'sold',units_sold:11,available_portions:11,stockout_flag:1,stockout_time:'13:30',replenished_time:'13:50',unserved_portions:0,promo:0,price_kzt:'1500'};
  await command(m,'PUT','/day-close',{...body,expected_version:0,is_open:1,lines:[line]});
  await command(m,'POST','/day-close/close',{...body,expected_version:1});
  const addr='/forecast-debrief?'+new URLSearchParams({...body,meal_id:meal});
  const first=await get(m,addr);expect(first).toMatchObject({can_record:true,versions:{},notes:[],evidence:{fact_status:'closed',forecast_kind:'synthetic_demo',actual_units:11}});
  let tool=await open(m);await expect(tool).toContainText('13:30');
  await expect(tool).toContainText('Посчитано невыданных порций · 0');
  await expect(tool).toContainText('Записанный перерыв 20 мин.');
  await tool.getByRole('combobox',{name:'Тема',exact:true}).selectOption('queue');
  await tool.getByLabel('Что вы наблюдали?').fill('У стойки стояла очередь в 13:20');
 const observation=tool.getByRole('article').getByText('У стойки стояла очередь в 13:20',{exact:true});
 await expect(observation).toHaveCount(0);
  await tool.getByRole('button',{name:'Сохранить запись',exact:true}).click();
 await expect(observation).toBeVisible();
  await tool.getByLabel('Вид записи').selectOption('hypothesis');await tool.getByRole('combobox',{name:'Тема',exact:true}).selectOption('event');
  await tool.getByLabel('Как это могло повлиять?').fill('Покупатели могли прийти после собрания');
 const hypothesis=tool.getByRole('article').getByText('Покупатели могли прийти после собрания',{exact:true});
 await expect(hypothesis).toHaveCount(0);
 await tool.getByRole('button',{name:'Сохранить запись',exact:true}).click();await expect(hypothesis).toBeVisible();
  const before=await get(m,addr);expect(before.versions).toEqual({hypothesis:1,observation:1});
  await m.reload();tool=await open(m);await expect(tool).toContainText('У стойки стояла очередь');
  await tool.getByRole('combobox',{name:'Тема',exact:true}).selectOption('queue');await tool.getByLabel('Что вы наблюдали?').fill('Очередь была в 13:25');
  await tool.getByLabel('Почему меняете предыдущую версию').fill('Сверены часы на кассе');await tool.getByRole('button',{name:'Сохранить запись'}).click();
 await expect(tool.getByRole('article').getByText('Очередь была в 13:25',{exact:true})).toBeVisible();
  expect((await get(m,'/forecasts/'+saved)).predictions).toEqual(forecastBefore.predictions);
  await command(m,'POST','/day-close/reopen',{...body,expected_version:2,reason:'Проверка пересчитанных продаж'});
  await command(m,'PUT','/day-close',{...body,expected_version:3,is_open:1,lines:[{...line,units_sold:12,available_portions:12,unserved_portions:3}]});
  await command(m,'POST','/day-close/close',{...body,expected_version:4,correction_reason:'Сверено с исправленным отчётом кассы'});
  const corrected=await get(a,addr);
  expect(corrected.evidence.actual_units).toBe(12);expect(corrected.can_record).toBe(false);expect(corrected.notes).toHaveLength(3);
  expect(corrected.notes.every((n:any)=>n.evidence.actual_units===11&&n.fact_state==='changed'&&n.closure_changed)).toBe(true);
  expect(corrected.evidence.stockout_observation.unserved_portions).toBe(3);
  expect(corrected.notes.every((n:any)=>n.evidence.stockout_observation.unserved_portions===0)).toBe(true);
  const read=await open(a);await expect(read).toContainText('Жазба жасалғаннан кейін ауысым деректері өзгерді.');
  await expect(read.getByRole('button',{name:'Жазбаны сақтау'})).toHaveCount(0);
  expect(errors).toEqual([]);
 }finally{await manager.close();await analyst.close()}
});
