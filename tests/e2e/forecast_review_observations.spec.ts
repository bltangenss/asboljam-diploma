import {expect, test} from '@playwright/test';
import {fixture, install, origin} from './stockLedgerFixture';

const target = '2026-01-01';
const fact = {date:target, actual_units:11, forecast_point:14, delta:3, fact_status:'closed', stockout:true};
const day = {...origin, branch_id:'B-1', date:target, closure_status:'closed', closure_version:2, forecast_kind:'synthetic_demo'};
const observed = [
  {...fact, meal_id:'01', meal_name:'Манты', stockout_observation:{
    unserved_portions:7, stockout_time:'12:35', replenished_time:'13:00', recorded_interval_minutes:25}},
  {...fact, meal_id:'02', meal_name:'Плов', stockout_observation:{
    unserved_portions:null, stockout_time:'13:30', replenished_time:null, recorded_interval_minutes:null}},
  {...fact, meal_id:'03', meal_name:'Суп', stockout_observation:{
    unserved_portions:0, stockout_time:null, replenished_time:null, recorded_interval_minutes:null}},
  {...fact, meal_id:'04', meal_name:'Оладьи', stockout:false, stockout_observation:null},
];

for(const lang of ['ru','kk']){
  test('closed day shows counted, zero and unknown stockout evidence only for the selected version in '+lang,async({page})=>{
    await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
    await page.setViewportSize({width:390,height:844});
    const state=fixture('analyst');
    await install(page,state,async(route,request)=>{
      const history={id:'archived-review', target_date:target, version:2};
      if(request.path==='/forecast-review'){
        const current={...day,rows:observed};
        await route.fulfill({json:{...origin,branch_id:day.branch_id,date_from:target,date_to:target,
          days:[current],latest_closed_day:current,rows:observed,
          history:[history,{...history,id:'archive-without-rows',version:1}],summary:{}}});
        return true;
      }
      if(request.path==='/forecast-review/history/'+history.id){
        await route.fulfill({json:{...day,closure_version:1,snapshot:history,
          rows:[{...fact,meal_id:'01',meal_name:'Манты',actual_units:9}]}});
        return true;
      }
      if(request.path==='/forecast-review/history/archive-without-rows'){
        await route.fulfill({json:{...day,closure_version:1,fact_fingerprint:'archive-without-rows'}});
        return true;
      }
      return false;
    });
    await page.goto('/dashboard');
    const review=page.getByTestId('forecast-review');
    await review.locator('summary').filter({hasText:lang==='kk'?'Тағамдар мен кезеңді салыстыру':'Сравнить блюда и период'}).click();
    const section=review.getByRole('region',{name:lang==='kk'?'Тағам таусылған кездегі бақылаулар':'Наблюдения при окончании блюда'});
    const missingTime=lang==='kk'?'Жазылмаған':'Не записано';
    const missingInterval=lang==='kk'?'Белгісіз':'Неизвестно';
    await expect(section.getByRole('row').filter({hasText:'Манты'}).getByRole('cell')).toHaveText(['Манты','11','7','12:35','13:00','25 мин']);
    await expect(section.getByRole('row').filter({hasText:'Плов'}).getByRole('cell')).toHaveText(['Плов','11',lang==='kk'?'Саналмаған':'Не считали','13:30',missingTime,missingInterval]);
    await expect(section.getByRole('row').filter({hasText:'Суп'}).getByRole('cell')).toHaveText(['Суп','11','0',missingTime,missingTime,missingInterval]);
    await expect(section.getByText('Оладьи')).toHaveCount(0);
    const versions=review.getByRole('combobox',{name:lang==='kk'?'Сверка нұсқасы':'Версия сверки'});
    await versions.selectOption('archived-review');
    await expect(review.getByText(lang==='kk'?'Жабылу нұсқасы: 1.':'Версия закрытия: 1.',{exact:false})).toBeVisible();
    await expect(section).toHaveCount(0);
    const savedResponse=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/history/archive-without-rows'));
    await versions.selectOption('archive-without-rows');
    await savedResponse;
    await expect(review.getByText(lang==='kk'?'Жабылу нұсқасы: 1.':'Версия закрытия: 1.',{exact:false})).toBeVisible();
    await expect(section).toHaveCount(0);
    await versions.selectOption('');
    await expect(section).toBeVisible();
    expect(state.requests.filter(request=>request.method!=='GET')).toHaveLength(0);
  });
}
