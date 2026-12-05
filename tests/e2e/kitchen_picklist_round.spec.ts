import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const day='2026-01-01';
async function start(page:Page,role='warehouse'){
 const state=fixture(role),version={working:1};
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,state,async(route,request)=>{
  const branch=new URL(route.request().url()).searchParams.get('branch_id');
  if(request.path==='/working-plan'){
   const selected={...origin,id:'selection',production_plan_id:'plan',forecast_id:'forecast',version:version.working,target_date:day};
   await route.fulfill({json:{selection:selected,history:[selected],version:version.working,selection_freshness:'unchanged'}});return true;
  }
  if(request.path!=='/production-plans/plan/picklist')return false;
  const digest='a'.repeat(64);
  const rows=[
   {ingredient_id:'flour',ingredient_name:'Мука',unit:'kg',gross_required:'1.000000001',available_qty:'1.000000001',pick_qty:'1.000000001',short_qty:'0',
    lots:[{lot_id:'LOT',expiry_date:day,on_hand_qty:'1.000000001',pick_qty:'1.000000001'}]},
   {ingredient_id:'oil',ingredient_name:'Масло',unit:'L',gross_required:'3',available_qty:'1.25',pick_qty:'1.25',short_qty:'1.75',
    lots:[{lot_id:'LOT',expiry_date:day,on_hand_qty:'1.25',pick_qty:'1.25'}]},
   {ingredient_id:'rice',ingredient_name:'Рис',unit:'kg',gross_required:'4',available_qty:'0',pick_qty:'0',short_qty:'4',lots:[]},
  ];
  await route.fulfill({json:{...origin,plan_id:'plan',target_date:day,business_today:day,branch_id:branch,checked_at:day+'T04:00:00Z',
   status:'shortage',reason:null,rows,meals:[{meal_id:'meal',portions:10,recipe_version:'v1'}],
   source:{fingerprint:digest,plan_sha256:digest,recipes_sha256:digest,counted_sha256:digest,position_sha256:digest,
    ledger_id:'ledger',journal_version:1,through_sequence:0,anchor_id:null}}});return true;
 });
 await page.goto('/inventory');
 const area=page.getByTestId('warehouse-picklist');
 const open=()=>area.locator('summary').first().click();
 await open();await expect(area.getByRole('table')).toBeVisible();
 return {area,open,state,version};
}

