import {test,expect,type Page} from '@playwright/test';

// Browser contract fixtures: real validation/transactions are covered by API and live tests.
const forecastId='cooking-forecast';
const baseForecast={id:forecastId,branch_id:'1',model:'rolling_mean_28',target_date:'2026-01-01',forecast_origin:'2025-12-31',input_freshness:'unchanged',data_origin:'SYNTHETIC',predictions:[{meal_id:'meal-a',meal_name:'Бауырдақ',point_forecast:10.2,p10:null,p50:null,p90:null},{meal_id:'meal-b',meal_name:'Сорпа',point_forecast:0,p10:null,p50:null,p90:null}]};
const origin={data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',source:null};
const saved=(id='cooking-one')=>({id,branch_id:'1',forecast_id:forecastId,target_date:'2026-01-01',name:'Утренний план',reason:'Проверено управляющим',actor_id:'manager',created_at:'2026-10-14T18:00:00Z',basis:'manual_portions',input_freshness:'unchanged',...origin,execution_context:origin,portions:[{meal_id:'meal-a',meal_name:'Бауырдақ',forecast_point:10.2,portions:15},{meal_id:'meal-b',meal_name:'Сорпа',forecast_point:0,portions:0}]});
type FixtureOptions={role?:string;freshness?:string;existing?:boolean;foreign?:boolean;lost?:boolean;intervals?:boolean;lang?:'kk'|'ru'};
async function install(page:Page,options:FixtureOptions={}){
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),options.lang||'ru');
 const forecast={...baseForecast,...(options.intervals?{model:'hist_gradient_boosting',predictions:baseForecast.predictions.map(row=>({...row,p10:2,p50:5,p90:8}))}:{}),input_freshness:options.freshness||'unchanged'};
 const docs:any[]=options.existing?[{...saved(),branch_id:options.foreign?'2':'1',input_freshness:forecast.input_freshness}]:[];
 const mutations:{path:string;body:any;key:string|undefined}[]=[];
 const receipts=new Map<string,any>();let lost=false;
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');
  let json:any={items:[],total:0,next_cursor:null};
  if(request.method()==='POST'){
   const body=request.postDataJSON(),key=request.headers()['idempotency-key'];mutations.push({path,body,key});
   if(path==='/production-plans'){
    if(!key)return route.fulfill({status:400,json:{detail:{code:'IDEMPOTENCY_REQUIRED'}}});
    if(!receipts.has(key)){
     const document={...saved('cooking-'+(docs.length+1)),name:body.name,reason:body.reason,...(body.suggestion_basis?{suggestion_basis:body.suggestion_basis}:{}),portions:body.portions.map((p:any)=>({...p,meal_name:baseForecast.predictions.find(row=>row.meal_id===p.meal_id)?.meal_name,forecast_point:baseForecast.predictions.find(row=>row.meal_id===p.meal_id)?.point_forecast}))};
     docs.unshift(document);receipts.set(key,document);
    }
    if(options.lost&&!lost){lost=true;return route.abort('failed')}
    return route.fulfill({status:201,json:receipts.get(key)});
   }
   return route.fulfill({status:422,json:{detail:{code:'BUDGET_INVALID',message:'Artificial refusal after request capture'}}});
  }
  if(path==='/session/me')json={user:{id:'manager',organization_id:'production-fixture',email:'manager@example.invalid',role:options.role||'manager',branch_ids:['1','2']},csrf_token:'artificial-production-csrf'};
  if(path==='/settings')json={organization:{id:'production-fixture',name:'Artificial cooking fixture',status:'active',data_policy:'synthetic_only',timezone:origin.timezone,currency:'KZT'},onboarding:{branch_count:2,data_policy:'synthetic_only'},data_context:{version:1,mode:'synthetic_fixed',...origin,branch_id:url.searchParams.get('branch_id')||'1',history_start:'2025-09-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:false,operations_enabled:true,business_date:null}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'SYNTHETIC one'},{branch_id:'2',branch_name:'SYNTHETIC two'}],total:2};
  if(path==='/meals')json={items:baseForecast.predictions.map(row=>({meal_id:row.meal_id,meal_name:row.meal_name})),total:2};
  if(path==='/forecasts')json={items:[forecast],total:1,next_cursor:null};
  if(path==='/forecasts/'+forecastId)json=forecast;
  if(path==='/production-plans')json={items:docs.filter(row=>row.branch_id===(url.searchParams.get('branch_id')||'1')),total:docs.length,next_cursor:null};
  if(path.startsWith('/production-plans/')){
   const document=docs.find(row=>row.id===path.split('/').at(-1));
   if(!document)return route.fulfill({status:404,json:{detail:{code:'NOT_FOUND'}}});
   json=document;
  }
  if(path==='/stock/ledger')json={ledger:null,version:null,baseline_freshness:'unknown',context_freshness:'unchanged',public_context:origin};
  if(path==='/stock/catalog')json={ingredients:[],meals:[],...origin};
  await route.fulfill({json});
 });
 return {docs,mutations,receipts};
}
const editor=(page:Page)=>page.getByTestId('production-editor');
const area=(page:Page)=>page.getByTestId('production-planning');

