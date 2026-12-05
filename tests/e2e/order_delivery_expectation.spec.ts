import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

type Expectation={state:'unmarked'|'stopped'|'resumed';version:number;actor_id:string|null;recorded_at:string|null;business_date:string|null;reason:string|null};
const zero:Expectation={state:'unmarked',version:0,actor_id:null,recorded_at:null,business_date:null,reason:null};
const date='2026-01-01',basis='c'.repeat(64);
const order={plan_id:'PLAN-A',plan_version:2,supplier_id:'S-1',supplier_name:'Мельница',target_date:date};
const direct='/inventory?task=orders&branch_id=B-1&receipt_plan=PLAN-A&receipt_version=2&receipt_supplier=S-1';
const panel=(page:Page)=>page.getByTestId('delivery-expectation');

async function mount(page:Page,opts:{role?:string;lang?:string;stopped?:boolean;fault?:'lost'|'lostThenDenied'|'conflict';legacy?:boolean;badBasis?:boolean;
 covered?:boolean;unknownDecision?:boolean;realDay?:string}={}){
 const state=fixture(opts.role||'manager'),posts:{body:any;key:string|undefined;csrf:string|undefined}[]=[];
 let decision:Expectation=opts.stopped?{state:'stopped',version:1,actor_id:'previous-manager',business_date:date,
  recorded_at:'2026-01-01T10:20:00+05:00',reason:'Довоза не будет'}:{...zero};
 let fail=opts.fault,denyNextRetry=false;
 const source=opts.realDay?{...origin,data_origin:'REAL',usage_mode:'TEST',
  source:{source_id:'delivery-ops',mapping_version:'v1',branch_id:'B-1',purpose:'test_fixture',version:1}}:origin;
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),opts.lang||'ru');
 await install(page,state,async(route,r)=>{
  const url=new URL(route.request().url());
  if(opts.realDay&&r.path==='/settings'){
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Stockroom',timezone:source.timezone,currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:1},data_context:{...source,branch_id:'B-1',mode:'real_business',version:1,operations_enabled:true,
     business_date:opts.realDay,target_date:opts.realDay,history_start:'2025-01-01',history_end:date,forecast_origin:date,
     inventory_date:date,inventory_dates:[date],dates_editable:true}}});return true;
  }
  if(r.path==='/stock/order-receipt-register'){
   await route.fulfill({json:{branch_id:'B-1',as_of:date,date_from:'2025-12-26',days:7,public_context:origin,
    coverage:{complete:true,limit_reached:false,unverified_plans:0,unverified_orders:0},
    items:[{...order,status:'partial',active_receipt_count:1,reversed_receipt_count:0,ordered_line_count:1,open_line_count:1,
     extra_line_count:0,remaining:{kg:'2.000000001',L:'0'},...(!opts.legacy&&{expectation:decision})}]}});
   return true;
  }
  if(r.path==='/stock/order-reconciliation'){
   const asOf=url.searchParams.get('as_of'),canChange=['admin','manager'].includes(state.role);
   await route.fulfill({json:{branch_id:'B-1',as_of:asOf,order,public_context:source,
    rows:[{ingredient_id:'I-1',unit:'kg',extra_item:false,ordered_qty:'3',received_qty:opts.covered?'3':'0.999999999',
     short_qty:opts.covered?'0':'2.000000001',excess_qty:'0'}],
    receipts:[{movement_id:'m',source_reference:'INV-1',business_date:date,status:'active'}],
    totals:{actual_cost_kzt:null,known_cost_kzt:'0',unpriced_line_count:1},
    ...(!opts.legacy&&{expectation:opts.unknownDecision?null:decision,
     expectation_action:{can_change:canChange,basis:canChange?(opts.badBasis?'invalid':basis):null}})}});
   return true;
  }
  if(r.path!=='/stock/order-expectation')return false;
  posts.push({body:r.body,key:r.key,csrf:route.request().headers()['x-csrf-token']});
  if(denyNextRetry){denyNextRetry=false;await route.fulfill({status:403,json:{detail:{code:'FORBIDDEN'}}});return true}
  if(fail==='conflict'){fail=undefined;await route.fulfill({status:409,json:{detail:{code:'STOCK_EXPECTATION_BASIS_CHANGED'}}});return true}
  if(posts.length===1||posts.at(-2)?.key!==r.key){
   decision={state:r.body.state,version:decision.version+1,actor_id:'stock-user',business_date:date,
    recorded_at:'2026-01-01T13:00:00+05:00',reason:r.body.reason};
  }
  if(fail==='lost'||fail==='lostThenDenied'){denyNextRetry=fail==='lostThenDenied';fail=undefined;await route.abort('connectionreset');return true}
  await route.fulfill({status:201,json:{branch_id:'B-1',order,expectation:decision}});return true;
 });
 await page.goto(direct);
 return {state,posts};
}

