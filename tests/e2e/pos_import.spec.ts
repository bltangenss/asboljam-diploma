import {test,expect,type Page,type Route} from '@playwright/test';
import {fixtureFile} from './posFileFixture';

// Synthetic mocked browser contracts; no claim of compatibility with a real POS vendor.
const fields=['date','branch_id','meal_id','units_sold','available_portions','stockout_flag','is_open','promo','price_kzt'];
const headers=['business_date','location_code','product_code','sold_portions','available','shortage','opened','promotion','unit_price'];
const labels=['Дата','Код филиала','Код блюда','Продано порций','Доступно порций','Блюдо закончилось: 0/1','Открыто: 0/1','Акция: 0/1','Цена порции, ₸'];
const csv='\ufeff'+headers.join(';')+'\n31.12.2025;001;0009;7;10;0;1;0;1250,10\n';
const row={date:'2025-12-31',branch_id:'001',meal_id:'0009',units_sold:7,available_portions:10,stockout_flag:0,is_open:1,promo:0,price_kzt:'1250.10',data_origin:'SYNTHETIC'};
const batch={id:'pos-batch',kind:'daily_sales',mode:'append',row_count:1,valid:true,status:'preview',can_commit:true,created_at:'2026-01-01T00:00:00Z',branch_ids:['001'],period:{from:'2025-12-31',to:'2025-12-31'},counts:{rows_seen:1,rows_checked:1,parsed:1,new:1,unchanged:0,updated:0,conflicting:0},scan_complete:true,validation_complete:true,validation_rows_checked:1,errors:[],preview:[row],source:{source_id:'manual_csv',mapping_version:'canonical-v1',data_origin:'SYNTHETIC',currency:'KZT',provenance:'mapped_pos_csv_text'},received_text_sha256:'a'.repeat(64),canonical_rows_sha256:'b'.repeat(64)};
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>resolve=done);return {promise,resolve}}
async function install(page:Page,options:{lang?:'kk'|'ru';intercept?:(route:Route,path:string)=>Promise<boolean>}={}){
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 const calls:{path:string;body:any;key?:string}[]=[];
 const context={version:1,mode:'synthetic_fixed',data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:'001',history_start:'2024-01-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:false,operations_enabled:true,business_date:null,source:null};
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1',''),body=request.postData()?request.postDataJSON():null;
  calls.push({path,body,key:request.headers()['idempotency-key']});
  if(options.intercept&&await options.intercept(route,path))return;
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'fixture-manager',organization_id:'fixture-pos',email:'fixture@example.invalid',role:'manager',branch_ids:['001','002']},csrf_token:'synthetic-pos-csrf'};
  if(path==='/settings')json={organization:{id:'fixture-pos',name:'Synthetic POS',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only'},onboarding:{branch_count:2,data_policy:'synthetic_only'},data_context:{...context,branch_id:url.searchParams.get('branch_id')||'001'}};
  if(path==='/branches')json={items:[{branch_id:'001',branch_name:'First fixture'},{branch_id:'002',branch_name:'Second fixture'}],total:2,next_cursor:null};
  if(path==='/imports/pos/inspect'){
   const file=fixtureFile(body.file_base64,body.delimiter);
   json={...file.columns,...file.evidence,required_fields:fields,optional_fields:['data_origin'],header_sha256:file.columns.headers.join('|'),received_pos_text_sha256:'a'.repeat(64),validation:'header_only',rows_validated:false,import_performed:false,kind:'daily_sales',branch_id:body.branch_id,data_origin:'SYNTHETIC'};
  }
  if(path==='/imports/pos/preview')json={adapter:{valid:true,errors:[],quality:{rows_checked:1,scan_complete:true}},batch:{...batch,source:{...batch.source,pos_adapter:fixtureFile(body.file_base64,body.delimiter).evidence}}};
  if(path==='/imports/pos-batch')json=batch;
  if(path==='/imports/pos-batch/commit')json={id:'pos-batch',status:'committed',row_count:1,inserted_rows:1,updated_rows:0,unchanged_rows:0};
  await route.fulfill({json});
 });return calls;
}
async function open(page:Page){await page.goto('/imports');await page.getByRole('button',{name:'Сопоставить CSV кассы',exact:true}).click()}
async function read(page:Page,text=csv){await page.getByLabel('CSV файл кассы',{exact:true}).setInputFiles({name:'synthetic-pos.csv',mimeType:'text/csv',buffer:Buffer.from(text)});await page.getByRole('combobox',{name:'Разделитель',exact:true}).selectOption(';');await page.getByRole('button',{name:'Прочитать колонки',exact:true}).click();await expect(page.getByText('Прочитаны только заголовки. Строки ещё не проверены.',{exact:true})).toBeVisible()}
async function map(page:Page){for(let index=0;index<fields.length;index++)await page.getByRole('combobox',{name:labels[index],exact:true}).selectOption(headers[index]);await page.getByRole('combobox',{name:'Формат даты в файле',exact:true}).selectOption('%d.%m.%Y');await page.getByRole('combobox',{name:'Десятичный разделитель',exact:true}).selectOption(',')}
async function check(page:Page){await page.getByRole('checkbox',{name:/Подтверждаю: количество/}).check();await page.getByRole('button',{name:'Проверить строки',exact:true}).click()}