for(const failure of [
 {code:'PRODUCTION_COST_BASIS_CHANGED',notice:'Повторите сравнение'},
 {code:'DAY_FINALIZATION_CHANGED',notice:'Сначала пересчитайте прогноз'},
 {code:'DAY_FINALIZATION_REVOKED',notice:'Сначала пересчитайте прогноз'},
 {code:'PRODUCTION_COST_DAY_CLOSED',notice:'Смена на дату приготовления уже закрыта'},
]){
test('cost-based portions preserve the draft on '+failure.code,async({page})=>{
 const state=await install(page,{intervals:true});
 const fingerprint='a'.repeat(64);
 const rows=[['meal-a','Бауырдақ',5,7],['meal-b','Сорпа',5,3]].map(([meal_id,meal_name,balanced_portions,weighted_portions])=>({
  meal_id,meal_name,balanced_portions,weighted_portions,confirmed_minimum:0,ingredient_cost_kzt:'200.00',
  menu_price_kzt:'400.00',recipe_version:'v1',ingredients:[{ingredient_id:'rice',unit:'kg',unit_cost_kzt:'1000.00'}]
 }));
 await page.route('**/api/v1/production-cost-comparison?**',route=>route.fulfill({json:{
  ...origin,currency:'KZT',method:'receipt_cost_minimax_v1',status:'ready',forecast_id:forecastId,branch_id:'1',
  target_date:'2026-01-01',price_as_of:'2026-01-01',capacity:10,confirmed_total:0,cost_fingerprint:fingerprint,
  weighted_total_portions:10,balanced_total_portions:10,weighted_objective_kzt:'1000.00',balanced_objective_kzt:'1100.00',rows
 }}));
 await page.goto('/forecasts/'+forecastId);
 const tool=page.getByTestId('production-suggestion');
 await tool.locator(':scope>summary').click();
 await tool.getByLabel('Лимит кухни, порций').fill('10');
 await tool.getByLabel('Приоритет').selectOption('receipt_cost');
 await tool.getByRole('button',{name:'Сравнить варианты'}).click();
 await expect(tool).toContainText('1100.00 ₸');
 expect(state.mutations).toHaveLength(0);
 await tool.getByRole('button',{name:'Применить в черновике'}).click();
 await expect(area(page).getByRole('spinbutton').first()).toHaveValue('7');
 await area(page).getByRole('spinbutton').first().fill('6');
 await describe(page);
 let submitted:any;
 await page.route('**/api/v1/production-plans',async route=>{
  submitted=route.request().postDataJSON();
  await route.fulfill({status:409,json:{detail:{code:failure.code,message:'Changed'}}});
 });
 await editor(page).getByRole('button',{name:'Сохранить новый вариант'}).click();
 await expect(editor(page)).toContainText(failure.notice);
 await expect(area(page).getByRole('spinbutton').first()).toHaveValue('6');
 expect(submitted.cost_basis).toEqual({capacity:10,cost_fingerprint:fingerprint});
 expect(submitted.suggestion_basis).toBeUndefined();
 await expect(editor(page).getByRole('button',{name:'Сохранить новый вариант'})).toBeDisabled();
 const next=editor(page).getByRole('link',{name:'Открыть новый прогноз в отдельной вкладке'});
 if(failure.code==='PRODUCTION_COST_BASIS_CHANGED'){
  await expect(next).toHaveCount(0);
  await expect(tool.getByRole('button',{name:'Сравнить варианты'})).toBeEnabled();
 }else{
  await expect(next).toHaveAttribute('href','/forecasts');
  await expect(next).toHaveAttribute('target','_blank');
  await expect(editor(page).getByLabel('Название варианта')).toHaveValue('Обед без супа');
  if(failure.code==='DAY_FINALIZATION_CHANGED'){
   const popup=page.waitForEvent('popup');
   await next.click();
   const newForecast=await popup;
   await expect(newForecast).toHaveURL(/\/forecasts$/);
   await newForecast.close();
   await expect(area(page).getByRole('spinbutton').first()).toHaveValue('6');
  }
 }
});
}

