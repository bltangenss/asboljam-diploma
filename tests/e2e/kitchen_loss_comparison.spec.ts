import {expect,test,type Page} from '@playwright/test';

const first='2025-12-24',second='2025-12-31';
const source={source_id:'test-pos',mapping_version:'menu-v1',branch_id:'1',purpose:'test_fixture',version:1};
const rate=(value:string)=>({baseline_per_100:value,comparison_per_100:value,difference_per_100:'0.00'});
const totals=(sold_portions:number,waste_portions:number)=>({sold_portions,waste_portions,waste_per_100_sold:(100*waste_portions/sold_portions).toFixed(2)});
const comparison={branch_id:'1',data_origin:'SYNTHETIC',usage_mode:'DEMO',source:null,method:'matched_meal_weekday_v1',status:'ready',
 baseline:{date_from:first,date_to:first,...totals(100,46)},comparison:{date_from:second,date_to:second,...totals(100,14)},
 common_exposure_sold:20,standardized:rate('30.00'),coverage:{calendar_pairs:1,eligible_calendar_pairs:1,matched_meal_days:2,unpaired_dates:0,excluded_meal_pairs:1},
 date_pairs:[{baseline_date:first,comparison_date:second,baseline_status:'verified',comparison_status:'verified',matched_meal_days:2}],
 exclusions:[{reason:'stockout',baseline:0,comparison:1}],meals:[
  {meal_id:'soup',meal_name:'Суп',matched_meal_days:1,baseline:totals(10,1),comparison:totals(90,9),common_exposure_sold:10,standardized:rate('10.00')},
  {meal_id:'rice',meal_name:'Рис',matched_meal_days:1,baseline:totals(90,45),comparison:totals(10,5),common_exposure_sold:10,standardized:rate('50.00')}]};

async function install(page:Page,body:object=comparison,real=false){
 const calls:string[]=[];
 const data_policy=real?'real_only':'synthetic_only';
 const origin=real?{data_origin:'REAL',usage_mode:'TEST'}:{data_origin:'SYNTHETIC',usage_mode:'DEMO'};
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.route('**/api/v1/**',async route=>{
  const url=new URL(route.request().url()),resource=url.pathname.replace('/api/v1','');
  let result:unknown={items:[],total:0,next_cursor:null};
  if(resource==='/session/me')result={user:{id:'viewer',email:'viewer@fixture.invalid',role:'analyst',organization_id:'test',branch_ids:['1']},csrf_token:'test-only'};
  if(resource==='/settings')result={organization:{id:'test',name:'Учебная точка',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy},onboarding:{branch_count:1,data_policy},
   ...(real?{data_context:{version:1,mode:'real_business',...origin,timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:url.searchParams.get('branch_id'),
    business_date:'2026-01-01',source,dates_editable:true,operations_enabled:true,inventory_dates:[],inventory_date:null,target_date:null,
    forecast_origin:null,history_start:null,history_end:null}}:{})};
  if(resource==='/branches')result={items:[{branch_id:'1',branch_name:'Учебный филиал'}],total:1};
  if(resource==='/kitchen-losses')result={branch_id:'1',...origin,date_from:url.searchParams.get('date_from'),date_to:url.searchParams.get('date_to'),
   coverage:{closed_days:0,calendar_days:1},totals:null,reasons:[],issues:[],issue_count:0,meals:[],days:[]};
  if(resource==='/kitchen-losses/comparison'){calls.push(url.search);result=body;expect(route.request().method()).toBe('GET')}
  await route.fulfill({json:result});
 });
 return calls;
}

