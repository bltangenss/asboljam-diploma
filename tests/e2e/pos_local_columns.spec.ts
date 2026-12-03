import {expect,test,type Page} from '@playwright/test';
import {createHash} from 'node:crypto';

const day='2026-10-09',branch='001',meal='0007';
const source={source_id:'cash-columns',branch_id:branch,mapping_version:'v1',purpose:'test_fixture',version:1};
const columns:Record<string,string>={date:'Дата продажи',branch_id:'Филиал коды',meal_id:'Код блюда',units_sold:'Сатылған порция саны',
 available_portions:'Доступно порций',stockout_flag:'Тағам таусылды',is_open:'Филиал открыт',promo:'Акция белгісі',price_kzt:'Цена порции, ₸'};
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
type Call={path:string;body:any};

/** Synthetic header-only responses fixed for these files; actual parser coverage lives in the API suite. */
async function fixture(page:Page,headers:string[],values:string[],lang:'kk'|'ru'='ru'){
 const file=Buffer.from('\ufeff'+headers.join('\t')+'\r\n'+values.join('\t')+'\r\n','utf16le');
 const evidence={received_file_sha256:hash(file),received_file_encoding:'utf-16-le'};
 const textHash=hash(file.toString('utf16le').slice(1)),mappingHash=hash('explicit example mapping');
 const calls:Call[]=[],origin={data_origin:'REAL',usage_mode:'TEST',source,timezone:'Asia/Almaty',currency:'KZT'};
 const entry={meal_id:meal,state:null,units_sold:null,available_portions:null,price_kzt:null,promo:null,stockout_flag:null};
 const dayView={branch_id:branch,business_date:day,default_date:day,data_origin:'REAL',usage_mode:'TEST',closable:true,version:1,
  status:'draft',is_open:null,service_end_required:true,supports_finalization:true,finalization:null,
  meals:[{meal_id:meal,meal_name:'Тест тағамы',base_price_kzt:'1200',entry,recorded:null,reference:{}}],completeness:{complete:false},batch_ids:[]};
 await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname.replace('/api/v1',''),body=req.postData()?req.postDataJSON():null;
  if(req.method()!=='GET')calls.push({path,body});
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{organization_id:'test-local-columns',id:'manager-1',email:'manager@example.invalid',role:'manager',branch_ids:[branch]},csrf_token:'test-local-columns'};
  if(path==='/settings')json={organization:{id:'test-local-columns',name:'Тест',timezone:origin.timezone,currency:'KZT',data_policy:'real_only',status:'active'},
   onboarding:{branch_count:1},data_context:{...origin,mode:'real_business',branch_id:branch,version:1,history_start:'2026-06-01',history_end:'2026-10-08',
    inventory_date:day,inventory_dates:[day],business_date:day,target_date:day,forecast_origin:'2026-10-08',dates_editable:true,operations_enabled:true}};
  if(path==='/branches')json={items:[{branch_id:branch,branch_name:'Тестовая столовая'}],total:1};
  if(path==='/day-close')json=dayView;
  if(path==='/imports/pos/inspect'){
   expect(body.file_base64).toBe(file.toString('base64'));expect(body.delimiter).toBe('\t');
   if(headers.filter(h=>h==='Дата продажи').length>1)return route.fulfill({status:422,json:{detail:{
    code:'POS_SCOPE_AMBIGUOUS',message:'Repeated date column',details:{duplicate_scope_fields:['date']}}}});
   const duplicate=headers.includes('Сату күні')&&headers.includes('Дата продажи');
   const suggested=Object.fromEntries(Object.entries(columns).filter(([field,header])=>headers.includes(header)&&!(field==='date'&&duplicate)));
   json={...evidence,headers,suggested_columns:suggested,header_sha256:hash(JSON.stringify(headers)),received_pos_text_sha256:textHash,
    scope_columns:Object.fromEntries(headers.filter(h=>['Дата продажи','Сату күні','Филиал коды'].includes(h)).map(h=>[h,h==='Филиал коды'?'branch_id':'date'])),
    unit_columns:headers.includes('Валюта')?{'Валюта':'currency'}:{},ambiguous_columns:duplicate?{date:['Дата продажи','Сату күні']}:{},
    kind:'daily_sales',branch_id:branch,data_origin:'REAL',validation:'header_only',rows_validated:false,import_performed:false};
  }
  if(path==='/day-close/transfer/preview'){
   const mismatch=values.includes('USD');
   json={...evidence,kind:'day_close_sales_transfer',branch_id:branch,business_date:day,expected_version:1,data_origin:'REAL',usage_mode:'TEST',
    valid:!mismatch,can_apply:!mismatch,proposal_sha256:mismatch?null:hash('draft preview'),received_text_sha256:textHash,mapping_sha256:mappingHash,
    counts:{rows_seen:1,rows_checked:1,matched_meals:mismatch?0:1,filled_fields:mismatch?0:1,unchanged_fields:0},scan_complete:true,
    errors:mismatch?[{row_number:2,field:'currency',code:'CURRENCY_MISMATCH'}]:[],conflicts:[],
    preview:mismatch?[]:[{meal_id:meal,meal_name:'Тест тағамы',units_sold:8,price_kzt:null,filled_fields:['units_sold']}],draft_only:true,operational_writes:false};
  }
  if(path==='/imports/pos/preview')json={adapter:{valid:false,quality:{rows_checked:1,scan_complete:true},errors:[{row_number:2,field:'meal_id',code:'UNKNOWN_REFERENCE'}]},batch:null};
  await route.fulfill({json});
 });
 return {calls,file};
}
async function open(page:Page,file:Buffer,full=false,kk=false){
 await page.goto(full?'/imports':'/day-close');
 await page.getByRole('button',{name:full?kk?'Касса CSV бағандарын сәйкестендіру':'Сопоставить CSV кассы':'Выбрать и проверить CSV',exact:true}).click();
 const panel=page.locator(full?'.pos-wizard':'.day-close-transfer');
 await panel.locator('input[type=file]').setInputFiles({name:'касса.tsv',mimeType:'text/tab-separated-values',buffer:file});
 await panel.getByRole('button',{name:kk?'Бағандарды оқу':'Прочитать колонки',exact:true}).click();
 return panel;
}
const writes=(calls:Call[])=>calls.filter(r=>/\/(apply|close|commit)$/.test(r.path));