test('manager records stop and resume without treating missing stock as received',async({page})=>{
 const {state,posts}=await mount(page);
 const decision=panel(page);await expect(decision).toContainText('Решение об ожидании ещё не записано');
 await decision.getByRole('button',{name:'Больше не ждём поставку'}).click();
 const save=decision.getByRole('button',{name:/Сохранить решение/});
 await expect(save).toBeDisabled();
 await decision.getByRole('textbox',{name:'Причина решения'}).fill('Поставщик подтвердил отмену остатка');
 await expect(page.getByRole('button',{name:'Вернуться к списку заявок'})).toBeDisabled();
 await save.click();
 await expect(decision).toContainText('Поставку больше не ждём');
 await expect(decision).toContainText('Поставщик подтвердил отмену остатка');
 await expect(page.getByTestId('order-reconciliation-lines')).toContainText('2.000000001');
 expect(posts[0].body).toEqual({branch_id:'B-1',as_of:date,plan_id:order.plan_id,plan_version:2,supplier_id:'S-1',
  expected_version:0,expected_basis:basis,state:'stopped',reason:'Поставщик подтвердил отмену остатка'});
 expect(posts[0].key).toBeTruthy();expect(posts[0].csrf).toBeTruthy();
 await page.getByRole('button',{name:'Вернуться к списку заявок'}).click();
 const register=page.getByTestId('stock-order-register');
 await expect(register.getByRole('row').filter({hasText:'Мельница'})).toHaveCount(0);
 await register.getByLabel('Показать').selectOption('stopped');
 const row=register.getByRole('row').filter({hasText:'Мельница'});
 await expect(row).toContainText('2,000000001');await expect(row).toContainText('Больше не ждём');
 await row.getByRole('button').click();
 await expect(page.getByTestId('attach-stock-order')).toBeEnabled();
 await decision.getByRole('button',{name:'Снова ждём поставку'}).click();
 await decision.getByRole('textbox',{name:'Причина решения'}).fill('Поставщик согласовал довоз завтра');
 await decision.getByRole('button',{name:/Сохранить решение/}).click();
 await expect(decision).toContainText('Поставщик согласовал довоз завтра');
 expect(posts[1].body.expected_version).toBe(1);expect(posts[1].key).not.toEqual(posts[0].key);
 expect(state.movements).toHaveLength(0);
});

test('uncertain decision retries the identical payload and key',async({page})=>{
 const {posts}=await mount(page,{fault:'lost'});
 const decision=panel(page);
 await decision.getByRole('button',{name:'Больше не ждём поставку'}).click();
 await decision.getByLabel('Причина решения').fill('Довоза не будет');
 await decision.getByRole('button',{name:/Сохранить решение/}).click();
 await expect(decision.getByRole('alert')).toContainText('Ответ о сохранении не получен');
 await expect(decision.getByRole('textbox')).toHaveJSProperty('readOnly',true);
 await decision.getByRole('button',{name:'Повторить запрос'}).click();
 await expect(decision).toContainText('Поставку больше не ждём');
 await expect(decision.getByRole('textbox')).toHaveCount(0);
 expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);
});

