import {test,expect,type Page} from '@playwright/test';

// Artificial REAL/TEST browser contracts; no enterprise records or local API.
const day='2026-09-30',source={source_id:'registered-stock-test',mapping_version:'fixture-v1',branch_id:'001',purpose:'TEST',version:1};
const path='/imports?kind=inventory_lots&entry=count';
type Options={synthetic?:boolean;partial?:boolean;role?:string;uncertain?:boolean;holdRefresh?:boolean;freshDate?:boolean;failRefresh?:boolean;lang?:'kk'|'ru'};
async function install(page:Page,options:Options={}){
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve});
 const origin=options.synthetic?'SYNTHETIC':'REAL',date=options.synthetic?'2026-01-01':day;
 const state={requests:[] as {path:string;method:string;body:any;query:URLSearchParams;key?:string}[],commits:0,settingsAfter:0,release:()=>release(),failRefresh:Boolean(options.failRefresh),batch:null as any};
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname.replace('/api/v1',''),body=req.postData()?req.postDataJSON():null;
  state.requests.push({path:p,method:req.method(),body,query:url.searchParams,key:req.headers()['idempotency-key']});
  let json:any={items:[],total:0,next_cursor:null};
  if(p==='/session/me')json={user:{id:'stock-user',organization_id:'stock-fixture',email:'stock@example.invalid',role:options.role||'manager',branch_ids:['001','002']},csrf_token:'stock-fixture-csrf'};
  if(p==='/settings'){
   if(state.commits){state.settingsAfter++;if(options.holdRefresh)await gate;if(state.failRefresh)return route.fulfill({status:500,json:{detail:{code:'INTERNAL_ERROR',message:'Artificial workspace refresh failure'}}})}
   const branch=url.searchParams.get('branch_id')||'001';
   json={organization:{id:'stock-fixture',name:'Stock TEST',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:options.synthetic?'synthetic_only':'real_only'},onboarding:{branch_count:2,data_policy:options.synthetic?'synthetic_only':'real_only'},data_context:{version:1,mode:options.synthetic?'synthetic_demo':'real_business',data_origin:origin,usage_mode:'TEST',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:branch,history_start:'2026-06-01',history_end:'2026-09-29',forecast_origin:'2026-09-29',target_date:date,inventory_date:options.synthetic?date:'2026-09-29',inventory_dates:options.freshDate&&state.commits?['2026-09-29',day]:[options.synthetic?date:'2026-09-29'],dates_editable:!options.synthetic,operations_enabled:true,business_date:date,source:options.synthetic?null:{...source,branch_id:branch}}};
  }
  if(p==='/branches')json={items:[{branch_id:'001',branch_name:'Stock TEST'},{branch_id:'002',branch_name:'Other TEST'}],total:2,next_cursor:null};
  if(p==='/ingredients')json=url.searchParams.get('cursor')==='0'?{items:[{ingredient_id:'0007',ingredient_name:'Тест ұн',unit:'kg',data_origin:origin}],total:2,next_cursor:'1'}:{items:options.partial?[]:[{ingredient_id:'0008',ingredient_name:'Тест сүт',unit:'L',data_origin:origin}],total:2,next_cursor:null};
  if(p==='/imports/preview'){
   const lines=body.csv_text.trim().split('\n'),headers=lines.shift().split(',');
   const rows=lines.map((line:string)=>Object.fromEntries(line.split(',').map((v,i)=>[headers[i],v])));
   state.batch={id:'stock-batch',kind:'inventory_lots',row_count:rows.length,mode:'append',status:'preview',valid:true,can_commit:true,counts:{rows_seen:rows.length,rows_checked:rows.length,parsed:rows.length,new:rows.length,unchanged:0,updated:0,conflicting:0},errors:[],preview:rows,source:{...body.source,data_origin:origin},branch_ids:['001'],period:{from:date,to:date},scan_complete:true};json=state.batch;
  }
  if(p==='/imports/stock-batch/commit'){
   state.commits++;
   if(options.uncertain&&state.commits===1)return route.abort('failed');
   json={id:'stock-batch',status:'committed',row_count:state.batch.row_count,inserted_rows:state.batch.row_count,updated_rows:0,unchanged_rows:0};
  }
  if(p==='/imports/stock-batch')json=state.batch;
  await route.fulfill({json});
 });return state;
}
const panel=(page:Page)=>page.getByTestId('stock-count-entry');
async function open(page:Page){await page.goto(path);await expect(panel(page)).toBeVisible();await expect(panel(page).getByRole('combobox',{name:'Ингредиент',exact:true})).toHaveCount(1);await expect(panel(page).getByRole('combobox').locator('option')).toHaveCount(3)}
async function row(page:Page,index=0,quantity='0.123456789',ingredient='0007',lot='LOT-0001',expiry='2026-09-30'){
 const r=panel(page).getByTestId('stock-count-row').nth(index);
 await r.getByRole('combobox',{name:'Ингредиент',exact:true}).selectOption(ingredient);
 await r.getByRole('textbox',{name:'Партия',exact:true}).fill(lot);
 await r.getByLabel('Годен до',{exact:true}).fill(expiry);
 await r.getByRole('textbox',{name:/^Посчитано/}).fill(quantity);
}
async function preview(page:Page){await panel(page).getByRole('checkbox',{name:/Подтверждаю: это фактические/}).check();await panel(page).getByRole('button',{name:'Проверить пересчёт',exact:true}).click();await expect(page.getByRole('heading',{name:'Проверено. Можно сохранить.',exact:true})).toBeVisible()}
async function stay(page:Page){await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('dialog').getByRole('button',{name:'Остаться на странице',exact:true}).click()}

