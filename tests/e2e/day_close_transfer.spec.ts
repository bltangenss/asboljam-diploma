import {test,expect,type Page} from '@playwright/test';
import fs from 'node:fs';
import {fixtureFile} from './posFileFixture';
import path from 'node:path';
import {createHash} from 'node:crypto';

// Artificial REAL/TEST browser contracts. API semantics are independently tested on isolated databases.
const day='2026-09-30',source={source_id:'artificial-csv',mapping_version:'1',branch_id:'001',purpose:'test_fixture',version:1};
const csv='\ufeffproduct;sold;unit_price;revenue\n0009;7;1250,10;8750,70\n';
const blank={meal_id:'0009',state:null,units_sold:null,available_portions:null,stockout_flag:null,stockout_time:null,replenished_time:null,promo:null,price_kzt:null};
type Options={badPasteEvidence?:'inspect'|'preview';concurrentAfterApply?:boolean;holdRefresh?:boolean;failRefresh?:boolean;lang?:'kk'|'ru';closed?:boolean;lose?:boolean;stale?:boolean;foreignReceipt?:boolean;foreignPreview?:boolean;duplicate?:boolean;conflict?:boolean;noPrice?:boolean};
async function install(page:Page,options:Options={}){
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 let releaseRefresh!:()=>void;const refreshGate=new Promise<void>(resolve=>{releaseRefresh=resolve});
 const state={releaseRefresh:()=>releaseRefresh(),refreshFailureSent:false,version:1,status:options.closed?'closed':'draft',isOpen:null as number|null,entry:{...blank} as any,applies:0,saves:0,receipt:null as any,requests:[] as {path:string;body:any;key:string|undefined}[],gets:0};
 const view=()=>({branch_id:'001',business_date:day,default_date:day,data_origin:'REAL',usage_mode:'TEST',closable:true,supports_finalization:true,service_end_required:true,finalization:null,status:state.status,version:state.version,is_open:state.isOpen,meals:[{meal_id:'0009',meal_name:'Тест тағамы',base_price_kzt:'1290',entry:state.entry,recorded:null,reference:{}}],completeness:{complete:false},closed_by:state.status==='closed'?'fixture-manager':null,closed_at:null,reason:null,batch_ids:[]});
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1',''),body=request.postData()?request.postDataJSON():null;
  if(request.method()!=='GET')state.requests.push({path,body,key:request.headers()['idempotency-key']});
  if(path==='/settings'&&state.applies>0&&options.holdRefresh)await refreshGate;
  if(path==='/settings'&&state.applies>0&&options.failRefresh&&!state.refreshFailureSent){state.refreshFailureSent=true;return route.fulfill({status:500,json:{detail:{code:'INTERNAL_ERROR'}}})}
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'fixture-manager',organization_id:'transfer-fixture',email:'fixture@example.invalid',role:'manager',branch_ids:['001']},csrf_token:'fixture-transfer-csrf'};
  if(path==='/settings')json={organization:{id:'transfer-fixture',name:'Artificial transfer',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'real_only'},onboarding:{branch_count:1,data_policy:'real_only'},data_context:{version:1,mode:'real_business',data_origin:'REAL',usage_mode:'TEST',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:'001',history_start:'2026-06-01',history_end:'2026-09-29',forecast_origin:'2026-09-29',target_date:day,inventory_date:day,inventory_dates:[day],dates_editable:true,operations_enabled:true,business_date:day,max_forecast_origin:'2026-09-29',current_finalization:null,source}};
  if(path==='/branches')json={items:[{branch_id:'001',branch_name:'Artificial transfer'}],total:1};
  if(path==='/day-close'){
   if(request.method()==='PUT'){if(body.expected_version!==state.version)return route.fulfill({status:409,json:{detail:{code:'STALE_VERSION'}}});++state.saves;++state.version;state.isOpen=body.is_open;state.entry={...blank,...body.lines[0]}}
   else ++state.gets;
   json=view();
  }
  if(path==='/imports/pos/inspect'){
   const file=fixtureFile(body.file_base64??Buffer.from(body.csv_text,'utf8').toString('base64'),body.delimiter);
   const evidence=body.csv_text===undefined?file.evidence:{received_pos_text_sha256:options.badPasteEvidence==='inspect'?'f'.repeat(64):createHash('sha256').update(body.csv_text).digest('hex')};
   json={...file.columns,...evidence,validation:'header_only',branch_id:body.branch_id,data_origin:'REAL'};
  }
  if(path==='/day-close/transfer/preview'){
   const evidence=body.csv_text===undefined?fixtureFile(body.file_base64,body.delimiter).evidence:{};
   const textHash=body.csv_text===undefined||options.badPasteEvidence==='preview'?'b'.repeat(64):createHash('sha256').update(body.csv_text).digest('hex');
   json={...evidence,kind:'day_close_sales_transfer',branch_id:options.foreignPreview?'foreign':'001',business_date:day,expected_version:body.expected_version,data_origin:'REAL',usage_mode:'TEST',valid:!options.duplicate,can_apply:!options.duplicate&&!options.conflict,proposal_sha256:'a'.repeat(64),received_text_sha256:textHash,mapping_sha256:'c'.repeat(64),counts:{rows_seen:options.duplicate?2:1,rows_checked:options.duplicate?2:1,matched_meals:options.duplicate?0:1,filled_fields:options.noPrice?1:2,unchanged_fields:0},scan_complete:true,errors:options.duplicate?[{row_number:3,field:'meal_id',code:'DUPLICATE_KEY'}]:[],conflicts:options.conflict?[{meal_id:'0009',field:'units_sold',code:'KNOWN_VALUE_CONFLICT',current:8,incoming:7}]:[],preview:options.duplicate?[]:[{meal_id:'0009',meal_name:'Тест тағамы',units_sold:7,price_kzt:options.noPrice?null:'1250.10',filled_fields:options.noPrice?['units_sold']:['units_sold','price_kzt']}],draft_only:true,operational_writes:false};
  }
  if(path==='/day-close/transfer/apply'){
   ++state.applies;
   if(options.stale){state.version=3;state.entry={...blank,units_sold:11};return route.fulfill({status:409,json:{detail:{code:'STALE_VERSION'}}})}
   if(!state.receipt){++state.version;state.entry={...blank,units_sold:7,price_kzt:options.noPrice?null:'1250.10'};state.receipt={...view(),transfer:{...fixtureFile(body.file_base64,body.delimiter).evidence,proposal_sha256:'a'.repeat(64),received_text_sha256:'b'.repeat(64),mapping_sha256:'c'.repeat(64),matched_meals:1,filled_fields:options.noPrice?1:2,draft_only:true}};if(options.concurrentAfterApply){++state.version;state.entry={...state.entry,units_sold:11}}if(options.lose)return route.abort('failed')}
   json=options.foreignReceipt?{...state.receipt,branch_id:'foreign'}:state.receipt;
  }
  await route.fulfill({json});
 });return state;
}
const panel=(page:Page)=>page.getByRole('region',{name:'Продажи кассы в черновик',exact:true});
async function open(page:Page){await page.goto('/day-close');await page.getByRole('button',{name:'Выбрать и проверить CSV',exact:true}).click()}
async function read(page:Page,text=csv){const region=panel(page);await region.getByLabel('CSV файл продаж',{exact:true}).setInputFiles({name:'artificial-pos-sales.csv',mimeType:'text/csv',buffer:Buffer.from(text)});await region.getByRole('combobox',{name:'Разделитель',exact:true}).selectOption(';');await region.getByRole('button',{name:'Прочитать колонки',exact:true}).click();await expect(region.getByText('Прочитаны только заголовки.',{exact:false})).toBeVisible()}
async function map(page:Page,noPrice=false){const region=panel(page);await region.getByRole('combobox',{name:'Код блюда',exact:true}).selectOption('product');await region.getByRole('combobox',{name:'Продано порций',exact:true}).selectOption('sold');if(!noPrice){await region.getByRole('combobox',{name:'Цена порции, ₸',exact:true}).selectOption('unit_price');await region.getByRole('checkbox',{name:'Пропустить: revenue',exact:true}).check()}await region.getByRole('combobox',{name:'Десятичный разделитель',exact:true}).selectOption(',');await region.getByRole('checkbox',{name:/Подтверждаю: файл относится/}).check()}
async function preview(page:Page,options:{noPrice?:boolean;text?:string}={}){await open(page);await read(page,options.text);await map(page,options.noPrice);await panel(page).getByRole('button',{name:'Проверить перенос в черновик',exact:true}).click()}
async function apply(page:Page){await panel(page).getByRole('checkbox',{name:/Добавлю только пустые значения/}).check();await panel(page).getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true}).click()}

