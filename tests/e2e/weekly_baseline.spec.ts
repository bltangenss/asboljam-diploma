import {expect,test,type Page} from '@playwright/test';

const end='2026-06-07',zone='Asia/Qyzylorda';
const iso=(d:number)=>new Date(Date.UTC(2026,5,d)).toISOString().slice(0,10);
const source={source_id:'test-register',mapping_version:'m1',branch_id:'1',purpose:'pilot',version:1};
const feed={data_origin:'REAL',usage_mode:'PILOT',source,timezone:zone};
const row=(id:string,actual:number,model:number,week:number)=>({meal_id:id,meal_name:'Блюдо '+id,actual_units:actual,model_point:model,baseline_units:week,model_absolute_error:Math.abs(actual-model),baseline_absolute_error:Math.abs(actual-week)});
const dates=Array.from({length:7},(_,i)=>{
 const rows=i===0?[row('A',10,7,15),row('B',4,4,2)]:i===1?[row('A',18,21,19)]:i===2?[row('B',0,0,0)]:[];
 return {date:iso(i+1),baseline_date:iso(i-6),forecast_id:rows.length?'issued-'+i:null,issued_at:rows.length?iso(i)+'T02:00:00Z':null,
  status:rows.length?'compared':'excluded',reason:rows.length?null:'no_forecast',rows,exclusions:i===0?[{meal_id:'C',reason:'baseline_unverified'}]:[]};
});
const report={...feed,branch_id:'1',method:'issued_vs_week_ago_v1',mode:'prospective',date_from:iso(1),date_to:end,status:'available',summary:{
 pairs:4,meal_count:2,day_count:3,model_mae:1.5,baseline_mae:2,mae_difference:-0.5,model_better_days:1,baseline_better_days:1,tied_days:1},
 days:dates,exclusions:[{reason:'no_forecast',days:4,meal_days:0},{reason:'baseline_unverified',days:0,meal_days:1}]};
async function install(page:Page,data:object,lang='ru',operating:object=feed){
 const reads:string[]=[],writes:string[]=[];await page.addInitScript(v=>localStorage.setItem('asboljam-language',v),lang);
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),u=new URL(req.url()),path=u.pathname.replace('/api/v1','');let json:any={items:[],total:0,next_cursor:null};
  if(req.method()!=='GET')writes.push(path);
  if(path==='/session/me')json={user:{id:'analyst',organization_id:'mock',email:'analyst@scenario.invalid',role:'analyst',branch_ids:['1']},csrf_token:'fixture'};
  if(path==='/settings')json={organization:{id:'mock',name:'Сценарий интерфейса',data_policy:'real_only',timezone:zone,currency:'KZT'},onboarding:{branch_count:1,data_policy:'real_only'},
   data_context:{...operating,mode:'real_business',version:1,branch_id:u.searchParams.get('branch_id'),currency:'KZT',operations_enabled:true,dates_editable:true,
    business_date:end,history_start:iso(-85),history_end:iso(6),target_date:end,inventory_dates:[end],inventory_date:end,forecast_origin:iso(6)}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'Столовая'}],total:1};
  if(path==='/dashboard')json={as_of:end,history:[{date:end,units_sold:10}],sold_portions:10,revenue:'15000',latest_plans:[],top_meals:[],warnings:[]};
  if(path==='/forecast-review')json={...operating,branch_id:'1',date_from:iso(-20),date_to:end,summary:{metrics:{n:0},demonstration_metrics:{n:0},adjustment:{n:0}},days:[],history:[],rows:[]};
  if(path==='/forecast-review/weekly-baseline'){reads.push(u.search);json=data}
  await route.fulfill({json});
 });
 await page.goto('/dashboard');const review=page.getByTestId('forecast-review');
 await review.locator(':scope>details>summary').first().click();const area=page.getByTestId('weekly-baseline');await area.locator(':scope>summary').click();
 return {area,reads,writes};
}
test('read-only paired MAEs, day-level wins and ties share the same four meal-days; dates and exclusions remain visible',async({page})=>{
 const {area,reads,writes}=await install(page,report);expect(reads).toEqual([]);
 await area.getByRole('button',{name:'Сравнить два подхода'}).click();const answer=area.getByTestId('weekly-baseline-result');
 await expect(answer).toContainText('REAL / PILOT');await expect(answer.locator('dd')).toHaveText(['1,5 порц.','2 порц.']);
 await expect(answer).toContainText('прогноз 1, правило недели 1, ничья 1.');await answer.getByText('Что исключено из сравнения').click();
 await expect(answer).toContainText('Продажи блюда неделю назад не подтверждены');await answer.getByText('Проверить по дням и блюдам').click();
 await answer.getByLabel('Проверяемый день').selectOption(iso(3));await expect(answer.locator('tbody td')).toHaveText(['0','0','0','0','0']);
 await area.getByLabel('Длина периода').selectOption('1');await expect(answer).toHaveCount(0);expect(reads).toHaveLength(1);expect(writes).toEqual([]);
});
const empty={...report,status:'no_pairs',summary:{pairs:0,meal_count:0,day_count:0,model_mae:null,baseline_mae:null,mae_difference:null,model_better_days:0,baseline_better_days:0,tied_days:0},
 days:dates.map(d=>({...d,forecast_id:null,issued_at:null,status:'excluded',reason:'no_forecast',rows:[],exclusions:[]})),exclusions:[{reason:'no_forecast',days:7,meal_days:0}]};
test('a test fixture with no eligible observations shows unknown accuracy in Kazakh at phone width',async({page})=>{
 await page.setViewportSize({width:390,height:844});const testFeed={...feed,usage_mode:'TEST',source:{...source,purpose:'test_fixture'}};
 const {area,writes}=await install(page,{...empty,...testFeed},'kk',testFeed);await area.getByRole('button',{name:'Екі тәсілді салыстыру'}).click();
 const answer=area.getByTestId('weekly-baseline-result');await expect(answer).toContainText('REAL / TEST');await expect(answer).toContainText('орташа қатесі белгісіз.');
 await expect(answer.locator('dd')).toHaveCount(0);expect(await area.evaluate(n=>n.scrollWidth<=n.clientWidth+1)).toBe(true);expect(writes).toEqual([]);
});
for(const [cause,patch] of [
 ['source in the same pilot',{source:{...source,source_id:'a-different-register'}}],['another branch',{branch_id:'2'}],
 ['a forecast issued on the target local day',{days:[{...dates[0],issued_at:'2026-05-31T22:00:00Z'},...dates.slice(1)]}],
 ['substituted previous-week date',{days:[{...dates[0],baseline_date:iso(-5)},...dates.slice(1)]}],
 ['mean calculated on different exposures',{summary:{...report.summary,model_mae:2.5}}],
 ['invented daily wins with the same observation and day counts',{summary:{...report.summary,model_better_days:2,baseline_better_days:0}}],
 ['an undisclosed historical exclusion',{exclusions:[report.exclusions[0]]}],
 ['invented zero without observations',{...empty,summary:{...empty.summary,model_mae:0}}],
] as const)test('paired comparison refuses '+cause,async({page})=>{
 const {area}=await install(page,{...report,...patch});await area.getByRole('button',{name:'Сравнить два подхода'}).click();
 await expect(area.getByRole('alert')).toContainText('Не удалось подтвердить сравнение');await expect(area.getByTestId('weekly-baseline-result')).toHaveCount(0);
});
