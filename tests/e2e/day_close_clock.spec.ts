import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

async function setup(page:Page,{lang='ru',mode='REAL',day='2026-12-05',zone='Asia/Qyzylorda'}:{lang?:'kk'|'ru';mode?:string;day?:string;zone?:string}={}){
 const state=fixture('manager'),saved={version:1,lines:[{meal_id:'M-1',state:'sold',units_sold:0,available_portions:0,
  stockout_flag:null as number|null,stockout_time:null as string|null,replenished_time:null as string|null,promo:0,price_kzt:'2000'}]};
 await page.clock.setFixedTime(new Date('2026-12-05T18:30:00Z'));
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 await install(page,state,async(route,req)=>{
  if(req.path==='/settings'){
   const source=mode==='REAL'?{source_id:'clock-browser',mapping_version:'1',branch_id:'B-1',purpose:'acceptance_test',version:1}:null;
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Clock fixture',timezone:zone,currency:'KZT',status:'active',
    data_policy:mode==='REAL'?'real_only':'synthetic_only',provenance:'test'},onboarding:{branch_count:1},
    data_context:{version:1,mode:mode==='REAL'?'real_business':'synthetic_fixed',data_origin:mode,usage_mode:mode==='REAL'?'TEST':'DEMO',
     timezone:zone,currency:'KZT',branch_id:'B-1',history_start:mode==='REAL'?'2026-09-01':'2025-09-01',
     history_end:mode==='REAL'?'2026-12-04':'2025-12-31',forecast_origin:mode==='REAL'?'2026-12-04':'2025-12-31',
     target_date:mode==='REAL'?'2026-12-05':'2026-01-01',inventory_date:mode==='REAL'?'2026-12-05':'2026-01-01',
     inventory_dates:[mode==='REAL'?'2026-12-05':'2026-01-01'],dates_editable:mode==='REAL',
     operations_enabled:true,business_date:mode==='REAL'?'2026-12-05':null,source}}});return true;
  }
  if(req.path!=='/day-close')return false;
  if(req.method==='PUT'){saved.lines=req.body.lines;saved.version++}
  await route.fulfill({json:{branch_id:'B-1',business_date:day,default_date:day,data_origin:mode,status:'draft',is_open:1,
   version:saved.version,closable:true,meals:[{meal_id:'M-1',meal_name:'Сорпа',base_price_kzt:'2000',reference:{},entry:saved.lines[0]}],
   completeness:{complete:false},batch_ids:[]}});return true;
 });
 await page.goto('/day-close');
 const meal=page.locator('[data-menu-meal="M-1"]'),kk=lang==='kk';
 await meal.getByRole('group',{name:kk?'Бітіп қалды ма?':'Закончилось?',exact:true}).getByRole('button',{name:kk?'Иә':'Да',exact:true}).click();
 return {state,saved,meal};
}

for(const lang of ['kk','ru'] as const)test('current stockout and refill times use the branch timezone and explicit clicks '+lang,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {meal,state,saved}=await setup(page,{lang}),w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const start=meal.getByLabel(w('Қашан бітті','Когда закончилось'),{exact:true});
 const end=meal.getByLabel(w('Қайта толтырылды','Пополнили'),{exact:true});
 await expect(start).toHaveValue('');await expect(end).toHaveValue('');
 await meal.getByRole('button',{name:w('Қазір бітті','Закончилось сейчас')+' · 23:30',exact:true}).click();
 await expect(start).toHaveValue('23:30');
 await expect(meal.getByRole('button',{name:new RegExp(w('Қазір бітті','Закончилось сейчас'))})).toHaveCount(0);
 await page.clock.setFixedTime(new Date('2026-12-05T18:33:00Z'));
 await meal.getByRole('button',{name:new RegExp(w('Қазір толықтырылды','Пополнили сейчас'))}).click();
 await expect(end).toHaveValue('23:33');
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
 await page.getByRole('button',{name:w('Сақтау','Сохранить'),exact:true}).click();
 await expect.poll(()=>saved.lines[0].replenished_time).toBe('23:33');
 expect(saved.lines[0].stockout_time).toBe('23:30');
 expect(state.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/day-close']);
});

test('device midnight cannot silently write a time into yesterday’s form',async({page})=>{
 const {meal}=await setup(page);
 const button=meal.getByRole('button',{name:'Закончилось сейчас · 23:30',exact:true});
 await expect(button).toBeVisible();
 await page.clock.setFixedTime(new Date('2026-12-05T19:00:01Z'));
 await button.click();
 await expect(meal.getByLabel('Когда закончилось',{exact:true})).toHaveValue('');
 await expect(button).toHaveCount(0);
});

for(const options of [{mode:'SYNTHETIC',day:'2026-01-01'},{day:'2026-12-04'},{zone:'Invalid/Zone'}])test('manual time stays available without a valid current shift '+JSON.stringify(options),async({page})=>{
 const {meal}=await setup(page,options);
 await expect(meal.getByRole('button',{name:/сейчас/})).toHaveCount(0);
 await meal.getByLabel('Когда закончилось',{exact:true}).fill('12:30');
 await expect(meal.getByLabel('Когда закончилось',{exact:true})).toHaveValue('12:30');
});