test('opening count defaults to server today, reads every catalog page and preserves exact strings',async({page})=>{
 const state=await install(page);await open(page);
 await expect(panel(page).getByLabel('Дата начального остатка',{exact:true})).toHaveValue(day);
 await expect(panel(page).getByRole('textbox',{name:'Партия',exact:true})).toHaveValue('');
 await expect(panel(page).getByRole('textbox',{name:/^Посчитано/})).toHaveValue('');
 await row(page);await panel(page).getByRole('button',{name:'Добавить партию',exact:true}).click();await row(page,1,'0','0008','LOT-0002');
 await expect(panel(page).getByRole('button',{name:'Проверить пересчёт',exact:true})).toBeDisabled();await preview(page);
 const body=state.requests.find(r=>r.path==='/imports/preview')!.body;
 expect(body).toEqual({kind:'inventory_lots',mode:'append',source:{source_id:source.source_id,mapping_version:source.mapping_version},csv_text:'branch_id,ingredient_id,lot_id,snapshot_date,expiry_date,on_hand_qty,unit,data_origin\n001,0007,LOT-0001,2026-09-30,2026-09-30,0.123456789,kg,REAL\n001,0008,LOT-0002,2026-09-30,2026-09-30,0,L,REAL\n'});
 // Resolving the registered source may cancel the initial catalog request.
 // Every distinct page still has to be fetched before the second ingredient is usable.
 expect([...new Set(state.requests.filter(r=>r.path==='/ingredients').map(r=>r.query.get('cursor')))]).toEqual(['0','1']);expect(state.commits).toBe(0);
 expect(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}))).not.toContain('LOT-0001');
});

test('blank, excessive precision, future date and ambiguous decimals remain blocked; explicit decimal comma is exact',async({page})=>{
 const state=await install(page);await open(page);await row(page,0,'');
 const qty=panel(page).getByRole('textbox',{name:/^Посчитано/}),button=panel(page).getByRole('button',{name:'Проверить пересчёт',exact:true});
 for(const value of ['','1.1234567890','1000000000000.000000001','1,000.25','-1']){await qty.fill(value);await panel(page).getByRole('checkbox').check();await expect(button).toBeDisabled()}
 await qty.fill('0,123456789');await panel(page).getByLabel('Дата начального остатка',{exact:true}).fill('2026-10-01');await panel(page).getByRole('checkbox').check();await expect(button).toBeDisabled();
 await panel(page).getByLabel('Дата начального остатка',{exact:true}).fill(day);await preview(page);
 expect(state.requests.find(r=>r.path==='/imports/preview')!.body.csv_text).toContain(',0.123456789,kg,REAL');
});

