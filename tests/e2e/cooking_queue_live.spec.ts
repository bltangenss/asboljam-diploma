import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

test.skip(!process.env.PREDAS_COOKING_QUEUE_FIXTURE,'Requires an isolated kitchen fixture and a worker');
test('two kitchen users see the same progress and revisit completed work before starting a replacement plan',async({page,browser})=>{
 test.setTimeout(240000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_COOKING_QUEUE_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode,f.baseline_date]).toEqual(['SYNTHETIC','DEMO','2026-01-01']);
 const origin=new URL(test.info().project.use.baseURL as string).origin;
 const failures:string[]=[];
 async function get(target:Page,url:string){
  const res=await target.request.get('/api/v1'+url);expect(res.status(),url).toBe(200);return res.json();
 }
 async function login(target:Page,email:string,password:string,role:string,lang:string){
  target.on('pageerror',e=>failures.push(e.message));
  await target.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
  await target.goto('/');await target.locator('input[type=email]').fill(email);await target.locator('input[type=password]').fill(password);
  await target.getByRole('button',{name:lang==='ru'?'Войти в систему':'Жүйеге кіру',exact:true}).click();
  await expect(target.locator('input[type=password]')).toHaveCount(0);
  const session=await get(target,'/session/me');
  expect(session.user).toMatchObject({organization_id:f.organization_id,role,branch_ids:[f.branch_id]});
  return session;
 }
 const session=await login(page,f.email,f.password,'admin','ru');
 async function post(url:string,data:object,code:number){
  const res=await page.request.post('/api/v1'+url,{data,headers:{Origin:origin,'X-CSRF-Token':session.csrf_token,'Idempotency-Key':randomUUID()}});
  expect(res.status(),url).toBe(code);return res.json();
 }
 const email=randomUUID()+'@fixture.invalid',password=randomUUID();
 await post('/users',{branch_ids:[f.branch_id],role:'warehouse',email,password},201);
 const reader=await browser.newContext({baseURL:origin,viewport:{width:390,height:844}});
 try{
  const worker=await reader.newPage();await login(worker,email,password,'warehouse','kk');
  const branch=f.branch_id,q=new URLSearchParams({branch_id:branch,target_date:f.baseline_date});
  const run=await post('/forecasts',{branch_id:branch,origin:f.forecast_origin,model:'seasonal_naive_7'},202);
  let forecastId='';
  await expect.poll(async()=>{const r=await get(page,'/runs/'+run.run_id);forecastId=r.result_id;return r.status},{timeout:90000}).toBe('succeeded');
  const forecast=await get(page,'/forecasts/'+forecastId);
  async function select(portions:number,version:number){
   const lines=forecast.predictions.map((dish:{meal_id:string})=>({meal_id:dish.meal_id,portions:dish.meal_id===f.meal_id?portions:0}));
   expect(lines.filter((dish:{portions:number})=>dish.portions>0)).toHaveLength(1);
   const plan=await post('/production-plans',{branch_id:branch,forecast_id:forecastId,portions:lines,
    name:'План на '+portions+' порций',reason:'Количество выбрано кухней на эту смену'},201);
   await post('/working-plan',{branch_id:branch,production_plan_id:plan.id,expected_version:version,
    reason_code:'other',reason:'Проверен действующий вариант'},201);
   return plan.id;
  }
  await page.goto('/dashboard');await page.getByRole('navigation',{name:'Навигация раздела'}).getByRole('link',{name:'Очередь готовки'}).click();
  const area=page.getByTestId('cooking-queue'),other=worker.getByTestId('cooking-queue');
  await expect(area).toContainText('На этот день ещё не выбран рабочий план');
  await select(25,0);await area.getByRole('button',{name:'Обновить очередь'}).click();
  await area.getByRole('button',{name:'Начать готовить'}).click();await expect(area).toContainText('Статус сохранён · В работе');
  await worker.goto('/inventory');await worker.getByRole('navigation',{name:'Бөлім ішіндегі навигация'}).getByRole('link',{name:'Дайындау кезегі'}).click();
  await expect(other).toContainText('Дайындалып жатыр');await expect(other).toContainText('Басқа қызметкер');
  await expect(other.getByRole('button',{name:'Дайын деп белгілеу'})).toHaveCount(0);
  await area.getByRole('button',{name:'Отметить готовым'}).click();await expect(area).toContainText('Статус сохранён · Готово');
  const selectedId=await select(30,1);await area.getByRole('button',{name:'Обновить очередь'}).click();
  await expect(area).toContainText('25 порц. по плану');await expect(area).toContainText('30 порц.');
  await area.getByRole('button',{name:'Начать готовить'}).click();
  await expect(area.getByRole('button',{name:'Подтвердить изменение'})).toBeDisabled();
  await area.getByRole('checkbox',{name:/Проверил отметки/}).check();await area.getByLabel('Причина').fill('Уточнили готовый объём у повара');
  await area.getByRole('button',{name:'Подтвердить изменение'}).click();await expect(area).toContainText('Статус сохранён · В работе');
  await other.getByRole('button',{name:'Кезекті жаңарту'}).click();await expect(other).toContainText('30 порция');
  const result=await get(worker,'/cooking-queue?'+q);
  expect(result.rows).toMatchObject([{meal_id:f.meal_id,state:'in_progress',revision:1,actor_id:session.user.id,planned_portions:30}]);
  expect(result.previous_rows).toMatchObject([{meal_id:f.meal_id,state:'ready',revision:2,actor_id:session.user.id,planned_portions:25}]);
  // A later saved alternative is not the selected plan shown during day closure.
  await post('/production-plans',{branch_id:branch,forecast_id:forecastId,
   portions:forecast.predictions.map((dish:{meal_id:string})=>({meal_id:dish.meal_id,portions:dish.meal_id===f.meal_id?99:0})),
   name:'Невыбранный вариант',reason:'Отдельный вариант для сравнения'},201);
  await page.goto('/dashboard');
  await expect(page.getByTestId('today-production-basis')).toContainText('План на 30 порций');
  await expect(page.locator('.day-step-forecast')).toContainText('30 порций по плану');
  await page.locator('.day-step-purchase').getByRole('button').click();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({forecast:forecastId,production_plan_id:selectedId});
  await expect(page.getByLabel('Основание потребности',{exact:true})).toHaveValue(selectedId);
  await expect(page.getByTestId('production-saved')).toContainText('План на 30 порций');
  await page.goto('/day-close');
  const comparison=page.getByTestId('day-close-cooking'),meal=page.locator('[data-menu-meal="'+f.meal_id+'"]');
  await expect(page.getByText('Выбранный рабочий план для справки',{exact:false})).toContainText('План на 30 порций');
  await page.getByRole('button',{name:'Да, работало',exact:true}).click();
  await meal.getByRole('button',{name:'Продавалось',exact:true}).click();
  await meal.getByRole('checkbox',{name:'Учитывать приготовление и остатки'}).check();
  await expect(meal.getByLabel('Приготовлено за день',{exact:true})).toHaveValue('');
  await comparison.locator('summary').first().click();
  await expect(comparison.locator('tbody tr')).toHaveCount(1);
  await expect(comparison.locator('tbody tr')).toContainText('Не измерено');
  await meal.getByLabel('Приготовлено за день',{exact:true}).fill('28');
  await expect(comparison.locator('tbody tr')).toContainText('На 2 меньше');
  await comparison.getByText('Отметки по прежним планам',{exact:false}).click();
  await expect(comparison.locator('li')).toContainText('25 порц. по плану');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Черновик сохранён'})).toBeVisible();
  const closure=await get(page,'/day-close?'+new URLSearchParams({branch_id:branch,business_date:f.baseline_date}));
  expect(closure.plan_reference).toMatchObject({selection_version:2,freshness:'unchanged',reason:null});
  const measured=closure.meals.find((row:{meal_id:string})=>row.meal_id===f.meal_id);
  expect(measured.reference.planned_portions).toBe(30);
  expect(measured.entry.kitchen.prepared_portions).toBe(28);
  expect(measured.entry.kitchen.leftover_portions).toBeNull();
  expect((await get(page,'/cooking-queue?'+q)).rows[0].state).toBe('in_progress');
  expect(failures).toEqual([]);
 }finally{await reader.close()}
});
