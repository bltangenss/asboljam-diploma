import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const meals=[
 {meal_id:'NEW',meal_name:'Плов с нутом'},
 {meal_id:'SINGLE',meal_name:'Овсянка'},
 {meal_id:'KNOWN',meal_name:'Плов'},
 {meal_id:'MISSING',meal_name:'Компот'},
 {meal_id:'SPARSE',meal_name:'Лагман'},
];
const selected={meal_id:'KNOWN',meal_name:'Плов',similarity:0.88,matched_ingredients:['rice'],observation_days:7,stockout_days:1,mean_observed_sales:19,eligible:true,reason:'selected'};
function estimate(id:string,branch:string){
 const base={...origin,branch_id:branch,meal_id:id,target_date:'2026-01-01',history_start:'2025-10-09',history_end:'2025-12-31',own_observation_days:0,own_required_days:84,recipe_source:'canonical_csv',estimated_observed_sales:null,observed_range:null,candidates:[]};
 if(id==='NEW'){
  const excluded=Array.from({length:8},(_,i)=>({...selected,meal_id:'OTHER-'+i,meal_name:'Блюдо '+i,similarity:0.07,eligible:false,reason:'low_similarity'}));
  return {...base,status:'estimate',estimated_observed_sales:22,observed_range:{min:10,max:34},candidates:[selected,{...selected,meal_id:'SECOND',meal_name:'Плов с изюмом',mean_observed_sales:26},...excluded]};
 }
 if(id==='SINGLE')return {...base,status:'single_analog',observed_range:{min:14,max:26},candidates:[selected]};
 if(id==='KNOWN')return {...base,status:'sufficient_own_history',own_observation_days:84};
 return {...base,status:id==='MISSING'?'missing_recipe':'insufficient_analogs'};
}
async function open(page:Page,language='ru',wrongScope=false){
 const state=fixture();
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),language);
 await install(page,state,async(route,r)=>{
  if(r.path==='/stock/catalog'){await route.fulfill({json:{...origin,ingredients:[{ingredient_id:'rice',ingredient_name:'Рис'}],meals}});return true}
  if(r.path==='/menu-launch'){const args=new URL(route.request().url()).searchParams;await route.fulfill({json:estimate(args.get('meal_id')!,wrongScope?'B-2':args.get('branch_id')!)});return true}
  return false;
 });
 await page.goto('/recipes');
 const section=page.getByTestId('menu-launch');
 await section.locator('summary').click();await expect(section.getByRole('combobox')).toBeEnabled();
 async function choose(id:string){await section.getByRole('combobox').selectOption(id);await section.getByRole('button',{name:language==='kk'?'Бағдар алу':'Получить ориентир'}).click()}
 return {state,section,choose};
}

test('shows source, recipe matches, observed sales, exclusions and stockout limitation',async({page})=>{
 const {section,choose,state}=await open(page);
 expect(state.requests.filter(r=>r.path==='/menu-launch')).toEqual([]);
 await expect(section.getByLabel('Дата смены')).toHaveValue('2026-01-01');
 await choose('NEW');
 await expect(section.locator('.launch-estimate strong')).toHaveText('22');await expect(section.locator('.launch-estimate b')).toHaveText('10–34');
 await expect(section).toContainText('SYNTHETIC / DEMO');await expect(section).toContainText('Подходящих блюд отобрано: 2');
 const first=section.getByRole('row',{name:/^Плов 88%/});await expect(first).toContainText('Рис');await expect(first).toContainText('Дней с нехваткой: 1');
 await expect(section).toContainText('ниже спроса');await expect(section).toContainText('текущего каталога');
 await expect(section.getByRole('row')).toHaveCount(3);await section.getByRole('button',{name:'Показать все сравнения (10)'}).click();
 await expect(section).toContainText('Мало сходства в рецептуре');await expect(section.getByRole('row')).toHaveCount(11);
 await section.getByRole('combobox').selectOption('SINGLE');await expect(section.locator('.launch-estimate')).toHaveCount(0);
 await choose('SINGLE');await expect(section).toContainText('Подходит только одно');await expect(section).toContainText('14–26');await expect(section.locator('.launch-estimate')).toHaveCount(0);
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('explains each unavailable state and links established dish to normal forecasting',async({page})=>{
 const {section,choose}=await open(page);
 await choose('MISSING');await expect(section).toContainText('Проверьте состав');
 await choose('SPARSE');await expect(section).toContainText('не хватает наблюдений');
 await choose('KNOWN');await expect(section).toContainText('84 / 84');await expect(section.locator('.launch-estimate')).toHaveCount(0);
 await section.getByRole('button',{name:'Открыть прогноз на день'}).click();await expect(page).toHaveURL(/\/forecasts$/);
});

test('Kazakh reports an error when a response belongs to another branch',async({page})=>{
 const {section,choose}=await open(page,'kk',true);await choose('NEW');
 await expect(section).toContainText('Бұл тағамға есепті жүктеу мүмкін болмады.');await expect(section.locator('.launch-estimate')).toHaveCount(0);
});

test('REAL/TEST retains the chosen date and marks past sales as currently recorded',async({page})=>{
 const state=fixture(),source={branch_id:'B-1',source_id:'fixture',mapping_version:'v1'},requested:string[]=[];
 const context={...origin,data_origin:'REAL',usage_mode:'TEST',source,mode:'real_operational',operations_enabled:true,branch_id:'B-1',business_date:'2026-05-18',forecast_origin:'2026-05-17',target_date:'2026-05-18',inventory_date:null,inventory_dates:[],dates_editable:true};
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,state,async(route,r)=>{
  if(r.path==='/settings'){await route.fulfill({json:{organization:{id:'stock-fixture',name:'Artificial test venue',timezone:context.timezone,currency:'KZT',status:'active',data_policy:'real_only',provenance:'test'},data_context:context,onboarding:{branch_count:1}}});return true}
  if(r.path==='/stock/catalog'){await route.fulfill({json:{...context,ingredients:[],meals}});return true}
  if(r.path==='/menu-launch'){const params=new URL(route.request().url()).searchParams;requested.push(params.get('target_date')!);await route.fulfill({json:{...estimate('NEW','B-1'),data_origin:'REAL',usage_mode:'TEST',target_date:params.get('target_date'),recipe_source:'dated_activations'}});return true}
  return false;
 });
 await page.goto('/recipes');const section=page.getByTestId('menu-launch');await section.locator('summary').click();
 await section.getByRole('combobox').selectOption('NEW');const day=section.getByLabel('Дата смены'),run=section.getByRole('button',{name:'Получить ориентир'});
 await expect(day).toHaveValue('2026-05-19');await day.fill('2026-05-20');await expect(run).toBeDisabled();
 await day.fill('2026-05-12');await run.click();await expect(section.locator('.launch-estimate strong')).toHaveText('22');
 await expect(section).toContainText('REAL / TEST');await expect(section).toContainText('внесённые позже исправления');await expect(section).toContainText('утверждённая на выбранную дату');
 await day.fill('2026-05-13');await expect(section.locator('.launch-estimate')).toHaveCount(0);expect(requested).toEqual(['2026-05-12']);
});