for(const stage of ['inspect','preview'] as const){
 test('copied cells reject a mismatched '+stage+' digest before saving a draft',async({page})=>{
  const state=await install(page,{badPasteEvidence:stage});await page.goto('/day-close');
  await page.getByRole('button',{name:'Вставить из таблицы'}).click();
  const region=panel(page),value='meal_id\tunits_sold\n0009\t0';
  await region.getByRole('textbox',{name:'Ячейки таблицы продаж'}).fill(value);
  await region.getByRole('button',{name:'Прочитать колонки'}).click();
  if(stage==='preview'){
   await region.getByRole('checkbox',{name:/Подтверждаю: строки относятся/}).check();
   await region.getByRole('button',{name:'Проверить перенос в черновик'}).click();
  }
  await expect(region.getByRole('alert')).toBeVisible();
  await expect(region.getByRole('button',{name:'Заполнить пустые значения в черновике'})).toHaveCount(0);
  expect(state.requests.filter(r=>r.body?.csv_text===value).map(r=>r.path)).toEqual(stage==='inspect'?['/imports/pos/inspect']:['/imports/pos/inspect','/day-close/transfer/preview']);
  expect(state.applies).toBe(0);
 });
}

test('Kazakh table entry discards copied cells and their confirmations on cancel',async({page})=>{
 await install(page,{lang:'kk'});await page.setViewportSize({width:390,height:844});await page.goto('/day-close');
 const openPaste=page.getByRole('button',{name:'Кестеден қою',exact:true});await openPaste.click();
 const cells=page.getByRole('textbox',{name:'Сатылым кестесінің ұяшықтары'});
 await cells.fill('meal_id\tunits_sold\n0009\t0');await page.getByRole('button',{name:'Кестеден қосуды тоқтату'}).click();
 await openPaste.click();await expect(cells).toHaveValue('');
 await expect(page.getByRole('button',{name:'Бағандарды оқу'})).toBeDisabled();
});