test('сбор партии сохраняет дефицит и точные кг и литры, повторный выбор плана сбрасывает отметки',async({page})=>{
 const {area,open,state,version}=await start(page);
 const flour=area.getByRole('checkbox',{name:'Партия собрана · Мука · LOT'});
 const oil=area.getByRole('checkbox',{name:'Партия собрана · Масло · LOT'});
 const filter=area.getByRole('checkbox',{name:'Только оставшиеся партии и дефицит'});
 await expect(area).toContainText('Осталось взять 1,000000001 кг · 1,25 л');
 await flour.check();await expect(oil).not.toBeChecked();
 await open();await open();await expect(flour).toBeChecked();
 await filter.check();await expect(flour).toHaveCount(0);await expect(area.getByRole('row',{name:/Рис/})).toContainText('Пригодных партий нет');
 await oil.focus();await page.keyboard.press('Space');await expect(filter).toBeFocused();await expect(area).toContainText('Отмечено партий · 2 / 2');
 await expect(area.getByRole('row',{name:/Масло/})).toContainText('1,75 л');
 await filter.uncheck();await flour.uncheck();await expect(area).toContainText('Осталось взять 1,000000001 кг');
 version.working=2;
 await area.getByRole('button',{name:'Обновить остатки'}).click();await expect(oil).not.toBeChecked();
 await expect(area).toContainText('Отмечено партий · 0 / 2');
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('аналитик видит партии и дефицит без отметок о работе на складе',async({page})=>{
 const {area}=await start(page,'analyst');
 await expect(area.getByRole('checkbox')).toHaveCount(0);
 await expect(area.getByRole('row',{name:/Масло/})).toContainText('1,75 л');
});

test('поиск по ингредиенту и партии не скрывает предупреждение о другом дефиците и не теряет отметки',async({page})=>{
 const {area,state}=await start(page),search=area.getByRole('searchbox',{name:'Найти ингредиент или партию'});
 await search.fill('  LOT  ');await expect(area.getByRole('table').locator('tbody tr')).toHaveCount(2);
 await expect(area).toContainText('За фильтром есть дефицит · 1');
 await search.fill('МУКА');await expect(area.getByRole('table').locator('tbody tr')).toHaveCount(1);
 const flour=area.getByRole('checkbox',{name:'Партия собрана · Мука · LOT'});await flour.check();
 await expect(area).toContainText('За фильтром есть дефицит · 2');
 await area.getByRole('checkbox',{name:'Только оставшиеся партии и дефицит'}).check();
 await expect(area).toContainText('По запросу ингредиенты не найдены');await expect(area.getByRole('table')).toHaveCount(0);
 await expect(area).toContainText('За фильтром есть дефицит · 2');
 await area.getByRole('button',{name:'Сбросить поиск'}).click();await expect(search).toBeFocused();
 await expect(area.getByRole('table').locator('tbody tr')).toHaveCount(2);
 await area.getByRole('checkbox',{name:'Только оставшиеся партии и дефицит'}).uncheck();await expect(flour).toBeChecked();
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('телефонный лист позволяет клавиатурой дойти до последней колонки партий',async({page})=>{
 const {area}=await start(page),scroll=area.getByRole('region',{name:'Отбор сырья',exact:true});
 const before=await scroll.evaluate(element=>({width:element.clientWidth,full:element.scrollWidth,left:element.getBoundingClientRect().left,right:element.getBoundingClientRect().right}));
 await page.screenshot({path:'.cache/dec06-picklist-mobile-before.png',fullPage:true});
 expect(before.width).toBeGreaterThan(150);expect(before.full).toBeGreaterThan(before.width);expect(before.left).toBeGreaterThanOrEqual(0);expect(before.right).toBeLessThanOrEqual(391);
 await scroll.focus();await page.keyboard.press('ArrowRight');await expect.poll(()=>scroll.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
 await scroll.evaluate(el=>el.scrollLeft=el.scrollWidth);await expect(area.getByRole('columnheader',{name:'Партия и срок годности'})).toBeInViewport();
 const input=await area.getByRole('searchbox').boundingBox();expect(input!.x+input!.width).toBeLessThanOrEqual(391);
 await page.screenshot({path:'.cache/dec06-picklist-mobile-search.png',fullPage:true});
});

async function deviceWakeLock(page:Page){
 await page.addInitScript(()=>{
  const state={requests:0,releases:0,deny:false,hold:false,resolve:()=>{}};
  (window as any).screenFixture=state;
  Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{request:async()=>{
   state.requests++;
   if(state.deny)throw new Error('Device denied');
   if(state.hold)await new Promise<void>(resolve=>{state.resolve=resolve});
   const sentinel=new EventTarget() as any;
   sentinel.released=false;
   sentinel.release=async()=>{if(!sentinel.released){sentinel.released=true;state.releases++;sentinel.dispatchEvent(new Event('release'))}};
   return sentinel;
  }}});
 });
}

test('cook explicitly keeps a tablet screen awake and folding the sheet releases it',async({page})=>{
 await deviceWakeLock(page);
 const {area,open,state}=await start(page);
 const startButton=()=>area.getByRole('button',{name:'Держать экран включённым',exact:true});
 await startButton().click();await expect(area).toContainText('Экран остаётся включённым');
 await area.getByRole('button',{name:'Разрешить выключение экрана'}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).screenFixture.releases)).toBe(1);
 await startButton().click();await expect(area).toContainText('Экран остаётся включённым');
 await open();
 await expect.poll(()=>page.evaluate(()=>(window as any).screenFixture.releases)).toBe(2);
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('device refusal can be retried and a late wake lock is released after leaving the sheet',async({page})=>{
 await deviceWakeLock(page);const {area,open}=await start(page);
 await page.evaluate(()=>{(window as any).screenFixture.deny=true});
 await area.getByRole('button',{name:'Держать экран включённым'}).click();
 await expect(area).toContainText('Устройство отказало');
 await page.evaluate(()=>{const state=(window as any).screenFixture;state.deny=false;state.hold=true});
 await area.getByRole('button',{name:'Держать экран включённым'}).click();
 await expect(area).toContainText('Ожидаем подтверждение устройства');
 await open();await page.evaluate(()=>(window as any).screenFixture.resolve());
 await expect.poll(()=>page.evaluate(()=>(window as any).screenFixture.releases)).toBe(1);
});

test('returning to the kitchen sheet restores only an explicitly requested screen hold',async({page})=>{
 await deviceWakeLock(page);const {area}=await start(page);
 await area.getByRole('button',{name:'Держать экран включённым'}).click();
 await expect(area).toContainText('Экран остаётся включённым');
 const visibility=async(state:string)=>page.evaluate(state=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,value:state});
  document.dispatchEvent(new Event('visibilitychange'));
 },state);
 await visibility('hidden');
 await expect.poll(()=>page.evaluate(()=>(window as any).screenFixture.releases)).toBe(1);
 await visibility('visible');
 await expect.poll(()=>page.evaluate(()=>(window as any).screenFixture.requests)).toBe(2);
 await expect(area).toContainText('Экран остаётся включённым');
 await area.getByRole('button',{name:'Разрешить выключение экрана'}).click();
 await visibility('hidden');await visibility('visible');
 expect(await page.evaluate(()=>(window as any).screenFixture.requests)).toBe(2);
});
