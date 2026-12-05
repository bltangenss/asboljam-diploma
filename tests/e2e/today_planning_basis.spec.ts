import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';
import {planningFixture} from './todayPlanningFixture';

const day='2026-01-01',branch='B-1';
const forecast={id:'selected-forecast',branch_id:branch,target_date:day,input_freshness:'unchanged',predictions:[{meal_id:'one',point_forecast:231}]};
const production={id:'selected-production',name:'Рабочий обед',portions:[{meal_id:'one',portions:0}]};
async function setup(page:Page,change?:(value:any)=>any,lang='ru'){
 const state=fixture('manager'),queries:URLSearchParams[]=[];
 await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
 await install(page,state,async(route,req)=>{
  if(req.path!=='/dashboard')return false;
  const query=new URL(route.request().url()).searchParams;queries.push(query);
  const basis=planningFixture({...origin,branch_id:branch,forecast_origin:'2025-12-31',target_date:day},'stock-fixture',forecast,null,production);
  const payload={...origin,branch_id:branch,as_of:'2025-12-31',inventory_known:true,inventory_date:day,
   history:[],top_meals:[],warnings:[],latest_forecast:{...forecast,id:'latest-other',predictions:[{point_forecast:999}]},
   latest_plans:[{id:'wrong-newest-purchase',branch_id:branch,target_date:day,forecast_id:'latest-other',input_freshness:'unchanged',status:'approved',total_cost:'999999'}],
   planning_basis:basis};
  await route.fulfill({json:change?change(payload):payload});return true;
 });
 await page.goto('/dashboard');
 return {queries,state};
}
test('explicit zero on the chosen cooking plan overrides later history before the first purchase',async({page})=>{
 const {queries,state}=await setup(page);
 const pipeline=page.locator('.day-pipeline');
 await expect(pipeline).toContainText('0 порций по плану');
 await expect(pipeline).toContainText('Рабочий обед');
 await expect(pipeline).not.toContainText('231');
 await expect(pipeline).not.toContainText('999');
 await expect(page.getByTestId('today-production-basis')).toContainText('v1');
 expect(queries[0].get('planning_target_date')).toBe(day);
 await page.locator('.day-step-forecast').getByRole('button').click();
 await expect(page).toHaveURL(/\/forecasts\/selected-forecast\?production_plan_id=selected-production$/);
 await page.goto('/dashboard');await page.locator('.day-step-stock').getByRole('button').click();
 await expect(page).toHaveURL(/\/inventory\?forecast=selected-forecast&production_plan_id=selected-production$/);
 await page.goto('/dashboard');await page.locator('.day-step-purchase').getByRole('button').click();
 await expect(page).toHaveURL(/\/procurement\?forecast=selected-forecast&production_plan_id=selected-production$/);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
test('changed confirmed selection stays named in Kazakh; latest forecast and purchase are never operated on',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await setup(page,d=>({...d,planning_basis:{...d.planning_basis,demand_basis:'unavailable',reason:'plan_changed',
  plan_freshness:'changed',forecast:null,purchase:null,planned_portions:null}}),'kk');
 await expect(page.locator('.day-focus')).toContainText('Рабочий обед · v1');
 await expect(page.locator('.day-focus')).toContainText('Жұмыс жоспарының бастапқы деректері өзгерді.');
 await expect(page.locator('.day-step-forecast')).toContainText('Жоспарды тексеру қажет');
 await page.locator('.day-step-purchase').getByRole('button').click();await expect(page).toHaveURL(/\/forecasts$/);
});
for(const [scenario,change] of Object.entries({
 legacy:(d:any)=>({...d,planning_basis:null}),
 differentDay:(d:any)=>({...d,planning_basis:{...d.planning_basis,target_date:'2026-01-02'}}),
 dashboardScope:(d:any)=>({...d,branch_id:'B-2'}),
 source:(d:any)=>({...d,planning_basis:{...d.planning_basis,public_context:{...d.planning_basis.public_context,source:{source_id:'foreign'}}}}),
 forecastTenant:(d:any)=>{d.planning_basis.forecast.execution_context.organization_id='foreign';return d},
 planSource:(d:any)=>{d.planning_basis.purchase={...d.planning_basis.forecast,forecast_id:forecast.id,execution_context:{...d.planning_basis.forecast.execution_context,usage_mode:'PILOT'}};return d},
 straySelection:(d:any)=>({...d,planning_basis:{...d.planning_basis,demand_basis:'forecast',production_plan_id:null,planned_portions:null}}),
 incompleteQuantity:(d:any)=>({...d,planning_basis:{...d.planning_basis,planned_portions:null}})
})){
 test('inconsistent planning response cannot use other recent documents: '+scenario,async({page})=>{
  await setup(page,change);await expect(page.locator('.day-focus')).toContainText('Основание приготовления не подтверждено');
  await expect(page.locator('.day-pipeline')).not.toContainText('999');
  await expect(page.getByTestId('today-production-basis')).toHaveCount(0);
  await page.locator('.day-step-purchase').getByRole('button').click();await expect(page).toHaveURL(/\/forecasts$/);
 });
}