test('explicit sparse CSV preview and apply preserve IDs and decimal price while unknown facts remain empty',async({page})=>{
 const state=await install(page);await open(page);await read(page);await map(page);
 expect(state.applies).toBe(0);await panel(page).getByRole('button',{name:'Проверить перенос в черновик',exact:true}).click();
 await expect(panel(page).getByRole('cell',{name:'1250.10',exact:true})).toBeVisible();await expect(panel(page).getByText('0009',{exact:true})).toBeVisible();
 await expect(panel(page).getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true})).toBeDisabled();expect(state.applies).toBe(0);
 const checked=state.requests.find(item=>item.path.endsWith('/preview'))!.body;expect(checked).toMatchObject({branch_id:'001',business_date:day,expected_version:1,file_base64:Buffer.from(csv).toString('base64'),acknowledge_file_scope:true,source:{source_id:'artificial-csv',mapping_version:'1'},mapping:{columns:{meal_id:'product',units_sold:'sold',price_kzt:'unit_price'},ignored_columns:['revenue']}});
 await apply(page);await expect(page.getByText('Продажи кассы добавлены в черновик.',{exact:false})).toBeVisible();expect(state.applies).toBe(1);expect(state.version).toBe(2);
 await expect(page.getByRole('region',{name:'Данные файла в черновике',exact:true})).toContainText('0009: продано 7 · цена 1250.10 ₸');await expect(page.getByRole('region',{name:'Данные файла в черновике',exact:true})).toContainText('отметьте, работало ли заведение');
 expect(state.entry).toEqual({...blank,units_sold:7,price_kzt:'1250.10'});expect(state.isOpen).toBeNull();
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();await page.getByRole('button',{name:'Продавалось',exact:true}).click();
 await expect(page.getByLabel('Продано, порций',{exact:true})).toHaveValue('7');await expect(page.getByLabel('Было готово, порций',{exact:true})).toHaveValue('');await expect(page.getByLabel('Цена, ₸',{exact:true})).toHaveValue('1250.10');
 expect(state.requests.filter(item=>item.path.endsWith('/close')||item.path.endsWith('/commit'))).toHaveLength(0);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('dirty day-close facts must be saved before starting a CSV transfer',async({page})=>{
 const state=await install(page);await page.goto('/day-close');await page.getByRole('button',{name:'Да, работало',exact:true}).click();
 await expect(page.getByRole('button',{name:'Выбрать и проверить CSV',exact:true})).toBeDisabled();await expect(panel(page)).toContainText('Сохраните изменения в форме');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect(page.getByRole('button',{name:'Выбрать и проверить CSV',exact:true})).toBeEnabled();expect(state.saves).toBe(1);
});

