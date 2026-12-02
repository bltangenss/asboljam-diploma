import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';

// Opt in with a new prepare_stock_e2e.py --menu-launch fixture and matching isolated API.
test.skip(!process.env.PREDAS_MENU_LAUNCH_FIXTURE,'Requires a separate generated menu-launch fixture');

test('new dish receives an observed-sales guide only with two comparable recipes',async({page})=>{
 const fixture=JSON.parse(readFileSync(process.env.PREDAS_MENU_LAUNCH_FIXTURE!,'utf8'));
 expect(fixture.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect(fixture.data_origin).toBe('SYNTHETIC');
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const identity=await page.request.get('/api/v1/session/me');expect(identity.status()).toBe(200);
 expect((await identity.json()).user).toMatchObject({organization_id:fixture.organization_id,branch_ids:[fixture.branch_id]});
 const mutations:string[]=[];page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations.push(r.method()+' '+new URL(r.url()).pathname)});
 await page.goto('/recipes');const section=page.getByTestId('menu-launch');await section.locator('summary').click();
 async function select(id:string){
  await section.getByRole('combobox').selectOption(id);
  const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/menu-launch'&&new URL(r.url()).searchParams.get('meal_id')===id);
  await section.getByRole('button',{name:'Получить ориентир'}).click();
  const response=await reply;expect(response.status()).toBe(200);return response.json();
 }
 const multi=await select('launch-new');expect(multi).toMatchObject({status:'estimate',estimated_observed_sales:28,observed_range:{min:20,max:36},branch_id:fixture.branch_id,own_observation_days:0,recipe_source:'canonical_csv',target_date:'2026-01-01',history_end:'2025-12-31',data_origin:'SYNTHETIC',usage_mode:'DEMO'});
 expect(multi.candidates.filter((row:any)=>row.eligible)).toHaveLength(2);
 await expect(section.locator('.launch-estimate strong')).toHaveText('28');await expect(section.locator('.launch-estimate b')).toHaveText('20–36');
 await expect(section.getByRole('row',{name:/Pilaf with carrot/})).toContainText('Artificial stock ingredient');await expect(section).toContainText('Искусственные данные');
 const one=await select('launch-single');expect(one).toMatchObject({status:'single_analog',estimated_observed_sales:null,observed_range:{min:14,max:14}});
 await expect(section).toContainText('Подходит только одно похожее блюдо');await expect(section).toContainText('14–14');await expect(section.locator('.launch-estimate')).toHaveCount(0);
 const unknown=await select('launch-unmapped');expect(unknown).toMatchObject({status:'missing_recipe',estimated_observed_sales:null});
 await expect(section).toContainText('Проверьте состав');await expect(section.locator('.launch-estimate')).toHaveCount(0);
 const known=await select(fixture.meal_id);expect(known).toMatchObject({status:'sufficient_own_history',own_observation_days:84});
 await expect(section).toContainText('84 / 84');await expect(section.getByRole('button',{name:'Открыть прогноз на день'})).toBeVisible();
 expect(mutations).toEqual([]);
});
