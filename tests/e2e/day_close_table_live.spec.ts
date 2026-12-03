import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {expect,test} from '@playwright/test';

const fixtureFile=process.env.PREDAS_DAY_CLOSE_TABLE_FIXTURE;
test.skip(!fixtureFile,'Requires a new REAL/TEST day-close fixture.');

test('copied sales cells are bound to the shift and fill its draft only after confirmation',async({page})=>{
 const fixture=JSON.parse(readFileSync(fixtureFile!,'utf8'));
 expect([fixture.data_origin,fixture.usage_mode]).toEqual(['REAL','TEST']);
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');
 await page.getByRole('textbox',{name:'Электронная почта'}).fill(fixture.email);
 await page.locator('input[type=password]').fill(fixture.password);
 await page.getByRole('button',{name:'Войти в систему'}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const day=fixture.business_date,branch=fixture.branch_id;
 const requestBody=(date:string,sold:string)=>[
  ['Код блюда','Сатылған порция саны','Цена порции, ₸','Сату күні','Код филиала','Происхождение данных'],
  [fixture.meal_id,sold,'1250,10',date,branch,'REAL'],
 ].map(row=>row.join('\t')).join('\n');
 async function get(path:string){
  const result=await page.request.get('/api/v1'+path);expect(result.status()).toBe(200);return result.json();
 }
 const shiftPath='/day-close?branch_id='+encodeURIComponent(branch)+'&business_date='+day;
 const salesPath='/sales?branch_id='+encodeURIComponent(branch)+'&date_from='+day+'&date_to='+day;
 const original=await get(shiftPath);expect(original.status).toBe('none');
 await page.goto('/day-close?date='+day);
 await page.getByRole('button',{name:'Вставить из таблицы',exact:true}).click();
 const pane=page.getByRole('region',{name:'Продажи кассы в черновик'}), cells=pane.getByRole('textbox',{name:'Ячейки таблицы продаж'});
 const inspect=pane.getByRole('button',{name:'Прочитать колонки'});
 const previewButton=pane.getByRole('button',{name:'Проверить перенос в черновик'});
 async function preview(value:string){
  await cells.fill(value);
  await expect(pane.getByRole('combobox',{name:'Разделитель',exact:true})).toHaveValue('\t');
  await inspect.click();
  await expect(pane.getByRole('combobox',{name:'Код блюда',exact:true})).toHaveValue('Код блюда');
  await pane.getByRole('combobox',{name:'Десятичный разделитель',exact:true}).selectOption(',');
  await pane.getByRole('checkbox',{name:/Подтверждаю: строки относятся/}).check();
  const response=page.waitForResponse(r=>r.url().endsWith('/day-close/transfer/preview')&&r.request().method()==='POST');
  await previewButton.click();
  const r=await response;expect(r.status()).toBe(200);
  expect(r.request().postDataJSON()).toMatchObject({csv_text:value,branch_id:branch,business_date:day});
  expect(r.request().postDataJSON()).not.toHaveProperty('file_base64');
  return r.json();
 }
 const wrong=await preview(requestBody('2001-02-03','5'));
 expect(wrong.can_apply).toBe(false);
 await expect(pane.getByRole('alert')).toBeVisible();
 expect((await get(shiftPath)).version).toBe(original.version);
 const first=await preview(requestBody(day,'5'));
 expect(first.can_apply).toBe(true);
 await pane.getByRole('checkbox',{name:/Добавлю только пустые значения/}).check();
 const value=requestBody(day,'0');
 await cells.fill(value);
 await expect(pane.getByRole('button',{name:'Заполнить пустые значения в черновике'})).toHaveCount(0);
 const final=await preview(value),sha=createHash('sha256').update(value).digest('hex');
 expect(final).toMatchObject({received_text_sha256:sha,can_apply:true,operational_writes:false});
 expect(final).not.toHaveProperty('received_file_sha256');
 await expect(pane.getByRole('cell',{name:'1250.10',exact:true})).toBeVisible();
 await expect(pane.getByRole('button',{name:'Заполнить пустые значения в черновике'})).toBeDisabled();
 await pane.getByRole('checkbox',{name:/Добавлю только пустые значения/}).check();
 await pane.getByRole('button',{name:'Заполнить пустые значения в черновике'}).click();
 await expect(page.getByRole('region',{name:'Строки таблицы в черновике'})).toContainText(fixture.meal_id+': продано 0');
 const saved=await get(shiftPath);
 expect(saved).toMatchObject({version:original.version+1,status:'draft',is_open:null});
 const entry=saved.meals.find((row:{meal_id:string})=>row.meal_id===fixture.meal_id).entry;
 expect(entry).toMatchObject({units_sold:0,price_kzt:'1250.10'});expect(entry.available_portions??null).toBeNull();
 expect((await get(salesPath)).total).toBe(0);
 const changes=(await get('/audit?branch_id='+encodeURIComponent(branch))).items.filter((e:{action:string})=>e.action==='day_close.sales_file_prefilled');
 expect(changes).toHaveLength(1);expect(changes[0].details).toMatchObject({received_text_sha256:sha,draft_only:true});
 for(const field of ['csv_text','file_base64','received_file_sha256','received_file_encoding','original_hash_verified'])expect(changes[0].details).not.toHaveProperty(field);
 const storage=await page.evaluate(()=>JSON.stringify([{...localStorage},{...sessionStorage}]));
 expect(storage).not.toContain('1250,10');
});