test('closed day requires the normal reopen before transfer',async({page})=>{
 const state=await install(page,{closed:true});await page.goto('/day-close');await expect(page.getByRole('button',{name:'Выбрать и проверить CSV',exact:true})).toBeDisabled();await expect(panel(page)).toContainText('сначала откройте день для исправления');expect(state.requests).toHaveLength(0);
});

test('duplicate meal rows cannot be aggregated or partially applied',async({page})=>{
 const state=await install(page,{duplicate:true});await preview(page,{text:csv+'0009;3;1250,10;3750,30\n'});await expect(panel(page).getByRole('alert')).toContainText('Блюдо повторяется');await expect(panel(page).getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true})).toHaveCount(0);expect(state.applies).toBe(0);
});

test('known-value conflicts block all transfer instead of overwriting',async({page})=>{
 const state=await install(page,{conflict:true});await preview(page);await expect(panel(page).getByRole('alert')).toContainText('не будут заменены');await expect(panel(page).getByRole('alert')).toContainText('8 → 7');await expect(panel(page).getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true})).toHaveCount(0);expect(state.applies).toBe(0);
});

test('absent optional price remains unknown through preview and draft transfer',async({page})=>{
 const state=await install(page,{noPrice:true});await preview(page,{noPrice:true,text:'product;sold\n0009;7\n'});await expect(panel(page).getByRole('cell',{name:'Не указана',exact:true})).toBeVisible();await apply(page);await expect(page.getByText('Продажи кассы добавлены в черновик.',{exact:false})).toBeVisible();expect(state.entry.price_kzt).toBeNull();expect(state.entry.available_portions).toBeNull();
});

