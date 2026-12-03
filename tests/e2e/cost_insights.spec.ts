import {test,expect,type Page} from '@playwright/test';

const ingredient=(id:string,unit:string,cost:string|null)=>({ingredient_id:id,ingredient_name:unit==='kg'?'Мясо':'Соус',unit,
 net_qty_per_portion:unit==='kg'?'0.1':'0.05',yield_factor:unit==='kg'?'0.5':'1',gross_qty_per_portion:unit==='kg'?'0.2':'0.05',estimated_cost_kzt:cost,
 offer:cost===null?null:{supplier_id:'s1',supplier_name:'Поставщик А',unit_cost_kzt:unit==='kg'?'400':'1000',pack_qty:'5',pack_cost_kzt:unit==='kg'?'2000':'5000',min_packs:2,max_packs:10,lead_time_days:0}});
const meals=[
 {meal_id:'a',meal_name:'Бургер с мясом',status:'complete',recipe_source:'canonical_csv',recipe_version:'v1',catalog_price_kzt:'1000',estimated_ingredient_cost_kzt:'130.00',known_ingredient_subtotal_kzt:'130.00',catalog_price_less_ingredients_kzt:'870.00',ingredient_cost_share_pct:'13.00',missing_ingredient_ids:[],ingredients:[ingredient('kg1','kg','80'),ingredient('L1','L','50')]},
 {meal_id:'b',meal_name:'Бургер без полной цены',status:'incomplete_prices',recipe_source:'canonical_csv',recipe_version:'v1',catalog_price_kzt:'800',estimated_ingredient_cost_kzt:null,known_ingredient_subtotal_kzt:'50',catalog_price_less_ingredients_kzt:null,ingredient_cost_share_pct:null,missing_ingredient_ids:['kg1'],ingredients:[ingredient('kg1','kg',null),ingredient('L1','L','50')]},
 {meal_id:'c',meal_name:'Блюдо с дорогим составом',status:'complete',recipe_source:'canonical_csv',recipe_version:'v1',catalog_price_kzt:'1200',estimated_ingredient_cost_kzt:'1400',known_ingredient_subtotal_kzt:'1400',catalog_price_less_ingredients_kzt:'-200',ingredient_cost_share_pct:'116.67',missing_ingredient_ids:[],ingredients:[ingredient('kg1','kg','1400')]},
 {meal_id:'d',meal_name:'Нулевые подтверждённые значения',status:'complete',recipe_source:'canonical_csv',recipe_version:'v1',catalog_price_kzt:'0',estimated_ingredient_cost_kzt:'0',known_ingredient_subtotal_kzt:'0',catalog_price_less_ingredients_kzt:'0',ingredient_cost_share_pct:null,missing_ingredient_ids:[],ingredients:[ingredient('kg1','kg','0')]},
];
const makeReport=(branch:string,recipeDate:string,empty=false)=>({branch_id:branch,recipe_date:recipeDate,data_origin:'SYNTHETIC',usage_mode:'DEMO',currency:'KZT',price_basis:'current_supplier_offers',price_effective_date:null,historical_cost_supported:false,purchase_total_supported:false,recipe_mode:'canonical_csv',coverage:{meals:empty?0:4,costed_meals:empty?0:3,missing_recipe:0,incomplete_prices:empty?0:1},meals:empty?[]:structuredClone(meals),exclusions:['pack_rounding_and_moq','budget_and_capacity','packaging','delivery_fees','taxes','labor_and_overheads']});

