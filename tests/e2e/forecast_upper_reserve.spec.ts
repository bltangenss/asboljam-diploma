import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const hash='c'.repeat(64),today='2026-01-01';
const fit=(start:string,end:string,trainEnd:string)=>({train_start:'2025-07-01',train_end:trainEnd,calibration_start:start,calibration_end:end,calibration_count:28});
const prep={version:1,status:'ready',model:'hist_gradient_boosting',branch_id:'B-1',origin:'2025-12-31',target_date:today,target:'observed_units_sold',
 method:'one_sided_positive_residual',nominal_upper:0.9,data_hash:hash,required_days:112,calibration_days:28,rank:27,
 target_fit:fit('2025-12-04','2025-12-31','2025-12-03'),retrospective:{...fit('2025-11-06','2025-12-03','2025-11-05'),test_origin:'2025-12-03',test_start:'2025-12-04',test_end:'2025-12-31'},
 meals:[{meal_id:'M-1',raw_upper:72.88,added_portions:18.81,adjusted_upper:91.69,validation:{observations:28,raw_exceedances:9,adjusted_exceedances:3,raw_mean_upper:67.14,added_portions:8.34,adjusted_mean_upper:75.48}},
 {meal_id:'M-2',raw_upper:40,added_portions:0,adjusted_upper:40,validation:{observations:28,raw_exceedances:0,adjusted_exceedances:0,raw_mean_upper:41,added_portions:0,adjusted_mean_upper:41}}]};
async function setup(page:Page,scenario:'ready'|'unavailable'|'old'|'wrong'='ready',lang='ru'){
 const state=fixture('manager');await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
 const data=scenario==='old'?undefined:scenario==='wrong'?{...prep,data_hash:'other'}:scenario==='unavailable'?{...prep,status:'unavailable',reason:'insufficient_continuous_history',meals:[],target_fit:null,retrospective:null,short_meals:[{meal_id:'M-1',available_days:84}]}:prep;
 await install(page,state,async(route,r)=>{
  if(r.path==='/forecasts/holdout'){
   await route.fulfill({json:{id:'holdout',branch_id:'B-1',model:'hist_gradient_boosting',origin:prep.origin,target_date:today,data_origin:'SYNTHETIC',metrics:[],metadata:{data_hash:hash,prep_upper:data},
    predictions:[{meal_id:'M-1',meal_name:'Самса',point_forecast:55,p10:40,p50:55,p90:62},{meal_id:'M-2',meal_name:'Манты',point_forecast:29,p10:18,p50:29,p90:44}]}});return true;
  }
  if(r.path==='/forecasts'&&r.method==='POST'){await route.fulfill({status:422,json:{detail:{code:'FIXTURE_ONLY'}}});return true}
  return false;
 });
 return state;
}
test('Резерв включается явно только у обычного HGB и сбрасывается при смене метода',async({page})=>{
 const state=await setup(page);await page.goto('/forecasts');await page.locator('.planning-options summary').click();
 const select=page.locator('.planning-options select'),choice=page.getByTestId('reserve-opt-in');
 await expect(choice).toHaveCount(0);await select.selectOption('hist_gradient_boosting');await expect(choice).not.toBeChecked();
 const sent=()=>state.requests.filter(r=>r.path==='/forecasts'&&r.method==='POST');
 const calculate=page.locator('.planning-form-actions button').first();await calculate.click();await expect.poll(()=>sent().length).toBe(1);expect(sent()[0].body).not.toHaveProperty('calibrate_upper');
 await choice.check();await calculate.click();await expect.poll(()=>sent().length).toBe(2);expect(sent()[1].body).toHaveProperty('calibrate_upper',true);
 for(const other of ['auto_history','seasonal_naive_7','hist_gradient_boosting_factors']){await select.selectOption(other);await expect(choice).toHaveCount(0)}
 await select.selectOption('hist_gradient_boosting');await expect(choice).not.toBeChecked();
});
test('На телефоне выбор метода и резерв доступны последовательно в одном раскрытом блоке',async({page})=>{
 await page.setViewportSize({width:390,height:844});await setup(page,'ready','kk');await page.goto('/forecasts');
 const form=page.locator('.planning-options');await form.locator('summary').click();await form.locator('select').selectOption('hist_gradient_boosting');
 const picker=await form.locator('select').boundingBox(),choice=await page.getByTestId('reserve-opt-in').boundingBox();
 expect(picker).not.toBeNull();expect(choice).not.toBeNull();expect(choice!.y).toBeGreaterThan(picker!.y+picker!.height);
 expect(await form.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth)).toBe(true);
 await page.getByTestId('reserve-opt-in').check();await expect(page.getByTestId('reserve-opt-in')).toBeChecked();
});
test('Отдельно видны проверка 9→3 и будущие 72,88+18,81; основной p90 остаётся 62',async({page})=>{
 await setup(page);await page.setViewportSize({width:390,height:844});await page.goto('/forecasts/holdout');await page.locator('.planning-chart-disclosure>summary').click();
 const panel=page.getByTestId('prep-upper');await expect(panel.getByTestId('reserve-exceedances')).toHaveText('Без резерва 9 · с резервом 3');await expect(panel.getByTestId('reserve-test-add')).toHaveText('8,34');
 await expect(panel.getByTestId('reserve-target').locator('dd')).toHaveText(['72,88','18,81','91,69']);
 await expect(page.getByTestId('forecast-target-point')).toHaveAttribute('aria-label',/p90: 62/);
 await panel.locator('summary').click();await expect(panel).toContainText('06.11.2025 – 03.12.2025');await expect(panel).toContainText('04.12.2025 – 31.12.2025');
 expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 const picker=page.getByLabel('Блюдо на графике');await picker.focus();await picker.selectOption('M-2');await expect(picker).toBeFocused();
 await expect(panel.getByTestId('reserve-target').locator('dd')).toHaveText(['40','0','40']);
});
test('Мало истории — основная модель доступна без замещающих значений',async({page})=>{
 await setup(page,'unavailable','kk');await page.goto('/forecasts/holdout');await page.locator('.planning-chart-disclosure>summary').click();
 const panel=page.getByTestId('prep-upper');await expect(panel).toContainText('кемінде 112 күн');await expect(panel).toContainText('84 күн');await expect(panel.getByTestId('reserve-target')).toHaveCount(0);
});
for(const scenario of ['old','wrong'] as const)test('Старый результат или неподтверждённый источник: '+scenario,async({page})=>{
 await setup(page,scenario);await page.goto('/forecasts/holdout');await page.locator('.planning-chart-disclosure>summary').click();
 if(scenario==='old')await expect(page.getByTestId('prep-upper')).toHaveCount(0);else await expect(page.getByTestId('prep-upper')).toContainText('Не удалось подтвердить');
 await expect(page.getByTestId('reserve-target')).toHaveCount(0);
});
