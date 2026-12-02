import {expect, test, type Page} from '@playwright/test';
import {fixture, install, origin} from './stockLedgerFixture';

function day(date:string, offering:string, stockout:boolean|null, start:string|null=null, end:string|null=null){
  const row={date,meal_id:'test-meal',meal_name:'Манты',offering_status:offering,
    fact_status:offering==='not_offered'?'not_offered':'closed',stockout,stockout_time:start,replenished_time:end};
  return {...origin,branch_id:'B-1',date,closure_status:'closed',closure_version:2,forecast_kind:'none',
    matched_observations:0,missing_observations:0,exclusion_reasons:[],rows:[row]};
}

type EvidenceProblem='source'|'missing-date'|'foreign-day'|'impossible-date'|'timezone';

async function open(page:Page, problem?:EvidenceProblem){
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  const state=fixture('analyst');
  const days=[day('2025-12-27','offered',true,'12:40','13:05'),day('2025-12-28','offered',false),
    day('2025-12-29','offered',true),day('2025-12-30','unknown',false),day('2025-12-31','not_offered',null)];
  if(problem==='missing-date')days.splice(1,1);
  if(problem==='foreign-day')days[0].branch_id='foreign';
  if(problem==='timezone')days[0].timezone='UTC';
  if(problem==='impossible-date'){
    // The quantity of records still matches February 27 through March 1, but March 1 is missing.
    days.splice(0,days.length,...['2025-02-27','2025-02-28','2025-02-30'].map(d=>day(d,'offered',true)));
  }
  await install(page,state,async(route,req)=>{
    if(req.path!=='/forecast-review')return false;
    await route.fulfill({json:{...origin,branch_id:'B-1',date_from:problem==='impossible-date'?'2025-02-27':'2025-12-27',
      date_to:problem==='impossible-date'?'2025-03-01':'2025-12-31',
      source:problem==='source'?{source_id:'different'}:null,days,history:[],summary:{},rows:days.flatMap(d=>d.rows),
      latest_closed_day:days.at(-1)}});
    return true;
  });
  await page.goto('/');
  const review=page.getByTestId('forecast-review');
  await review.getByText(/^Сравнить блюда и период/).click();
  const section=review.locator('details').filter({has:page.locator('summary',{hasText:'К какому часу заканчивалось блюдо?'})}).last();
  await section.locator(':scope > summary').click();
  return {section,state};
}

test('the service manager can change the time locally, including on a narrow screen',async({page})=>{
  await page.setViewportSize({width:390,height:780});
  const {section,state}=await open(page);
  await expect(section).toContainText('13:00 · 1–2 смен из 3.');
  await expect(section).toContainText('Дней без блюда в продаже 1');
  await expect(section).toContainText('Дней без подтверждённых данных 1');
  await expect(section.getByRole('row').filter({hasText:'27.12.2025'})).toContainText('25 мин');
  await expect(section.getByRole('row').filter({hasText:'29.12.2025'})).toContainText('Неизвестно');
  const readCount=state.requests.filter(r=>r.path==='/forecast-review').length;
  await section.getByLabel('К какому времени').fill('12:00');
  await expect(section).toContainText('12:00 · 0–1 смен из 3.');
  await section.getByLabel('К какому времени').fill('');
  await expect(section.getByRole('status')).toHaveText('Выберите время.');
  expect(state.requests.filter(r=>r.method!=='GET'||r.path==='/forecast-review')).toHaveLength(readCount);
});

for(const flaw of ['source','missing-date','foreign-day','impossible-date','timezone'] as const){
  test(`inconsistent ${flaw} cannot render even a zero-frequency estimate`,async({page})=>{
    const {section}=await open(page,flaw);
    await expect(section.getByRole('status')).toHaveText('Данные периода и источника не подтверждены.');
    await expect(section.getByLabel('К какому времени')).toHaveCount(0);
    await expect(section.locator('table')).toHaveCount(0);
  });
}