async function install(page:Page,options:{lang?:'kk'|'ru';empty?:boolean;error?:boolean;real?:boolean;role?:string}={}){
 const state={reads:[] as {branch:string;day:string}[],mutations:[] as string[],fail:options.error||false,holdSecond:false,release:()=>{}};
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.lang||'ru');
 const context={version:1,mode:options.real?'real_business':'synthetic_fixed',data_origin:options.real?'REAL':'SYNTHETIC',usage_mode:options.real?'TEST':'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:'1',history_start:'2025-09-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:!!options.real,operations_enabled:true,business_date:options.real?'2026-11-10':null,source:null};
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');
  if(request.method()!=='GET'){state.mutations.push(path);return route.fulfill({status:400,json:{detail:{code:'UNEXPECTED_MUTATION'}}})}
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'cost-user',organization_id:'cost-org',role:options.role||'manager',email:'cost@example.invalid',branch_ids:['1','2']},csrf_token:'synthetic-cost-csrf'};
  if(path==='/settings')json={organization:{id:'cost-org',name:'Generated costing fixture',timezone:context.timezone,currency:'KZT',status:'active',data_policy:options.real?'real_only':'synthetic_only'},onboarding:{branch_count:2,data_policy:options.real?'real_only':'synthetic_only'},data_context:{...context,branch_id:url.searchParams.get('branch_id')||null}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'Кафе А'},{branch_id:'2',branch_name:'Кафе Б'}],total:2};
  if(path==='/cost-insights'){
   const branch=url.searchParams.get('branch_id')||'',day=url.searchParams.get('recipe_date')||'';state.reads.push({branch,day});
   if(state.fail)return route.fulfill({status:503,json:{detail:{code:'HTTP_REQUEST_FAILED'}}});
   if(branch==='2'&&state.holdSecond)await new Promise<void>(resolve=>{state.release=resolve});
   json=makeReport(branch,day,options.empty);
   if(options.real){json.data_origin='REAL';json.usage_mode='TEST'}
   if(branch==='2')json.meals=json.meals.map((row:any)=>({...row,meal_name:'Другой филиал: '+row.meal_name}));
  }
  await route.fulfill({json});
 });
 return state;
}

const root=(page:Page)=>page.getByTestId('cost-insights');
const meal=(page:Page,id:string)=>page.getByTestId('cost-meal-'+id);

test('cost overview exposes quote basis, missing values, zeros and negative remainder',async({page})=>{
 const state=await install(page);await page.goto('/cost-insights');
 await expect(root(page).getByRole('heading',{level:1})).toHaveText('Стоимость ингредиентов блюда');
 await expect(root(page)).toContainText('Срок действия цен не указан');await expect(root(page)).toContainText('SYNTHETIC');
 await expect(meal(page,'a').getByTestId('ingredient-cost')).toHaveText('130 ₸');
 await expect(meal(page,'b').getByTestId('ingredient-cost')).toHaveText('—');
 await expect(meal(page,'b').getByTestId('ingredient-remainder')).toHaveText('—');
 await expect(meal(page,'d').getByTestId('ingredient-cost')).toHaveText('0 ₸');
 await expect(meal(page,'c').getByTestId('ingredient-remainder')).toHaveText('-200 ₸');
 await expect(root(page).getByRole('status')).toContainText('Стоимость ингредиентов выше цены в меню');
 await meal(page,'a').locator(':scope > summary').click();
 await expect(meal(page,'a')).toContainText('Поставщик А');await expect(meal(page,'a')).toContainText('выход');
 await expect(meal(page,'a')).toContainText('минимальный заказ');await expect(meal(page,'a')).toContainText('kg');await expect(meal(page,'a')).toContainText('L');
 await meal(page,'b').locator(':scope > summary').click();await expect(meal(page,'b')).toContainText('Это не полная стоимость');
 expect(state.mutations).toEqual([]);expect(state.reads).toEqual([{branch:'1',day:'2026-01-01'}]);
 await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur();window.scrollTo(0,0)});
 await page.screenshot({path:test.info().outputPath('cost-desktop-ru.png'),fullPage:true});
});

