import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const savedSource={source_id:'sample-order-counts',mapping_version:'v1',branch_id:'B-1',purpose:'test_fixture',version:1};
const source={...origin,data_origin:'REAL',usage_mode:'TEST',source:savedSource};
const dishes=[{meal_id:'001',meal_name:'Сорпа',point_forecast:4.5},{meal_id:'1',meal_name:'Көже',point_forecast:3}];
type Options={kk?:boolean;past?:boolean;changedSource?:boolean;pauseFirst?:Promise<void>};

async function scenario(page:Page,options:Options={}){
 const id='dated-portions',target=options.past?'2026-01-01':'2026-01-04',originDay=options.past?'2025-12-31':'2026-01-03';
 const today='2026-01-02',calls:URLSearchParams[]=[],state=fixture('manager');
 const control={mode:'valid'};
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),options.kk?'kk':'ru');
 await install(page,state,async(route,req)=>{
  const q=new URL(route.request().url()).searchParams;
  if(req.path==='/settings'){
   const branch=q.get('branch_id')||'B-1';
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Точки',timezone:source.timezone,currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:2},data_context:{...source,source:{...savedSource,branch_id:branch,mapping_version:options.changedSource?'v2':'v1'},
     version:1,branch_id:branch,mode:'real_business',operations_enabled:true,business_date:today,forecast_origin:originDay,target_date:target,inventory_date:today,inventory_dates:[today],dates_editable:true}}});return true;
  }
  if(req.path==='/forecasts/'+id){
   await route.fulfill({json:{...source,id,branch_id:'B-1',model:'seasonal_naive_7',input_freshness:'unchanged',
    origin:originDay,target_date:target,predictions:dishes,metrics:[],metadata:{},execution_context:{...source,branch_id:'B-1',organization_id:'stock-fixture',origin:originDay,target_date:target}}});return true;
  }
  if(req.path==='/meals'){await route.fulfill({json:{items:dishes,total:dishes.length}});return true}
  if(req.path!=='/kitchen-losses/unserved')return false;
  calls.push(q);
  if(options.pauseFirst&&calls.length===1)await options.pauseFirst;
  if(control.mode==='denied'){await route.fulfill({status:403,json:{detail:{code:'BRANCH_FORBIDDEN'}}});return true}
  const empty=control.mode==='empty'||control.mode==='no-shifts';
  const dish=q.get('meal_id'),counts=empty?[]:control.mode==='known-zero'?[0]:dish==='001'?[7,0,null]:[null];
  const known=counts.filter((n):n is number=>n!==null),zeros=known.filter(n=>n===0).length;
  const end=q.get('date_to')!,observations=counts.map((unserved_portions,i)=>({unserved_portions,closure_version:2,
   ...(control.mode==='archived-sales'?{units_sold:[2,9,10][i]}:{}),
   ...(dish==='001'&&i===0?{stockout_time:'13:30',replenished_time:'13:55',recorded_interval_minutes:25}:
    dish==='001'&&i===1?{stockout_time:'23:50',replenished_time:'00:10',recorded_interval_minutes:null}:
    dish==='001'?{replenished_time:'17:15',stockout_time:null,recorded_interval_minutes:null}:{}),
   business_date:new Date(Date.parse(end)-i*86400000).toISOString().slice(0,10)}));
  const facts={counted_cases:known.length,zero_cases:zeros,unknown_cases:counts.length-known.length,
   unserved_from_counted:known.length?known.reduce((x,y)=>x+y,0):null};
  const closed=control.mode==='no-shifts'?0:4;
  await route.fulfill({json:{...source,branch_id:control.mode==='wrong-branch'?'B-2':'B-1',date_from:q.get('date_from'),date_to:end,
   before_plan_date:control.mode==='wrong-plan'?'2026-01-05':target,meal_id:control.mode==='wrong-meal'?'0001':dish,
   source:control.mode==='wrong-mapping'?{...savedSource,mapping_version:'v3'}:savedSource,cursor:0,limit:1,next_cursor:null,total_meals:empty?0:1,
   totals:{cases:counts.length,...facts},coverage:{calendar_days:28,closed_service_days:closed,closed_without_service_days:0,draft_days:0,missing_days:28-closed,excluded_closed_days:0,distinct_stockout_days:counts.length},
   meals:empty?[]:[{meal_id:control.mode==='wrong-detail'?'1':dish,meal_name:'Из меню',stockout_days:counts.length,...facts,observations}]}});return true;
 });
 await page.goto('/forecasts/'+id);
 const area=page.getByTestId('production-planning'),button=(name:string)=>area.getByRole('button',{name:(options.kk?'Қонақтарға берілмеген порциялар':'Не выдано гостям')+' · '+name});
 await expect(button('Сорпа')).toBeVisible();expect(calls).toHaveLength(0);
 return {area,button,calls,state,control,dialog:page.getByRole('dialog')};
}

