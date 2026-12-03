import {expect,test,type Page} from '@playwright/test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';

// Opt in with a freshly generated prepare_stock_e2e.py --real-test fixture under .cache.
const loginFile=process.env.PREDAS_POS_FULL_IMPORT_FIXTURE;
test.skip(!loginFile,'Requires an isolated REAL/TEST SQLite, a running API and web application.');
const fields={date:'Сату күні',branch_id:'Код филиала',meal_id:'Тағам коды',units_sold:'Продано порций',
 available_portions:'Қолжетімді порция саны',stockout_flag:'Признак дефицита',is_open:'Филиал ашық',
 promo:'Признак акции',price_kzt:'Порция бағасы, ₸',data_origin:'Происхождение данных'};
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const offset=(v:string,days:number)=>new Date(Date.parse(v+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const localized=(v:string)=>v.split('-').reverse().join('.');
const fileBytes=(text:string)=>Buffer.from('\ufeff'+text,'utf16le').swap16();
async function get(page:Page,route:string){
 const response=await page.request.get('/api/v1'+route);
 expect(response.status()).toBe(200);
 return response.json();
}
function responseFor(page:Page,route:string){
 return page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1'+route&&r.request().method()==='POST');
}

test('complete UTF-16BE till export records two confirmed days and keeps the missing day unknown',async({page})=>{
 expect(path.resolve(loginFile!).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 const fixture=JSON.parse(readFileSync(loginFile!,'utf8'));
 expect(path.resolve(fixture.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(fixture).toMatchObject({data_origin:'REAL',usage_mode:'TEST'});
 const errors:string[]=[],commits:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.method()==='POST'&&/\/imports\/[^/]+\/commit$/.test(new URL(r.url()).pathname))commits.push(r.url())});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);
 await page.getByRole('button',{name:'Войти в систему',exact:true}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const branch=fixture.branch_id,meal=fixture.meal_id,query=new URLSearchParams({branch_id:branch});
 const workspace=(await get(page,'/settings?'+query)).data_context;
 expect(workspace).toMatchObject({data_origin:'REAL',usage_mode:'TEST',source:{...fixture.source,branch_id:branch,purpose:'test_fixture'}});
 const start=offset([fixture.forecast_origin,workspace.business_date].sort()[0],-400),end=offset(start,2),missing=offset(start,1);
 const sales=()=>get(page,'/sales?'+new URLSearchParams({branch_id:branch,date_from:start,date_to:end}));
 const all=await get(page,'/sales?'+query);
 expect((await sales()).total).toBe(0);
 const makeText=(available:string)=>[Object.values(fields).join('\t'),
  [localized(start),branch,meal,'0',available,'0','1','0','1200,10','REAL'].join('\t'),
  [localized(end),branch,meal,'7','7','1','1','1','1175,25','REAL'].join('\t')].join('\r\n')+'\r\n';
 await page.goto('/imports');await page.getByRole('button',{name:'Сопоставить CSV кассы',exact:true}).click();
 const wizard=page.locator('.pos-wizard'),settings=page.locator('details').filter({has:page.locator('summary',{hasText:'Сведения об источнике'})});
 await settings.locator('summary').click();
 await expect(settings.getByLabel('Код источника',{exact:true})).toHaveValue(fixture.source.source_id);
 await expect(settings.getByLabel('Версия сопоставления',{exact:true})).toHaveValue(fixture.source.mapping_version);
 async function preview(text:string){
  const bytes=fileBytes(text),fileHash=hash(bytes);
  await settings.getByLabel(/Заявленный SHA256 исходного файла/).fill(fileHash);
  await wizard.getByLabel('CSV файл кассы',{exact:true}).setInputFiles({name:'касса-тест.tsv',mimeType:'text/tab-separated-values',buffer:bytes});
  await expect(wizard.getByRole('combobox',{name:'Разделитель',exact:true})).toHaveValue('\t');
  const inspecting=responseFor(page,'/imports/pos/inspect');await wizard.getByRole('button',{name:'Прочитать колонки',exact:true}).click();
  const inspected=await inspecting;expect(inspected.status()).toBe(200);
  expect(await inspected.json()).toMatchObject({branch_id:branch,data_origin:'REAL',suggested_columns:fields,received_file_sha256:fileHash,
   received_file_encoding:'utf-16-be',received_pos_text_sha256:hash(text),rows_validated:false,import_performed:false});
  expect(inspected.request().postDataJSON().file_base64===bytes.toString('base64')).toBe(true);
  await expect(wizard.getByLabel('Продано порций',{exact:true})).toHaveValue(fields.units_sold);
  await wizard.getByRole('combobox',{name:'Формат даты в файле',exact:true}).selectOption('%d.%m.%Y');
  await wizard.getByRole('combobox',{name:'Десятичный разделитель',exact:true}).selectOption(',');
  const check=wizard.getByRole('button',{name:'Проверить строки',exact:true});
  await expect(check).toBeDisabled();await wizard.getByRole('checkbox',{name:/Подтверждаю: количество/}).check();
  const reviewing=responseFor(page,'/imports/pos/preview');await check.click();const reviewed=await reviewing;
  expect(reviewed.status()).toBe(200);
  expect(reviewed.request().postDataJSON().mapping.columns).toEqual(fields);
  return reviewed.json();
 }
 // An unknown count cannot turn into a known zero even when zero units sold was explicitly reported.
 const invalid=await preview(makeText(''));
 expect(invalid.batch).toBeNull();expect(invalid.adapter.valid).toBe(false);
 expect(invalid.adapter.errors).toEqual(expect.arrayContaining([expect.objectContaining({row_number:2,field:'available_portions'})]));
 expect((await sales()).total).toBe(0);expect(commits).toHaveLength(0);
 const text=makeText('6'),fileHash=hash(fileBytes(text));
 const {adapter,batch}=await preview(text);
 expect(adapter.valid).toBe(true);
 expect(batch).toMatchObject({kind:'daily_sales',status:'preview',can_commit:true,row_count:2,source:{...fixture.source,data_origin:'REAL',
  original_hash_verified:true,declared_original_sha256:fileHash,pos_adapter:{received_file_sha256:fileHash,received_file_encoding:'utf-16-be',
  received_pos_text_sha256:hash(text),origin_evidence:'source_column_and_operator_declaration',mapping:{columns:fields},rows_checked:2,scan_complete:true}}});
 const canonical=Object.keys(fields).join(',')+'\n'+
  [start,branch,meal,'0','6','0','1','0','1200.10','REAL'].join(',')+'\n'+
  [end,branch,meal,'7','7','1','1','1','1175.25','REAL'].join(',')+'\n';
 expect(batch.received_text_sha256).toBe(hash(canonical));expect(batch.canonical_rows_sha256).toMatch(/^[0-9a-f]{64}$/);
 expect(new Set([fileHash,hash(text),batch.received_text_sha256,batch.canonical_rows_sha256]).size).toBe(4);
 const evidence=page.locator('details').filter({has:page.locator('summary',{hasText:'Происхождение импорта'})});
 await evidence.locator('summary').click();
 await expect(evidence).toContainText('SHA-256 исходного файла кассы');await expect(evidence).toContainText(fileHash);
 await expect(evidence).toContainText('utf-16-be');await expect(evidence).toContainText(hash(canonical));
 expect((await sales()).total).toBe(0);expect(commits).toHaveLength(0);
 const route='/imports/'+batch.id+'/commit',sending=responseFor(page,route);
 await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 const sent=await sending;expect(sent.status()).toBe(200);
 const receipt=await sent.json();expect(receipt).toMatchObject({id:batch.id,status:'committed',inserted_rows:2,updated_rows:0});
 await expect(page.getByText('Данные импортированы транзакционно',{exact:true})).toBeVisible();expect(commits).toHaveLength(1);
 const headers=sent.request().headers(),key=headers['idempotency-key'];expect(key).toBeTruthy();
 const replay=await page.request.post('/api/v1'+route,{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':headers['x-csrf-token'],'Idempotency-Key':key},data:{}});
 expect(replay.status()).toBe(200);expect(await replay.json()).toEqual(receipt);
 const recorded=await sales();expect(recorded.total).toBe(2);
 const byDate=(v:string)=>recorded.items.find((row:{date:string})=>row.date===v);
 expect(byDate(start)).toMatchObject({branch_id:branch,meal_id:meal,units_sold:0,available_portions:6,stockout_flag:0,is_open:1,promo:0,price_kzt:'1200.10',data_origin:'REAL'});
 expect(byDate(end)).toMatchObject({branch_id:branch,meal_id:meal,units_sold:7,available_portions:7,stockout_flag:1,is_open:1,promo:1,price_kzt:'1175.25',data_origin:'REAL'});
 expect(byDate(missing)).toBeUndefined();expect((await get(page,'/sales?'+query)).total).toBe(all.total+2);
 const history=await get(page,'/imports/'+batch.id);
 expect(history).toMatchObject({status:'committed',canonical_rows_sha256:batch.canonical_rows_sha256,source:batch.source});
 const audit=await get(page,'/audit?'+query);
 expect(audit.items.filter((row:{action:string;entity_id:string})=>row.action==='import.committed'&&row.entity_id===batch.id)).toHaveLength(1);
 expect(errors).toEqual([]);
});