test('local scenario requires explicit inputs and never changes prices or places orders',async({page})=>{
 const state=await install(page,{role:'analyst'});await page.goto('/cost-insights');
 await meal(page,'a').locator(':scope > summary').click();await meal(page,'a').getByTestId('cost-scenario').locator(':scope > summary').click();
 const calculator=meal(page,'a').getByTestId('cost-scenario');
 await expect(calculator.getByTestId('scenario-remainder')).toHaveText('—');
 await calculator.getByRole('textbox',{name:'Упаковка на порцию, ₸',exact:true}).fill('100,50');
 await expect(calculator.getByTestId('scenario-remainder')).toHaveText('—');
 await calculator.getByRole('textbox',{name:'Комиссия от цены продажи, %',exact:true}).fill('25');
 await expect(calculator.getByTestId('scenario-remainder')).toHaveText('519.5 ₸');
 await calculator.getByRole('textbox',{name:'Цена продажи в сценарии, ₸',exact:true}).fill('100');
 await expect(calculator.getByTestId('scenario-remainder')).toHaveText('-155.5 ₸');
 await calculator.getByRole('textbox',{name:'Комиссия от цены продажи, %',exact:true}).fill('101');
 await expect(calculator.getByTestId('scenario-remainder')).toHaveText('—');await expect(calculator.getByRole('alert')).toBeVisible();
 await calculator.getByRole('textbox',{name:'Комиссия от цены продажи, %',exact:true}).fill('0');
 await calculator.getByRole('textbox',{name:'Упаковка на порцию, ₸',exact:true}).fill('0');
 await expect(calculator.getByTestId('scenario-remainder')).toHaveText('-30 ₸');
 await expect(calculator).toContainText('Это не чистая прибыль');expect(state.mutations).toEqual([]);
});

test('date selection is explicit and remains a current quotation estimate',async({page})=>{
 const state=await install(page);await page.goto('/cost-insights');
 const dateInput=root(page).getByLabel('Дата действия рецепта',{exact:true});
 await expect(dateInput).toHaveAttribute('max','2026-01-01');await dateInput.fill('2025-12-30');
 expect(state.reads).toHaveLength(1);await root(page).getByRole('button',{name:'Показать',exact:true}).click();
 await expect.poll(()=>state.reads.at(-1)?.day).toBe('2025-12-30');await expect(meal(page,'a')).toBeVisible();
 await expect(root(page)).toContainText('Цены всегда берутся из текущего прайса');expect(state.mutations).toEqual([]);
});

test('receipt mode shows dated paid prices and leaves ingredients with no receipt unknown',async({page})=>{
 await install(page);
 await page.route('**/api/v1/cost-insights?**',async route=>{
  const url=new URL(route.request().url());
  const branch=url.searchParams.get('branch_id')!,day=url.searchParams.get('recipe_date')!;
  const report=makeReport(branch,day);
  if(url.searchParams.get('price_basis')==='last_receipt'){
   report.price_basis='last_receipt';
   const dish=report.meals[0];
   dish.estimated_ingredient_cost_kzt=null;
   dish.ingredient_cost_share_pct=null;
   dish.catalog_price_less_ingredients_kzt=null;
   dish.status='incomplete_prices';
   dish.known_ingredient_subtotal_kzt='86';
   dish.missing_ingredient_ids=['L1'];
   Object.assign(dish.ingredients[0],{offer:null,estimated_cost_kzt:'86',receipt:{business_date:'2025-12-28',unit_cost_kzt:'430',supplier_name:'Оптовый рынок'}});
   Object.assign(dish.ingredients[1],{offer:null,estimated_cost_kzt:null,receipt:null});
  }
  await route.fulfill({json:report});
 });
 await page.goto('/cost-insights');
 await expect(meal(page,'a').getByTestId('ingredient-cost')).toHaveText('130 ₸');
 await page.getByLabel('Источник цен').selectOption('last_receipt');
 await expect(meal(page,'a').getByTestId('ingredient-cost')).toHaveText('—');
 await meal(page,'a').locator(':scope > summary').click();
 await expect(meal(page,'a')).toContainText('Оптовый рынок');
 await expect(meal(page,'a')).toContainText('430 ₸ / kg');
 await expect(meal(page,'a')).toContainText('86 ₸');
 await expect(meal(page,'a')).toContainText('Недостаточно данных для единой цены по приёмкам');
 await page.getByLabel('Источник цен').selectOption('current_supplier_offers');
 await expect(meal(page,'a').getByTestId('ingredient-cost')).toHaveText('130 ₸');
});

