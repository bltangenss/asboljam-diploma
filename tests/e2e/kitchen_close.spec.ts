import {test,expect,type Page} from '@playwright/test';

const emptyKitchen={opening_portions:null,prepared_portions:null,leftover_portions:null,waste_portions:null,staff_portions:null,other_out_portions:null,waste_reason:null,waste_note:null,other_out_reason:null};
const measured={opening_portions:0,prepared_portions:12,leftover_portions:1,waste_portions:2,staff_portions:1,other_out_portions:0,waste_reason:'overproduction',waste_note:null,other_out_reason:null};
const totals={opening_portions:0,prepared_portions:12,sold_portions:8,leftover_portions:1,waste_portions:2,staff_portions:1,other_out_portions:0};
async function install(page:Page,{role='manager',lang='ru',lose='',reportEmpty=false}:{role?:string;lang?:string;lose?:string;reportEmpty?:boolean}={}){
 const state={version:0,status:'none',is_open:null as number|null,lines:[] as any[],requests:[] as any[],writes:0,lose,receipts:new Map<string,any>()};
 const ctx={version:1,mode:'synthetic_fixed',data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:'1',history_start:'2024-01-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:false,operations_enabled:true,business_date:null,source:null};
 const view=()=>({branch_id:'1',business_date:'2026-01-01',default_date:'2026-01-01',data_origin:'SYNTHETIC',closable:true,status:state.status,version:state.version,is_open:state.is_open,
  meals:[{meal_id:'001',meal_name:'Бургер',base_price_kzt:'2500',entry:state.lines[0]||null,recorded:null,reference:{}}],completeness:{complete:false},batch_ids:[],closed_by:state.status==='closed'?'owner@example.invalid':null,closed_at:state.status==='closed'?'2026-01-01T18:00:00Z':null});
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.replace('/api/v1','');
  if(req.method()!=='GET'){
   const body=req.postDataJSON(),key=req.headers()['idempotency-key'];state.requests.push({path,body,key});
   if(state.receipts.has(key))return route.fulfill({json:state.receipts.get(key)});
   if(body.expected_version!==state.version)return route.fulfill({status:409,json:{detail:{code:'STALE_VERSION',message:'Changed'}}});
   if(path==='/day-close'){state.is_open=body.is_open;state.lines=body.lines;state.status='draft'}
   else if(path==='/day-close/close')state.status='closed';
   else if(path==='/day-close/reopen')state.status='draft';
   else return route.fulfill({status:400,json:{detail:{code:'UNEXPECTED_MUTATION'}}});
   state.version++;state.writes++;const result=JSON.parse(JSON.stringify(view()));state.receipts.set(key,result);
   if(state.lose===path){state.lose='';return route.abort('failed')}
   return route.fulfill({json:result});
  }
  let json:any={items:[],total:0};
  if(path==='/session/me')json={user:{id:'owner',organization_id:'cafe',email:'owner@example.invalid',role,branch_ids:['1']},csrf_token:'synthetic-csrf'};
  if(path==='/settings')json={organization:{id:'cafe',name:'Кафе',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only',provenance:'self_registration'},onboarding:{branch_count:1,data_policy:'synthetic_only'},data_context:url.searchParams.has('branch_id')?ctx:{...ctx,branch_id:null}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'Кафе'}],total:1};
  if(path==='/day-close')json=view();
  if(path==='/kitchen-losses')json={branch_id:'1',date_from:'2025-12-26',date_to:'2026-01-01',data_origin:'SYNTHETIC',usage_mode:'DEMO',coverage:{calendar_days:7,closed_days:1,draft_days:1,missing_days:5,closed_without_service_days:0,offered_meal_days:2,measured_meal_days:reportEmpty?0:1,unmeasured_meal_days:reportEmpty?2:1,excluded_meal_days:0},totals:reportEmpty?null:totals,waste_per_100_sold:reportEmpty?null:25,reasons:reportEmpty?[]:[{code:'overproduction',portions:2,meal_days:1}],meals:[{meal_id:'001',meal_name:'Бургер',measured_days:reportEmpty?0:1,unmeasured_days:1,excluded_days:0,totals:reportEmpty?null:totals,waste_per_100_sold:reportEmpty?null:25}],days:[{business_date:'2025-12-31',status:'missing',is_open:null,measured_meals:0,unmeasured_meals:0,excluded_meals:0,totals:null},{business_date:'2026-01-01',status:'closed',is_open:1,measured_meals:reportEmpty?0:1,unmeasured_meals:1,excluded_meals:0,totals:reportEmpty?null:totals}],issues:[],issue_count:0};
  await route.fulfill({json});
 });
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 return state;
}
async function sales(page:Page){
 await page.goto('/day-close');await page.getByRole('button',{name:'Да, работало',exact:true}).click();
 await page.getByRole('button',{name:'Продавалось',exact:true}).click();
 await page.getByRole('textbox',{name:'Продано, порций',exact:true}).fill('8');
 await page.getByRole('textbox',{name:'Было готово, порций',exact:true}).fill('12');
 await page.getByRole('button',{name:'Ничего не закончилось',exact:true}).click();
 await page.getByRole('button',{name:'Акций не было',exact:true}).click();
 await page.getByRole('button',{name:'Цены по меню',exact:true}).click();
}
async function kitchen(page:Page){
 await page.getByRole('checkbox',{name:'Учитывать приготовление и остатки',exact:true}).check();
 const labels=['Остаток на начало','Приготовлено за день','Остаток на конец','Списано','Питание персонала','Прочий расход'];
 for(const [index,value] of [0,12,1,2,1,0].entries())await page.getByRole('textbox',{name:labels[index],exact:true}).fill(String(value));
 await page.getByRole('combobox',{name:'Причина списания',exact:true}).selectOption('overproduction');
}

test('kitchen partial facts remain unknown in draft and block incomplete closing',async({page})=>{
 const state=await install(page);await sales(page);
 await page.getByRole('checkbox',{name:'Учитывать приготовление и остатки',exact:true}).check();
 await expect(page.getByRole('textbox',{name:'Остаток на начало',exact:true})).toHaveValue('');
 await page.getByRole('textbox',{name:'Приготовлено за день',exact:true}).fill('12');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Черновик сохранён'})).toBeVisible();
 expect(state.lines[0].kitchen).toEqual({...emptyKitchen,prepared_portions:12});
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 await expect(page.locator('.day-close-review')).toContainText('Остаток на начало');
 await expect(page.locator('.day-close-review').getByRole('button',{name:'Закрыть день',exact:true})).toBeDisabled();
 expect(state.requests.filter(row=>row.path==='/day-close/close')).toHaveLength(0);
});

test('balanced measured portions close once and show distinct waste, leftover and coverage',async({page})=>{
 const state=await install(page);await sales(page);await kitchen(page);
 await page.getByRole('textbox',{name:'Остаток на конец',exact:true}).fill('0');
 await expect(page.getByText('Баланс порций не сходится',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 await expect(page.locator('.day-close-review').getByRole('button',{name:'Закрыть день',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Назад',exact:true}).click();
 await page.getByRole('textbox',{name:'Остаток на конец',exact:true}).fill('1');
 await expect(page.getByText('Баланс порций сходится',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 await expect(page.locator('.day-close-review')).toContainText('Полный учёт кухни: 1 из 1');
 await page.locator('.day-close-review').getByRole('button',{name:'Закрыть день',exact:true}).click();
 await expect(page.locator('.is-closed')).toContainText('списано 2 порций, остаток на конец — 1 порций');
 expect(state.writes).toBe(2);expect(state.lines[0].kitchen).toEqual(measured);
 expect(state.requests.every(row=>row.path.startsWith('/day-close'))).toBeTruthy();
 await page.getByRole('button',{name:'Открыть отчёт о потерях',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Потери на кухне',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Полнота учёта'})).toContainText('1 / 2');
});

for(const lost of ['/day-close','/day-close/close'])test(`lost ${lost} reply freezes editing and exact command survives navigation attempt`,async({page})=>{
 const state=await install(page,{lose:lost});await sales(page);await kitchen(page);
 if(lost==='/day-close')await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 else{await page.getByRole('button',{name:'Проверить',exact:true}).click();await page.locator('.day-close-review').getByRole('button',{name:'Закрыть день',exact:true}).click()}
 await expect(page.getByText('Результат сохранения неизвестен.',{exact:false})).toBeVisible();
 if(lost==='/day-close')await expect(page.getByRole('textbox',{name:'Приготовлено за день',exact:true})).toBeDisabled();
 await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();
 await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('dialog').getByRole('button',{name:/Остаться|Вернуться/}).click();
 await page.getByRole('button',{name:'Повторить и проверить сохранение',exact:true}).click();
 await expect(page.locator('.day-close-uncertain')).toHaveCount(0);
 const requests=state.requests.filter(row=>row.path===lost);expect(requests).toHaveLength(2);expect(requests[1]).toEqual(requests[0]);
 expect(state.writes).toBe(lost==='/day-close'?1:2);
});

test('switching to closed establishment asks before removing kitchen facts',async({page})=>{
 const state=await install(page);await sales(page);await kitchen(page);
 await page.getByRole('button',{name:'Нет, было закрыто',exact:true}).click();
 await expect(page.getByText('Подтверждение закрытого дня уберёт',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Оставить как есть',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'Приготовлено за день',exact:true})).toHaveValue('12');
 await page.getByRole('button',{name:'Нет, было закрыто',exact:true}).click();
 await page.getByRole('button',{name:'Подтвердить закрытый день',exact:true}).click();
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Черновик сохранён'})).toBeVisible();
 expect(state.lines).toEqual([]);expect(state.is_open).toBe(0);
});

test('report preserves missing quantities in CSV and validates period',async({page})=>{
 await install(page);await page.goto('/kitchen-losses');
 await expect(page.getByRole('heading',{name:'Потери на кухне',exact:true})).toBeVisible();
 await expect(page.getByText('Синтетические данные · учебный сценарий',{exact:true})).toBeVisible();
 await page.getByRole('textbox',{name:'С даты',exact:true}).fill('2025-01-01');
 await page.getByRole('button',{name:'Показать',exact:true}).click();
 await expect(page.getByText('Выберите период от 1 до 93 дней.',{exact:true})).toBeVisible();
 const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Скачать дневной отчёт CSV',exact:true}).click();
 const download=await downloadPromise,stream=await download.createReadStream();let csv='';for await(const chunk of stream!)csv+=chunk.toString('utf8');
 expect(csv).toContain('"2025-12-31","missing","0","0","0","","","","","","SYNTHETIC","DEMO"');
 expect(csv).toContain('"2026-01-01","closed","1","1","0","12","8","2","1","0","SYNTHETIC","DEMO"');
});

test('unmeasured report shows unknown and analyst cannot edit',async({page})=>{
 await install(page,{reportEmpty:true,role:'analyst'});await page.goto('/kitchen-losses');
 await expect(page.getByRole('heading',{name:'Учёт кухни ещё не заполнен',exact:true})).toBeVisible();
 await expect(page.locator('.kitchen-summary')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Закрыть день',exact:true})).toHaveCount(0);
 await expect(page.locator('.kitchen-table').first().getByRole('row').nth(1)).toContainText('—');
 await page.goto('/day-close');await expect(page.getByRole('button',{name:'Да, работало',exact:true})).toBeDisabled();
});

test('zero helper clears obsolete other-out reason and invalid count text is not converted',async({page})=>{
 const state=await install(page);await sales(page);await kitchen(page);
 const sold=page.getByRole('textbox',{name:'Продано, порций',exact:true});
 for(const value of ['-5','1.5','1e3','1000000001']){await sold.fill(value);await expect(sold).toHaveValue('8')}
 await page.getByRole('textbox',{name:'Прочий расход',exact:true}).fill('1');
 await page.getByRole('textbox',{name:'Причина прочего расхода',exact:true}).fill('Передали в другую точку');
 await page.getByRole('textbox',{name:'Прочий расход',exact:true}).fill('');
 await page.getByRole('button',{name:'Подтвердить для пустых полей:',exact:false}).click();
 await expect(page.getByRole('textbox',{name:'Причина прочего расхода',exact:true})).toHaveCount(0);
 await expect(page.getByText('Баланс порций сходится',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Черновик сохранён'})).toBeVisible();
 expect(state.lines[0].kitchen.other_out_portions).toBe(0);expect(state.lines[0].kitchen.other_out_reason).toBeNull();
});

test('removing a measured meal requires explicit confirmation',async({page})=>{
 await install(page);await sales(page);await kitchen(page);
 await page.getByRole('button',{name:'Не предлагалось',exact:true}).click();
 await expect(page.getByText('Отметка «Не предлагалось» уберёт',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Оставить',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'Приготовлено за день',exact:true})).toHaveValue('12');
 await page.getByRole('button',{name:'Не предлагалось',exact:true}).click();
 await page.getByRole('button',{name:'Подтвердить, что не предлагалось',exact:true}).click();
 await expect(page.getByRole('checkbox',{name:'Учитывать приготовление и остатки',exact:true})).toHaveCount(0);
});

test('Kazakh mobile loss report stays within viewport',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.setViewportSize({width:390,height:844});await install(page,{lang:'kk'});await page.goto('/kitchen-losses');
 await expect(page.getByRole('heading',{name:'Асүйдегі шығын',exact:true})).toBeVisible();
 await expect(page.getByText('Артық дайындалды',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
 expect(errors).toEqual([]);await page.screenshot({path:'.cache/kitchen-losses-mobile-kk.png',fullPage:true});
});

test('a manager can see known ingredients for a partially priced write-off without seeing a full total', async ({page}) => {
 await install(page);
 let requests = 0;
 await page.route('**/api/v1/kitchen-loss-valuation?**', async route => {
  ++requests;
  const values = Object.fromEntries(new URL(route.request().url()).searchParams);
  expect(values).toEqual({branch_id:'1', date_from:'2025-12-26', date_to:'2026-01-01'});
  await route.fulfill({json:{
   ...values, data_origin:'SYNTHETIC', usage_mode:'DEMO', currency:'KZT',
   summary:{observed_waste_portions:2, fully_valued_portions:0, partially_valued_portions:2, unvalued_portions:0,
    fully_valued_cost_kzt:null, partial_known_cost_kzt:'126.50', estimated_total_kzt:null},
   items:[{business_date:'2026-01-01',meal_id:'001',meal_name:'Бургер',waste_portions:2,status:'partial',known_cost_kzt:'126.50',estimated_cost_kzt:null,recipe_version:'v1',
    ingredients:[{ingredient_id:'beef',unit:'kg',gross_quantity:'0.2',unit_cost_kzt:'632.50',estimated_cost_kzt:'126.50',receipt_id:'r1',receipt_date:'2025-12-30',price_status:'priced'},{ingredient_id:'oil',unit:'L',gross_quantity:'0.1',unit_cost_kzt:null,estimated_cost_kzt:null,receipt_id:null,receipt_date:null,price_status:'missing'}]}],
  }});
 });
 await page.goto('/kitchen-losses');
 const panel=page.getByRole('region',{name:'Стоимость сырья',exact:true});
 await expect(panel).toBeVisible();
 expect(requests).toBe(0);
 await panel.getByRole('button',{name:'Рассчитать стоимость'}).click();
 await expect(panel).toContainText('Для полной суммы не хватает данных');
 await expect(panel.getByRole('row').last()).toContainText('Известная часть · 126.50 ₸');
 await expect(panel).toContainText('Рецепт · v1');
 await panel.getByText('Состав и цены',{exact:true}).click();
 await expect(panel).toContainText('oil');
 await expect(panel).toContainText('632.50 ₸/kg');
 expect(requests).toBe(1);
});
test('split waste reasons preserve the single reason on entry, reject incomplete totals and require confirmation to erase',async({page})=>{
 const state=await install(page);await sales(page);await kitchen(page);
 await page.getByRole('button',{name:'Разделить списание по причинам'}).click();
 const group=page.getByRole('group',{name:'Распределение списанных порций'});
 await expect(group.getByRole('combobox',{name:'Причина 1',exact:true})).toHaveValue('overproduction');
 await expect(group.getByLabel('Порций по причине 1',{exact:true})).toHaveValue('2');
 await group.getByLabel('Порций по причине 1',{exact:true}).fill('1');
 await group.getByRole('combobox',{name:'Причина 2',exact:true}).selectOption('other');
 await expect(group.getByRole('combobox',{name:'Причина 2',exact:true}).locator('option[value="overproduction"]')).toHaveJSProperty('disabled',true);
 await expect(group.getByRole('status')).toContainText('Осталось распределить 1');
 await group.getByLabel('Порций по причине 2',{exact:true}).fill('1');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 await expect(page.locator('.day-close-review').getByRole('button',{name:'Закрыть день',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Назад',exact:true}).click();
 await group.getByLabel('Пояснение к причине 2').fill('Ошиблись при выдаче');
 await group.getByRole('button',{name:'Вернуться к одной причине'}).click();
 await expect(group.getByRole('alert')).toBeVisible();
 await group.getByRole('button',{name:'Оставить распределение'}).click();
 await expect(group.getByLabel('Пояснение к причине 2')).toHaveValue('Ошиблись при выдаче');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 await expect.poll(()=>state.writes).toBe(1);
 expect(state.lines[0].kitchen).toMatchObject({waste_reason:null,waste_note:null,waste_portions:2,
  waste_breakdown:[{reason:'overproduction',portions:1,note:null},{reason:'other',portions:1,note:'Ошиблись при выдаче'}]});
 await group.getByRole('button',{name:'Вернуться к одной причине'}).click();
 await group.getByRole('button',{name:'Убрать распределение'}).click();
 await expect(group).toHaveCount(0);
 await expect(page.getByLabel('Списано',{exact:true})).toHaveValue('2');
 await expect(page.getByRole('combobox',{name:'Причина списания',exact:true})).toHaveValue('');
});