test('потерянный ответ и временный 403 сохраняют единственный неизвестный запрос до восстановления доступа',async({page})=>{
 const {posts}=await mount(page,{fault:'lostThenDenied'});
 const decision=panel(page);
 await decision.getByRole('button',{name:'Больше не ждём поставку'}).click();
 await decision.getByLabel('Причина решения').fill('Поставщик отменил остаток');
 await decision.getByRole('button',{name:/Сохранить решение/}).click();
 const retry=decision.getByRole('button',{name:'Повторить запрос'});
 await expect(retry).toBeEnabled();
 const refusal=page.waitForResponse(r=>r.url().endsWith('/stock/order-expectation')&&r.status()===403);
 await retry.click();await refusal;
 await expect(decision.getByRole('alert')).toContainText('Ответ о сохранении не получен');
 await expect(retry).toBeEnabled();
 await expect(page.getByRole('button',{name:'Вернуться к списку заявок'})).toBeDisabled();
 await retry.click();await expect(decision).toContainText('Поставку больше не ждём');
 expect(posts).toHaveLength(3);expect(posts[1]).toEqual(posts[0]);expect(posts[2]).toEqual(posts[0]);
});

test('changed receipt basis requires fresh reconciliation before recording a new decision',async({page})=>{
 const {posts}=await mount(page,{fault:'conflict'});
 const decision=panel(page);
 await decision.getByRole('button',{name:'Больше не ждём поставку'}).click();
 await decision.getByLabel('Причина решения').fill('Не подтверждено');
 await decision.getByRole('button',{name:/Сохранить решение/}).click();
 await expect(decision.getByRole('alert')).toContainText('Обновите сверку');
 await expect(decision.getByRole('button',{name:/Сохранить решение/})).toHaveCount(0);
 await decision.getByRole('button',{name:'Обновить сверку'}).click();
 await expect(decision.getByRole('button',{name:'Больше не ждём поставку'})).toBeEnabled();
 expect(posts).toHaveLength(1);
});

test('warehouse can receive a late delivery on a stopped order, and cannot write a management decision',async({page})=>{
 const {posts}=await mount(page,{role:'warehouse',lang:'kk',stopped:true});
 await expect(panel(page)).toContainText('Довоза не будет');
 await expect(panel(page).getByRole('button')).toHaveCount(0);
 await page.getByTestId('attach-stock-order').click();
 await expect(page.getByTestId('attached-stock-order')).toContainText('PLAN-A');
 expect(posts).toHaveLength(0);
});

test('при полном покрытии решение остаётся в истории без новой команды даже при ошибочном can_change',async({page})=>{
 const {posts}=await mount(page,{covered:true,stopped:true});
 await expect(panel(page)).toContainText('Довоза не будет');
 await expect(panel(page).getByRole('button')).toHaveCount(0);
 await expect(page.getByTestId('attach-stock-order')).toBeEnabled();
 expect(posts).toHaveLength(0);
});

test('прошлый бизнес-день доступен для просмотра без права менять ожидание задним числом',async({page})=>{
 const {posts}=await mount(page,{realDay:'2026-01-02',stopped:true});
 const decision=panel(page);
 await expect(decision.getByRole('button',{name:'Снова ждём поставку'})).toBeVisible();
 await page.getByLabel(/Сверить на дату/).fill(date);
 await expect(decision).toContainText('Довоза не будет');
 await expect(decision.getByRole('button',{name:'Снова ждём поставку'})).toHaveCount(0);
 await expect(page.getByTestId('order-reconciliation-lines')).toContainText('2.000000001');
 expect(posts).toHaveLength(0);
});

for(const support of ['legacy','badBasis','unknownDecision'] as const){
 test('unsupported '+support+' decision stays read-only',async({page})=>{
  await mount(page,{[support]:true});
  await expect(page.getByTestId('order-reconciliation-lines')).toContainText('2.000000001');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
 });
}
