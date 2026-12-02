import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const bounds={test_start:'2025-12-04',test_end:'2025-12-31',test_days:28,data_hash:'a'.repeat(64)};
async function openForecast(page:Page,mode:'interval'|'point'|'legacy'|'mismatch'|'malformed',lang:'kk'|'ru'='ru'){
 const model=mode==='point'?'seasonal_naive_7':'hist_gradient_boosting';
 const row=(meal_id:string,mae:number,above:number)=>({meal_id,observations:28,mae,bias:-1.2,underpredicted_days:12,overpredicted_days:9,
  interval:mode==='point'?null:{above_p90_days:above,below_p10_days:2,covered_days:26-above,coverage:(26-above)/28,mean_width:18.4}});
 const report={...bounds,version:1,model,target:'units_sold',nominal_coverage:mode==='point'?null:0.8,bias_definition:'predicted_minus_observed',
  meals:[row('M-1',3.5,3),row('M-2',0,0)],data_hash:mode==='mismatch'?'b'.repeat(64):bounds.data_hash};
 if(mode==='malformed')report.meals[0].interval!.covered_days=40;
 const result={id:'quality-1',branch_id:'B-1',origin:'2025-12-31',target_date:'2026-01-01',data_origin:'SYNTHETIC',usage_mode:'DEMO',model,metrics:[],
  predictions:[['M-1','Лагман'],['M-2','Манты']].map(([meal_id,meal_name])=>({meal_id,meal_name,point_forecast:40,p10:mode==='point'?null:30,p50:mode==='point'?null:40,p90:mode==='point'?null:50})),
  metadata:{...bounds,meal_backtest:mode==='legacy'?undefined:report}};
 await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
 await install(page,fixture('manager'),async(route,r)=>{
  if(r.path==='/forecasts/quality-1'){await route.fulfill({json:result});return true}
  if(r.path==='/sales'){await route.fulfill({json:{items:[],next_cursor:null}});return true}
  return false;
 });
 await page.goto('/forecasts/quality-1');await page.locator('.planning-chart-disclosure>summary').click();
 return page.getByTestId('meal-reliability');
}
test('При переключении блюда видны ошибки именно этого блюда, верхняя граница и фактическое покрытие',async({page})=>{
 await page.setViewportSize({width:390,height:844});const panel=await openForecast(page,'interval');
 await expect(panel.getByRole('heading')).toContainText('Лагман');
 await expect(panel.getByTestId('meal-above')).toHaveText('3 из 28 дней');
 await expect(panel.getByTestId('meal-mae')).toHaveText('3,5');
 await panel.locator('summary').click();await expect(panel).toContainText('23 из 28 дней (82,1%)');await expect(panel).toContainText('В среднем прогноз был ниже продаж');
 const select=page.getByLabel('Блюдо на графике');await select.focus();await select.selectOption('M-2');await expect(select).toBeFocused();
 await expect(panel.getByRole('heading')).toContainText('Манты');await expect(panel.getByTestId('meal-above')).toHaveText('0 из 28 дней');await expect(panel.getByTestId('meal-mae')).toHaveText('0');
 expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
test('Базовый прогноз показывает сравнение с точкой на KK при пустой истории графика',async({page})=>{
 const panel=await openForecast(page,'point','kk');await expect(panel).toContainText('Сатылым нүктелік болжамнан асты');await expect(panel.getByTestId('meal-above')).toHaveText('28 күннің 12 күнінде');
 await panel.locator('summary').click();await expect(panel).not.toContainText('Жоғарғы шек');await expect(panel).toContainText('04.12.2025 – 31.12.2025');
});
for(const mode of ['legacy','mismatch','malformed'] as const){
 test('Сохранённая оценка недоступна при '+mode,async({page})=>{
  const panel=await openForecast(page,mode);await expect(panel).toContainText('нет полных результатов проверки');await expect(panel.getByTestId('meal-mae')).toHaveCount(0);await expect(panel.getByTestId('meal-above')).toHaveCount(0);
 });
}
