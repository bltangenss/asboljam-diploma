import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_WORKLOAD_FIXTURE,'Requires an isolated stock fixture, server and worker');
test('a kitchen manager sizes the shift, preserves the production plan and explicitly reuses the previous norms', async({page,browser})=>{
  test.setTimeout(180000);
  const fixture=JSON.parse(readFileSync(process.env.PREDAS_WORKLOAD_FIXTURE!,'utf8'));
  expect(path.resolve(fixture.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
  expect(fixture.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
  expect([fixture.data_origin,fixture.usage_mode]).toEqual(['SYNTHETIC','DEMO']);
  const branch=fixture.branch_id;
  const origin=new URL(test.info().project.use.baseURL as string).origin;
  async function read(actor:Page,route:string){
    const reply=await actor.request.get('/api/v1'+route);
    expect(reply.status(),route).toBe(200);
    return reply.json();
  }
  async function login(actor:Page,email:string,password:string,role:string){
    await actor.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
    await actor.goto('/');
    await actor.locator('input[type=email]').fill(email);
    await actor.locator('input[type=password]').fill(password);
    await actor.getByRole('button',{name:'Войти в систему',exact:true}).click();
    await expect(actor.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
    const session=await read(actor,'/session/me');
    expect(session.user).toMatchObject({branch_ids:[branch],organization_id:fixture.organization_id,role});
    return {Origin:origin,'X-CSRF-Token':session.csrf_token as string};
  }
  const headers=await login(page,fixture.email,fixture.password,'admin');
  async function post(route:string,data:object,status:number){
    const reply=await page.request.post('/api/v1'+route,{data,headers:{...headers,'Idempotency-Key':randomUUID()}});
    expect(reply.status(),route).toBe(status);
    return reply.json();
  }
  async function waitResult(id:string){
    let result='';
    await expect.poll(async()=>{
      const run=await read(page,'/runs/'+id);
      expect(run.status).not.toBe('failed');
      result=run.result_id;
      return run.status;
    },{timeout:90000,intervals:[250,500,1000]}).toBe('succeeded');
    return result;
  }
  const forecast=await post('/forecasts',{branch_id:branch,origin:fixture.forecast_origin,model:'seasonal_naive_7'},202);
  const forecastId=await waitResult(forecast.run_id);
  const createProduction=(name:string,portions:number)=>post('/production-plans',{
    branch_id:branch,forecast_id:forecastId,name,reason:'Управляющий указал число порций для кухонной смены',
    portions:[{meal_id:fixture.meal_id,portions}],
  },201);
  const first=await createProduction('Кухня на 23 порции',23);
  const second=await createProduction('Кухня на 33 порции',33);
  const procurementRun=await post('/procurement',{branch_id:branch,forecast_id:forecastId,production_plan_id:first.id,budget:'10000',strategy:'point'},202);
  const procurementId=await waitResult(procurementRun.run_id);
  const originalKitchen=await read(page,'/production-plans/'+first.id);
  const originalProcurement=await read(page,'/plans/'+procurementId);
  const list='/workload-sheets?'+new URLSearchParams({branch_id:branch});
  const detail=(id:string)=>'/workload-sheets/'+id+'?branch_id='+encodeURIComponent(branch);
  expect((await read(page,list)).total).toBe(0);
  const common=page.getByLabel('Общая подготовка и уборка, чел.-мин',{exact:true});
  const window=page.getByLabel('Рабочих минут на повара',{exact:true});
  const cooks=page.getByLabel('Запланировано поваров',{exact:true});
  const batch=page.getByLabel(/^Порций в партии · /);
  const perBatch=page.getByLabel(/^Чел.-мин на партию · /);
  const setup=page.getByLabel(/^Подготовка блюда, чел.-мин · /);
  const save=page.getByRole('button',{name:'Сохранить лист смены',exact:true});
  const result=page.getByRole('region',{name:'Расчёт загрузки',exact:true});
  const metric=(label:string)=>result.locator('dl > div').filter({has:page.getByText(label,{exact:true})}).locator('dd');
  async function openEditor(productionId:string){
    await page.goto('/forecasts/'+forecastId+'?production_plan_id='+productionId);
    await page.getByText('Рассчитать загрузку поваров',{exact:true}).click();
    await expect(page).toHaveURL(url=>url.pathname==='/workload'&&url.searchParams.get('production_plan_id')===productionId);
  }
  async function preview(productionId:string){
    const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-plans/'+productionId+'/workload/preview'&&r.request().method()==='POST');
    await page.getByRole('button',{name:'Проверить загрузку',exact:true}).click();
    const response=await pending;
    expect(response.status()).toBe(200);
    return response.json();
  }
  await openEditor(first.id);
  await common.fill('10');await window.fill('30');await cooks.fill('1');
  const unknown=await preview(first.id);
  expect(unknown).toMatchObject({status:'incomplete',missing_meal_ids:[fixture.meal_id],total_person_minutes:null,minimum_cooks:null,shortage_minutes:null});
  await expect(result.getByRole('status')).toContainText('Для части блюд ещё нет норм');
  await expect(metric('Минимум поваров')).toHaveText('не менее 1');
  await expect(result.getByRole('status')).toContainText('Пока нельзя подтвердить');
  await expect(result.getByText('Свободно, чел.-мин',{exact:true})).toHaveCount(0);
  await common.fill('37.50');
  const alreadyOver=await preview(first.id);
  expect(alreadyOver).toMatchObject({status:'incomplete',known_person_minutes:'37.50',available_person_minutes:'30.00',shortage_minutes:null});
  await expect(metric('Дефицит по известным работам, чел.-мин')).toHaveText('не менее 7,50');
  await expect(metric('Минимум поваров')).toHaveText('не менее 2');
  await common.fill('10');
  expect((await read(page,list)).total).toBe(0);
  await batch.fill('10');await perBatch.fill('8.50');await setup.fill('2');
  const complete=await preview(first.id);
  expect(complete).toMatchObject({status:'complete',total_person_minutes:'37.50',minimum_cooks:2,shortage_minutes:'7.50',
    rows:[{meal_id:fixture.meal_id,portions:23,batches:3,person_minutes:'27.50',norm_source:'manual'}]});
  await expect(metric('Нужно, чел.-мин')).toHaveText('37,50');
  await expect(metric('Минимум поваров')).toHaveText('2');
  await expect(metric('Не хватает, чел.-мин')).toHaveText('7,50');
  await expect(save).toBeDisabled();
  const reason='Проверены нормы кухни и фактически доступное окно для одного повара';
  await page.getByLabel('Причина сохранения',{exact:true}).fill(reason);
  const saving=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-plans/'+first.id+'/workload'&&r.request().method()==='POST');
  await save.click();
  const receipt=await saving;
  expect(receipt.status()).toBe(201);
  const sheet=await receipt.json();
  expect(sheet).toMatchObject({branch_id:branch,production_plan_id:first.id,reason,preview_fingerprint:complete.preview_fingerprint});
  await expect(page).toHaveURL(url=>url.pathname==='/workload'&&url.searchParams.get('sheet')===sheet.id);
  await page.reload();
  await expect(page.getByText(reason,{exact:true})).toBeVisible();
  expect((await read(page,detail(sheet.id)))).toEqual(sheet);
  for(const role of ['analyst','warehouse']){
    const email=role+'-'+randomUUID()+'@fixture.invalid',password=randomUUID();
    await post('/users',{role,email,password,branch_ids:[branch]},201);
    const context=await browser.newContext({baseURL:origin});
    try{
      const viewer=await context.newPage();
      await login(viewer,email,password,role);
      await viewer.locator('button:visible').filter({hasText:role==='warehouse'?/^Склад$/:/^Прогноз$/}).first().click();
      await viewer.getByRole('link',{name:'Листы смены',exact:true}).click();
      await viewer.getByRole('link',{name:/Кухня на 23 порции/}).click();
      await expect(viewer.getByText(reason,{exact:true})).toBeVisible();
      await expect(viewer.getByRole('button',{name:'Сохранить лист смены'})).toHaveCount(0);
      expect(await read(viewer,detail(sheet.id))).toEqual(sheet);
    }finally{await context.close()}
  }
  await openEditor(second.id);
  await common.fill('11');await window.fill('40');await cooks.fill('3');
  await page.getByRole('combobox',{name:'Лист с нормами',exact:true}).selectOption(sheet.id);
  await expect(batch).toHaveValue('');
  await page.getByRole('button',{name:'Взять нормы из листа',exact:true}).click();
  await expect.poll(async()=>[Number(await batch.inputValue()),Number(await perBatch.inputValue()),Number(await setup.inputValue())]).toEqual([10,8.5,2]);
  expect([await common.inputValue(),await window.inputValue(),await cooks.inputValue()]).toEqual(['11','40','3']);
  const reused=await preview(second.id);
  expect(reused).toMatchObject({norms_source:{sheet_id:sheet.id,production_plan_id:first.id},settings:{available_minutes_per_cook:40,planned_cooks:3},
    total_person_minutes:'47.00',shortage_minutes:'0.00',spare_minutes:'73.00',rows:[{portions:33,batches:4,norm_source:'copied'}]});
  expect((await read(page,list)).total).toBe(1);
  expect(await read(page,'/production-plans/'+first.id)).toEqual(originalKitchen);
  expect(await read(page,'/plans/'+procurementId)).toEqual(originalProcurement);
});
