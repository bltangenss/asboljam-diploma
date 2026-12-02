import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

// Opt in with the credentials file of a NEW synthetic prepare_stock_e2e.py fixture.
// API, durable worker and Vite must all point to the same disposable environment.
test.skip(!process.env.PREDAS_CAPACITY_FIXTURE,'Requires a fresh isolated SYNTHETIC kitchen fixture');

test('manager fits HGB, applies a capacity suggestion and reopens the human-edited saved version',async({page})=>{
 test.setTimeout(180000);
 const fixture=JSON.parse(readFileSync(process.env.PREDAS_CAPACITY_FIXTURE!,'utf8'));
 expect(fixture.data_origin).toBe('SYNTHETIC');expect(fixture.usage_mode).toBe('DEMO');
 expect(fixture.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function read(path:string){const res=await page.request.get('/api/v1'+path);expect(res.status()).toBe(200);return res.json()}
 const identity=await read('/session/me');expect(identity.user.organization_id).toBe(fixture.organization_id);expect(identity.user.branch_ids).toEqual([fixture.branch_id]);
 async function book(reference:string,portions:number){
  const response=await page.request.post('/api/v1/meal-reservations',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':identity.csrf_token,'Idempotency-Key':randomUUID()},
   data:{branch_id:fixture.branch_id,service_date:'2026-01-01',reference,lines:[{meal_id:fixture.meal_id,portions}]}});
  expect(response.ok()).toBe(true);
 }
 await book('BANQUET-A',6);
 await page.goto('/forecasts');await page.locator('.planning-options summary').click();await page.locator('.planning-options select').selectOption('hist_gradient_boosting');
 const enqueued=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/forecasts'&&response.request().method()==='POST');
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();expect((await enqueued).status()).toBe(202);
 await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});
 const forecastId=new URL(page.url()).pathname.split('/').at(-1)!;
 const forecast=await read('/forecasts/'+forecastId);
 expect(forecast).toMatchObject({model:'hist_gradient_boosting',target_date:'2026-01-01',branch_id:fixture.branch_id});
 expect(forecast.predictions[0].p90).toBeGreaterThanOrEqual(forecast.predictions[0].p10);
 const plansPath='/production-plans?branch_id='+encodeURIComponent(fixture.branch_id)+'&forecast_id='+forecastId;
 expect((await read(plansPath)).items).toEqual([]);
 const tool=page.getByTestId('production-suggestion');await tool.locator('summary').click();await tool.getByLabel('Лимит кухни, порций').fill('12');await tool.getByLabel('Приоритет').selectOption('avoid_shortage');
 const suggested=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/production-suggestion');
 await tool.getByRole('button',{name:'Рассчитать порции',exact:true}).click();const response=await suggested;expect(response.status()).toBe(200);const proposal=await response.json();
 expect(proposal).toMatchObject({method:'interval_minimax_v1',forecast_id:forecastId,branch_id:fixture.branch_id,capacity:12,priority:'avoid_shortage',total_portions:12});
 expect(proposal.confirmed_total).toBe(6);expect(proposal.rows[0].confirmed_minimum).toBe(6);expect(proposal.reservations_fingerprint).toMatch(/^[a-f0-9]{64}$/);
 const area=page.getByTestId('production-planning'),editor=page.getByTestId('production-editor');
 await expect(area.getByRole('spinbutton')).toHaveValue('');await tool.getByRole('button',{name:'Применить в черновике',exact:true}).click();await expect(area.getByRole('spinbutton')).toHaveValue('12');expect((await read(plansPath)).items).toEqual([]);
 const save=editor.getByRole('button',{name:'Сохранить новый вариант',exact:true});
 await editor.getByLabel('Название варианта').fill('Учебная смена на 11 порций');await editor.getByLabel('Почему выбраны эти порции').fill('Управляющий подтвердил 11 порций на эту смену');
 await area.getByRole('spinbutton').fill('5');await expect(save).toBeDisabled();await expect(area).toContainText('минимум 6');await area.getByRole('spinbutton').fill('11');
 await book('BANQUET-B',2);
 const conflict=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-plans'&&r.request().method()==='POST');await save.click();expect((await conflict).status()).toBe(409);
 await expect(area.getByText(/Подтверждённые заказы изменились/)).toBeVisible();await expect(area.getByRole('spinbutton')).toHaveValue('11');await expect(save).toBeDisabled();expect((await read(plansPath)).items).toEqual([]);
 const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-suggestion');await tool.getByRole('button',{name:'Рассчитать порции',exact:true}).click();const freshProposal=await (await refreshed).json();expect(freshProposal.confirmed_total).toBe(8);expect(freshProposal.reservations_fingerprint).not.toBe(proposal.reservations_fingerprint);
 await tool.getByRole('button',{name:'Применить в черновике',exact:true}).click();await area.getByRole('spinbutton').fill('11');
 const saving=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-plans'&&r.request().method()==='POST');
 await editor.getByRole('button',{name:'Сохранить новый вариант',exact:true}).click();const savedResponse=await saving;expect(savedResponse.status()).toBe(201);const saved=await savedResponse.json();
 expect(saved.portions[0]).toMatchObject({meal_id:fixture.meal_id,portions:11});expect(saved.suggestion_basis).toMatchObject({capacity:12,priority:'avoid_shortage',rows:freshProposal.rows,confirmed_total:8,reservations_fingerprint:freshProposal.reservations_fingerprint});
 await expect(page.getByTestId('production-saved')).toContainText('Учебная смена на 11 порций');await page.reload();await expect(page.getByTestId('production-saved')).toContainText('лимит кухни 12');
 const reopened=await read('/production-plans/'+saved.id);expect(reopened.portions).toEqual(saved.portions);expect(reopened.suggestion_basis).toEqual(saved.suggestion_basis);
 expect((await read(plansPath)).items).toHaveLength(1);expect((await read('/forecasts/'+forecastId)).predictions).toEqual(forecast.predictions);expect(errors).toEqual([]);
});
