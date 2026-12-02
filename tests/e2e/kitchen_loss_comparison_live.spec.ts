import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

test.skip(!process.env.PREDAS_LOSS_COMPARISON_FIXTURE,'Requires a fresh isolated synthetic stock fixture');

test('closed measured days compare per 100 sales, while missing shifts and measured zero stay distinct',async({page})=>{
 const f=JSON.parse(readFileSync(process.env.PREDAS_LOSS_COMPARISON_FIXTURE!,'utf8'));
 expect(path.resolve(f.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect([f.data_origin,f.usage_mode]).toEqual(['SYNTHETIC','DEMO']);expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 await page.addInitScript(()=>{if(!localStorage.getItem('asboljam-language'))localStorage.setItem('asboljam-language','ru')});
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function get(resource:string){const r=await page.request.get('/api/v1'+resource);expect(r.status(),resource).toBe(200);return r.json()}
 const session=await get('/session/me');expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 async function write(method:'PUT'|'POST',resource:string,body:object){
  const r=await page.request.fetch('/api/v1'+resource,{method,headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token,
   'Idempotency-Key':randomUUID()},data:body});expect(r.ok(),resource+' '+await r.text()).toBe(true);return r.json();
 }
 const baseline='2025-09-17',comparison='2025-09-24',zero='2025-10-01';
 for(const [day,sold,waste] of [[baseline,10,2],[comparison,20,1],[zero,20,0]] as const){
  const scope={branch_id:f.branch_id,business_date:day};
  const saved=await write('PUT','/day-close',{...scope,expected_version:0,is_open:1,lines:[{meal_id:f.meal_id,
   state:'sold',units_sold:sold,available_portions:sold+waste,stockout_flag:0,promo:0,price_kzt:'1500',
   kitchen:{opening_portions:0,prepared_portions:sold+waste,leftover_portions:0,waste_portions:waste,
    staff_portions:0,other_out_portions:0,...(waste?{waste_reason:'overproduction'}:{})}}]});
  expect((await write('POST','/day-close/close',{...scope,expected_version:saved.version})).status).toBe('closed');
 }
 const sources=[...([baseline,comparison,zero].map(d=>'/day-close?branch_id='+f.branch_id+'&business_date='+d)),
  '/sales?branch_id='+f.branch_id+'&date_from='+baseline+'&date_to='+zero,'/stock/movements?branch_id='+f.branch_id];
 const before=await Promise.all(sources.map(get));
 const calls:string[]=[],writes:string[]=[];
 page.on('request',r=>{const p=new URL(r.url()).pathname;if(p==='/api/v1/kitchen-losses/comparison')calls.push(r.url());if(p.startsWith('/api/v1/')&&r.method()!=='GET')writes.push(p)});
 await page.goto('/kitchen-losses?date_from='+comparison+'&date_to=2025-09-25');
 const panel=page.getByTestId('kitchen-loss-comparison'),answer=panel.getByTestId('kitchen-comparison-result');
 await panel.locator(':scope>summary').click();expect(calls).toHaveLength(0);
 const previous=panel.getByRole('group',{name:'Ранний период',exact:true});
 expect(await previous.getByLabel('Начало',{exact:true}).inputValue()).toBe(baseline);
 const submit=panel.getByRole('button',{name:'Сравнить периоды',exact:true});
 await submit.click();await expect(answer).toContainText('20,00 → 5,00');await expect(answer).toContainText('Изменение −15,00');
 await expect(answer).toContainText('Пригодных пар дат 1 / 2');
 await answer.getByText('Сравнение по блюдам',{exact:true}).click();await expect(answer.getByRole('row',{name:/Artificial stock meal/})).toContainText('−15,00');
 await answer.getByText('Какие дни и записи вошли в сравнение',{exact:true}).click();await expect(answer).toContainText('Нет закрытия дня');
 await previous.getByLabel('Начало',{exact:true}).fill('2025-09-10');
 await expect(answer).toHaveCount(0);await previous.getByLabel('Конец',{exact:true}).fill('2025-09-11');
 expect(calls).toHaveLength(1);await submit.click();await expect(answer).toContainText('Нет сопоставимых пар блюд и дней');
 await expect(answer).not.toContainText('0,00 → 0,00');
 await page.evaluate(()=>localStorage.setItem('asboljam-language','kk'));await page.setViewportSize({width:390,height:844});
 await page.goto('/kitchen-losses?date_from='+zero+'&date_to='+zero);
 await panel.locator(':scope>summary').click();expect(calls).toHaveLength(2);
 await panel.getByRole('button',{name:'Кезеңдерді салыстыру',exact:true}).click();await expect(answer).toContainText('5,00 → 0,00');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await Promise.all(sources.map(get))).toEqual(before);expect(writes).toEqual([]);expect(calls).toHaveLength(3);
});
