import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const origin='2025-12-31',hash='b'.repeat(64);
const after=(date:string,days:number)=>new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const fit=(date:string)=>({first_train_origin:after(date,-55),last_train_origin:after(date,-14),last_training_target:date,training_origins_per_meal:42,training_rows:42*14*2});
function meal(id:string,count:number){
  return {meal_id:id,days:Array.from({length:14},(_,i)=>({date:after(origin,i+1),horizon:i+1,model_estimate:count,baseline_estimate:count+1})),
    weeks:[1,2].map(week=>({week,date_from:after(origin,1+(week-1)*7),date_to:after(origin,week*7),model_total:count*7,baseline_total:(count+1)*7})),
    validation:{observations:56,model_mae:4,baseline_mae:3,weeks:[{week:1,origins:4,model_total_mae:4,baseline_total_mae:2},{week:2,origins:4,model_total_mae:1,baseline_total_mae:2}]}};
}
const base=()=>({version:1,status:'ready',branch_id:'B-1',origin,date_from:after(origin,1),date_to:after(origin,14),method:'direct_hgb_14',
  baseline:'repeat_last_7',target:'observed_units_sold',data_hash:hash,required_days:140,available_common_days:154,meal_count:2,
  target_fit:fit(origin),validation:{origins:[-56,-42,-28,-14].map(n=>({origin:after(origin,n),test_start:after(origin,n+1),test_end:after(origin,n+14),fit:fit(after(origin,n))}))},
  meals:[meal('M-1',10),meal('M-2',25)]});
type Scenario='ok'|'wrong branch'|'wrong hash'|'short'|'legacy'|'overlap'|'wrong sum';
async function open(page:Page,s:Scenario,language='ru'){
  const state=fixture('manager');
  await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),language);
  const report:any=base();
  if(s==='wrong branch')report.branch_id='another';
  if(s==='wrong hash')report.data_hash='c'.repeat(64);
  if(s==='overlap')report.validation.origins[2].test_start=report.validation.origins[1].test_end;
  if(s==='wrong sum')report.meals[0].weeks[1].model_total=700;
  if(s==='short')Object.assign(report,{status:'unavailable',reason:'insufficient_common_history',available_common_days:90,target_fit:null,validation:null,meals:[]});
  await install(page,state,async(route,r)=>{
    if(r.path!=='/forecasts/outlook-example')return false;
    await route.fulfill({json:{id:'outlook-example',branch_id:'B-1',target_date:after(origin,1),origin,model:'hist_gradient_boosting',input_freshness:'unchanged',
      data_origin:'SYNTHETIC',metrics:[],metadata:{data_hash:hash,...(s==='legacy'?{}:{weekly_outlook:report})},
      predictions:[{meal_id:'M-1',meal_name:'Самса',point_forecast:10,p10:5,p50:10,p90:17},{meal_id:'M-2',meal_name:'Плов',point_forecast:25,p10:15,p50:25,p90:31}]}});
    return true;
  });
  await page.goto('/forecasts/outlook-example');
  await page.locator('.planning-chart-disclosure > summary').click();
  return page.getByTestId('demand-outlook');
}
for(const s of ['wrong branch','wrong hash','overlap','wrong sum'] as const)test('unverified outlook stays unavailable: '+s,async({page})=>{
  const panel=await open(page,s);await expect(panel.getByRole('status')).toContainText('Не удалось подтвердить');
  await expect(panel.locator('table')).toHaveCount(0);
});
test('old forecasts omit the panel and a short history explains the requirement',async({page})=>{
  const old=await open(page,'legacy');await expect(page.getByTestId('forecast-target-point')).toBeVisible();await expect(old).toHaveCount(0);
  await page.unrouteAll({behavior:'wait'});
  const panel=await open(page,'short');await expect(panel.getByRole('status')).toContainText('90 дней');await expect(panel.getByRole('status')).toContainText('140 дней');
  await expect(panel.locator('table')).toHaveCount(0);
});
test('the selected dish has its own outlook and the comparison can favor either method',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const panel=await open(page,'ok');
  await expect(panel.locator('.outlook-weeks article > strong')).toHaveText(['70 порций','70 порций']);
  await expect(panel.getByRole('row',{name:/Дни 1–7/})).toContainText('Точнее было повторение недели');
  await expect(panel.getByRole('row',{name:/Дни 8–14/})).toContainText('Меньше ошибка у HGB');
  await page.getByLabel('Блюдо на графике').selectOption('M-2');
  await expect(panel).toContainText('Плов');await expect(panel.locator('.outlook-weeks article > strong')).toHaveText(['175 порций','175 порций']);
  await panel.locator('summary').click();await expect(panel.getByRole('region',{name:'Продажи по 14 дням'}).locator('tbody tr')).toHaveCount(14);
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
test('Kazakh explanations distinguish the two evaluation weeks',async({page})=>{
  const panel=await open(page,'ok','kk');await expect(panel).toContainText('14 күндік сатылым болжамы');
  await expect(panel.getByRole('row',{name:/1–7 күн/})).toContainText('Өткен аптаны қайталау дәлірек');
});