test('a 93-day report proposes a labelled editable 28-day slice and never fetches on open or edit',async({page})=>{
 const calls=await install(page);
 await page.goto('/kitchen-losses?date_from=2025-10-01&date_to=2026-01-01');
 const panel=page.getByTestId('kitchen-loss-comparison');await panel.locator(':scope>summary').click();
 await expect(panel).toContainText('выбраны его последние 28 дней');expect(calls).toEqual([]);
 const later=panel.getByRole('group',{name:'Сравниваемый период',exact:true}),earlier=panel.getByRole('group',{name:'Ранний период',exact:true});
 await expect(later.getByLabel('Начало',{exact:true})).toHaveValue('2025-12-05');
 await expect(later.getByLabel('Конец',{exact:true})).toHaveValue('2026-01-01');
 await expect(earlier.getByLabel('Начало',{exact:true})).toHaveValue('2025-11-07');
 await later.getByLabel('Начало',{exact:true}).fill(second);await later.getByLabel('Конец',{exact:true}).fill(second);
 await panel.getByRole('button',{name:'Подобрать более ранние даты с теми же днями недели',exact:true}).click();
 await expect(earlier.getByLabel('Начало',{exact:true})).toHaveValue(first);expect(calls).toEqual([]);
 await panel.getByRole('button',{name:'Сравнить периоды',exact:true}).click();
 const answer=panel.getByTestId('kitchen-comparison-result');
 await expect(answer).toContainText('30,00 → 30,00');await expect(answer).toContainText('Изменение 0,00');
 await expect(answer).not.toContainText('46,00 → 14,00');await expect(answer).toContainText('Списано 46');await expect(answer).toContainText('Списано 14');
 await answer.getByText('Какие дни и записи вошли в сравнение',{exact:true}).click();await expect(answer).toContainText('Блюдо закончилось');
 await earlier.getByLabel('Начало',{exact:true}).fill('2025-10-05');
 await expect(answer).toHaveCount(0);await panel.getByRole('button',{name:'Сравнить периоды',exact:true}).click();
 await expect(panel.getByRole('alert')).toContainText('Каждый период должен занимать от 1 до 28 дней');
 expect(calls).toHaveLength(1);expect(new URLSearchParams(calls[0]).get('baseline_from')).toBe(first);
});

for(const [caseName,corruption] of [
 ['other branch',{branch_id:'2'}],['other mode',{usage_mode:'PILOT'}],['a bound source in a demo',{source}],
 ['foreign pair date',{date_pairs:[{...comparison.date_pairs[0],baseline_date:'2025-12-17'}]}],
] as const)test('rejects comparison data with '+caseName,async({page})=>{
 const calls=await install(page,{...comparison,...corruption});await page.goto('/kitchen-losses?date_from='+second+'&date_to='+second);
 const panel=page.getByTestId('kitchen-loss-comparison');await panel.locator(':scope>summary').click();
 await panel.getByRole('button',{name:'Сравнить периоды',exact:true}).click();
 await expect(panel.getByRole('alert')).toContainText('Не удалось подтвердить сравнение');await expect(panel.getByTestId('kitchen-comparison-result')).toHaveCount(0);
 expect(calls).toHaveLength(1);
});

for(const [label,responseSource,accepted] of [
 ['matching settings',source,true],['another register in the same branch',{...source,source_id:'test-pos-b'},false],
 ['an old mapping of the same register',{...source,mapping_version:'menu-v0'},false],
] as const)test('REAL/TEST comparison with '+label,async({page})=>{
 const calls=await install(page,{...comparison,data_origin:'REAL',usage_mode:'TEST',source:responseSource},true);
 await page.goto('/kitchen-losses?date_from='+second+'&date_to='+second);
 const panel=page.getByTestId('kitchen-loss-comparison');await panel.locator(':scope>summary').click();
 await panel.getByRole('button',{name:'Сравнить периоды',exact:true}).click();
 const answer=panel.getByTestId('kitchen-comparison-result');
 if(accepted)await expect(answer).toContainText('30,00 → 30,00');
 else{await expect(panel.getByRole('alert')).toContainText('Не удалось подтвердить сравнение');await expect(answer).toHaveCount(0)}
 expect(calls).toHaveLength(1);
});