test('lost apply reply freezes form and navigation until the exact request is replayed once',async({page})=>{
 const state=await install(page,{lose:true});await preview(page);await apply(page);await expect(page.locator('.day-transfer-uncertain')).toBeVisible();
 await expect(panel(page).getByLabel('CSV файл продаж',{exact:true})).toBeDisabled();await expect(page.getByLabel('Дата',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeDisabled();
 await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('dialog').getByRole('button',{name:'Отменить изменения и перейти',exact:true})).toHaveCount(0);await page.getByRole('dialog').getByRole('button',{name:'Остаться на странице',exact:true}).click();
 await panel(page).getByRole('button',{name:'Повторить и проверить перенос',exact:true}).click();await expect(page.getByText('Продажи кассы добавлены в черновик.',{exact:false})).toBeVisible();
 const commands=state.requests.filter(item=>item.path.endsWith('/apply'));expect(commands).toHaveLength(2);expect(commands[1]).toEqual(commands[0]);expect(commands[0].key).toBeTruthy();expect(state.version).toBe(2);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('stale version reloads the current saved draft without silently applying the file',async({page})=>{
 const state=await install(page,{stale:true});await preview(page);const before=state.gets;await apply(page);await expect(page.getByText('Сохранённый черновик изменился. Загружены текущие факты;', {exact:false})).toBeVisible();await expect.poll(()=>state.gets).toBeGreaterThan(before);expect(state.applies).toBe(1);expect(state.entry.units_sold).toBe(11);await expect(page.locator('.day-transfer-uncertain')).toHaveCount(0);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a foreign apply receipt is unconfirmed and cannot unlock editing',async({page})=>{
 const state=await install(page,{foreignReceipt:true});await preview(page);await apply(page);await expect(page.locator('.day-transfer-uncertain')).toBeVisible();await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeDisabled();await expect(page.getByText('Продажи кассы добавлены в черновик.',{exact:false})).toHaveCount(0);expect(state.applies).toBe(1);
});

test('a preview for another branch is rejected before apply',async({page})=>{
 const state=await install(page,{foreignPreview:true});await preview(page);await expect(panel(page).getByRole('alert')).toBeVisible();await expect(panel(page).getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true})).toHaveCount(0);expect(state.applies).toBe(0);
});

test('changing mapping invalidates the reviewed proposal and no CSV values are stored locally',async({page})=>{
 const state=await install(page);await preview(page);await panel(page).getByRole('checkbox',{name:/Добавлю только пустые значения/}).check();await panel(page).getByRole('combobox',{name:'Десятичный разделитель',exact:true}).selectOption('.');await expect(panel(page).getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true})).toHaveCount(0);
 const storage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));expect(storage).not.toContain('1250');expect(storage).not.toContain('0009');expect(storage).not.toContain('artificial-pos-sales.csv');expect(state.applies).toBe(0);
 await panel(page).getByRole('button',{name:'Отменить перенос CSV',exact:true}).click();await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeEnabled();
});

test('explicit file scope columns must keep their meaning and cannot be ignored',async({page})=>{
 const state=await install(page);await open(page);await read(page,'meal_id;units_sold; DATE ;BRANCH_ID;Data_Origin\n0009;7;2026-09-30;001;REAL\n');const region=panel(page);
 await expect(region.getByRole('combobox',{name:'Дата в файле',exact:true})).toHaveValue(' DATE ');await expect(region.getByRole('combobox',{name:'Код филиала в файле',exact:true})).toHaveValue('BRANCH_ID');await expect(region.getByRole('combobox',{name:'Происхождение данных в файле',exact:true})).toHaveValue('Data_Origin');
 await region.getByRole('checkbox',{name:/Подтверждаю: файл относится/}).check();await region.getByRole('combobox',{name:'Происхождение данных в файле',exact:true}).selectOption('');
 await expect(region.getByRole('checkbox',{name:'Пропустить: Data_Origin',exact:true})).toHaveCount(0);await expect(region).toContainText('происхождение данных нельзя пропустить');await expect(region.getByRole('button',{name:'Проверить перенос в черновик',exact:true})).toBeDisabled();expect(state.requests.filter(item=>item.path.endsWith('/preview'))).toHaveLength(0);
});

test('leaving a reviewed transfer requires explicit discard and never writes the draft',async({page})=>{
 const state=await install(page);await preview(page);await expect(panel(page).getByRole('checkbox',{name:/Добавлю только пустые значения/})).toBeVisible();
 await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('dialog').getByRole('button',{name:'Отменить изменения и перейти',exact:true}).click();await expect(page).toHaveURL(/\/data$/);expect(state.applies).toBe(0);expect(state.saves).toBe(0);
});

