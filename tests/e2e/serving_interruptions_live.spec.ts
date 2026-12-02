import {expect, test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

test.skip(!process.env.PREDAS_SERVING_FIXTURE,'Requires a newly generated isolated SQLite service fixture');

test('published closures feed interruption times on Today without writing when the manager adjusts the cutoff',async({page})=>{
  const f=JSON.parse(readFileSync(process.env.PREDAS_SERVING_FIXTURE!,'utf8'));
  expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
  expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
  expect([f.data_origin,f.usage_mode]).toEqual(['SYNTHETIC','DEMO']);
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await page.goto('/');
  await page.locator('input[type=email]').fill(f.email);
  await page.locator('input[type=password]').fill(f.password);
  await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
  const session=await (await page.request.get('/api/v1/session/me')).json();
  expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
  const origin=new URL(page.url()).origin;
  async function write(method:'PUT'|'POST',route:string,body:object){
    const response=await page.request.fetch('/api/v1'+route,{method,headers:{Origin:origin,'X-CSRF-Token':session.csrf_token,
      'Idempotency-Key':randomUUID()},data:body});
    expect(response.status(),route+' '+await response.text()).toBe(200);
    return response.json();
  }
  const sale={meal_id:f.meal_id,state:'sold',units_sold:11,available_portions:11,promo:0,price_kzt:'1500'};
  for(const [business_date,is_open,lines] of [
    ['2025-09-17',1,[{...sale,stockout_flag:1,stockout_time:'12:40',replenished_time:'13:05'}]],
    ['2025-09-18',1,[{...sale,units_sold:0,stockout_flag:0}]],
    ['2025-09-19',1,[{...sale,stockout_flag:1}]],
    ['2025-09-20',0,[]],
  ] as const){
    const day={branch_id:f.branch_id,business_date};
    const draft=await write('PUT','/day-close',{...day,is_open,lines,expected_version:0});
    const closed=await write('POST','/day-close/close',{...day,expected_version:draft.version});
    expect(closed.status).toBe('closed');
  }
  const pathQuery='/api/v1/forecast-review?branch_id='+encodeURIComponent(f.branch_id)+'&days=28';
  const snapshot=await (await page.request.get(pathQuery)).json();
  expect(snapshot.date_to).toBe('2025-09-20');
  expect(snapshot.rows.filter((r:any)=>r.meal_id===f.meal_id&&r.offering_status==='offered')).toHaveLength(3);
  const writes:string[]=[];
  page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/v1/')&&r.method()!=='GET')writes.push(r.method()+' '+new URL(r.url()).pathname)});
  await page.reload();
  const review=page.getByTestId('forecast-review');
  await review.getByText(/^Сравнить блюда и период/).click();
  const toggle=review.getByText('К какому часу заканчивалось блюдо?',{exact:true});
  await toggle.click();
  const history=toggle.locator('..');
  await expect(history).toContainText('13:00 · 1–2 смен из 3.');
  await expect(history.getByRole('row').filter({hasText:'17.09.2025'})).toContainText('25 мин');
  await expect(history.getByRole('row').filter({hasText:'19.09.2025'})).toContainText('Неизвестно');
  await expect(history).toContainText('Дней без блюда в продаже 1');
  await history.getByLabel('К какому времени').fill('12:00');
  await expect(history).toContainText('12:00 · 0–1 смен из 3.');
  expect(writes).toEqual([]);
  const reread=await (await page.request.get(pathQuery)).json();
  expect(reread.rows).toEqual(snapshot.rows);
  expect(reread.history).toEqual(snapshot.history);
});
