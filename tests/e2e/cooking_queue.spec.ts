import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const day='2026-01-01';
const row={meal_id:'meal',meal_name:'Сорпа',planned_portions:12,state:'waiting',revision:0,actor_id:null as string|null,recorded_at:null as string|null};
const old={...row,planned_portions:10,state:'ready',revision:2,actor_id:'first-cook',recorded_at:'2026-01-01T05:00:00Z',
 selection_id:'old',selection_version:1,production_plan_id:'old-plan'};
async function setup(page:Page,{role='manager',kk=false,previous=false,behaviour='ok'}={}){
 const state=fixture(role),write=['admin','manager'].includes(role);
 const board={...origin,branch_id:'B-1',target_date:day,business_today:day,write_allowed:write,blocked_reason:write?null:'read_only',plan_freshness:'unchanged',
  selection:{id:'selection',version:2,production_plan_id:'plan',plan_name:'Обед'},rows:[{...row}],previous_rows:previous?[old]:[]};
 const receipts=new Map<string,object>(),posts:{body:any;key:string|undefined}[]=[];
 const control:{onRead?:(route:import('@playwright/test').Route)=>Promise<void>}={};
 let reads=0;
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),kk?'kk':'ru');
 await install(page,state,async(route,req)=>{
  if(req.path==='/cooking-queue'){
   reads++;if(control.onRead)await control.onRead(route);else await route.fulfill({json:board});return true;
  }
  if(req.path!=='/cooking-queue/transitions')return false;
  posts.push({body:req.body,key:req.key});expect(req.key).toBeTruthy();const key=req.key!;
  if(receipts.has(key)){await route.fulfill({json:receipts.get(key),status:201});return true}
  const b=req.body,r=board.rows[0];
  if(behaviour==='conflict'){
   board.selection={...board.selection,id:'replacement',version:3};board.rows[0]={...row,planned_portions:23};
   await route.fulfill({json:{detail:{code:'COOKING_SELECTION_CHANGED'}},status:409});return true;
  }
  expect(b).toMatchObject({branch_id:'B-1',target_date:day,meal_id:r.meal_id,expected_revision:r.revision,expected_working_version:2,selection_id:'selection'});
  const receipt={branch_id:b.branch_id,target_date:day,meal_id:r.meal_id,previous_state:r.state,state:b.state,revision:r.revision+1,
   actor_id:'stock-user',recorded_at:'2026-01-01T08:15:00Z',acknowledge_previous:b.acknowledge_previous??false,
   reason:b.reason??null,selection_id:b.selection_id,selection_version:2,production_plan_id:'plan'};
  receipts.set(key,receipt);Object.assign(r,{state:b.state,revision:receipt.revision,actor_id:receipt.actor_id,recorded_at:receipt.recorded_at});
  if(behaviour==='lost'){await route.abort('failed');return true}
  await route.fulfill({json:receipt,status:201});return true;
 });
 await page.goto('/cooking');
 const area=page.getByTestId('cooking-queue');await expect(area).toContainText('Обед');
 return {area,state,posts,board,control,reads:()=>reads};
}
test('сохраняет статусы и явный возврат с причиной, на телефоне не обрезает действия',async({page})=>{
 const {area,posts,state}=await setup(page);
 await area.getByRole('button',{name:'Начать готовить'}).click();await expect(area).toContainText('Статус сохранён · В работе');
 await area.getByRole('button',{name:'Отметить готовым'}).click();await expect(area).toContainText('Статус сохранён · Готово');
 await area.getByRole('button',{name:'Вернуть в работу'}).click();
 const confirm=area.getByRole('button',{name:'Подтвердить изменение'});
 await expect(confirm).toBeDisabled();await area.getByLabel('Причина').fill('Ошибочная отметка');await confirm.click();
 await expect(area).toContainText('Статус сохранён · В работе');
 expect(posts.map(x=>x.body.state)).toEqual(['in_progress','ready','in_progress']);
 expect(posts[2].body.reason).toBe('Ошибочная отметка');expect(new Set(posts.map(x=>x.key)).size).toBe(3);
 expect(state.requests.filter(req=>req.method!=='GET').every(req=>req.path==='/cooking-queue/transitions')).toBe(true);
 expect(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
test('после смены плана повторный старт требует сверку и причину, черновик защищён',async({page})=>{
 const {area,posts}=await setup(page,{previous:true});
 await expect(area).toContainText('Готовка по предыдущим планам');await expect(area).toContainText('10 порц. по плану');
 await area.getByRole('button',{name:'Начать готовить'}).click();await area.getByLabel('Причина').fill('Кухня проверила остаток');
 await expect(area.getByRole('button',{name:'Подтвердить изменение'})).toBeDisabled();
 await page.getByRole('navigation',{name:'Навигация раздела'}).getByRole('link',{name:'Сегодня'}).click();
 await page.getByRole('button',{name:'Остаться на странице'}).click();
 await area.getByRole('checkbox',{name:/Проверил отметки/}).check();await area.getByRole('button',{name:'Подтвердить изменение'}).click();
 await expect(area).toContainText('Статус сохранён · В работе');expect(posts).toHaveLength(1);
 expect(posts[0].body).toMatchObject({acknowledge_previous:true,reason:'Кухня проверила остаток',expected_revision:0});
});
test('повтор после потери ответа отправляет тот же ключ, тело и только одно изменение',async({page})=>{
 const {area,posts,board}=await setup(page,{behaviour:'lost'});
 await area.getByRole('button',{name:'Начать готовить'}).click();await expect(area).toContainText('Результат сохранения неизвестен');
 await page.getByRole('navigation',{name:'Навигация раздела'}).getByRole('link',{name:'Сегодня'}).click();
 await expect(page.getByRole('button',{name:'Отменить изменения и перейти'})).toHaveCount(0);
 await page.getByRole('button',{name:'Остаться на странице'}).click();
 await area.getByRole('button',{name:'Проверить сохранение'}).click();await expect(area).toContainText('Статус сохранён · В работе');
 expect(posts).toHaveLength(2);expect(posts[0]).toEqual(posts[1]);expect(board.rows[0].revision).toBe(1);
});
test('конфликт выбора открывает свежий план без повторного старта',async({page})=>{
 const {area,posts}=await setup(page,{behaviour:'conflict'});
 await area.getByRole('button',{name:'Начать готовить'}).click();await expect(area).toContainText('Проверьте обновлённую очередь');
 await expect(area).toContainText('23 порц.');expect(posts).toHaveLength(1);
});
test('одноимённые блюда в текущем и предыдущем вариантах различаются исходным кодом',async({page})=>{
 const {area,board,posts}=await setup(page);
 board.rows[0]={...row,meal_id:'0007'};
 board.rows.push({...row,meal_id:'7'}, {...row,meal_id:'side',meal_name:'Салат'});
 board.previous_rows=[{...old,meal_id:'7'}];
 await area.getByRole('button',{name:'Обновить очередь'}).click();
 await expect(area.getByText('Сорпа · код 7',{exact:true})).toBeVisible();
 await expect(area.getByText('Сорпа · код 7 · 12 порц.',{exact:true})).toBeVisible();
 await expect(area.getByText('Салат · 12 порц.',{exact:true})).toBeVisible();
 const dish=area.getByRole('listitem').filter({has:page.getByText('Сорпа · код 0007 · 12 порц.',{exact:true})});
 await dish.getByRole('button',{name:'Начать готовить'}).click();
 await expect(area).toContainText('Статус сохранён · В работе');expect(posts[0].body.meal_id).toBe('0007');
});
test('фильтр показывает остающиеся блюда по статусу, при смене плана открывает весь новый список',async({page})=>{
 const {area,board}=await setup(page);
 board.rows.push({...row,meal_id:'second',meal_name:'Плов'});await area.getByRole('button',{name:'Обновить очередь'}).click();
 const filter=area.getByRole('combobox',{name:'Статус блюда'});
 await filter.selectOption('waiting');await area.getByRole('listitem').filter({hasText:'Сорпа'}).getByRole('button',{name:'Начать готовить'}).click();
 await expect(area.getByRole('listitem')).toHaveCount(1);await expect(area.getByRole('listitem')).toContainText('Плов');
 await filter.selectOption('ready');await expect(area).toContainText('Блюд с таким статусом пока нет.');
 board.selection={...board.selection,id:'replace',version:3};await area.getByRole('button',{name:'Обновить очередь'}).click();
 await expect(filter).toHaveValue('all');await expect(area.getByRole('listitem')).toHaveCount(2);
});
test('қоймадағы қызметкер өз филиалының кезегін көре алады, тек басқарушы күйді өзгертеді',async({page})=>{
 const {area,board,posts}=await setup(page,{role:'warehouse',kk:true});
 await expect(area).toContainText('Күйді басқарушы немесе әкімші өзгертеді');await expect(area.getByRole('button',{name:'Дайындауды бастау'})).toHaveCount(0);
 board.branch_id='B-2';await area.getByRole('button',{name:'Кезекті жаңарту'}).click();await expect(area).toContainText('Кезек деректері расталмады.');
 await expect(area).not.toContainText('Сорпа');expect(posts).toHaveLength(0);
});
test('на закрытой смене отдельно показывает изменённое основание плана и исключает противоречивое право записи',async({page})=>{
 const {area,board,posts}=await setup(page);
 Object.assign(board,{write_allowed:false,blocked_reason:'day_closed',plan_freshness:'changed'});
 const refresh=area.getByRole('button',{name:'Обновить очередь'});
 await refresh.click();await expect(area).toContainText('Смена закрыта.');
 await expect(area).toContainText('Основание рабочего плана изменилось.');
 await expect(area.getByRole('button',{name:'Начать готовить'})).toHaveCount(0);
 board.plan_freshness='unknown';await refresh.click();
 await expect(area).toContainText('Для сравнения нужно подтвердить основание рабочего плана.');
 await expect(area).not.toContainText('Основание рабочего плана изменилось.');
 Object.assign(board,{write_allowed:true,blocked_reason:null});await refresh.click();
 await expect(area).toContainText('Не удалось подтвердить данные очереди.');
 expect(posts).toHaveLength(0);
});
test('медленное чтение помечает старую доску и ограничено таймаутом, затем доступна повторная проверка',async({page})=>{
 await page.clock.install();
 const {area,control,reads}=await setup(page);
 await expect(area).toContainText('Последняя проверка очереди');
 let release!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve});
 control.onRead=async route=>{await wait;await route.abort().catch(()=>{})};
 await area.getByRole('button',{name:'Обновить очередь'}).click();
 await expect.poll(reads).toBe(2);
 await expect(area).toContainText('Ниже показаны статусы на момент предыдущей проверки.');
 await expect(area.getByRole('button',{name:'Начать готовить'})).toBeDisabled();
 await page.clock.fastForward(31000);
 await expect(area).toContainText('Не удалось подтвердить данные очереди.');
 await expect(area).not.toContainText('Сорпа');release();delete control.onRead;
 await area.getByRole('button',{name:'Обновить очередь'}).click();await expect(area.getByRole('button',{name:'Начать готовить'})).toBeEnabled();
});
test('после восстановления связи и ошибки чтения причина остаётся до проверки и доступна отмена устаревшего черновика',async({page})=>{
 const {area,board,posts,control}=await setup(page,{previous:true});
 await area.getByRole('button',{name:'Начать готовить'}).click();await area.getByLabel('Причина').fill('Проверили первую партию');
 await area.getByRole('checkbox',{name:/Проверил отметки/}).check();
 await page.context().setOffline(true);await expect(area).toContainText('Нет связи.');
 control.onRead=async route=>{await route.fulfill({status:503,json:{}})};
 await page.context().setOffline(false);await expect(area).toContainText('Исходный статус для исправления не подтверждён');
 await expect(area.getByRole('button',{name:'Подтвердить изменение'})).toHaveCount(0);
 delete control.onRead;await area.getByRole('button',{name:'Обновить очередь'}).click();
 await expect(area.getByLabel('Причина')).toHaveValue('Проверили первую партию');await expect(area.getByRole('checkbox',{name:/Проверил отметки/})).toBeChecked();
 await page.context().setOffline(true);await expect(area).toContainText('Нет связи.');
 board.selection={...board.selection,id:'newest',version:3};
 await page.context().setOffline(false);await expect(area.getByRole('button',{name:'Отменить черновик'})).toBeEnabled();
 await area.getByRole('button',{name:'Отменить черновик'}).click();
 await expect(area.getByRole('button',{name:'Начать готовить'})).toBeEnabled();expect(posts).toHaveLength(0);
});

test('поиск очереди учитывает имя и исходный код, сохраняет общие статусы и прежние отметки',async({page})=>{
 const {area,board,posts}=await setup(page,{previous:true});
 board.rows[0]={...row,meal_id:'0007',meal_name:'Сорпа   с лапшой'};
 board.rows.push({...row,meal_id:'7',meal_name:'Сорпа',state:'ready',revision:1,actor_id:'cook',recorded_at:'2026-01-01T05:30:00Z'},
  {...row,meal_id:'side',meal_name:'Салат'});
 await area.getByRole('button',{name:'Обновить очередь'}).click();
 const search=area.getByRole('searchbox',{name:'Название или код блюда в очереди'});
 const current=area.locator('section').filter({has:page.getByRole('heading',{name:'Блюда текущего плана',exact:true})});
 await search.fill('СОРПА ０００７');
 await expect(current.getByRole('listitem')).toHaveCount(1);
 await expect(current.getByRole('listitem')).toContainText('Сорпа с лапшой');
 await expect(current).toContainText('Показано блюд · 1 / 3');
 await expect(current).toContainText('За фильтром есть ещё не готовые блюда · 1');
 await expect(area).toContainText('Готовка по предыдущим планам');
 await expect(current.locator('.cooking-plan-counts')).toHaveText('Во всём плане: Ожидает · 2В работе · 0Готово · 1');
 await area.getByRole('combobox',{name:'Статус блюда'}).selectOption('ready');
 await expect(current.getByRole('listitem')).toHaveCount(0);await expect(current).toContainText('Блюд по этому запросу нет.');
 await expect(current).toContainText('За фильтром есть ещё не готовые блюда · 2');
 await current.getByRole('button',{name:'Показать все блюда'}).click();
 await expect(search).toHaveValue('');await expect(current.getByRole('listitem')).toHaveCount(3);
 await expect(current.getByText(/За фильтром есть/)).toHaveCount(0);expect(posts).toHaveLength(0);
});

test('поиск блокируется на время исправления и сбрасывается при выборе другого плана',async({page})=>{
 const {area,board,posts}=await setup(page,{previous:true});
 board.rows.push({...row,meal_id:'side',meal_name:'Салат'});await area.getByRole('button',{name:'Обновить очередь'}).click();
 const search=area.getByRole('searchbox',{name:'Название или код блюда в очереди'});
 await search.fill('meal');await area.getByRole('button',{name:'Начать готовить'}).click();
 await area.getByLabel('Причина').fill('Проверяем старую готовку');await expect(search).toBeDisabled();
 await expect(area.getByRole('button',{name:'Показать все блюда'})).toBeDisabled();
 await area.getByRole('button',{name:'Отмена',exact:true}).click();await expect(search).toBeEnabled();
 await expect(search).toHaveValue('meal');
 board.selection={...board.selection,id:'new-selection',version:3};
 await area.getByRole('button',{name:'Обновить очередь'}).click();await expect(search).toHaveValue('');
 await expect(area.getByRole('button',{name:'Начать готовить'})).toHaveCount(2);expect(posts).toHaveLength(0);
});

test('қойма қызметкері телефонда кодпен іздеп, жалпы дайын емес тағамдарды көреді',async({page})=>{
 const {area,board,posts}=await setup(page,{role:'warehouse',kk:true});
 board.rows.push({...row,meal_id:'side',meal_name:'Салат'});await area.getByRole('button',{name:'Кезекті жаңарту'}).click();
 const search=area.getByRole('searchbox',{name:'Кезектегі тағамның атауы не коды'});await search.fill('side');
 await expect(area).toContainText('Сүзгіден тыс әлі дайын емес тағамдар · 1');
 await expect(search).toBeVisible();await expect(area.getByRole('button',{name:'Дайындауды бастау'})).toHaveCount(0);
 expect(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 const box=await search.boundingBox();expect(box!.width).toBeGreaterThan(180);expect(box!.x+box!.width).toBeLessThanOrEqual(390);
 await search.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
 const visible=await search.boundingBox();expect(visible!.y).toBeGreaterThan(65);expect(visible!.y+visible!.height).toBeLessThan(775);
 await page.screenshot({path:'.cache/cooking-search-phone-dec06.png'});
 expect(posts).toHaveLength(0);
});