for(const kk of [true,false])test('dated unserved counts preserve a manually entered portion count on phone '+(kk?'kk':'ru'),async({page})=>{
 const {area,button,calls,state,dialog}=await scenario(page,{kk,past:kk});
 const portions=area.getByRole('spinbutton',{name:(kk?'Дайындау':'Приготовить')+' · Сорпа'});
 await portions.fill('13');await button('Сорпа').click();
 await expect(dialog).toContainText((kk?'Саналған жағдайларда берілмеген порциялар':'Не выдано порций по подсчитанным случаям')+' · 7');
 await expect(dialog).toContainText((kk?'Нөл порция тіркелді':'Записали ноль порций')+' · 1');
 await expect(dialog).toContainText((kk?'Порция саналмады':'Не считали порции')+' · 1');
 expect(calls.map(q=>Object.fromEntries(q))).toEqual([{branch_id:'B-1',meal_id:'001',before_plan_date:kk?'2026-01-01':'2026-01-04',
  date_from:kk?'2025-12-04':'2025-12-06',date_to:kk?'2025-12-31':'2026-01-02',cursor:'0',limit:'1'}]);
 expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().right<=window.innerWidth)).toBe(true);
 await dialog.getByText(kk?'Күндер бойынша уақыт белгілері':'Отметки времени по дням').click();
 const entries=dialog.getByRole('listitem');
 await expect(entries.nth(0)).toContainText(kk?'Екі белгі арасы · 25 мин':'Между отметками · 25 мин');
 await expect(entries.nth(1)).toContainText('23:50');await expect(entries.nth(1)).toContainText('00:10');
 await expect(entries.nth(1)).toContainText(kk?'Бір күн ішіндегі уақыт аралығын анықтау мүмкін емес':'Интервал в пределах одного дня определить нельзя');
 await expect(entries.nth(2)).toContainText(kk?'Тағам таусылды · уақыты белгісіз':'Закончилось · время неизвестно');await expect(entries.nth(2)).toContainText('17:15');
 await page.keyboard.press('Escape');await expect(button('Сорпа')).toBeFocused();await expect(portions).toHaveValue('13');await button('Көже').click();
 await expect(dialog).toContainText(kk?'саны белгісіз':'количество неизвестно');expect(calls[1].get('meal_id')).toBe('1');
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('scope, access error, no reports and no cases remain distinct in the same editor',async({page})=>{
 const {button,control,dialog}=await scenario(page);
 for(const mode of ['wrong-branch','wrong-plan','wrong-meal','wrong-detail','wrong-mapping','denied','empty','no-shifts','known-zero']){
  control.mode=mode;await button('Сорпа').click();
  if(mode==='denied')await expect(dialog.getByRole('alert')).toContainText('Нет доступа к закрытым сменам');
  else if(mode==='empty')await expect(dialog).toContainText('В охваченных сменах нет отметок');
  else if(mode==='no-shifts')await expect(dialog).toContainText('За этот период нет подтверждённых закрытых смен с обслуживанием');
  else if(mode==='known-zero')await expect(dialog).toContainText('Не выдано порций по подсчитанным случаям · 0');
  else await expect(dialog.getByRole('alert')).toContainText('Не удалось подтвердить сведения');
  await dialog.getByRole('button',{name:'Закрыть'}).click();
 }
});

test('a delayed earlier dish and a superseded forecast source cannot populate the current dialog',async({page})=>{
 let release!:()=>void;
 const {button,dialog,calls}=await scenario(page,{pauseFirst:new Promise<void>(resolve=>{release=resolve})});
 await button('Сорпа').click();await expect.poll(()=>calls.length).toBe(1);await page.keyboard.press('Escape');
 await button('Көже').click();await expect(dialog).toContainText('количество неизвестно');
 release();await expect(dialog).toContainText('Көже · 1');await expect(dialog).not.toContainText('случаям · 7');
 await page.unrouteAll({behavior:'wait'});
 const stale=await scenario(page,{changedSource:true});await stale.button('Сорпа').click();
 await expect(stale.dialog.getByRole('alert')).toContainText('Не удалось подтвердить дату плана или источник');expect(stale.calls).toHaveLength(0);
});

test('manual portions compare only with recorded requests and preserve missing counts',async({page})=>{
 const {area,button,control,dialog}=await scenario(page);
 control.mode='archived-sales';
 const portions=area.getByRole('spinbutton',{name:'Приготовить · Сорпа'});
 await portions.fill('8');
 await button('Сорпа').click();
 const check=dialog.getByRole('region',{name:'Сравнение плана со сменами'});
 await expect(check.getByRole('listitem')).toHaveText([
  /продали 2 · не выдали 7 · не хватило бы как минимум 1 порц\./,
  /продали 9 · не выдали 0 · не хватило бы как минимум 1 порц\./,
  /продали 10 · невыданные не считали · не хватило бы как минимум 2 порц\./,
 ]);
 await dialog.getByRole('button',{name:'Закрыть'}).click();
 await portions.fill('10');
 await button('Сорпа').click();
 await expect(check).toContainText('зарегистрированные запросы укладывались в это количество');
 await expect(check.getByRole('listitem')).toHaveCount(0);
});