test('a closed day reported by comparison leaves manual portions intact',async({page})=>{
 await install(page,{intervals:true});
 await page.route('**/api/v1/production-cost-comparison?**',route=>route.fulfill({status:409,
  json:{detail:{code:'PRODUCTION_COST_DAY_CLOSED',message:'Closed'}}}));
 await page.goto('/forecasts/'+forecastId);
 const portions=area(page).getByRole('spinbutton').first();
 await portions.fill('16');
 const tool=page.getByTestId('production-suggestion');
 await tool.locator(':scope>summary').click();
 await tool.getByLabel('Лимит кухни, порций').fill('20');
 await tool.getByLabel('Приоритет').selectOption('receipt_cost');
 const compare=tool.getByRole('button',{name:'Сравнить варианты'});
 await compare.click();
 await expect(editor(page)).toContainText('Смена на дату приготовления уже закрыта');
 await expect(compare).toBeDisabled();
 await expect(tool.getByRole('button',{name:'Применить в черновике'})).toHaveCount(0);
 await expect(portions).toHaveValue('16');
});

test('missing recipe prices prevent applying a monetary allocation',async({page})=>{
 await install(page,{intervals:true});
 await page.route('**/api/v1/production-cost-comparison?**',route=>route.fulfill({json:{
  ...origin,method:'receipt_cost_minimax_v1',status:'incomplete_costs',forecast_id:forecastId,branch_id:'1',
  target_date:'2026-01-01',price_as_of:'2026-01-01',capacity:10,rows:[{meal_id:'meal-a',meal_name:'Бауырдақ',
  weighted_portions:null,balanced_portions:5,ingredient_cost_kzt:null,ingredients:[{ingredient_id:'oil',unit:'L',unit_cost_kzt:null}]}]
 }}));
 await page.goto('/forecasts/'+forecastId);
 const tool=page.getByTestId('production-suggestion');
 await tool.locator(':scope>summary').click();
 await tool.getByLabel('Лимит кухни, порций').fill('10');
 await tool.getByLabel('Приоритет').selectOption('receipt_cost');
 await tool.getByRole('button',{name:'Сравнить варианты'}).click();
 await expect(tool).toContainText('Для расчёта нужны данные по каждому блюду');
 await tool.getByText('Основание расчёта',{exact:true}).click();
 await expect(tool).toContainText('Закупочная цена неизвестна');
 await expect(tool.getByRole('button',{name:'Применить в черновике'})).toHaveCount(0);
});
async function describe(page:Page){await editor(page).getByLabel('Название варианта',{exact:true}).fill('Обед без супа');await editor(page).getByLabel('Почему выбраны эти порции',{exact:true}).fill('Ожидаем заказ группы, суп сегодня не готовим');}

