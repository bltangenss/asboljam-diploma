import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

async function setup(page:Page,lang:'kk'|'ru'='ru'){
 const stock=fixture('manager');
 const state={version:0,closed:false,lines:[] as any[],bad:false,hang:false,
  board:{branch_id:'B-1',target_date:'2026-01-01',business_today:'2026-01-01',...origin,plan_freshness:'unchanged',
   selection:{id:'selection-2',version:2,production_plan_id:'plan-2',plan_name:'План обеда'},write_allowed:true,blocked_reason:null as string|null,
   rows:[{meal_id:'M-1',meal_name:'Сорпа',planned_portions:12,state:'ready',revision:2,actor_id:'stock-user',recorded_at:'2026-01-01T07:00:00Z'},
    {meal_id:'M-2',meal_name:'Лағман',planned_portions:8,state:'waiting',revision:0,actor_id:null,recorded_at:null}],
   previous_rows:[{meal_id:'M-1',meal_name:'Сорпа',planned_portions:10,state:'ready',revision:2,actor_id:'stock-user',recorded_at:'2026-01-01T06:00:00Z',
    selection_id:'selection-1',selection_version:1,production_plan_id:'plan-1'}]}};
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 await install(page,stock,async(route,req)=>{
  if(req.path==='/cooking-queue'){
   if(state.hang)return true;
   await route.fulfill({json:{...state.board,...(state.bad?{branch_id:'B-2'}:{})}});return true;
  }
  if(req.path!=='/day-close')return false;
  if(req.method==='PUT'){state.lines=req.body.lines;state.version++}
  const meals=[['M-1','Сорпа'],['M-2','Лағман']];
  await route.fulfill({json:{branch_id:'B-1',business_date:'2026-01-01',default_date:'2026-01-01',data_origin:'SYNTHETIC',closable:true,
   status:state.closed?'closed':state.version?'draft':'none',version:state.version,is_open:1,
   plan_reference:{selection_id:'selection-2',selection_version:2,production_plan_id:'plan-2',plan_name:'План обеда',freshness:'unchanged',reason:null},
   meals:meals.map(([meal_id,meal_name])=>({meal_id,meal_name,base_price_kzt:'2000',reference:{planned_portions:meal_id==='M-1'?12:8},
    entry:state.lines.find(row=>row.meal_id===meal_id)||null})),completeness:{complete:false},batch_ids:[]}});
  return true;
 });
 await page.goto('/day-close');
 await expect(page.getByTestId('day-close-cooking')).toBeVisible();
 return {state,stock,panel:page.getByTestId('day-close-cooking'),meal:page.locator('[data-menu-meal="M-1"]')};
}

