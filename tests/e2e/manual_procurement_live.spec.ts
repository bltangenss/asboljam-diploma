import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {navigate,ru} from './ownerPriceNavigation';

test.skip(!process.env.PREDAS_MANUAL_PROCUREMENT_FIXTURE,'Requires a new artificial REAL/TEST first shift and a worker');

test('first shift without sales calculates raw ingredients and a two-pack purchase, then waits for human approval',async({page})=>{
 test.setTimeout(180000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_MANUAL_PROCUREMENT_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const branch='?branch_id='+encodeURIComponent(f.branch_id);
 async function get(route:string){
  const r=await page.request.get('/api/v1'+route);expect(r.status(),route).toBe(200);return r.json();
 }
 const settings=await get('/settings'+branch),day=settings.data_context.business_date;
 expect([day,settings.data_context.source.source_id]).toEqual([f.business_date,f.source.source_id]);
 expect((await get('/sales'+branch)).total).toBe(0);expect((await get('/forecasts'+branch)).total).toBe(0);
 expect((await get('/plans'+branch)).total).toBe(0);
 const ledger='/stock/ledger'+branch+'&opening_date='+encodeURIComponent(day);
 expect((await get(ledger)).ledger).toBeNull();

 const session=await get('/session/me'),headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
 const activate={branch_id:f.branch_id,meal_id:f.meal_id,recipe_version:'first-shift-v1',effective_date:day,expected_version:0,
  reason:'Explicit artificial first-shift recipe',rows:[{ingredient_id:f.ingredient_id,net_qty_per_portion:'0.2'}]};
 const checked=await page.request.post('/api/v1/stock/recipes/preview',{headers,data:activate});expect(checked.status()).toBe(200);
 const recipe=await page.request.post('/api/v1/stock/recipes',{headers:{...headers,'Idempotency-Key':crypto.randomUUID()},
  data:{...activate,expected_fingerprint:(await checked.json()).preview_fingerprint}});expect(recipe.status()).toBe(200);
 const writes:string[]=[];
 page.on('request',request=>{const route=new URL(request.url()).pathname;if(request.method()!=='GET'&&route.startsWith('/api/v1/'))writes.push(route.slice(7))});
 const gross=page.getByTestId('manual-recipe-requirements');
 await gross.getByRole('button',{name:'Посчитать сырьё по своим порциям'}).click();
 async function meal(panel:typeof gross){
  await panel.getByRole('combobox',{name:'Блюдо из меню'}).selectOption(f.meal_id);
  await panel.getByRole('button',{name:'Добавить блюдо'}).click();
  await panel.getByRole('textbox',{name:/^Порции ·/}).fill('4');
 }
 await meal(gross);await gross.getByRole('button',{name:'Рассчитать ингредиенты'}).click();
 await expect(gross.getByRole('table')).toContainText('1 kg');
 await navigate(page,ru,'purchase');
 await page.getByRole('button',{name:'Рассчитать закупку по своим порциям',exact:true}).click();
 const manual=page.getByTestId('manual-procurement');
 await manual.getByLabel('Название расчёта').fill('Первая смена');
 await manual.getByLabel('Почему выбраны эти порции').fill('Четыре порции для пробного меню');
 await meal(manual);
 await manual.getByRole('button',{name:'Проверить порции и рецептуры'}).click();
 await expect(manual.getByRole('table').first()).toContainText('first-shift-v1');
 await manual.getByText('Валовая потребность по рецептам',{exact:false}).click();
 await expect(manual.getByRole('table').last()).toContainText('1 kg');
 await manual.getByRole('button',{name:'Сохранить эти порции'}).click();
 await expect(page).toHaveURL(/manual_basis_id=/);const savedUrl=page.url(),basisId=new URL(savedUrl).searchParams.get('manual_basis_id');
 await page.reload();await expect(manual.getByText(/Внёс сотрудник/)).toBeVisible();
 await manual.getByLabel('Бюджет закупки, ₸').fill('100.00');
 await manual.getByRole('button',{name:'Рассчитать закупку по этим порциям'}).click();
 await expect(page).toHaveURL(/\/procurement\/[a-zA-Z0-9_-]+$/,{timeout:90000});
 const planId=new URL(page.url()).pathname.split('/').at(-1)!;
 const plan=await get('/plans/'+planId);
 expect(plan).toMatchObject({status:'ready',version:1,forecast_id:null,manual_basis_id:basisId,demand_basis:'manual_portions',target_date:day});
 expect(plan.requirements).toHaveLength(1);expect(plan.requirements[0].ingredient_id).toBe(f.ingredient_id);
 expect([Number(plan.requirements[0].gross_required),Number(plan.requirements[0].usable_stock),plan.lines[0].packs,
  Number(plan.lines[0].pack_qty),Number(plan.total_cost),plan.shortage_count]).toEqual([1,0,2,0.5,100,0]);
 await expect(page.getByTestId('sealed-manual-basis')).toContainText('Первая смена');
 await expect(page.getByRole('button',{name:/Скачать заявку/})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Открыть исходный прогноз'})).toHaveCount(0);
 expect(writes).toEqual(['/stock/recipe-requirements','/procurement/manual-bases/preview','/procurement/manual-bases','/procurement']);
 await page.getByRole('button',{name:'Утвердить план',exact:true}).click();
 const decision=page.getByRole('dialog');await expect(decision.getByRole('button',{name:'Утвердить план',exact:true})).toBeDisabled();
 await decision.getByRole('textbox').fill('Проверены две упаковки и бюджет первой смены');
 await decision.getByRole('button',{name:'Утвердить план',exact:true}).click();
 const downloadButton=page.getByRole('button',{name:/Скачать заявку · Artificial supplier/});
 await expect(downloadButton).toBeVisible();
 const downloading=page.waitForEvent('download');const orderFile=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/supplier-order')&&r.request().method()==='GET');
 await downloadButton.click();
 expect((await downloading).suggestedFilename()).toContain('stock-test-supplier-v2.csv');
 const file=await orderFile;expect(file.status()).toBe(200);expect(await file.text()).toContain('Artificial supplier');
 await page.reload();await expect(downloadButton).toBeVisible();await expect(page.getByTestId('sealed-manual-basis')).toContainText('Первая смена');
 expect((await get('/plans/'+planId)).status).toBe('approved');
 expect((await get('/forecasts'+branch)).total).toBe(0);expect((await get('/sales'+branch)).total).toBe(0);
 expect((await get(ledger)).ledger).toBeNull();
 await page.goto(savedUrl);await expect(page.getByTestId('manual-procurement').getByText(/Внёс сотрудник/)).toBeVisible();
 expect(writes).toEqual(['/stock/recipe-requirements','/procurement/manual-bases/preview','/procurement/manual-bases','/procurement','/plans/'+planId+'/approve']);
});