test.describe('kitchen capacity',()=>{
 const tool=(page:Page)=>page.getByTestId('production-suggestion');
 async function open(page:Page){await page.goto('/forecasts/'+forecastId);await tool(page).locator('summary').click()}
 function proposal(url:string){
  const args=new URL(url).searchParams,capacity=Number(args.get('capacity'));
  const total=Math.min(10,capacity),first=Math.ceil(total/2);
  return {branch_id:'1',forecast_id:forecastId,target_date:'2026-01-01',method:'interval_minimax_v1',priority:args.get('priority'),capacity,confirmed_total:0,reservations_fingerprint:null as string|null,total_portions:total,unconstrained_total:10,rows:[{meal_id:'meal-a',confirmed_minimum:0,portions:first,unconstrained_portions:5},{meal_id:'meal-b',confirmed_minimum:0,portions:total-first,unconstrained_portions:5}]};
 }
 test('preview requires explicit application, edits remain possible and saved basis is visible',async({page})=>{
  const state=await install(page,{intervals:true});await page.route('**/api/v1/production-suggestion?**',route=>route.fulfill({json:proposal(route.request().url())}));await open(page);await describe(page);
  const quantities=area(page).getByRole('spinbutton'),save=editor(page).getByRole('button',{name:'Сохранить новый вариант'});
  await quantities.first().fill('9');await tool(page).getByLabel('Лимит кухни, порций').fill('6');await tool(page).getByLabel('Приоритет').selectOption('avoid_shortage');await tool(page).getByRole('button',{name:'Рассчитать порции'}).click();
  await expect(tool(page)).toContainText('Применение заменит введённые порции');await expect(quantities.first()).toHaveValue('9');expect(state.mutations).toHaveLength(0);
  await tool(page).getByRole('button',{name:'Применить в черновике'}).click();await expect(quantities.first()).toHaveValue('3');await expect(quantities.last()).toHaveValue('3');await expect(editor(page).getByLabel('Название варианта')).toHaveValue('Обед без супа');expect(state.mutations).toHaveLength(0);
  await quantities.first().fill('4');await expect(area(page).getByRole('alert').filter({hasText:'Превышение лимита в порциях: 1'})).toBeVisible();await expect(save).toBeDisabled();await quantities.first().fill('2');await save.click();await expect(page.getByTestId('production-saved')).toContainText('лимит кухни 6');
  expect(state.mutations[0].body.suggestion_basis).toEqual({capacity:6,priority:'avoid_shortage'});expect(state.mutations[0].body.portions.map((r:any)=>r.portions)).toEqual([2,3]);
 });
 test('zero limit is explicit, a manual override drops the constraint from the saved command',async({page})=>{
  const state=await install(page,{intervals:true});await page.route('**/api/v1/production-suggestion?**',route=>route.fulfill({json:proposal(route.request().url())}));await open(page);
  const calculate=tool(page).getByRole('button',{name:'Рассчитать порции'});await expect(calculate).toBeDisabled();await tool(page).getByLabel('Лимит кухни, порций').fill('0');await calculate.click();await tool(page).getByRole('button',{name:'Применить в черновике'}).click();await expect(area(page).getByRole('spinbutton').last()).toHaveValue('0');
  await describe(page);await area(page).getByRole('spinbutton').first().fill('7');await editor(page).getByRole('button',{name:'Снять ограничение'}).click();await editor(page).getByRole('button',{name:'Сохранить новый вариант'}).click();await expect(page.getByTestId('production-saved')).toBeVisible();expect(state.mutations[0].body).not.toHaveProperty('suggestion_basis');
 });
 test('baseline without quantiles explains availability in Kazakh',async({page})=>{
  await install(page,{lang:'kk'});await open(page);await expect(tool(page)).toContainText('p10–p90 аралығы бар болжам қажет');await expect(tool(page).locator('input')).toHaveCount(0);
 });
 test('booked minimum is visible, cannot be undercut, and only its fingerprint goes into the command',async({page})=>{
  const state=await install(page,{intervals:true});await page.route('**/api/v1/production-suggestion?**',route=>{
   const report=proposal(route.request().url());report.rows[0].confirmed_minimum=2;report.confirmed_total=2;report.reservations_fingerprint='a'.repeat(64);
   return route.fulfill({json:report});
  });await open(page);await tool(page).getByLabel('Лимит кухни, порций').fill('7');await tool(page).getByRole('button',{name:'Рассчитать порции'}).click();
  await expect(tool(page)).toContainText('Из них по заказам: 2');await tool(page).getByRole('button',{name:'Применить в черновике'}).click();await describe(page);
  const input=area(page).getByRole('spinbutton').first(),save=editor(page).getByRole('button',{name:'Сохранить новый вариант'});await input.fill('1');
  await expect(save).toBeDisabled();await expect(area(page)).toContainText('Бауырдақ — минимум 2');await input.fill('2');await save.click();await expect(page.getByTestId('production-saved')).toBeVisible();
  expect(state.mutations[0].body.suggestion_basis).toEqual({capacity:7,priority:'balanced',reservations_fingerprint:'a'.repeat(64)});
 });
 test('unfulfillable bookings show required portions or missing item; malformed minimum cannot be applied',async({page})=>{
  await install(page,{intervals:true});await page.route('**/api/v1/production-suggestion?**',route=>{
   const report=proposal(route.request().url());if(report.capacity===1)return route.fulfill({status:409,json:{detail:{code:'PRODUCTION_BOOKINGS_OVER_CAPACITY',required_portions:2,capacity:1}}});
   if(report.capacity===2)return route.fulfill({status:409,json:{detail:{code:'PRODUCTION_BOOKED_MEAL_MISSING'}}});
   report.confirmed_total=1;report.rows[0].confirmed_minimum=1;return route.fulfill({json:report});
  });await open(page);const field=tool(page).getByLabel('Лимит кухни, порций'),calculate=tool(page).getByRole('button',{name:'Рассчитать порции'});
  await field.fill('1');await calculate.click();await expect(tool(page)).toContainText('Заказано порций — 2, лимит кухни — 1');await field.fill('2');await calculate.click();await expect(tool(page)).toContainText('есть блюдо вне прогноза');await field.fill('4');await calculate.click();await expect(tool(page)).toContainText('Не удалось подтвердить предложение');await expect(tool(page).getByRole('button',{name:'Применить в черновике'})).toHaveCount(0);
 });
 test('late capacity reply cannot supply a new limit and mismatched forecast cannot be applied',async({page})=>{
  await install(page,{intervals:true});let release!:()=>void,started!:()=>void;const pending=new Promise<void>(resolve=>release=resolve),ready=new Promise<void>(resolve=>started=resolve);
  await page.route('**/api/v1/production-suggestion?**',async route=>{const data=proposal(route.request().url());if(data.capacity===7){started();await pending}if(data.capacity===2)data.forecast_id='wrong';await route.fulfill({json:data}).catch(()=>{});});await open(page);
  const field=tool(page).getByLabel('Лимит кухни, порций'),calculate=tool(page).getByRole('button',{name:'Рассчитать порции'});
  await field.fill('7');await calculate.click();await ready;await field.fill('4');await calculate.click();await expect(tool(page)).toContainText('Предложено порций: 4');release();await expect(tool(page)).toContainText('Предложено порций: 4');
  await field.fill('2');await calculate.click();await expect(tool(page).getByRole('alert')).toBeVisible();await expect(tool(page).getByRole('button',{name:'Применить в черновике'})).toHaveCount(0);
 });
});

