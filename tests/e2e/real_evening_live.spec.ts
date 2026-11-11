import {test,expect,type Page} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// Explicit opt-in: NEW generated REAL/TEST database, actual venue calendar clock,
// separate API/worker/web processes. No route mocking or supplied demo-date shifts.
test.skip(process.env.ASBOLJAM_EVENING_E2E!=='1','Requires a new isolated artificial REAL/TEST fixture and live API, worker and web.');
async function get(page:Page,route:string){const response=await page.request.get('/api/v1'+route);expect(response.status()).toBe(200);return response.json()}

test('live same-day service completion drives tomorrow cooking and revocation without inventing tomorrow stock',async({page})=>{
 const fixture=JSON.parse(fs.readFileSync(process.env.ASBOLJAM_EVENING_E2E_LOGIN||'.cache/night-evening-live-login.json','utf8'));
 expect(fixture.data_origin).toBe('REAL');expect(fixture.usage_mode).toBe('TEST');expect(path.resolve(fixture.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();const branch=encodeURIComponent(fixture.branch_id);
 const session=await get(page,'/session/me'),origin=new URL(page.url()).origin;
 const post=(route:string,body:object)=>page.request.post('/api/v1'+route,{headers:{Origin:origin,'X-CSRF-Token':session.csrf_token},data:body});
 const before=await get(page,'/settings?branch_id='+branch);expect(before.data_context.business_date).toBe(fixture.business_date);expect(before.data_context.max_forecast_origin).toBe(fixture.forecast_origin);
 const premature=await post('/forecasts',{branch_id:fixture.branch_id,origin:fixture.business_date,model:'seasonal_naive_7'});expect(premature.status()).toBe(422);expect((await premature.json()).detail.code).toBe('ORIGIN_NOT_CLOSED');
 await page.goto('/day-close');const dayInput=page.getByLabel('Дата',{exact:true});await expect(dayInput).toHaveAttribute('max',fixture.business_date);await dayInput.fill(fixture.business_date);
 await expect(page.locator('.day-close-context')).toContainText(fixture.business_date.split('-').reverse().join('.'));
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();const meal=page.locator('.day-close-meal').filter({hasText:'Artificial fixture meal'});
 await meal.getByRole('button',{name:'Продавалось',exact:true}).click();await meal.getByLabel('Продано, порций',{exact:true}).fill('22');await meal.getByLabel('Было готово, порций',{exact:true}).fill('30');
 await page.getByRole('button',{name:'Ничего не закончилось',exact:true}).click();await page.getByRole('button',{name:'Акций не было',exact:true}).click();await page.getByRole('button',{name:'Цены по меню',exact:true}).click();
 await meal.getByRole('checkbox',{name:'Учитывать приготовление и остатки',exact:true}).check();
 for(const [label,quantity] of [['Остаток на начало','0'],['Приготовлено за день','30'],['Остаток на конец','5'],['Списано','1'],['Питание персонала','2'],['Прочий расход','0']])await meal.getByLabel(label,{exact:true}).fill(quantity);
 await meal.getByRole('combobox',{name:'Причина списания',exact:true}).selectOption('overproduction');await page.getByRole('button',{name:'Проверить',exact:true}).click();
 const close=page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true});await expect(close).toBeDisabled();
 await page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/}).check();await page.getByRole('textbox',{name:'Основание завершения обслуживания',exact:true}).fill('Искусственная проверка: обслуживание завершено, все продажи проверены');
 await page.screenshot({path:'.cache/night-evening-live-attestation.png',fullPage:true});
 const closedReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/day-close/close'&&response.request().method()==='POST');await close.click();
 const response=await closedReply;expect(response.status()).toBe(200);const closure=await response.json();expect(closure.finalization).toMatchObject({active:true,mode:'service_end_declared',business_date:fixture.business_date,closure_version:2});
 await expect(page.locator('.is-closed')).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0);
 const permitted=await get(page,'/settings?branch_id='+branch);expect(permitted.data_context.max_forecast_origin).toBe(fixture.business_date);expect(permitted.data_context.current_finalization.id).toBe(closure.finalization.id);expect(permitted.data_context.target_date).toBe(fixture.target_date);
 await page.getByRole('button',{name:/Перейти к прогнозу на /}).click();await expect(page.getByLabel('Граница истории',{exact:true})).toHaveValue(fixture.business_date);
 const queued=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/forecasts'&&response.request().method()==='POST');await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 const queueReply=await queued;expect(queueReply.status()).toBe(202);expect(queueReply.request().postDataJSON().expected_finalization_id).toBe(closure.finalization.id);
 await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});const forecastId=new URL(page.url()).pathname.split('/').at(-1)!,forecast=await get(page,'/forecasts/'+forecastId);
 expect(forecast.target_date).toBe(fixture.target_date);expect(forecast.input_freshness).toBe('unchanged');expect(forecast.execution_context.version).toBe('execution-v2');expect(forecast.execution_context.finalization.id).toBe(closure.finalization.id);
 expect(forecast.data_origin).toBe('REAL');expect(forecast.usage_mode).toBe('TEST');expect(forecast.predictions[0].p10).toBeNull();
 const editor=page.getByTestId('production-editor');await page.getByTestId('production-planning').getByRole('spinbutton').fill('30');
 await editor.getByRole('textbox',{name:'Название варианта',exact:true}).fill('Искусственный план на завтра');await editor.getByRole('textbox',{name:'Почему выбраны эти порции',exact:true}).fill('Проверка вечернего планирования на искусственных данных');
 const saved=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/production-plans'&&response.request().method()==='POST');await editor.getByRole('button',{name:'Сохранить новый вариант',exact:true}).click();const savedReply=await saved;expect(savedReply.status()).toBe(201);const production=await savedReply.json();
 await expect(page.getByTestId('production-saved')).toBeVisible();const working=page.getByTestId('working-plan');
 await working.getByRole('combobox',{name:'Причина выбора',exact:true}).selectOption('manager_experience');await working.getByRole('textbox',{name:'Поясните решение',exact:true}).fill('Искусственный выбор управляющего для следующего дня');
 await working.getByRole('button',{name:'Этот вариант используем в работе',exact:true}).click();await expect(working).toContainText('Этот вариант используется в работе');
 const selected=await get(page,`/working-plan?branch_id=${branch}&target_date=${fixture.target_date}`);expect(selected.selection.production_plan_id).toBe(production.id);expect(selected.selection_freshness).toBe('unchanged');
 await expect(page.getByRole('button',{name:'Остатки готовы — перейти к закупке',exact:true})).toBeDisabled();await page.screenshot({path:'.cache/night-evening-live-cooking.png',fullPage:true});
 await page.goto('/procurement?forecast='+forecastId+'&production_plan_id='+production.id);await expect(page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();
 const blocked=await post('/procurement',{branch_id:fixture.branch_id,forecast_id:forecastId,production_plan_id:production.id,budget:'150000',strategy:'point'});expect(blocked.status()).toBe(422);const refusal=await blocked.json();expect(refusal.detail.code).toBe('STALE_INVENTORY');expect(refusal.detail.inventory.required_snapshot_date).toBe(fixture.target_date);
 await page.goto('/day-close?date='+fixture.business_date);await page.getByRole('button',{name:'Открыть для исправления',exact:true}).click();await page.getByRole('textbox',{name:'Почему открываете снова?',exact:true}).fill('Искусственная проверка отзыва: значения продаж пока не изменены');
 const reopenedReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/day-close/reopen'&&response.request().method()==='POST');await page.getByRole('button',{name:'Открыть снова',exact:true}).click();expect((await reopenedReply).status()).toBe(200);await expect(page.locator('.is-closed')).toHaveCount(0);
 const changedForecast=await get(page,'/forecasts/'+forecastId),changedProduction=await get(page,'/production-plans/'+production.id),changedWorking=await get(page,`/working-plan?branch_id=${branch}&target_date=${fixture.target_date}`);
 expect(changedForecast.input_freshness).toBe('changed');expect(changedProduction.input_freshness).toBe('changed');expect(changedWorking.selection_freshness).toBe('changed');expect(changedForecast.predictions).toEqual(forecast.predictions);expect(changedWorking.selection).toEqual(selected.selection);
 const after=await get(page,'/settings?branch_id='+branch);expect(after.data_context.current_finalization).toBeNull();expect(after.data_context.max_forecast_origin).toBe(fixture.forecast_origin);
 await page.goto('/forecasts/'+forecastId+'?production_plan_id='+production.id);await expect(page.getByTestId('working-plan')).toContainText('Основание устарело');await page.screenshot({path:'.cache/night-evening-live-revoked.png',fullPage:true});
 const stock=await get(page,'/stock/movements?branch_id='+branch);expect(stock.total).toBe(0);const plans=await get(page,'/plans?branch_id='+branch);expect(plans.total).toBe(0);expect(errors).toEqual([]);
 fs.writeFileSync('.cache/night-evening-live-result.json',JSON.stringify({artificial_fixture_only:true,data_origin:'REAL',usage_mode:'TEST',business_date:fixture.business_date,target_date:fixture.target_date,closed_version:closure.version,execution_version:forecast.execution_context.version,forecast_id:forecastId,production_plan_id:production.id,manual_portions:30,missing_inventory_code:refusal.detail.code,reopened_forecast_freshness:changedForecast.input_freshness,reopened_selection_freshness:changedWorking.selection_freshness,stock_movements:stock.total,procurement_plans:plans.total,browser_errors:errors},null,2));
});