test('localized short report shows 0007 and eight portions, leaving price and the shift open',async({page})=>{
 const {calls,file}=await fixture(page,[columns.meal_id,columns.units_sold],['0007','8']);
 const panel=await open(page,file);
 await expect(panel.getByLabel('Код блюда',{exact:true})).toHaveValue(columns.meal_id);
 await expect(panel.getByLabel('Продано порций',{exact:true})).toHaveValue(columns.units_sold);
 await expect(panel.getByLabel('Цена порции, ₸',{exact:true})).toHaveValue('');
 const preview=panel.getByRole('button',{name:'Проверить перенос в черновик',exact:true});
 await expect(preview).toBeDisabled();await panel.getByLabel(/Подтверждаю: файл относится/).check();await preview.click();
 await expect(panel.getByRole('row').filter({hasText:'0007'})).toContainText('Не указана');
 await expect(panel.getByRole('row').filter({hasText:'0007'}).getByRole('cell',{name:'8',exact:true})).toBeVisible();
 expect(calls.at(-1)?.body.mapping.columns).toEqual({meal_id:columns.meal_id,units_sold:columns.units_sold});
 expect(writes(calls)).toHaveLength(0);
});

test('localized currency is checked separately before a draft can accept the row',async({page})=>{
 const {calls,file}=await fixture(page,[columns.meal_id,columns.units_sold,'Валюта'],[meal,'8','USD']);
 const panel=await open(page,file);
 await expect(panel.getByLabel('Код блюда',{exact:true}).locator('option',{hasText:'Валюта'})).toHaveJSProperty('disabled',true);
 await panel.getByLabel(/Проверить единицу или валюту · Валюта/).check();
 await panel.getByLabel(/Подтверждаю: файл относится/).check();
 await panel.getByRole('button',{name:'Проверить перенос в черновик',exact:true}).click();
 await expect(panel.getByRole('alert')).toContainText('Цена должна быть указана в KZT');
 await expect(panel.getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true})).toHaveCount(0);
 expect(writes(calls)).toHaveLength(0);
});

for(const full of [false,true]){
 test((full?'full POS':'draft')+' lists both duplicate date labels and prevents preview',async({page})=>{
  const headers=[...Object.values(columns),'Сату күні'],{calls,file}=await fixture(page,headers,[day,branch,meal,'8','10','0','1','0','1200',day]);
  const panel=await open(page,file,full),notice=panel.getByRole('alert');
  await expect(notice).toContainText('«Дата продажи», «Сату күні»');await expect(notice).toContainText('Оставьте в файле одну колонку');
  await expect(panel.getByLabel(full?'Дата':'Дата в файле',{exact:true})).toHaveValue('');
  await expect(panel.getByRole('button',{name:full?'Проверить строки':'Проверить перенос в черновик',exact:true})).toBeDisabled();
  expect(calls.filter(r=>r.path.endsWith('/preview'))).toHaveLength(0);expect(writes(calls)).toHaveLength(0);
 });
 test((full?'full POS':'draft')+' identifies an exact duplicate date from the server diagnostic',async({page})=>{
  const headers=[columns.meal_id,columns.units_sold,'Дата продажи','Дата продажи'];
  const {calls,file}=await fixture(page,headers,[meal,'8',day,day]);
  const panel=await open(page,file,full),notice=panel.getByRole('alert');
  await expect(notice).toContainText(full?'«Дата»':'«Дата в файле»');await expect(notice).toContainText('Оставьте по одной колонке');
  expect(calls.filter(r=>r.path.endsWith('/preview'))).toHaveLength(0);expect(writes(calls)).toHaveLength(0);
 });
}

test('Kazakh POS screen suggests all nine columns and requires confirmation before validating rows',async({page})=>{
 const {calls,file}=await fixture(page,Object.values(columns),[day,branch,meal,'8','10','0','1','0','1200'],'kk');
 const panel=await open(page,file,true,true);
 await expect(panel.getByLabel('Тағам коды',{exact:true})).toHaveValue(columns.meal_id);
 await expect(panel.getByLabel('Бөлімше коды',{exact:true})).toHaveValue(columns.branch_id);
 const button=panel.getByRole('button',{name:'Жолдарды тексеру',exact:true});await expect(button).toBeDisabled();
 await panel.getByRole('checkbox',{name:/Растаймын/}).check();await button.click();
 await expect(panel.getByRole('alert')).toContainText('Ештеңе импортталған жоқ.');
 expect(calls.at(-1)?.body.mapping.columns).toEqual(columns);
 expect(writes(calls)).toHaveLength(0);
});