test('REAL date defaults to business day without computer-clock substitution',async({page})=>{
 const state=await install(page,{real:true});await page.goto('/cost-insights');
 await expect(root(page).getByLabel('Дата действия рецепта',{exact:true})).toHaveValue('2026-11-10');
 await expect(root(page).getByLabel('Дата действия рецепта',{exact:true})).toHaveAttribute('max','2026-11-11');
 await expect(meal(page,'a')).toBeVisible();expect(state.reads).toEqual([{branch:'1',day:'2026-11-10'}]);
 await expect(root(page)).toContainText('TEST');
});

test('branch switch hides previous costing while the new response is pending',async({page})=>{
 const state=await install(page);await page.goto('/cost-insights');await expect(meal(page,'a')).toBeVisible();state.holdSecond=true;
 await page.locator('.cabinet-switch select').selectOption('2');
 await expect.poll(()=>state.reads.some(row=>row.branch==='2')).toBe(true);
 await expect(meal(page,'a')).toHaveCount(0);state.release();
 await expect(meal(page,'a')).toContainText('Другой филиал:');expect(state.mutations).toEqual([]);
});

test('missing report is retryable and empty menu gives a concrete next step',async({page})=>{
 const state=await install(page,{error:true,empty:true});await page.goto('/cost-insights');
 await expect(root(page).getByRole('alert')).toContainText('Не удалось загрузить');await expect(page.locator('.cost-meal')).toHaveCount(0);
 state.fail=false;await root(page).getByRole('button',{name:'Повторить',exact:true}).click();
 await expect(root(page).getByRole('heading',{name:'Меню ещё не загружено',exact:true})).toBeVisible();
 await root(page).getByRole('button',{name:'Блюда и рецепты',exact:true}).click();await expect(page).toHaveURL(/\/recipes$/);
 expect(state.mutations).toEqual([]);
});

test('Kazakh costing and calculator fit a 390px screen with keyboard-accessible disclosure',async({page})=>{
 await page.setViewportSize({width:390,height:844});const state=await install(page,{lang:'kk'});const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/cost-insights');await expect(root(page).getByRole('heading',{level:1})).toHaveText('Тағамның ингредиент құны');
 await meal(page,'a').locator(':scope > summary').focus();await page.keyboard.press('Enter');await expect(meal(page,'a')).toHaveAttribute('open','');
 await meal(page,'a').getByTestId('cost-scenario').locator(':scope > summary').click();
 await expect(root(page)).toContainText('Бұл таза пайда емес');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);expect(state.mutations).toEqual([]);
 await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur();window.scrollTo(0,0)});
 await page.screenshot({path:test.info().outputPath('cost-mobile-kk.png'),fullPage:true});
 await meal(page,'a').getByTestId('cost-scenario').screenshot({path:test.info().outputPath('cost-mobile-calculator-kk.png')});
});