test('a separator declared by the file takes precedence over its TSV extension',async({page})=>{
 const calls=await install(page);
 await open(page);
 const bytes=Buffer.from('\ufeffsep=;\r\n'+csv.slice(1),'utf16le');
 await page.getByLabel('CSV файл кассы',{exact:true}).setInputFiles({name:'night-export.tsv',mimeType:'text/plain',buffer:bytes});
 await expect(page.getByRole('combobox',{name:'Разделитель',exact:true})).toHaveValue(';');
 expect(calls.filter(call=>call.path.endsWith('/preview')||call.path.endsWith('/commit'))).toHaveLength(0);
});

test('explicit POS mapping preserves the file, uses canonical review and requires a separate commit',async({page})=>{
 const calls=await install(page);await open(page);await read(page);await map(page);
 await expect(page.getByRole('button',{name:'Проверить строки',exact:true})).toBeDisabled();
 expect(calls.filter(call=>call.path.endsWith('/preview'))).toHaveLength(0);await check(page);
 const preview=calls.find(call=>call.path==='/imports/pos/preview')!.body;
 expect(preview.file_base64).toBe(Buffer.from(csv).toString('base64'));expect(preview).not.toHaveProperty('csv_text');
 expect(preview.mapping.columns).toEqual(Object.fromEntries(fields.map((field,index)=>[field,headers[index]])));
 expect(preview).toMatchObject({branch_id:'001',declared_data_origin:'SYNTHETIC',declared_sales_unit:'portion',declared_currency:'KZT',source:{source_id:'manual_csv',mapping_version:'canonical-v1'}});
 await expect(page.getByRole('cell',{name:'0009',exact:true})).toBeVisible();await expect(page.getByRole('cell',{name:'1250.10',exact:true})).toBeVisible();
 await page.locator('.pos-wizard').screenshot({path:'.cache/night-pos-desktop-ru.png'});
 expect(calls.filter(call=>call.path.endsWith('/commit'))).toHaveLength(0);
 await page.getByRole('button',{name:'Импортировать',exact:true}).click();await expect(page.getByText('Данные импортированы транзакционно',{exact:true})).toBeVisible();
 const commits=calls.filter(call=>call.path.endsWith('/commit'));expect(commits).toHaveLength(1);expect(commits[0].key).toBeTruthy();
});

