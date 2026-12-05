import {test,expect,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

type Booking={id:string;reference:string;branch_id:string;service_date:string;lines:{meal_id:string;portions:number}[];status:string;version:number;cancellation_reason?:string};
async function setup(page:Page,{role='manager',lost=false,retryRead=false,real=false,closed=false}={}){
 const requests:{key:string|undefined;body:any;path:string}[]=[];
 const agendaStarts:string[]=[];
 const records:Booking[]=[],receipts=new Map<string,Booking>();
 let interrupted=false,failRead=false;
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,fixture(role),async(route,req)=>{
  const url=new URL(route.request().url()),branch=url.searchParams.get('branch_id')||'B-1';
  if(real&&req.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Source fixture',timezone:'Asia/Almaty',currency:'KZT',status:'active',data_policy:'real_only'},onboarding:{branch_count:2},
    data_context:{version:1,mode:'real_operational',...origin,data_origin:'REAL',usage_mode:'TEST',branch_id:branch,history_start:null,history_end:null,forecast_origin:null,target_date:null,inventory_date:null,inventory_dates:[],dates_editable:true,operations_enabled:true,business_date:'2026-12-02'}}});return true;
  }
  if(req.path==='/stock/catalog'){await route.fulfill({json:{meals:[{meal_id:'01',meal_name:'Плов'},{meal_id:'002',meal_name:'Самса'}]}});return true}
  if(req.path==='/meal-reservations/agenda'){
   const start=url.searchParams.get('start_date')!;
   agendaStarts.push(start);
   const end=new Date(start+'T00:00:00Z');end.setUTCDate(end.getUTCDate()+6);
   const endDate=end.toISOString().slice(0,10);
   const counts=new Map<string,{service_date:string;confirmed_orders:number;confirmed_portions:number}>();
   for(const doc of records.filter(r=>r.branch_id===branch&&r.service_date>=start&&r.service_date<=endDate&&r.status==='confirmed')){
    const row=counts.get(doc.service_date)??{service_date:doc.service_date,confirmed_orders:0,confirmed_portions:0};
    row.confirmed_orders++;row.confirmed_portions+=doc.lines.reduce((sum,line)=>sum+line.portions,0);counts.set(doc.service_date,row);
   }
   await route.fulfill({json:{branch_id:branch,data_origin:'REAL',usage_mode:'TEST',start_date:start,end_date:endDate,
    days:[...counts.values()].sort((a,b)=>a.service_date.localeCompare(b.service_date))}});return true;
  }
  if(req.path==='/meal-reservations'&&req.method==='GET'){
   if(failRead){failRead=false;await route.fulfill({status:503,json:{}});return true}
   const day=url.searchParams.get('service_date'),items=records.filter(doc=>doc.branch_id===branch&&doc.service_date===day);
   const sums=new Map<string,number>();
   for(const doc of items.filter(doc=>doc.status==='confirmed'))for(const row of doc.lines)sums.set(row.meal_id,(sums.get(row.meal_id)||0)+row.portions);
   await route.fulfill({json:{...origin,...(real?{data_origin:'REAL',usage_mode:'TEST'}:{}),branch_id:branch,service_date:day,day_closed:closed,write_allowed:!closed&&['manager','admin'].includes(role),
    items,confirmed_portions:Array.from(sums,([meal_id,portions])=>({meal_id,portions}))}});return true;
  }
  if(req.path.startsWith('/meal-reservations')&&req.method==='POST'){
   requests.push(req);let doc=receipts.get(req.key!);
   if(!doc){
    if(req.path.endsWith('/cancel')){
     const current=records.find(r=>r.id===req.path.split('/')[2])!;
     Object.assign(current,{status:'cancelled',version:2,cancellation_reason:req.body.reason});doc={...current};
    }else{doc={id:'booking-'+(records.length+1),...req.body,status:'confirmed',version:1};records.push(doc!)}
    receipts.set(req.key!,doc!);
   }
   if(lost&&!interrupted){interrupted=true;await route.abort('failed');return true}
   if(retryRead)failRead=true;
   await route.fulfill({status:req.path.endsWith('/cancel')?200:201,json:doc});return true;
  }
  return false;
 });
 return {requests,records,agendaStarts};
}
async function start(page:Page){
 await page.goto('/forecasts');
 await page.getByRole('link',{name:'Банкеты и заказы'}).click();
 await expect(page.getByRole('heading',{name:'Банкеты и заказы'})).toBeVisible();
 await page.getByRole('button',{name:'Добавить заказ',exact:true}).click();
 await page.getByLabel('Код заказа').fill('BQT-01');
 await page.getByRole('combobox',{name:'Блюдо 1',exact:true}).selectOption('01');
 await page.getByLabel('Количество порций 1').fill('12');
}
test('a manager confirms two meals without a forecast and cancels with a reason',async({page})=>{
 const {records,requests}=await setup(page);await start(page);
 await page.getByRole('button',{name:'Добавить блюдо',exact:true}).click();
 await page.getByRole('combobox',{name:'Блюдо 2',exact:true}).selectOption('002');await page.getByLabel('Количество порций 2').fill('24');
 await page.getByRole('button',{name:'Подтвердить заказ',exact:true}).click();
 await expect(page.getByText('Заказ подтверждён')).toBeVisible();
 await expect(page.locator('.reservation-totals')).toContainText('Самса24');
 expect(records[0].lines).toEqual([{meal_id:'01',portions:12},{meal_id:'002',portions:24}]);
 await page.getByRole('button',{name:'Отменить заказ · BQT-01'}).click();
 await expect(page.getByRole('button',{name:'Подтвердить отмену'})).toBeDisabled();
 await page.getByLabel('Причина отмены').fill('Мероприятие перенесено');
 await page.getByRole('button',{name:'Подтвердить отмену'}).click();
 await expect(page.getByText('На эту дату подтверждённых порций пока нет.')).toBeVisible();
 await expect(page.getByText('Мероприятие перенесено')).toBeVisible();
 expect(requests[1].body).toMatchObject({expected_version:1,branch_id:'B-1'});
});
test('unconfirmed network result freezes original payload and a retry restores the same receipt',async({page})=>{
 const {records,requests}=await setup(page,{lost:true,retryRead:true});await start(page);
 await page.getByRole('button',{name:'Подтвердить заказ',exact:true}).click();
 await expect(page.getByLabel('Код заказа')).toBeDisabled();
 await page.getByRole('link',{name:'Прогноз и приготовление'}).click();
 await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('button',{name:'Отменить изменения и перейти'})).toHaveCount(0);
 await page.getByRole('button',{name:'Остаться на странице'}).click();
 await page.getByRole('button',{name:'Проверить результат повторно'}).click();
 await expect(page.getByText('Заказ подтверждён')).toBeVisible();
 await expect(page.getByText('Не удалось загрузить заказы на этот день.')).toBeVisible();
 expect(requests).toHaveLength(2);expect(requests[0].key).toBeTruthy();expect(requests[1].key).toBe(requests[0].key);
 expect(requests[1].body).toEqual(requests[0].body);expect(records).toHaveLength(1);
 await page.getByRole('alert').getByRole('button').click();await expect(page.locator('.reservation-totals')).toContainText('Плов12');
});
test('service date transition offers to keep or discard an unsaved reservation',async({page})=>{
 await setup(page,{real:true});await start(page);
 await page.getByLabel('Дата обслуживания').fill('2026-12-05');
 await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('button',{name:'Остаться на странице'}).click();
 await expect(page.getByLabel('Дата обслуживания')).toHaveValue('2026-12-02');
 await expect(page.getByLabel('Код заказа')).toHaveValue('BQT-01');
 await page.getByLabel('Дата обслуживания').fill('2026-12-05');
 await page.getByRole('button',{name:'Отменить изменения и перейти'}).click();
 await expect(page.getByLabel('Дата обслуживания')).toHaveValue('2026-12-05');
 await expect(page.getByRole('heading',{name:'Новый заказ'})).toHaveCount(0);
});
test('warehouse reads the selected day without reservation mutations',async({page})=>{
 const {requests}=await setup(page,{role:'warehouse',closed:true});await page.goto('/meal-reservations');
 await expect(page.getByText('День закрыт. Заказы доступны для просмотра.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Добавить заказ'})).toHaveCount(0);expect(requests).toEqual([]);
});
test('a dated link from cooking opens its service date and invalid dates use the business day',async({page})=>{
 await setup(page,{real:true});
 await page.goto('/meal-reservations?date=2026-12-23');
 await expect(page.getByLabel('Дата обслуживания')).toHaveValue('2026-12-23');
 await page.goto('/meal-reservations?date=2026-02-30');
 await expect(page.getByLabel('Дата обслуживания')).toHaveValue('2026-12-02');
});
test('agenda opens a booked day and shows where each confirmed portion goes',async({page})=>{
 const {requests,records,agendaStarts}=await setup(page,{real:true});
 const entry={branch_id:'B-1',service_date:'2026-12-06',status:'confirmed',version:1};
 records.push({...entry,id:'a',reference:'TOI-A',lines:[{meal_id:'01',portions:10},{meal_id:'002',portions:2}]},
  {...entry,id:'b',reference:'TOI-B',lines:[{meal_id:'01',portions:3}]},
  {...entry,id:'x',reference:'NO-SERVICE',status:'cancelled',version:2,lines:[{meal_id:'01',portions:90}]});
 await page.goto('/meal-reservations');
 await expect(page.getByText('На эту дату подтверждённых порций пока нет.')).toBeVisible();
 expect(agendaStarts).toEqual([]);
 await page.getByText('Заказы на 7 дней',{exact:true}).click();
 await expect(page.getByText('Заказов 2 · Порций 15',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Открыть день 06.12.2026'}).click();
 await expect(page.getByLabel('Дата обслуживания')).toHaveValue('2026-12-06');
 const meal=page.locator('.reservation-totals details').filter({has:page.getByLabel('Плов · 13 · По заказам')});
 await meal.locator('summary').click();
 await expect(meal.getByText('TOI-A · 10 порц.')).toBeVisible();
 await expect(meal.getByText('TOI-B · 3 порц.')).toBeVisible();
 await expect(meal.getByText('NO-SERVICE',{exact:false})).toHaveCount(0);
 expect(agendaStarts).toEqual(['2026-12-02']);
 expect(requests).toEqual([]);
});
test('a mismatched branch cannot appear as an empty or actionable booking week',async({page})=>{
 await setup(page,{real:true});
 await page.route('**/api/v1/meal-reservations/agenda?*',route=>route.fulfill({json:{branch_id:'other',
  data_origin:'REAL',usage_mode:'TEST',start_date:'2026-12-02',end_date:'2026-12-08',
  days:[{service_date:'2026-12-06',confirmed_orders:1,confirmed_portions:25}]}}),{times:1});
 await page.goto('/meal-reservations');
 await page.getByText('Заказы на 7 дней',{exact:true}).click();
 const calendar=page.locator('details').filter({has:page.getByText('Заказы на 7 дней',{exact:true})});
 await expect(calendar.getByText('Не удалось загрузить календарь заказов.',{exact:false})).toBeVisible();
 await expect(calendar.getByRole('button',{name:'Открыть день 06.12.2026'})).toHaveCount(0);
 await calendar.getByRole('alert').getByRole('button').click();
 await expect(calendar.getByText('В этом периоде нет подтверждённых заказов.')).toBeVisible();
});
