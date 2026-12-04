import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

// Only an API connected to a new prepare_onboarding_e2e.py cabinet may receive these writes.
const path=process.env.PREDAS_ONBOARDING_FIXTURE;
test.skip(!path,'Needs an isolated empty onboarding fixture and enabled local self-registration');
const fixture=()=>JSON.parse(readFileSync(path!,'utf8'));
test.beforeEach(async({request,page,baseURL})=>{
 const f=fixture();expect(f.organization_id).toMatch(/^onboarding-browser-[a-f0-9]+$/);
 const login=await request.post('/api/v1/session/login',{headers:{Origin:new URL(baseURL!).origin},data:{email:f.email,password:f.password}});
 expect(login.status()).toBe(200);expect((await login.json()).user.organization_id).toBe(f.organization_id);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
});

async function register(page:Page){
 const suffix=randomUUID();await page.goto('/register');const form=page.locator('.register-form');
 await form.getByLabel('Название заведения').fill('Тестовая асхана '+suffix.slice(0,8));
 await form.getByLabel('Тип заведения').selectOption('canteen');await form.getByLabel('Город').selectOption('almaty');
 await form.getByLabel('Электронная почта').fill(suffix+'@fixture.invalid');
 const password=randomUUID();await form.locator('input[type=password]').nth(0).fill(password);await form.locator('input[type=password]').nth(1).fill(password);
 await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Открыть кабинет'}).click();
 const start=page.getByTestId('get-started');await expect(start).toBeVisible();return start;
}

test('clean signup loads the local Kazakhstan menu without files and opens the correct forecast date',async({page})=>{
 test.setTimeout(120000);
 const start=await register(page),load=start.getByRole('button',{name:'Загрузить демо-данные'});
 const data=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/demo-data');
 await load.click();const response=await data;expect(response.status()).toBe(200);const result=await response.json();
 expect(result).toMatchObject({history_end:'2025-12-31',target_date:'2026-01-01',city_code:'almaty'});
 expect(result.rows.meals).toBeGreaterThan(1);expect(result.rows.daily_sales).toBeGreaterThan(84);
 await expect(start).toHaveCount(0);await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const session=await (await page.request.get('/api/v1/session/me')).json(),branch=session.user.branch_ids[0];
 const dash=await (await page.request.get('/api/v1/dashboard?branch_id='+branch)).json();
 expect(dash.data_origin).toBe('SYNTHETIC');expect(dash.latest_forecast).toBeNull();expect(dash.latest_plans).toEqual([]);
 const catalog=await (await page.request.get('/api/v1/stock/catalog?branch_id='+branch)).json();
 expect(catalog.meals.some((item:any)=>/манты|самса|палау|плов|бауырса|лагман/i.test(item.meal_name))).toBe(true);
 await page.locator('.next-action button').first().click();await expect(page).toHaveURL(/\/forecasts/);
 await expect(page.locator('.planning-form-actions button.primary')).toBeEnabled();await expect(page.getByLabel('Дата прогноза',{exact:true})).toHaveValue('01.01.2026');
});

test('partly imported synthetic cabinet continues setup without offering a rejected demo reload',async({page})=>{
 const start=await register(page);
 const identity=await (await page.request.get('/api/v1/session/me')).json();
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':identity.csrf_token};
 const csv='meal_id,meal_name,base_price_kzt,data_origin\nNEW-01,Учебный плов,1500,SYNTHETIC\n';
 const preview=await page.request.post('/api/v1/imports/preview',{headers,data:{kind:'meals',csv_text:csv}});
 expect(preview.status()).toBe(200);const batch=await preview.json();
 const loaded=await page.request.post('/api/v1/imports/'+batch.id+'/commit',{headers:{...headers,'Idempotency-Key':randomUUID()}});
 expect(loaded.status()).toBe(200);
 // An import in another session can complete while this already-open screen still offers a demo.
 const refusal=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/demo-data');
 await start.getByRole('button',{name:'Загрузить демо-данные'}).click();
 const refused=await refusal;expect(refused.status()).toBe(409);expect((await refused.json()).detail.code).toBe('DEMO_DATA_NOT_EMPTY');
 await expect(start.getByRole('button',{name:'Загрузить демо-данные'})).toHaveCount(0);
 await page.reload();await expect(start).toBeVisible();
 await expect(start.getByRole('button',{name:'Загрузить демо-данные'})).toHaveCount(0);
 await expect(start).toContainText('уже есть данные');await start.getByRole('button',{name:'Продолжить загрузку'}).click();await expect(page).toHaveURL(/\/imports/);
 const menu=await (await page.request.get('/api/v1/stock/catalog?branch_id='+identity.user.branch_ids[0])).json();expect(menu.meals).toHaveLength(1);
});

test('operator-configured empty REAL/TEST venue imports its first branch and reaches a first shift with zero sales',async({page})=>{
 const f=fixture();await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);await page.getByRole('button',{name:'Войти в систему'}).click();
 const onboarding=page.getByTestId('workspace-onboarding');await expect(onboarding).toBeVisible();
 await onboarding.getByRole('button',{name:'Импортировать CSV филиалов',exact:true}).click();await expect(page).toHaveURL(/\/imports/);
 const csv='branch_id,branch_name,data_origin\n'+f.branch_id+',Учебная точка REAL TEST,REAL\n';
 await page.locator('input[type=file]').setInputFiles({name:'branches.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
 await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(page.locator('.cabinet-name')).toContainText('Учебная точка');
 await page.goto('/dashboard');await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 await expect(page.getByTestId('get-started')).toHaveCount(0);await expect(page.getByRole('button',{name:'Загрузить демо-данные'})).toHaveCount(0);
 const settings=await (await page.request.get('/api/v1/settings?branch_id='+f.branch_id)).json();expect(settings.data_context).toMatchObject({data_origin:'REAL',usage_mode:'TEST',history_end:null});
 await page.locator('.next-action button').first().click();await expect(page).toHaveURL(/\/imports/);
 await expect(page.getByRole('combobox',{name:'Данные',exact:true})).toHaveValue('meals');
 const csvMode=page.getByRole('group',{name:'Способ ввода меню'}).getByRole('button',{name:'Файл CSV',exact:true});
 await csvMode.click();await expect(csvMode).toHaveAttribute('aria-pressed','true');
 const menu='meal_id,meal_name,base_price_kzt,data_origin\nM1,Учебное блюдо REAL TEST,1500,REAL\n';
 await page.locator('input[type=file]').setInputFiles({name:'meals.csv',mimeType:'text/csv',buffer:Buffer.from(menu)});
 await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(page.getByText('Данные импортированы транзакционно',{exact:true})).toBeVisible();
 await page.goto('/dashboard');const actions=page.getByTestId('first-week-actions');await expect(actions).toBeVisible();
 await actions.getByRole('button',{name:'Учесть сегодняшнюю смену'}).click();await expect(page).toHaveURL(new RegExp('/day-close\\?date='+settings.data_context.business_date));
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();
 await expect(page.locator('main')).toContainText('Учебное блюдо REAL TEST');
 const sales=await page.request.get('/api/v1/sales?'+new URLSearchParams({branch_id:f.branch_id,meal_id:'M1'}));
 expect(sales.status()).toBe(200);expect((await sales.json()).total).toBe(0);
});
