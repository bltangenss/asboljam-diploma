import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const day='2026-01-01',hash='a'.repeat(64);
const meals=[{meal_id:'01',meal_name:'Плов',portions:1,recipe_version:'карта 1'},
 {meal_id:'1',meal_name:'Плов',portions:1,recipe_version:'карта 2'}];
const uses=meals.map((meal,i)=>({meal_id:meal.meal_id,portions:1,recipe_version:meal.recipe_version,ingredient_id:'rice',unit:'kg',
 net_qty_per_portion:i?'0.2':'0.1',yield_factor:i?'0.6':'0.3'}));
async function open(page:Page,kk=false){
 const state=fixture('warehouse'),control={rows:uses};
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),kk?'kk':'ru');
 await install(page,state,async(route,request)=>{
  if(request.path==='/working-plan'){
   const selected={...origin,id:'selection',version:1,production_plan_id:'plan',forecast_id:'forecast',target_date:day};
   await route.fulfill({json:{selection:selected,history:[selected],version:1,selection_freshness:'unchanged'}});return true;
  }
  if(request.path!=='/production-plans/plan/picklist')return false;
  await route.fulfill({json:{...origin,plan_id:'plan',target_date:day,business_today:day,branch_id:'B-1',checked_at:day+'T04:00:00Z',
   status:'shortage',reason:null,meals,rows:[{ingredient_id:'rice',ingredient_name:'Рис',unit:'kg',gross_required:'0.666666667',available_qty:'0.5',
    pick_qty:'0.5',short_qty:'0.166666667',lots:[{lot_id:'R',expiry_date:day,pick_qty:'0.5',on_hand_qty:'0.5'}]}],
   recipe_evidence:{version:'recipe-stock-v1',rounding:'ceil_9_decimal_places_after_ingredient_aggregation',rows:control.rows},
   source:{fingerprint:hash,plan_sha256:hash,recipes_sha256:hash,counted_sha256:hash,position_sha256:hash,
    ledger_id:'ledger',journal_version:1,through_sequence:0,anchor_id:null}}});return true;
 });
 await page.goto('/inventory');const area=page.getByTestId('warehouse-picklist');await area.locator('summary').first().click();
 const toggle=area.getByText(kk?'Қай тағамдарға қажет?':'Для каких блюд?',{exact:true});
 await toggle.click();
 return {area,state,control,toggle,details:toggle.locator('..')};
}
for(const kk of [true,false])test('две трети кг по двум рецептурам и один общий дефицит '+(kk?'kk':'ru'),async({page})=>{
 const {area,state,details}=await open(page,kk);
 await expect(details.getByText('≈ 0,333333333 кг',{exact:false})).toHaveCount(2);
 await expect(details).toContainText('Плов · 01 · 1');await expect(details).toContainText('Плов · 1 · 1');
 await expect(details).toContainText('30%');await expect(details).toContainText('60%');
 await expect(details).toContainText('карта 1');await expect(details).toContainText('карта 2');
 await expect(details).toContainText((kk?'ортақ тапшылық':'Общий дефицит на перечисленные блюда')+' · 0,166666667 кг');
 await expect(area.getByRole('cell',{name:'0,666666667 кг',exact:true})).toBeVisible();
 expect(state.requests.every(r=>r.method==='GET')).toBe(true);
});
test('повреждение версии, покрытия, единицы или исходных норм скрывает расчёт по блюдам',async({page})=>{
 const {area,control,toggle,details}=await open(page);
 for(const rows of [
  [uses[0]], [uses[0],uses[0]], [uses[0],{...uses[1],recipe_version:'другая'}],
  [uses[0],{...uses[1],unit:'L'}], [uses[0],{...uses[1],net_qty_per_portion:'0.21'}],
 ]){
  control.rows=rows;await area.getByRole('button',{name:'Обновить остатки'}).click();await toggle.click();
  await expect(details).toContainText('Расход по блюдам не подтверждён.');await expect(details).not.toContainText('0,333333333');
  await expect(area.getByRole('cell',{name:'0,166666667 кг',exact:true})).toBeVisible();
 }
});

test('поиск блюда опирается на проверенный рецепт и сохраняет общий дефицит',async({page})=>{
 const {area,state,control}=await open(page,true);
 const search=area.getByRole('searchbox',{name:'Өнім, тағам немесе партия іздеу'});
 await search.fill('ПЛОВ 01');await expect(area.getByRole('table').locator('tbody tr')).toHaveCount(1);
 await expect(area).toContainText('0,166666667 кг');
 await search.fill('несуществующее');await expect(area.getByRole('table')).toHaveCount(0);
 await expect(area).toContainText('Іздеуден тыс тапшылық бар · 1');
 control.rows=[];await area.getByRole('button',{name:'Қалдықты жаңарту'}).click();
 const noProof=area.getByRole('searchbox',{name:'Өнім немесе партия іздеу'});await expect(noProof).toHaveValue('');
 await noProof.fill('Плов');await expect(area.getByRole('table')).toHaveCount(0);
 await noProof.fill('rice');await expect(area.getByRole('table').locator('tbody tr')).toHaveCount(1);
 expect(state.requests.every(r=>r.method==='GET')).toBe(true);
});
