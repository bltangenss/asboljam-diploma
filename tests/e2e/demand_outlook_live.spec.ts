import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_DEMAND_OUTLOOK_FIXTURE,'Use a separate prepare_stock_e2e.py --demand-outlook fixture and worker');
test('an optional saved 14-day HGB comparison preserves the original forecast and plans',async({page})=>{
  test.setTimeout(240000);
  const f=JSON.parse(readFileSync(process.env.PREDAS_DEMAND_OUTLOOK_FIXTURE!,'utf8'));
  expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
  expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
  expect([f.data_origin,f.usage_mode]).toEqual(['SYNTHETIC','DEMO']);
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await page.goto('/');
  await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
  await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  async function get(route:string){
    const r=await page.request.get('/api/v1'+route);expect(r.status(),route).toBe(200);return r.json();
  }
  expect((await get('/session/me')).user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
  let original:any;
  for(const on of [false,true]){
    await page.goto('/forecasts');
    await page.locator('.planning-options > summary').click();
    const model=page.locator('.planning-options select');
    await model.selectOption('hist_gradient_boosting');
    const option=page.getByRole('checkbox',{name:'Оценить спрос на 14 дней',exact:true});
    await expect(option).not.toBeChecked();
    if(on){
      await option.check();
      await model.selectOption('hist_gradient_boosting_factors');
      await expect(option).toHaveCount(0);
      await model.selectOption('hist_gradient_boosting');
      await expect(option).not.toBeChecked();await option.check();
    }
    const pending=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/forecasts');
    await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
    const queued=await pending;expect(queued.status()).toBe(202);
    const body=queued.request().postDataJSON();
    if(on) expect(body.weekly_outlook).toBe(true);else expect(body).not.toHaveProperty('weekly_outlook');
    expect(body).not.toHaveProperty('calibrate_upper');
    await expect(page).toHaveURL(/\/forecasts\/[a-f0-9]+$/,{timeout:160000});
    const id=new URL(page.url()).pathname.split('/').at(-1)!;
    const saved=await get('/forecasts/'+id);
    if(!on){
      original=saved;expect(saved.metadata).not.toHaveProperty('weekly_outlook');continue;
    }
    expect(saved.id).not.toBe(original.id);expect(saved.predictions).toEqual(original.predictions);
    const report=saved.metadata.weekly_outlook;
    expect(report).toMatchObject({status:'ready',branch_id:f.branch_id,origin:f.forecast_origin,
      date_from:'2026-01-01',date_to:'2026-01-14',available_common_days:154,data_hash:saved.metadata.data_hash});
    const meal=report.meals.find((m:any)=>m.meal_id===f.meal_id);
    expect(meal.validation.observations).toBe(56);expect(meal.days).toHaveLength(14);
    await page.reload();
    await page.locator('.planning-chart-disclosure > summary').click();
    const panel=page.getByRole('region',{name:'Прогноз продаж на 14 дней',exact:true});
    await expect(panel).toContainText('31.12.2025');await expect(panel).toContainText('Artificial stock meal');
    const formatter=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
    await expect(panel.locator('.outlook-weeks article > strong')).toHaveText(meal.weeks.map((w:any)=>formatter.format(w.model_total)+' порций'));
    const scores=panel.getByRole('region',{name:'Недельная ошибка'});
    await expect(scores.locator('tbody tr')).toHaveCount(2);
    for(let i=0;i<2;i++){
      const row=meal.validation.weeks[i],num=(v:number)=>v>0&&v<.01?'< 0,01':formatter.format(v);
      await expect(scores.locator('tbody tr').nth(i).locator('td').nth(0)).toHaveText(num(row.model_total_mae));
      await expect(scores.locator('tbody tr').nth(i).locator('td').nth(1)).toHaveText(num(row.baseline_total_mae));
    }
    await panel.locator('summary').click();
    const days=panel.getByRole('region',{name:'Продажи по 14 дням'});
    await expect(days.locator('tbody tr')).toHaveCount(14);await expect(days.locator('tbody tr').last()).toContainText('14.01.2026');
    await expect(panel.locator('li')).toHaveCount(4);
    await page.setViewportSize({width:390,height:844});
    await expect(panel).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect((await get('/plans?branch_id='+encodeURIComponent(f.branch_id))).total).toBe(0);
    expect((await get('/production-plans?branch_id='+encodeURIComponent(f.branch_id))).total).toBe(0);
    expect(await get('/forecasts/'+original.id)).toEqual(original);
  }
});
