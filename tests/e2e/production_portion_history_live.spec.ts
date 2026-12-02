import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';

// The isolated API and worker use a fresh prepare_stock_e2e.py --portion-history fixture.
test.skip(!process.env.PREDAS_PORTION_HISTORY_FIXTURE,'Requires a fresh isolated portion history fixture and worker');

test('compare editable and saved portion counts against verified weekdays, then read the selected version as analyst',async({page,browser})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_PORTION_HISTORY_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect(f.data_origin).toBe('SYNTHETIC');
 async function login(target:Page,email:string,password:string){
  await target.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await target.goto('/');await target.locator('input[type=email]').fill(email);await target.locator('input[type=password]').fill(password);
  await target.getByRole('button',{name:'Войти в систему',exact:true}).click();
  await expect(target.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 }
 await login(page,f.email,f.password);
 const me=await(await page.request.get('/api/v1/session/me')).json();expect(me.user.organization_id).toBe(f.organization_id);
 await page.goto('/forecasts');await page.locator('.planning-options summary').click();
 await page.locator('.planning-options select').selectOption('hist_gradient_boosting');
 const queued=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/forecasts'&&r.request().method()==='POST');
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 expect((await queued).status()).toBe(202);await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});
 const forecastId=new URL(page.url()).pathname.split('/').at(-1)!;
 const forecast=await(await page.request.get('/api/v1/forecasts/'+forecastId)).json();
 expect(forecast.explanation.rows[0].comparison_days).toHaveLength(8);
 const area=page.getByTestId('production-planning'),comparison=page.getByTestId('production-portion-history');
 const notifications:string[]=[];
 const record=(r:{url():string;method():string})=>{if(/\/api\/v1\/(forecasts|production|sales|procurement|imports|stock|runs)/.test(r.url()))notifications.push(r.method())};
 await comparison.locator('summary').click();
 await expect(comparison.getByText('Введите целое число порций для этого блюда в таблице плана.')).toBeVisible();
 page.on('request',record);
 const input=area.getByRole('spinbutton');
 await input.fill('10');
 const summary=comparison.getByRole('list',{name:'Итог сравнения'});
 await expect(summary.getByText(/Продали больше плана/)).toContainText('5');
 await expect(summary.getByText(/Блюдо закончилось/)).toContainText('1');
 await expect(summary.getByText(/Продажи укладывались/)).toContainText('1');
 const table=comparison.getByRole('region',{name:'Продажи в предыдущие дни'});
 await expect(table.getByRole('row',{name:/25.12.2025/})).toContainText('24');
 await expect(table.getByRole('row',{name:/18.12.2025/})).toContainText('Блюдо закончилось');
 await expect(table.getByRole('row',{name:/11.12.2025/}).getByRole('cell',{name:'0',exact:true})).toBeVisible();
 await expect(table.getByRole('row',{name:/04.12.2025/})).toContainText('не предлагалось');
 await input.fill('0');await expect(summary.getByText(/Продали больше плана/)).toContainText('6');
 await input.fill('30');await expect(summary.getByText(/Продажи укладывались/)).toContainText('6');
 expect(notifications).toEqual([]);page.off('request',record);
 const editor=page.getByTestId('production-editor');
 await editor.getByLabel('Название варианта').fill('30 порций на четверг');
 await editor.getByLabel('Почему выбраны эти порции').fill('Проверены продажи по четвергам');
 const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-plans'&&r.request().method()==='POST');
 await editor.getByRole('button',{name:'Сохранить новый вариант',exact:true}).click();
 const savedResponse=await saved;expect(savedResponse.status()).toBe(201);const plan=await savedResponse.json();
 await expect(page).toHaveURL(new RegExp('production_plan_id='+plan.id));
 await expect(page.getByTestId('production-saved')).toBeVisible();
 if(await comparison.getAttribute('open')===null)await comparison.locator('summary').click();
 await expect(comparison.getByText(/Сохранённый план · 30/)).toBeVisible();
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':me.csrf_token,'Idempotency-Key':randomUUID()};
 const other=await page.request.post('/api/v1/production-plans',{headers,data:{name:'Вариант на 5 порций',
  reason:'Проверка выбора варианта',branch_id:f.branch_id,forecast_id:forecastId,portions:[{meal_id:f.meal_id,portions:5}]}});
 expect(other.status()).toBe(201);const otherPlan=await other.json();
 const email=randomUUID()+'@fixture.invalid',password=randomUUID()+'A2!';
 const created=await page.request.post('/api/v1/users',{headers,data:{email,password,role:'analyst',branch_ids:[f.branch_id]}});
 expect(created.status()).toBe(201);
 const context=await browser.newContext({baseURL:new URL(page.url()).origin});
 try{
  const reader=await context.newPage();await login(reader,email,password);
  await reader.goto('/forecasts/'+forecastId+'?production_plan_id='+plan.id);
  const review=reader.getByTestId('production-portion-history');await review.locator('summary').click();
  await expect(review.getByText(/Сохранённый план · 30/)).toBeVisible();
  await expect(reader.getByTestId('production-planning').getByRole('spinbutton')).toHaveCount(0);
  await reader.getByLabel('Сохранённый вариант',{exact:true}).selectOption(otherPlan.id);
  await expect(reader).toHaveURL(new RegExp('production_plan_id='+otherPlan.id));
  await expect(reader.getByTestId('production-saved')).toContainText('Вариант на 5 порций');
  if(await review.getAttribute('open')===null)await review.locator('summary').click();
  await expect(review.getByText(/Сохранённый план · 5/)).toBeVisible();
  await expect(review.getByRole('list',{name:'Итог сравнения'}).getByText(/Продали больше плана/)).toContainText('6');
 }finally{await context.close()}
});
