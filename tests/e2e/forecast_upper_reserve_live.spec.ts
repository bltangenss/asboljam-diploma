import {expect,test,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';

// prepare_stock_e2e.py --auto-history supplies 112 consecutive synthetic days.
test.skip(!process.env.PREDAS_UPPER_FIXTURE,'Needs fresh, isolated SQLite/API/worker with 112 daily observations');
test('Добровольный резерв HGB рассчитан очередью и сохранён отдельно от основного прогноза и планов',async({page})=>{
 test.setTimeout(180000);page.setDefaultTimeout(18000);
 const f=JSON.parse(readFileSync(process.env.PREDAS_UPPER_FIXTURE!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);expect([f.data_origin,f.usage_mode]).toEqual(['SYNTHETIC','DEMO']);
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));await page.goto('/');
 await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);await page.getByRole('button',{name:'Войти в систему'}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function read(path:string){const response=await page.request.get('/api/v1'+path);expect(response.status()).toBe(200);return response.json()}
 const me=await read('/session/me');expect(me.user.organization_id).toBe(f.organization_id);expect(me.user.branch_ids).toEqual([f.branch_id]);
 let predictions:any,firstId='';
 for(const withReserve of [false,true]){
  await page.locator('.app-header').getByRole('button',{name:'Прогноз',exact:true}).click();
  await page.locator('.planning-options summary').click();await page.locator('.planning-options select').selectOption('hist_gradient_boosting');
  const opt=page.getByTestId('reserve-opt-in');await expect(opt).not.toBeChecked();if(withReserve)await opt.check();
  const queued=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/forecasts');
  await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();const response=await queued;expect(response.status()).toBe(202);
  if(withReserve)expect(response.request().postDataJSON().calibrate_upper).toBe(true);else expect(response.request().postDataJSON()).not.toHaveProperty('calibrate_upper');
  await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:120000});const id=new URL(page.url()).pathname.split('/').at(-1)!;
  const saved=await read('/forecasts/'+id);expect(saved.branch_id).toBe(f.branch_id);
  if(!withReserve){expect(saved.metadata).not.toHaveProperty('prep_upper');predictions=saved.predictions;firstId=id;continue}
  expect(id).not.toBe(firstId);expect(saved.predictions).toEqual(predictions);
  const g=saved.metadata.prep_upper;expect(g).toMatchObject({status:'ready',branch_id:f.branch_id,required_days:112,data_hash:saved.metadata.data_hash,target_date:'2026-01-01'});
  const row=g.meals.find((r:any)=>r.meal_id===f.meal_id);expect(row.validation.observations).toBe(28);
  await page.reload();await page.locator('.planning-chart-disclosure>summary').click();
  const panel=page.getByTestId('prep-upper'),format=(v:number)=>v>0&&v<0.01?'< 0,01':new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(v);
  await expect(panel.getByTestId('reserve-exceedances')).toHaveText('Без резерва '+row.validation.raw_exceedances+' · с резервом '+row.validation.adjusted_exceedances);
  await expect(panel.getByTestId('reserve-test-add')).toHaveText(format(row.validation.added_portions));
  await expect(panel.getByTestId('reserve-target').locator('dd')).toHaveText([row.raw_upper,row.added_portions,row.adjusted_upper].map(format));
  await panel.locator('summary').click();await expect(panel).toContainText('27-е значение');
  expect((await read('/plans?branch_id='+encodeURIComponent(f.branch_id))).items).toEqual([]);
  expect((await read('/production-plans?branch_id='+encodeURIComponent(f.branch_id)+'&forecast_id='+id)).items).toEqual([]);
 }
});