for(const lang of ['kk','ru'] as const)test('cooking marks help review manually measured portions without filling facts '+lang,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {panel,meal,stock,state}=await setup(page,lang),w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 expect(stock.requests.filter(r=>r.path==='/cooking-queue')).toHaveLength(0);
 await meal.getByRole('button',{name:w('Сатылды','Продавалось'),exact:true}).click();
 await meal.getByRole('checkbox',{name:w('Дайындау мен қалдықты есепке алу','Учитывать приготовление и остатки')}).check();
 const actual=meal.getByLabel(w('Бүгін дайындалды','Приготовлено за день'),{exact:true});
 await expect(actual).toHaveValue('');
 await panel.locator('summary').first().click();
 const row=panel.getByRole('row').filter({hasText:'Сорпа'});
 await expect(row).toContainText(w('Өлшенбеген','Не измерено'));
 await expect(row).toContainText(w('Дайын','Готово'));
 await expect(actual).toHaveValue('');
 await actual.fill('15');
 await expect(row).toContainText(w('3 артық','На 3 больше'));
 await panel.getByText(w('Алдыңғы жоспарлардағы белгілер','Отметки по прежним планам'),{exact:false}).click();
 await expect(panel.locator('li')).toContainText(w('10 жоспарлы порция','10 порц. по плану'));
 await expect(panel).toContainText(w('әлі сақталмаған мәндер','ещё не сохранённые'));
 await page.getByRole('button',{name:w('Сақтау','Сохранить'),exact:true}).click();
 await expect.poll(()=>state.lines[0]?.kitchen?.prepared_portions).toBe(15);
 expect(state.lines[0].kitchen.opening_portions).toBeNull();
 expect(stock.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/day-close']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

test('an unverified or failed reference never blocks manual kitchen accounting',async({page})=>{
 const {panel,meal,state}=await setup(page);
 await meal.getByRole('button',{name:'Продавалось',exact:true}).click();
 await meal.getByRole('checkbox',{name:'Учитывать приготовление и остатки'}).check();
 await meal.getByLabel('Приготовлено за день',{exact:true}).fill('0');
 state.bad=true;
 await panel.locator('summary').first().click();
 await expect(panel).toContainText('Отметки готовки не загрузились');
 await expect(panel.getByRole('table')).toHaveCount(0);
 await expect(meal.getByLabel('Приготовлено за день',{exact:true})).toHaveValue('0');
 state.bad=false;
 await panel.getByRole('button',{name:'Обновить отметки готовки'}).click();
 await expect(panel.getByRole('row').filter({hasText:'Сорпа'})).toContainText('На 12 меньше');
});

test('на телефоне с клавиатуры доступны крайняя колонка и прежняя готовка с длинным кодом',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {panel,state}=await setup(page);
 const meal_id='KZ2026QYZYLORDA'+'0'.repeat(42)+'01',meal_name='Бауырдақ из говядины с молодым картофелем';
 Object.assign(state.board.rows[0],{meal_id,meal_name});
 Object.assign(state.board.previous_rows[0],{meal_id,meal_name});
 await panel.locator('summary').first().focus();await page.keyboard.press('Enter');
 const region=panel.getByRole('region',{name:'План и введённые приготовленные порции'});
 await expect(region).toHaveAccessibleDescription(/Прокрутите таблицу по горизонтали/);
 await page.keyboard.press('Tab');await expect(panel.getByRole('button',{name:'Обновить отметки готовки'})).toBeFocused();
 await page.keyboard.press('Tab');await expect(region).toBeFocused();
 for(let i=0;i<12;i++)await page.keyboard.press('ArrowRight');
 const last=panel.getByRole('columnheader',{name:'К плану'});
 await expect.poll(()=>last.evaluate(el=>{
  const rect=el.getBoundingClientRect(),viewport=el.closest('[role=region]')!.getBoundingClientRect();
  return rect.left>=viewport.left&&rect.right<=Math.min(viewport.right+1,window.innerWidth);
 })).toBe(true);
 await page.keyboard.press('Tab');await expect(panel.locator('summary').last()).toBeFocused();await page.keyboard.press('Space');
 const historic=panel.getByRole('listitem');await expect(historic).toContainText(meal_id);
 expect(await historic.evaluate(el=>el.getBoundingClientRect().right<=innerWidth&&el.scrollWidth<=el.clientWidth+1)).toBe(true);
});

test('closed-day freshness is checked independently of the closed status',async({page})=>{
 const {panel,state}=await setup(page);
 state.board.write_allowed=false;state.board.blocked_reason='day_closed';state.board.plan_freshness='changed';
 await panel.locator('summary').first().click();
 await expect(panel).toContainText('Основание плана не подтверждено');
 await expect(panel.getByRole('table')).toHaveCount(0);
 await panel.getByText('Отметки по прежним планам',{exact:false}).click();
 await expect(panel.locator('li')).toContainText('10 порц. по плану');
});

test('a new working selection is identified without rewriting the entered fact',async({page})=>{
 const {panel,meal,state}=await setup(page);
 await meal.getByRole('button',{name:'Продавалось',exact:true}).click();
 await meal.getByRole('checkbox',{name:'Учитывать приготовление и остатки'}).check();
 await meal.getByLabel('Приготовлено за день',{exact:true}).fill('15');
 state.board.selection={id:'selection-3',version:3,production_plan_id:'plan-3',plan_name:'Уточнённый обед'};
 state.board.rows[0].planned_portions=14;
 await panel.locator('summary').first().click();
 await expect(panel).toContainText('После открытия формы рабочий план изменился');
 await expect(panel.getByRole('row').filter({hasText:'Сорпа'})).toContainText('На 1 больше');
 await expect(meal.getByLabel('Приготовлено за день',{exact:true})).toHaveValue('15');
});

test('a hanging cooking reference times out and can be retried',async({page})=>{
 await page.addInitScript(()=>{
  const timeout=window.setTimeout.bind(window);
  window.setTimeout=((handler:TimerHandler,ms?:number,...args:unknown[])=>timeout(handler,ms===30000?250:ms,...args)) as typeof window.setTimeout;
 });
 const {panel,state}=await setup(page);state.hang=true;
 await panel.locator('summary').first().click();
 await expect(panel).toContainText('Отметки готовки не загрузились');
 state.hang=false;
 await panel.getByRole('button',{name:'Обновить отметки готовки'}).click();
 await expect(panel.getByRole('table')).toBeVisible();
});