test('manual draft starts empty, explicit ceiling and zero are saved separately from the forecast',async({page})=>{
 const state=await install(page);await page.goto('/forecasts/'+forecastId);
 const portions=area(page).getByRole('spinbutton');await expect(portions).toHaveCount(2);await expect(portions.nth(0)).toHaveValue('');await expect(portions.nth(1)).toHaveValue('');
 await describe(page);await expect(editor(page).getByRole('button',{name:'Сохранить новый вариант',exact:true})).toBeDisabled();
 await editor(page).getByRole('button',{name:'Заполнить прогнозом с округлением вверх',exact:true}).click();await expect(portions.nth(0)).toHaveValue('11');await expect(portions.nth(1)).toHaveValue('0');
 await portions.nth(0).fill('15');await editor(page).getByRole('button',{name:'Сохранить новый вариант',exact:true}).click();
 await expect(page.getByTestId('production-saved')).toContainText('Обед без супа');
 expect(state.mutations).toHaveLength(1);expect(state.mutations[0]).toMatchObject({path:'/production-plans',body:{branch_id:'1',forecast_id:forecastId,name:'Обед без супа',reason:'Ожидаем заказ группы, суп сегодня не готовим',portions:[{meal_id:'meal-a',portions:15},{meal_id:'meal-b',portions:0}]}});expect(state.mutations[0].key).toBeTruthy();
 expect(baseForecast.predictions[0].point_forecast).toBe(10.2);
 await page.reload();await area(page).getByLabel('Сохранённый вариант',{exact:true}).selectOption(state.docs[0].id);await expect(page.getByTestId('production-saved')).toContainText('Обед без супа');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('fractional and negative portions never submit; explicit all-zero plan is allowed',async({page})=>{
 const state=await install(page);await page.goto('/forecasts/'+forecastId);await describe(page);
 const portions=area(page).getByRole('spinbutton'),save=editor(page).getByRole('button',{name:'Сохранить новый вариант',exact:true});
 await portions.nth(0).fill('1.5');await portions.nth(1).fill('0');await expect(save).toBeDisabled();await portions.nth(0).fill('-1');await expect(save).toBeDisabled();expect(state.mutations).toEqual([]);
 await portions.nth(0).fill('0');await expect(save).toBeEnabled();await save.click();await expect(page.getByTestId('production-saved')).toBeVisible();expect(state.docs[0].portions.map((r:any)=>r.portions)).toEqual([0,0]);
});

test('lost save reply retains the same payload and idempotency key until confirmed',async({page})=>{
 const state=await install(page,{lost:true});await page.goto('/forecasts/'+forecastId);await describe(page);await editor(page).getByRole('button',{name:'Заполнить прогнозом с округлением вверх',exact:true}).click();await editor(page).getByRole('button',{name:'Сохранить новый вариант',exact:true}).click();
 const retry=area(page).getByRole('button',{name:'Повторить и проверить сохранение',exact:true});await expect(retry).toBeVisible();await expect(editor(page).getByLabel('Название варианта',{exact:true})).toBeDisabled();
 await retry.click();await expect(page.getByTestId('production-saved')).toBeVisible();expect(state.mutations).toHaveLength(2);expect(state.mutations[1]).toEqual(state.mutations[0]);expect(state.receipts.size).toBe(1);expect(state.docs).toHaveLength(1);
});

for(const options of [{role:'analyst'},{freshness:'changed'},{freshness:'unknown'}])test('saving is unavailable for '+JSON.stringify(options),async({page})=>{
 const state=await install(page,options);await page.goto('/forecasts/'+forecastId);await expect(area(page)).toBeVisible();
 const save=area(page).getByRole('button',{name:'Сохранить новый вариант',exact:true});if(await save.count())await expect(save).toBeDisabled();expect(state.mutations).toEqual([]);
});

for(const scenario of ['archived','stale'])test('portion history withholds comparisons for '+scenario+' evidence',async({page})=>{
 const state=await install(page,{freshness:scenario==='stale'?'changed':'unchanged',existing:true});
 await page.goto('/forecasts/'+forecastId+'?production_plan_id=cooking-one');
 const comparison=page.getByTestId('production-portion-history');await comparison.locator('summary').click();
 await expect(comparison).toContainText(scenario==='stale'?'Актуальность данных не подтверждена':'нет подтверждённых данных');
 await expect(comparison.getByRole('table')).toHaveCount(0);expect(state.mutations).toEqual([]);
});

test('manual procurement carries immutable variant and hides incompatible quantile choices',async({page})=>{
 const state=await install(page,{existing:true,intervals:true});await page.goto('/procurement?forecast='+forecastId+'&production_plan_id=cooking-one');
 await expect(page.getByRole('region',{name:'Основание плана приготовления',exact:true})).toContainText('Утренний план');
 await expect(page.getByLabel('Основание потребности',{exact:true})).toHaveValue('cooking-one');
 const strategy=page.getByLabel('Сценарий планирования',{exact:true});await expect(strategy).toHaveCount(0);
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect.poll(()=>state.mutations.length).toBe(1);expect(state.mutations[0]).toMatchObject({path:'/procurement',body:{branch_id:'1',forecast_id:forecastId,production_plan_id:'cooking-one',strategy:'point'}});
});

test('a shortened forecast list loads only the chosen detail and submits the factor stress strategy',async({page})=>{
 const state=await install(page),summary={...baseForecast,model:'hist_gradient_boosting_factors'};
 const {predictions:_,...short}=summary;
 const other={...short,id:'other-forecast'};
 const detail={...short,predictions:baseForecast.predictions.map(row=>({...row,p50:0,p90:14}))};
 const opened:string[]=[];
 await page.route('**/api/v1/forecasts?**',route=>route.fulfill({json:{items:[other,short],total:2}}));
 await page.route('**/api/v1/forecasts/*',route=>{
  const key=new URL(route.request().url()).pathname.split('/').at(-1)!;opened.push(key);
  return route.fulfill({json:detail});
 });
 await page.goto('/procurement?forecast='+forecastId);
 await page.locator('.planning-options>summary').click();
 const strategy=page.getByLabel('Сценарий планирования',{exact:true});
 await expect(strategy.locator('option[value=p50]')).toHaveCount(1);
 await strategy.selectOption('p90_stress');
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect.poll(()=>state.mutations.length).toBe(1);
 expect(state.mutations[0]).toMatchObject({path:'/procurement',body:{branch_id:'1',forecast_id:forecastId,strategy:'p90_stress'}});
 expect(opened).toEqual([forecastId]);
});

test('strategies require the saved quantile for every meal, independently of the model label',async({page})=>{
 const state=await install(page);
 const partial={...baseForecast,model:'hist_gradient_boosting',predictions:baseForecast.predictions.map((row,i)=>({...row,p50:i,p90:i===0?8:null}))};
 const baseline={...baseForecast,id:'baseline-forecast'};
 await page.route('**/api/v1/forecasts?**',route=>route.fulfill({json:{items:[partial,baseline],total:2}}));
 await page.goto('/procurement');
 await page.locator('.planning-options>summary').click();
 const strategy=page.getByLabel('Сценарий планирования',{exact:true});
 await strategy.selectOption('p50');
 await expect(strategy.locator('option[value=p90_stress]')).toHaveCount(0);
 await page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect.poll(()=>state.mutations.length).toBe(1);
 expect(state.mutations[0].body.strategy).toBe('p50');
 await page.getByLabel('Прогноз',{exact:true}).selectOption(baseline.id);
 await expect(strategy).toHaveValue('point');
 await expect(strategy.locator('option')).toHaveCount(1);
});

test('a delayed forecast detail cannot enable another branch’s quantiles',async({page})=>{
 await install(page);
 const short={id:forecastId,branch_id:'1',model:'hist_gradient_boosting_factors',target_date:'2026-01-01'};
 const baseline={...baseForecast,id:'branch-two-forecast',branch_id:'2'};
 let ready!:()=>void,released!:()=>void;
 const started=new Promise<void>(resolve=>{ready=resolve}),release=new Promise<void>(resolve=>{released=resolve});
 await page.route('**/api/v1/forecasts?**',route=>route.fulfill({json:{items:[
  new URL(route.request().url()).searchParams.get('branch_id')==='1'?short:baseline],total:1}}));
 await page.route('**/api/v1/forecasts/'+forecastId,async route=>{
  ready();await release;
  await route.fulfill({json:{...short,predictions:[{meal_id:'old',p50:7,p90:11}]}}).catch(()=>{});
 });
 await page.goto('/procurement');
 await started;
 await page.getByLabel('Филиал',{exact:true}).selectOption('2');
 await expect(page.getByLabel('Прогноз',{exact:true})).toHaveValue(baseline.id);
 released();
 await page.locator('.planning-options>summary').click();
 const strategy=page.getByLabel('Сценарий планирования',{exact:true});
 await expect(strategy.locator('option')).toHaveCount(1);
 await expect(strategy).toHaveValue('point');
});

test('foreign carried variant cannot silently fall back to forecast procurement',async({page})=>{
 const state=await install(page,{existing:true,foreign:true});await page.goto('/procurement?forecast='+forecastId+'&production_plan_id=cooking-one');
 await expect(page.locator('.planning-form-actions').getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();expect(state.mutations).toEqual([]);await expect(page.getByLabel('Филиал',{exact:true})).toHaveValue('1');
});

for(const existing of [false,true])test(`unsaved ${existing?'copied variant':'new portions'} block continuation until explicit discard`,async({page})=>{
 const state=await install(page,{existing});await page.goto('/forecasts/'+forecastId+(existing?'?production_plan_id=cooking-one':''));
 const next=page.getByRole('button',{name:'Проверить остатки',exact:true});await expect(next).toBeEnabled();
 if(existing)await area(page).getByRole('button',{name:'Изменить и сохранить новым вариантом',exact:true}).click();
 await area(page).getByRole('spinbutton').first().fill('25');await expect(next).toBeDisabled();
 await expect(area(page).getByLabel('Сохранённый вариант',{exact:true})).toBeDisabled();
 await expect(area(page).getByRole('button',{name:'Посмотреть рецепты',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Остатки готовы — перейти к закупке',exact:true})).toBeDisabled();
 await area(page).getByRole('button',{name:'Отменить несохранённые изменения',exact:true}).click();await expect(next).toBeEnabled();expect(state.mutations).toEqual([]);
 if(existing){await expect(page.getByTestId('production-saved')).toContainText('Утренний план');expect(state.docs[0].portions[0].portions).toBe(15)}else await expect(area(page).getByRole('spinbutton').first()).toHaveValue('');
 await next.click();await expect(page).toHaveURL(new RegExp('/inventory\\?forecast='+forecastId+(existing?'&production_plan_id=cooking-one':'')+'$'));
});