test('sparse POS export clearly blocks missing facts and offers day close without invented zeroes',async({page})=>{
 const calls=await install(page);await open(page);await read(page,headers.slice(0,4).join(';')+'\n31.12.2025;001;0009;7\n');
 for(let index=0;index<4;index++)await page.getByRole('combobox',{name:labels[index],exact:true}).selectOption(headers[index]);
 const blocked=page.locator('.pos-readiness');await expect(blocked).toContainText('Доступно порций');await expect(blocked).toContainText('Блюдо закончилось: 0/1');await expect(blocked).toContainText('Пропуски не заменяются нулями');
 await expect(page.getByRole('button',{name:'Проверить строки',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Запомнить сопоставление в этом браузере',exact:true})).toBeDisabled();
 expect(calls.filter(call=>call.path.endsWith('/preview')||call.path.endsWith('/commit'))).toHaveLength(0);
 await page.getByRole('button',{name:'Перейти к закрытию дня',exact:true}).click();await expect(page).toHaveURL(/\/day-close$/);
});

test('mapping memory is explicit, contains no row values and is scoped to source, branch and exact headers',async({page})=>{
 const calls=await install(page);await open(page);await read(page);await map(page);
 await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('asboljam-pos-')).length)).toBe(0);
 await page.getByRole('button',{name:'Запомнить сопоставление в этом браузере',exact:true}).click();
 const stored=await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage).filter(([key])=>key.startsWith('asboljam-pos-'))));
 expect(Object.keys(stored)).toHaveLength(1);const content=JSON.stringify(stored);for(const value of ['synthetic-pos.csv','1250','0009','31.12.2025','fixture-manager','fixture-pos'])expect(content).not.toContain(value);
 await read(page);await expect(page.getByRole('button',{name:'Применить сохранённое сопоставление',exact:true})).toBeVisible();await expect(page.getByRole('combobox',{name:'Код блюда',exact:true})).toHaveValue('');
 await page.getByRole('button',{name:'Применить сохранённое сопоставление',exact:true}).click();await expect(page.getByRole('combobox',{name:'Код блюда',exact:true})).toHaveValue('product_code');await expect(page.getByRole('combobox',{name:'Десятичный разделитель',exact:true})).toHaveValue(',');
 expect(calls.filter(call=>call.path.endsWith('/preview')||call.path.endsWith('/commit'))).toHaveLength(0);
 await read(page,csv.replace('product_code','product_new'));await expect(page.getByRole('button',{name:'Применить сохранённое сопоставление',exact:true})).toHaveCount(0);
 await page.getByRole('combobox',{name:'Филиал',exact:true}).selectOption('002');await read(page);await expect(page.getByRole('button',{name:'Применить сохранённое сопоставление',exact:true})).toHaveCount(0);
 await page.getByRole('combobox',{name:'Филиал',exact:true}).selectOption('001');await read(page);await expect(page.getByRole('button',{name:'Применить сохранённое сопоставление',exact:true})).toBeVisible();
 await page.getByText('Сведения об источнике',{exact:true}).click();await page.getByLabel('Код источника',{exact:true}).fill('different-source');await read(page);await expect(page.getByRole('button',{name:'Применить сохранённое сопоставление',exact:true})).toHaveCount(0);
});

test('editing a mapping removes stale preview and rejects duplicate column assignments',async({page})=>{
 await install(page);await open(page);await read(page);await map(page);await check(page);await expect(page.getByRole('button',{name:'Импортировать',exact:true})).toBeVisible();
 await page.getByRole('combobox',{name:'Доступно порций',exact:true}).selectOption('sold_portions');await expect(page.getByRole('button',{name:'Импортировать',exact:true})).toHaveCount(0);await expect(page.locator('.pos-readiness')).toContainText('Одна колонка не может соответствовать двум полям');await expect(page.getByRole('button',{name:'Проверить строки',exact:true})).toBeDisabled();
});

test('invalid UTF8 and adapter row failures never become a review or import',async({page})=>{
 const calls=await install(page,{intercept:async(route,path)=>{if(path!=='/imports/pos/preview')return false;await route.fulfill({json:{adapter:{valid:false,errors:[{row_number:2,field:'units_sold',code:'SALES_EXCEED_AVAILABLE'}],quality:{rows_checked:1,scan_complete:true}},batch:null}});return true}});
 await open(page);await page.getByLabel('CSV файл кассы',{exact:true}).setInputFiles({name:'bad.csv',mimeType:'text/csv',buffer:Buffer.from([0xff,0xfe])});await expect(page.getByRole('alert')).toContainText('Не удалось прочитать текст');await expect(page.getByRole('button',{name:'Прочитать колонки',exact:true})).toBeDisabled();
 await read(page);await map(page);await check(page);await expect(page.getByRole('alert')).toContainText('Продано больше доступных порций');await expect(page.getByRole('button',{name:'Импортировать',exact:true})).toHaveCount(0);expect(calls.filter(call=>call.path.endsWith('/commit'))).toHaveLength(0);
});

