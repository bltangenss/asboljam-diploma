import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const day='2026-01-01';
function closed(){
 const sale=(meal_id:string,n:number)=>({meal_id,state:'sold',units_sold:n,available_portions:n,stockout_flag:1,promo:0,price_kzt:'14800.99'});
 const meal=(id:string,entry:object)=>({meal_id:id,meal_name:'Сорпа',reference:{planned_portions:98765},base_price_kzt:'98765.88',entry,
  recorded:{meal_id:id,units_sold:78456}});
 return {branch_id:'B-1',business_date:day,default_date:day,data_origin:'SYNTHETIC',status:'closed',version:3,is_open:1,
  menu_basis:'closure_lines',closed_at:'2026-01-01T14:10:00Z',closed_by:'shift@example.invalid',completeness:{complete:true},batch_ids:[],
  meals:[meal('01',{...sale('01',13),stockout_time:'13:30',replenished_time:'13:50',unserved_portions:0,
   kitchen:{opening_portions:0,prepared_portions:17,leftover_portions:3,waste_portions:1,waste_reason:'expired',staff_portions:0,other_out_portions:0}}),
  meal('1',sale('1',0)),meal('2',{meal_id:'2',state:'not_offered'})]};
}
async function setup(page:Page,data:ReturnType<typeof closed>,kk=false,manual=false){
 const stock=fixture('manager');
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(({lang,deny})=>{
  localStorage.setItem('asboljam-language',lang);
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async (text:string)=>{
   if(deny)throw new Error('clipboard unavailable');
   document.documentElement.dataset.copiedHandoff=text;
  }}});
 },{lang:kk?'kk':'ru',deny:manual});
 await install(page,stock,async(route,request)=>{
  if(data.data_origin==='REAL'&&request.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Day handoff fixture',timezone:'Asia/Almaty',currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:2},data_context:{version:1,mode:'real_operational',data_origin:'REAL',usage_mode:'TEST',timezone:'Asia/Almaty',currency:'KZT',
    branch_id:'B-1',business_date:day,operations_enabled:true,dates_editable:true,target_date:day,inventory_date:day,inventory_dates:[day],source:null}}});return true;
  }
  if(request.path!=='/day-close')return false;
  await route.fulfill({json:data});return true;
 });
 await page.goto('/day-close?date='+day);
 const handoff=page.getByTestId('day-close-handoff');
 return {handoff,stock};
}
test('копирует только сохранённые факты закрытой смены по исходным кодам блюд',async({page})=>{
 const {handoff,stock}=await setup(page,closed());
 await handoff.getByText('Передать смену',{exact:true}).click();
 const field=handoff.getByRole('textbox',{name:'Сводка закрытой смены'}),message=await field.inputValue();
 for(const part of ['Branch one [B-1]','01.01.2026','Версия закрытия · 3','Источник данных · SYNTHETIC','Текущий режим рабочего пространства · DEMO',
  'Смену закрыл(а) · shift@example.invalid','14:10:00','Сорпа [01] · продано 13','приготовлено 17 · остаток на конец 3 · списано 1',
  'Закончилось · 13:30 · пополнили 13:50 · запросили, но не выдали · 0','Сорпа [1] · продано 0','Приготовление, остаток и списание не измеряли.',
  'Закончилось · время неизвестно · запросили, но не выдали · не считали','Сорпа [2] · не предлагалось'])expect(message).toContain(part);
 for(const forbidden of ['14800','98765','78456','выручка'])expect(message).not.toContain(forbidden);
 expect(await page.locator('html').getAttribute('data-copied-handoff')).toBeNull();
 await handoff.getByRole('button',{name:'Скопировать сводку'}).click();await expect(handoff.getByRole('status')).toHaveText('Сводка скопирована.');
 await expect(page.locator('html')).toHaveAttribute('data-copied-handoff',message);
 expect(await handoff.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(stock.requests.every(req=>req.method==='GET')).toBe(true);
});
test('мұрағатта мәзір жоқ болса сандарды қоспайды, ал көшіру рұқсаты жоқта мәтінді белгілейді',async({page})=>{
 const data=closed();data.menu_basis='unavailable';
 const {handoff}=await setup(page,data,true,true);
 await handoff.getByText('Ауысымды тапсыру',{exact:true}).click();
 const field=handoff.getByRole('textbox',{name:'Жабылған ауысымның қорытындысы'}),message=await field.inputValue();
 expect(message).toContain('Мұрағаттағы мәзір мен тағамдар бойынша сатылым расталмаған.');
 expect(message).not.toMatch(/Сорпа|сатылды 0|дайындалды/);
 await handoff.getByRole('button',{name:'Қорытындыны көшіру'}).click();await expect(handoff.getByRole('status')).toContainText('Мәтін таңдалды.');
 await expect(field).toBeFocused();expect(await field.evaluate(el=>[el.selectionStart,el.selectionEnd])).toEqual([0,message.length]);
});
test('выходной показывает сохранённые нулевые продажи только для подтверждённых строк этой даты',async({page})=>{
 const data=closed();data.is_open=0;data.menu_basis='closure_zero_sales';
 for(const meal of data.meals)Object.assign(meal.recorded,{branch_id:'B-1',date:day,data_origin:'SYNTHETIC',is_open:0,units_sold:0,stockout_flag:0,available_portions:0,promo:0});
 const {handoff}=await setup(page,data);
 await handoff.locator('summary').click();const field=handoff.getByRole('textbox');
 expect(await field.inputValue()).toContain('Сорпа [01] · продано 0');
 Object.assign(data.meals[0].recorded,{date:'2025-12-31'});await page.reload();await handoff.locator('summary').click();
 const damaged=await field.inputValue();expect(damaged).toContain('Состав меню и продажи по блюдам в архиве не подтверждены.');
 expect(damaged).not.toContain('продано 0');
 data.branch_id='B-2';await page.reload();await expect(page.getByRole('heading',{name:'День закрыт'})).toBeVisible();await expect(handoff).toHaveCount(0);
});
test('исторический режим и часовой пояс подтверждает только действующая запись той же версии закрытия',async({page})=>{
 const proof={id:'fixture-seal',organization_id:'stock-fixture',branch_id:'B-1',business_date:day,closure_version:3,active:true,revoked_at:null,
  timezone:'Asia/Almaty',source_context:{data_origin:'REAL',usage_mode:'PILOT'},declared_at_utc:'2026-01-01T14:10:00Z',declared_by:'fixture'};
 const data={...closed(),data_origin:'REAL',finalization:proof};
 const {handoff}=await setup(page,data);
 await handoff.locator('summary').click();const field=handoff.getByRole('textbox');
 const signed=await field.inputValue();expect(signed).toContain('Режим при закрытии · PILOT');expect(signed).toContain('19:10:00 (Asia/Almaty)');
 data.finalization.closure_version=2;await page.reload();await handoff.locator('summary').click();
 const old=await field.inputValue();expect(old).toContain('Текущий режим рабочего пространства · TEST');
 expect(old).not.toContain('PILOT');expect(old).toContain('14:10:00.000Z (UTC)');
});
