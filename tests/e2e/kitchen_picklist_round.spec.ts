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