test('expired measured lot is explained, duplicate key is blocked and same-day expiry is accepted',async({page})=>{
 await install(page);await open(page);await row(page,0,'1','0007','LOT-X','2026-09-29');
 await expect(panel(page).getByText('Некоторые партии просрочены до выбранной даты.',{exact:false})).toBeVisible();
 await panel(page).getByRole('button',{name:'Добавить партию',exact:true}).click();await row(page,1,'2','0007','LOT-X');
 await panel(page).getByRole('checkbox').check();await expect(panel(page).getByRole('button',{name:'Проверить пересчёт',exact:true})).toBeDisabled();
 await panel(page).getByTestId('stock-count-row').nth(1).getByRole('button',{name:'Удалить партию',exact:true}).click();await preview(page);
});

test('incomplete catalog fails closed and cannot silently use a partial ingredient list',async({page})=>{
 const state=await install(page,{partial:true});await page.goto(path);
 await expect(panel(page).getByRole('alert')).toContainText('Полный справочник не загружен');
 await expect(panel(page).getByRole('combobox')).toBeDisabled();await expect(panel(page).getByRole('button',{name:'Проверить пересчёт',exact:true})).toBeDisabled();
 expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});

test('dirty count guards local kind/mode and external navigation; explicit discard clears it',async({page})=>{
 const state=await install(page);await open(page);await row(page);
 await page.getByRole('button',{name:'Файл CSV',exact:true}).click();await stay(page);await expect(panel(page)).toBeVisible();
 await page.getByLabel('Данные',{exact:true}).selectOption('daily_sales');await stay(page);await expect(page.getByLabel('Данные',{exact:true})).toHaveValue('inventory_lots');
 await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();await stay(page);
 await expect(panel(page).getByRole('textbox',{name:/^Посчитано/})).toHaveValue('0.123456789');
 await page.getByRole('button',{name:'Файл CSV',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Отменить изменения и перейти',exact:true}).click();
 await expect(panel(page)).toHaveCount(0);expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});

test('confirmed commit refreshes workspace without discard prompt and locks new input until refresh ends',async({page})=>{
 const state=await install(page,{holdRefresh:true});await open(page);await row(page);await preview(page);await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 try{await expect.poll(()=>state.settingsAfter).toBeGreaterThan(0);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(panel(page).getByRole('button',{name:'Новый пересчёт',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Исправить этот импорт',exact:true})).toBeDisabled()}finally{state.release()}
 await expect(panel(page).getByRole('button',{name:'Новый пересчёт',exact:true})).toBeEnabled();await panel(page).getByRole('button',{name:'Новый пересчёт',exact:true}).click();await expect(panel(page).getByRole('textbox',{name:/^Посчитано/})).toHaveValue('');expect(state.commits).toBe(1);
});

test('uncertain count freezes input and navigation while exact commit retry reuses its key',async({page})=>{
 const state=await install(page,{uncertain:true});await open(page);await row(page);await preview(page);await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(page.getByRole('button',{name:'Проверить состояние импорта',exact:true})).toBeVisible();await expect(panel(page).getByRole('textbox',{name:/^Посчитано/})).toBeDisabled();await expect(page.getByRole('button',{name:'Файл CSV',exact:true})).toBeDisabled();
 await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();await expect(page.getByRole('dialog').getByRole('button',{name:'Отменить изменения и перейти',exact:true})).toHaveCount(0);await stay(page);
 await page.getByRole('button',{name:'Импортировать',exact:true}).click();await expect(panel(page).getByText('Остатки сохранены.',{exact:false})).toBeVisible();
 const commits=state.requests.filter(r=>r.path.endsWith('/commit'));expect(commits).toHaveLength(2);expect(commits[0].key).toBeTruthy();expect(commits[1].key).toBe(commits[0].key);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('declining CSV to manual switch leaves normal file preview and committed refresh usable',async({page})=>{
 const state=await install(page);await page.goto('/imports?kind=inventory_lots');
 await page.getByLabel('Выберите файл CSV',{exact:true}).setInputFiles({name:'stock.csv',mimeType:'text/csv',buffer:Buffer.from('branch_id,ingredient_id,lot_id,snapshot_date,expiry_date,on_hand_qty,unit,data_origin\n001,0007,CSVLOT,2026-09-30,2026-09-30,1,kg,REAL\n')});
 await page.getByRole('button',{name:'Ввести вручную',exact:true}).click();await stay(page);await expect(panel(page)).toHaveCount(0);
 await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();await page.getByRole('button',{name:'Импортировать',exact:true}).click();await expect.poll(()=>state.settingsAfter).toBeGreaterThan(0);await expect(page.getByRole('dialog')).toHaveCount(0);expect(state.commits).toBe(1);
});

test('manual mode clears prior file hash, synthetic date stays fixed, and mobile form fits',async({page})=>{
 const state=await install(page,{synthetic:true});await page.setViewportSize({width:390,height:844});await page.goto('/imports?kind=inventory_lots');
 await page.getByText('Сведения об источнике',{exact:true}).click();await page.getByLabel('Заявленный SHA256 исходного файла (необязательно)',{exact:true}).fill('f'.repeat(64));
 await page.getByRole('button',{name:'Ввести вручную',exact:true}).click();await expect(panel(page).getByLabel('Дата начального остатка',{exact:true})).toHaveValue('2026-01-01');await expect(panel(page).getByLabel('Дата начального остатка',{exact:true})).toHaveAttribute('readonly','');
 await row(page,0,'0','0008','0000','2026-01-01');await preview(page);
 expect(state.requests.find(r=>r.path==='/imports/preview')!.body.source).not.toHaveProperty('declared_original_sha256');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

test('analyst cannot open an editable count or send its mutations',async({page})=>{
 const state=await install(page,{role:'analyst'});await page.goto(path);await expect(page.getByRole('heading',{name:'Импорт данных',exact:true})).toBeVisible();await expect(panel(page)).toHaveCount(0);expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});

test('confirmed count opens its exact saved date while preserving the selected cooking variant',async({page})=>{
 const state=await install(page,{freshDate:true});await page.goto(path+'&return=inventory&return_branch=001&forecast=forecast-test&production_plan_id=plan-test');await row(page);await preview(page);
 await page.getByRole('button',{name:'Импортировать',exact:true}).click();const proceed=page.getByRole('button',{name:'Вернуться к работе над планом',exact:true});await expect(proceed).toBeEnabled();await proceed.click();
 await expect(page).toHaveURL('/inventory?forecast=forecast-test&production_plan_id=plan-test');await expect(page.getByLabel('Дата среза остатков',{exact:true})).toHaveValue(day);await expect.poll(()=>state.requests.filter(r=>r.path==='/inventory').at(-1)?.query.get('date_from')).toBe(day);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('failed workspace refresh preserves the saved count and retries dates without recommitting',async({page})=>{
 const state=await install(page,{freshDate:true,failRefresh:true});await open(page);await row(page);await preview(page);await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 const retry=page.getByRole('button',{name:'Обновить даты остатков',exact:true}),proceed=page.getByRole('button',{name:'Посмотреть остатки',exact:true});
 await expect(retry).toBeEnabled();await expect(panel(page).getByText('Остатки сохранены.',{exact:false})).toBeVisible();await expect(proceed).toBeDisabled();await expect(page.getByRole('button',{name:'Импортировать',exact:true})).toHaveCount(0);expect(state.commits).toBe(1);
 state.failRefresh=false;await retry.click();await expect(proceed).toBeEnabled();await expect(page.getByRole('dialog')).toHaveCount(0);await proceed.click();await expect(page.getByLabel('Дата среза остатков',{exact:true})).toHaveValue(day);expect(state.commits).toBe(1);
});