test('small physical quantities and unit quotations are not displayed as zero',async({page})=>{
 await install(page);
 await page.route('**/api/v1/cost-insights?**',route=>{
  const result=makeReport('1','2026-01-01');
  const small=result.meals[0].ingredients[0];small.net_qty_per_portion='0.000000001';small.gross_qty_per_portion='0.000000002';
  small.offer!.unit_cost_kzt='0.000000001';small.offer!.pack_qty='0.000000001';
  return route.fulfill({json:result});
 });
 await page.goto('/cost-insights');await meal(page,'a').locator(':scope > summary').click();
 await expect(meal(page,'a')).toContainText('0.000000001 kg');await expect(meal(page,'a')).toContainText('0.000000002 kg');
 await expect(meal(page,'a')).toContainText('0.000000001 ₸ / kg');
});
test('food-cost target compares complete dishes, reports missing costs and keeps estimates read-only',async({page})=>{
 const state=await install(page);
 const requests:string[]=[];
 await page.route('**/api/v1/cost-insights?**',async route=>{
  const url=new URL(route.request().url()),pct=url.searchParams.get('ingredient_cost_target_pct');
  if(pct===null)return route.fallback();
  requests.push(pct);
  const data=makeReport(url.searchParams.get('branch_id')!,url.searchParams.get('recipe_date')!);
  const results=[
   ['exact','130.00','0.00','1000.00'],['unknown','104.00',null,null],
   ['above','156.00','-1244.00','10769.24'],['unknown',null,null,'0.01'],
  ];
  await route.fulfill({json:{...data,source:null,ingredient_cost_target_pct:pct,meals:data.meals.map((meal,i)=>({...meal,
   ingredient_cost_target:{status:results[i][0],allowed_ingredient_cost_kzt:results[i][1],remaining_ingredient_budget_kzt:results[i][2],minimum_menu_price_kzt:results[i][3]}}))}});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto('/cost-insights');
 await page.locator('summary').filter({hasText:'Проверить целевой фудкост'}).click();
 const target=page.getByRole('textbox',{name:'Целевая доля сырья, %'});
 const submit=page.getByRole('button',{name:'Проверить меню',exact:true});
 await target.fill('100,01');await submit.click();
 await expect(page.getByText(/Введите от 0,01 до 100/)).toBeVisible();
 expect(requests).toHaveLength(0);
 await target.fill('13,00');await submit.click();
 const result=page.getByRole('region',{name:'Сравнение меню с целью'});
 await expect(result.getByRole('status')).toContainText('Целевая доля 13%');
 expect(requests).toEqual(['13.00']);
 const expensive=result.getByRole('row',{name:/Блюдо с дорогим составом/});
 await expect(expensive.getByRole('cell',{name:'-1244',exact:true})).toBeVisible();
 await expect(expensive.getByRole('cell',{name:'10769,24',exact:true})).toBeVisible();
 await result.getByLabel('Какие блюда показать').selectOption('unknown');
 await expect(result.getByRole('rowheader')).toHaveCount(2);
 await expect(result.getByRole('row',{name:/Бургер без полной цены/})).toContainText('—');
 await result.getByLabel('Какие блюда показать').selectOption('exact');
 await expect(result.getByRole('rowheader')).toHaveText('Бургер с мясом');
 await target.fill('25');
 await expect(result).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 expect(state.mutations).toEqual([]);
});

test('a target from a different source is hidden and the Kazakh form lets staff retry',async({page})=>{
 await install(page,{lang:'kk'});
 let foreign=true;
 await page.route('**/api/v1/cost-insights?**',async route=>{
  const url=new URL(route.request().url()),pct=url.searchParams.get('ingredient_cost_target_pct');
  if(pct===null)return route.fallback();
  const base=makeReport('1','2026-01-01',true);
  await route.fulfill({json:{...base,source:foreign?{source_id:'foreign'}:null,ingredient_cost_target_pct:pct}});
 });
 await page.goto('/cost-insights');await page.locator('summary').filter({hasText:'Шикізат құнының мақсатты үлесін тексеру'}).click();
 await page.getByLabel('Шикізаттың мақсатты үлесі, %').fill('25');
 const compare=page.getByRole('button',{name:'Мәзірді тексеру',exact:true});await compare.click();
 await expect(page.getByRole('alert').filter({hasText:'есепті растау мүмкін болмады'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Мәзірді межемен салыстыру'})).toHaveCount(0);
 foreign=false;await compare.click();
 await expect(page.getByRole('region',{name:'Мәзірді межемен салыстыру'})).toContainText('Осы сүзгіге сәйкес тағамдар жоқ.');
});
