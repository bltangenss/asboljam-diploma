import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

async function enter(page:Page,invalid=false){
 const state=fixture('analyst'),comparisons:boolean[]=[];
 await install(page,state,async(route,r)=>{
  if(r.path==='/cash-day'){await route.fulfill({json:{...origin,branch_id:'B-1',business_date:'2026-01-01',status:'missing',version:0,report:null,write_allowed:false}});return true}
  if(r.path!=='/cash-days')return false;
  const u=new URL(route.request().url()),start=u.searchParams.get('date_from')!,end=u.searchParams.get('date_to')!,enabled=u.searchParams.has('compare_weekdays');comparisons.push(enabled);
  const stamp=Date.parse(start+'T00:00:00Z'),day=(offset:number)=>new Date(stamp+86400000*offset).toISOString().slice(0,10),len=1+(Date.parse(end)-stamp)/86400000;
  const days=Array.from({length:len},(_,i)=>({business_date:day(i),status:'missing',version:0,report:null})),offset=7*Math.ceil(len/7);
  const comparison={method:'paired_weekdays_v1',shift_days:offset,previous_date_from:day(-offset),previous_date_to:day(len-1-offset),matched_days:0,current_totals:null,previous_totals:null,change:null,
   pairs:days.map((d,i)=>({current_date:d.business_date,previous_date:day(i-offset+(invalid?1:0)),status:'uncovered',current_status:'missing',previous_status:'missing'}))};
  await route.fulfill({json:{...origin,branch_id:'B-1',date_from:start,date_to:end,currency:'KZT',total_days:len,reported_days:0,observed_totals:null,uncovered_dates:days.map(d=>d.business_date),days,...(enabled?{comparison}:{})}});return true;
 });
 await page.goto('/sales');const box=page.getByTestId('cash-day');await box.locator(':scope>summary').click();
 await box.getByText('Кезең бойынша касса',{exact:true}).click();await expect(box).toContainText('Бұл кезеңге касса есебі жоқ.');
 return {box,comparisons};
}
test('Синтетический кабинет считает только по действующим парам; пользователь сам включает сравнение',async({page})=>{
 const {box,comparisons}=await enter(page);expect(comparisons).not.toContain(true);
 await box.getByLabel('Аптаның сәйкес күндерін салыстыру').check();const area=box.getByTestId('cash-day-comparison');
 await expect(area).toContainText('7 жұптың 0 жұбы алынды.');await expect(area).toContainText('Өзгеріс белгісіз.');
 await area.locator('summary').click();await expect(area.getByTestId('cash-weekday-pairs').locator('tbody tr')).toHaveCount(7);
 await expect(area.getByTestId('cash-weekday-pairs').locator('tbody tr').last()).toContainText('25.12.2025');await expect(area.getByTestId('cash-weekday-values')).toHaveCount(0);
 await box.getByLabel('Аптаның сәйкес күндерін салыстыру').uncheck();await expect(area).toHaveCount(0);expect(comparisons).toContain(true);
});
test('Искажённый день сравнения не отображается даже при подходящих итогах',async({page})=>{
 const {box}=await enter(page,true);await box.getByLabel('Аптаның сәйкес күндерін салыстыру').check();
 await expect(box.getByRole('alert')).toContainText('Күндер жұбын салыстыруды тексеру мүмкін болмады.');await expect(box.getByTestId('cash-weekday-values')).toHaveCount(0);
});