test('Kazakh sparse transfer stays readable at390px and keeps manual completion explicit',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,{lang:'kk'});await page.goto('/day-close');await page.getByRole('button',{name:'CSV таңдау және тексеру',exact:true}).click();
 const region=page.getByRole('region',{name:'Касса сатылымын жобаға қосу',exact:true});await region.getByLabel('Сатылым CSV файлы',{exact:true}).setInputFiles({name:'fixture.csv',mimeType:'text/csv',buffer:Buffer.from('meal_id;units_sold;price_kzt\n0009;7;1250.10\n')});await region.getByRole('combobox',{name:'Бөлгіш',exact:true}).selectOption(';');await region.getByRole('button',{name:'Бағандарды оқу',exact:true}).click();await region.getByRole('checkbox',{name:/Растаймын: файл тек осы/}).check();await region.getByRole('button',{name:'Жобаға қосуды алдын ала тексеру',exact:true}).click();
 await expect(region).toContainText('Қалған фактілерді');await expect(region).toContainText('Күн жабылмайды');await expect(region.getByRole('button',{name:'Жобаға бос мәндерді қосу',exact:true})).toBeDisabled();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await region.screenshot({path:'.cache/night-transfer-ui-kk.png'});
});


test('confirmed transfer blocks quick manual edits until the current scoped draft is loaded',async({page})=>{
 const state=await install(page,{holdRefresh:true});await preview(page);const before=state.gets;await apply(page);
 await expect(page.getByText('Продажи кассы добавлены в черновик.',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeDisabled();await expect(page.getByLabel('Дата',{exact:true})).toBeDisabled();
 state.releaseRefresh();await expect.poll(()=>state.gets).toBeGreaterThan(before);await page.getByRole('button',{name:'Да, работало',exact:true}).click();await page.getByRole('button',{name:'Продавалось',exact:true}).click();
 await page.getByLabel('Было готово, порций',{exact:true}).fill('12');
 await expect(page.getByLabel('Продано, порций',{exact:true})).toHaveValue('7');await expect(page.getByLabel('Цена, ₸',{exact:true})).toHaveValue('1250.10');await expect(page.getByLabel('Было готово, порций',{exact:true})).toHaveValue('12');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect.poll(()=>state.saves).toBe(1);expect(state.entry).toMatchObject({units_sold:7,price_kzt:'1250.10',available_portions:12});expect(state.applies).toBe(1);
});

test('failed workspace refresh after a confirmed transfer never retries the applied command',async({page})=>{
 const state=await install(page,{failRefresh:true});await preview(page);await apply(page);await expect.poll(()=>state.refreshFailureSent).toBe(true);
 await expect(page.locator('.day-transfer-uncertain')).toHaveCount(0);expect(state.applies).toBe(1);
 await page.getByRole('button',{name:'Повторить',exact:true}).click();await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();await page.getByRole('button',{name:'Продавалось',exact:true}).click();
 await expect(page.getByLabel('Продано, порций',{exact:true})).toHaveValue('7');await expect(page.getByLabel('Цена, ₸',{exact:true})).toHaveValue('1250.10');expect(state.applies).toBe(1);expect(state.version).toBe(2);
});


test('an older exact replay reloads a newer manager draft before enabling edits and never upgrades stale values to its CAS version',async({page})=>{
 const state=await install(page,{lose:true,holdRefresh:true,concurrentAfterApply:true});await preview(page);const before=state.gets;await apply(page);
 await expect(page.locator('.day-transfer-uncertain')).toBeVisible();expect(state.receipt.version).toBe(2);expect(state.version).toBe(3);expect(state.entry.units_sold).toBe(11);
 await panel(page).getByRole('button',{name:'Повторить и проверить перенос',exact:true}).click();await expect(page.getByText('Продажи кассы добавлены в черновик.',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeDisabled();state.releaseRefresh();await expect.poll(()=>state.gets).toBeGreaterThan(before);
 await expect(page.getByRole('region',{name:'Данные файла в черновике',exact:true})).toHaveCount(0);await expect(page.getByText('Сохранённый черновик изменился. Загружены текущие факты;', {exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();await page.getByRole('button',{name:'Продавалось',exact:true}).click();await expect(page.getByLabel('Продано, порций',{exact:true})).toHaveValue('11');await page.getByLabel('Было готово, порций',{exact:true}).fill('12');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect.poll(()=>state.saves).toBe(1);const saved=state.requests.find(item=>item.path==='/day-close')!;expect(saved.body.expected_version).toBe(3);expect(saved.body.lines[0].units_sold).toBe(11);expect(state.entry.units_sold).toBe(11);expect(state.version).toBe(4);
 const commands=state.requests.filter(item=>item.path.endsWith('/apply'));expect(commands).toHaveLength(2);expect(commands[1]).toEqual(commands[0]);
});

test('ordinary save binds the next command to hydrated form version when a newer background GET arrives during local edits',async({page})=>{
 // A component-only harness supplies an unguarded background context refresh. Normal UI navigation
 // stays guarded; this models a read already in flight and proves the CAS does not depend on that guard.
 const fixtureFile=path.resolve('.cache/night-transfer-ui-cas-harness.tsx');
 fs.mkdirSync(path.dirname(fixtureFile),{recursive:true});
 fs.writeFileSync(fixtureFile,`import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import DayClose from '../apps/web/src/DayClose';
import '../apps/web/src/predas.css';
function Harness(){const [revision,setRevision]=useState(0);const refresh=()=>setRevision(value=>value+1);
 const c:any={route:'/day-close',lang:'ru',t:(key:string)=>key,user:{id:'fixture',organization_id:'fixture',role:'manager'},branch:'001',branchName:'Fixture',revision,refresh,refreshWorkspace:async()=>refresh(),go:()=>{},online:true,setBranch:()=>{},setInventoryDate:()=>{},setForecastOrigin:()=>{},inventoryDate:'${day}',forecastOrigin:'2026-09-29',dataContext:{data_origin:'REAL',usage_mode:'TEST',operations_enabled:true,business_date:'${day}',source:${JSON.stringify(source)}}};
 return <><button onClick={refresh}>Фоновое обновление контекста</button><DayClose {...c}/></>}
createRoot(document.getElementById('root')!).render(<Harness/>);`);
 const entry={...blank,state:'sold',units_sold:7,available_portions:10,stockout_flag:0,promo:0,price_kzt:'1250.10'};
 const state={version:1,entry:{...entry},gets:0,saves:[] as any[],accepted:0};
 const view=()=>({branch_id:'001',business_date:day,default_date:day,data_origin:'REAL',usage_mode:'TEST',closable:true,status:'draft',version:state.version,is_open:1,meals:[{meal_id:'0009',meal_name:'Fixture meal',base_price_kzt:'1290',entry:state.entry,recorded:null,reference:{}}],completeness:{complete:true},closed_by:null,closed_at:null,reason:null,batch_ids:[]});
 await page.route('**/api/v1/day-close?**',route=>{++state.gets;return route.fulfill({json:view()})});
 await page.route('**/api/v1/day-close',route=>{const body=route.request().postDataJSON();state.saves.push(body);if(body.expected_version!==state.version)return route.fulfill({status:409,json:{detail:{code:'STALE_VERSION'}}});++state.accepted;++state.version;state.entry={...body.lines[0]};return route.fulfill({json:view()})});
 await page.route('**/__day-close-cas',route=>route.fulfill({contentType:'text/html',body:`<div id="root"></div><script type="module" src="/@vite/client"></script><script type="module">import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;await import('/@fs/${fixtureFile.replaceAll('\\','/')}');</script>`}));
 await page.goto('/__day-close-cas');await page.getByLabel('Было готово, порций',{exact:true}).fill('12');await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect.poll(()=>state.accepted).toBe(1);await expect(page.getByLabel('Было готово, порций',{exact:true})).toHaveValue('12');
 await page.getByLabel('Продано, порций',{exact:true}).fill('8');state.version=3;state.entry={...state.entry,units_sold:11};const before=state.gets;await page.getByRole('button',{name:'Фоновое обновление контекста',exact:true}).click();await expect.poll(()=>state.gets).toBeGreaterThan(before);
 await expect(page.getByLabel('Продано, порций',{exact:true})).toHaveValue('8');await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Черновик изменил другой пользователь');
 expect(state.saves).toHaveLength(2);expect(state.saves[1].expected_version).toBe(2);expect(state.saves[1].lines[0].units_sold).toBe(8);expect(state.accepted).toBe(1);expect(state.version).toBe(3);expect(state.entry.units_sold).toBe(11);
});