test('a late header response cannot bring file data into another branch',async({page})=>{
 const gate=deferred();let started=false;
 await install(page,{intercept:async(route,path)=>{if(path!=='/imports/pos/inspect')return false;started=true;await gate.promise;await route.fulfill({json:{headers,header_sha256:'test',suggested_columns:{},branch_id:'001',data_origin:'SYNTHETIC',validation:'header_only'}});return true}});
 await open(page);await page.getByLabel('CSV файл кассы',{exact:true}).setInputFiles({name:'synthetic-pos.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});await page.getByRole('button',{name:'Прочитать колонки',exact:true}).click();await expect.poll(()=>started).toBe(true);
 await page.getByRole('combobox',{name:'Филиал',exact:true}).selectOption('002');gate.resolve();await expect(page.locator('.pos-filename')).toHaveCount(0);await expect(page.locator('.pos-map')).toHaveCount(0);await expect(page.getByRole('button',{name:'Прочитать колонки',exact:true})).toBeDisabled();
});

test('uncertain commit locks POS file changes and preserves recovery action',async({page})=>{
 await install(page,{intercept:async(route,path)=>{if(path!=='/imports/pos-batch/commit')return false;await route.abort('failed');return true}});
 await open(page);await read(page);await map(page);await check(page);await page.getByRole('button',{name:'Импортировать',exact:true}).click();await expect(page.getByRole('button',{name:'Проверить состояние импорта',exact:true})).toBeVisible();await expect(page.getByLabel('CSV файл кассы',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Шаблон CSV AsBoljam',exact:true})).toBeDisabled();
});

test('a response with another branch never becomes an importable preview',async({page})=>{
 const calls=await install(page,{intercept:async(route,path)=>{if(path!=='/imports/pos/preview')return false;await route.fulfill({json:{adapter:{valid:true,errors:[],quality:{rows_checked:1,scan_complete:true}},batch:{...batch,branch_ids:['002'],preview:[{...row,branch_id:'002',meal_id:'PRIVATE-OTHER-BRANCH'}]}}});return true}});
 await open(page);await read(page);await map(page);await check(page);await expect(page.getByRole('alert')).toBeVisible();await expect(page.getByRole('button',{name:'Импортировать',exact:true})).toHaveCount(0);await expect(page.locator('body')).not.toContainText('PRIVATE-OTHER-BRANCH');expect(calls.filter(call=>call.path.endsWith('/commit'))).toHaveLength(0);
});

test('unavailable browser storage leaves manual mapping and preview available',async({page})=>{
 await page.addInitScript(()=>{const originalGet=Storage.prototype.getItem;Storage.prototype.getItem=function(key){if(key.startsWith('asboljam-pos-'))throw new DOMException('Storage disabled','SecurityError');return originalGet.call(this,key)};const originalSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('asboljam-pos-'))throw new DOMException('Storage disabled','SecurityError');return originalSet.call(this,key,value)}});
 await install(page);await open(page);await read(page);await expect(page.getByText('Браузер не может хранить настройки. Сопоставьте колонки вручную.',{exact:true})).toBeVisible();await map(page);await page.getByRole('button',{name:'Запомнить сопоставление в этом браузере',exact:true}).click();await expect(page.getByText('Браузер не смог сохранить настройки.',{exact:true})).toBeVisible();await check(page);await expect(page.getByRole('button',{name:'Импортировать',exact:true})).toBeEnabled();
});

test('Kazakh narrow layout keeps labels, missing facts and controls accessible',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,{lang:'kk'});await page.goto('/imports');await page.getByRole('button',{name:'Касса CSV бағандарын сәйкестендіру',exact:true}).click();
 await page.getByLabel('Касса CSV файлы',{exact:true}).setInputFiles({name:'synthetic-pos.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});await page.getByRole('combobox',{name:'Бөлгіш',exact:true}).selectOption(';');await page.getByRole('button',{name:'Бағандарды оқу',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'Қолжетімді порция',exact:true})).toBeVisible();await expect(page.locator('.pos-readiness')).toContainText('Жоқ мәндерді нөлмен толтырмаймыз');await expect(page.getByRole('button',{name:'Жолдарды тексеру',exact:true})).toBeDisabled();
 await expect(page.locator('.pos-readiness')).toHaveCSS('display','block');await page.locator('.pos-readiness').screenshot({path:'.cache/night-pos-mobile-blocker-kk.png'});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await page.screenshot({path:'.cache/night-pos-mobile-kk.png',fullPage:true});
});
