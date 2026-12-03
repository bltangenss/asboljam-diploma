import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

const fixtureFile=process.env.PREDAS_DAY_CLOSE_MENU_FIXTURE;
test.skip(!fixtureFile,'Requires a new isolated prepare_stock_e2e.py --real-test --day-close-transfer fixture');
const row=(p:Page,key:string)=>p.locator('[data-menu-meal="'+key+'"]');

test('a manager explicitly completes a 101-dish shift on a phone and records observed zero and two sales once',async({page})=>{
 test.setTimeout(300000);
 expect(path.resolve(fixtureFile!)).toContain(path.sep+'.cache'+path.sep);
 const f=JSON.parse(readFileSync(fixtureFile!,'utf8'));
 expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.getByRole('textbox',{name:'Электронная почта'}).fill(f.email);
 await page.locator('input[type=password]').fill(f.password);await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 async function get(endpoint:string){const r=await page.request.get('/api/v1'+endpoint);expect(r.status(),endpoint).toBe(200);return r.json()}
 const branch=encodeURIComponent(f.branch_id),day=f.business_date;
 const session=await get('/session/me');expect(session.user).toMatchObject({organization_id:f.organization_id,branch_ids:[f.branch_id]});
 const settings=await get('/settings?branch_id='+branch);
 expect(settings.data_context).toMatchObject({data_origin:'REAL',usage_mode:'TEST',business_date:day,source:{...f.source,branch_id:f.branch_id}});
 const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
 const ids=Array.from({length:100},(_,i)=>String(i+1).padStart(4,'0'));
 const csv=['meal_id,meal_name,base_price_kzt,data_origin',...ids.map(id=>id+',Тестовое блюдо '+id+',100,REAL')].join('\n')+'\n';
 const preview=await page.request.post('/api/v1/imports/preview',{headers,data:{kind:'meals',csv_text:csv,
  source:{source_id:f.source.source_id,mapping_version:f.source.mapping_version}}});
 expect(preview.status()).toBe(200);const menu=await preview.json();expect(menu.valid).toBe(true);
 const committed=await page.request.post('/api/v1/imports/'+menu.id+'/commit',{headers:{...headers,'Idempotency-Key':randomUUID()}});
 expect(committed.status()).toBe(200);
 const dayPath='/day-close?branch_id='+branch+'&business_date='+day;
 const sales=()=>get('/sales?branch_id='+branch+'&date_from='+day+'&date_to='+day);
 const initial=await get(dayPath);expect(initial.meals).toHaveLength(101);expect(initial.version).toBe(0);expect((await sales()).total).toBe(0);
 const commands:string[]=[];
 page.on('request',r=>{const url=new URL(r.url()).pathname;if(url.startsWith('/api/v1/day-close')&&r.method()!=='GET')commands.push(r.method()+' '+url)});
 await page.goto('/day-close?date='+day);await page.getByRole('button',{name:'Да, работало',exact:true}).click();
 const search=page.getByRole('searchbox',{name:'Название или код блюда'}),only=page.getByRole('button',{name:/^Требуют заполнения/});
 await expect(only).toHaveText('Требуют заполнения · 101');
 async function offered(id:string,sold:string,available:string,price:string){
  await search.fill(id);const line=row(page,id);await line.getByRole('button',{name:'Продавалось',exact:true}).click();
  await line.getByLabel('Продано, порций').fill(sold);await line.getByLabel('Было готово, порций').fill(available);
  await line.getByRole('group',{name:'Закончилось?',exact:true}).getByRole('button',{name:'Нет',exact:true}).click();
  await line.getByRole('group',{name:'Была акция?',exact:true}).getByRole('button',{name:'Нет',exact:true}).click();
  await line.getByLabel('Цена, ₸',{exact:true}).fill(price);
 }
 await offered(f.meal_id,'0','4','0');
 const save=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/day-close'&&r.request().method()==='PUT');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();expect((await save).status()).toBe(200);
 const draft=await get(dayPath);expect(draft).toMatchObject({status:'draft',version:1});
 expect(draft.meals.find((m:any)=>m.meal_id===f.meal_id).entry).toMatchObject({state:'sold',units_sold:0,price_kzt:'0'});
 expect(draft.meals.find((m:any)=>m.meal_id==='0001').entry).toBeNull();expect((await sales()).total).toBe(0);
 await expect(only).toContainText('100');await only.click();await offered('0001','2','1','100');
 await search.fill('');
 for(const id of ids.slice(1)){
  await row(page,id).getByRole('button',{name:'Не предлагалось',exact:true}).click();
  await expect(row(page,id).getByRole('button',{name:'Не предлагалось',exact:true})).toHaveAttribute('aria-pressed','true');
 }
 await expect(only).toHaveText('Требуют заполнения · 1');
 await search.fill(f.meal_id);await expect(page.locator('[data-menu-meal]')).toHaveCount(0);
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 const review=page.locator('.day-close-review');
 const close=review.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true});
 await expect(review).toContainText('Тестовое блюдо 0001: продано больше, чем было готово');await expect(close).toBeDisabled();
 expect(commands).toEqual(['PUT /api/v1/day-close']);expect((await sales()).total).toBe(0);
 await review.getByRole('button',{name:/^Исправить блюдо Тестовое блюдо 0001 \(0001\)/}).click();
 await expect(row(page,'0001')).toBeFocused();
 expect(commands).toEqual(['PUT /api/v1/day-close']);
 await row(page,'0001').getByLabel('Было готово, порций').fill('2');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();await expect(close).toBeDisabled();
 await review.getByRole('checkbox',{name:/Обслуживание этой даты завершено/}).check();await expect(close).toBeDisabled();
 await review.getByLabel('Основание завершения обслуживания').fill('Искусственная смена: менеджер сверил весь список блюд.');
 const finalized=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/day-close/close'&&r.request().method()==='POST');
 await close.click();expect((await finalized).status()).toBe(200);await expect(page.locator('.day-close-card.is-closed')).toBeVisible();
 expect(commands).toEqual(['PUT /api/v1/day-close','PUT /api/v1/day-close','POST /api/v1/day-close/close']);
 const final=await get(dayPath);expect(final).toMatchObject({status:'closed',version:3,finalization:{active:true,mode:'service_end_declared'}});
 expect(final.meals.filter((m:any)=>m.entry?.state==='not_offered')).toHaveLength(99);
 const records=await sales();expect(records.total).toBe(2);
 expect(records.items.find((r:any)=>r.meal_id===f.meal_id)).toMatchObject({data_origin:'REAL',units_sold:0,available_portions:4,price_kzt:'0',is_open:1});
 expect(records.items.find((r:any)=>r.meal_id==='0001')).toMatchObject({data_origin:'REAL',units_sold:2,available_portions:2,price_kzt:'100'});
 expect((await get('/stock/movements?branch_id='+branch)).total).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
});
