import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const org='stock-fixture',branch='B-1',day='2026-01-01',savedId='basis-001',planId='plan-001',path='/procurement/manual-bases';
const seal='f'.repeat(64);
const menu=[{meal_id:'0001',meal_name:'Суп',data_origin:'SYNTHETIC'},{meal_id:'0002',meal_name:'Каша',data_origin:'SYNTHETIC'}];
const input={branch_id:branch,target_date:day,name:'Обед',reason:'Четыре порции',portions:[{meal_id:'0001',portions:4},{meal_id:'0002',portions:0}]};
function preview(body:any=input){
 const rows=body.portions.filter((r:any)=>r.portions>0);
 return {...body,organization_id:org,demand_basis:'manual_portions',portions:body.portions.map((r:any)=>({...r,meal_name:menu.find(m=>m.meal_id===r.meal_id)?.meal_name})),
  public_context:{...origin,version:'manual-procurement-v1',manual_kind:'manual_portions',date_policy:'manual_target',organization_id:org,branch_id:branch,
   target_date:day,inventory_snapshot_date:day},
  requirements:[{ingredient_id:'007',ingredient_name:'Рис',unit:'kg',gross_required:'1.000000001'}],
  recipe_evidence:{versions:Object.fromEntries(body.portions.map((r:any)=>[r.meal_id,'v007'])),dated_fingerprint:'a'.repeat(64),
   version:'recipe-stock-v1',rounding:'ceil_9_decimal_places_after_ingredient_aggregation',
   rows:rows.map((r:any)=>({...r,recipe_version:'v007',ingredient_id:'007',unit:'kg',net_qty_per_portion:'0.2',yield_factor:'0.8'}))},preview_fingerprint:seal};
}
function saved(){
 const p=preview();
 return {...p,id:savedId,version:'manual-basis-v1',actor_id:'manager',created_at:'2025-12-31T20:30:00+00:00',
  public_context:{...p.public_context,as_of_utc:'2025-12-31T20:30:00+00:00',as_of_date:day},input_freshness:'unchanged'};
}
const receipt={id:savedId,organization_id:org,branch_id:branch,target_date:day,demand_basis:'manual_portions',preview_fingerprint:seal};
const destination='/procurement?basis=manual&branch_id='+branch;
async function setup(page:Page,role='manager'){
 const state=fixture(role),ctl={save:[201],queue:[202],stale:false,wrongPreview:false,otherResult:false,saved:0,corrupt:false,recovery:false};
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,state,async(route,r)=>{
  const send=async(json:any,status=200)=>{await route.fulfill({json,status});return true};
  if(r.path==='/meals')return send({...origin,items:menu,total:2,next_cursor:null});
  if(r.path===path+'/preview'){
   const result=preview(r.body);
   if(ctl.wrongPreview)result.portions[0].meal_name='Другой источник';
   return send(result);
  }
  if(r.path===path&&r.method==='POST'){
   const status=ctl.save.shift()??201;ctl.saved=1;
   return status===201?send(receipt,201):send({detail:{code:status===403?'ROLE_FORBIDDEN':status===409?'CONCURRENT_RETRY':'offline'}},status);
  }
  if(r.path===path+'/'+savedId)return send({...saved(),input_freshness:ctl.stale?'changed':'unchanged',
    ...(ctl.corrupt?{public_context:{...saved().public_context,organization_id:'other'}}:{})});
  if(r.path==='/procurement'&&r.method==='POST'){
   const status=ctl.queue.shift()??202;
   return status===202?send({run_id:'run-001',status:'queued'},202):
    status===200?send({run_id:'run-001',status:'unsupported'},200):send({detail:{code:status===403?'ROLE_FORBIDDEN':'MANUAL_PROCUREMENT_CONCURRENT_RETRY'}},status);
  }
  if(r.path==='/runs/run-001')return send({id:'run-001',kind:'procurement',status:'succeeded',result_id:planId});
  if(r.path==='/plans'&&ctl.recovery)return send({items:[{id:planId,branch_id:branch,target_date:day,status:'ready',version:1,
   demand_basis:'manual_portions',total_cost:'0',shortage_count:1}],total:1,next_cursor:null});
  if(r.path==='/plans/'+planId){
   const evidence=saved();if(ctl.corrupt)evidence.recipe_evidence.versions={};
   return send({id:planId,version:1,status:'ready',branch_id:branch,forecast_id:null,manual_basis_id:ctl.otherResult?'other':savedId,
    demand_basis:'manual_portions',manual_basis_evidence:evidence,data_origin:'SYNTHETIC',usage_mode:'DEMO',target_date:day,
    input_freshness:ctl.stale?'changed':'unchanged',strategy:'point',budget:'100',total_cost:'100',shortage_count:0,requirements:[],lines:[],
    ...(ctl.recovery?{shortage_count:1,budget:'0',total_cost:'0',requirements:[{ingredient_id:'007',unit:'kg',shortage_qty:'1'}],
     budget_recovery:{method:'minimum_pack_budget_v1',currency:'KZT',status:'covered',issues:[],extra_budget_kzt:'100.00',
      original_budget_kzt:'0.00',budget_to_enter_kzt:'100.00',orders:[{ingredient_id:'007',supplier_id:'S01',packs:2,purchased_qty:'1',line_cost_kzt:'100'}]}}:{})});
  }
  return false;
 });
 return {state,ctl,panel:page.getByTestId('manual-procurement')};
}
async function enter(page:Page){
 const panel=page.getByTestId('manual-procurement');
 await panel.getByLabel('Название расчёта').fill(input.name);await panel.getByLabel('Почему выбраны эти порции').fill(input.reason);
 for(const row of input.portions){
  await panel.getByRole('combobox',{name:'Блюдо из меню'}).selectOption(row.meal_id);
  await panel.getByRole('button',{name:'Добавить блюдо'}).click();await panel.getByRole('textbox',{name:new RegExp(row.meal_id+'$')}).fill(String(row.portions));
 }
 await panel.getByRole('button',{name:'Проверить порции и рецептуры'}).click();
}

test('manual preview retains explicit zeros and verifies names, scope and source before saving',async({page})=>{
 const{state,ctl,panel}=await setup(page);ctl.wrongPreview=true;
 await page.goto(destination);await enter(page);await expect(panel.getByRole('alert')).toContainText('не соответствует выбранному меню');
 await expect(panel.getByRole('button',{name:'Сохранить эти порции'})).toHaveCount(0);
 ctl.wrongPreview=false;await panel.getByRole('button',{name:'Проверить порции и рецептуры'}).click();
 await expect(panel.getByRole('row').filter({hasText:'Каша'}).getByRole('cell').nth(1)).toHaveText('0');
 await panel.getByRole('textbox',{name:/0001$/}).fill('0');
 await expect(panel.getByRole('table')).toHaveCount(0);await expect(panel.getByRole('button',{name:'Проверить порции и рецептуры'})).toBeDisabled();
 expect(state.requests.filter(r=>r.method==='POST').map(r=>r.path)).toEqual([path+'/preview',path+'/preview']);
 expect(state.requests.find(r=>r.path===path+'/preview')?.body).toEqual(input);expect(state.requests.some(r=>r.path==='/forecasts')).toBe(false);
});

test('uncertain save and queue keep key and exact body through retryable conflicts, denial and reload',async({page})=>{
 const{state,ctl,panel}=await setup(page);ctl.save=[503,403,201];ctl.queue=[409,403,202];
 await page.goto(destination);await enter(page);await panel.getByRole('button',{name:'Сохранить эти порции'}).click();
 const retrySave=panel.getByRole('button',{name:'Проверить результат сохранения'});
 await retrySave.click();await expect(retrySave).toBeEnabled();await expect(panel.getByLabel('Название расчёта')).toBeDisabled();
 await retrySave.click();await expect(page).toHaveURL(/manual_basis_id=basis-001/);
 const savedRequests=state.requests.filter(r=>r.path===path&&r.method==='POST');
 expect(savedRequests).toHaveLength(3);expect(new Set(savedRequests.map(r=>r.key)).size).toBe(1);
 expect(savedRequests.every(r=>r.key&&JSON.stringify(r.body)===JSON.stringify({...input,expected_fingerprint:seal}))).toBe(true);
 await panel.getByLabel('Бюджет закупки, ₸').fill('1000000000.01');
 await expect(panel.getByRole('button',{name:'Рассчитать закупку по этим порциям'})).toBeDisabled();
 await panel.getByLabel('Бюджет закупки, ₸').fill('100,00');
 await panel.getByRole('button',{name:'Рассчитать закупку по этим порциям'}).click();
 await panel.getByRole('button',{name:'Проверить запуск расчёта'}).click();await expect(panel.getByLabel('Бюджет закупки, ₸')).toBeDisabled();
 await page.reload();await expect(panel.getByLabel('Бюджет закупки, ₸')).toHaveValue('100.00');
 await panel.getByRole('button',{name:'Проверить запуск расчёта'}).click();await expect(page).toHaveURL(/\/procurement\/plan-001$/);
 const queue=state.requests.filter(r=>r.path==='/procurement'&&r.method==='POST');
 expect(queue).toHaveLength(3);expect(new Set(queue.map(r=>r.key)).size).toBe(1);
 for(const r of queue)expect(r.body).toEqual({branch_id:branch,manual_basis_id:savedId,budget:'100.00',strategy:'point'});
 await expect(page.getByTestId('sealed-manual-basis')).toContainText('Обед');
 await expect(page.getByRole('button',{name:'Утвердить план',exact:true})).toBeEnabled();
 expect(state.requests.filter(r=>r.path.includes('/approve')||r.path.includes('/forecasts'))).toEqual([]);
});

test('stale or foreign sealed basis cannot start a new run or expose an unverified plan approval',async({page})=>{
 const{ctl,panel,state}=await setup(page);ctl.stale=true;await page.goto(destination+'&manual_basis_id='+savedId);
 await expect(panel).toContainText('изменились либо не подтверждены');await expect(panel.getByLabel('Бюджет закупки, ₸')).toBeDisabled();
 ctl.stale=false;ctl.corrupt=true;await page.reload();await expect(panel.getByRole('alert')).toContainText('Не удалось подтвердить');
 await expect(panel.getByLabel('Бюджет закупки, ₸')).toHaveCount(0);
 await page.goto('/procurement/'+planId);await expect(page.getByRole('button',{name:'Утвердить план',exact:true})).toBeDisabled();
 await expect(page.getByRole('alert').filter({hasText:'Не удалось подтвердить сохранённые порции'})).toBeVisible();
 const before=state.requests.length;await page.goto('/procurement?basis=manual&branch_id=B-2&manual_basis_id='+savedId);
 await expect(page.getByRole('alert').filter({hasText:'Ссылка не соответствует выбранному филиалу'})).toBeVisible();
 expect(state.requests.slice(before).some(r=>r.path===path+'/'+savedId)).toBe(false);
});

test('manual queue rejects malformed acceptance and wrong linked result; analyst has read-only sealed evidence',async({page})=>{
 const{state,ctl,panel}=await setup(page);ctl.queue=[200,202];ctl.otherResult=true;
 await page.goto(destination+'&manual_basis_id='+savedId);
 await panel.getByLabel('Бюджет закупки, ₸').fill('0');await panel.getByRole('button',{name:'Рассчитать закупку по этим порциям'}).click();
 await expect(panel.getByRole('alert')).toContainText('Ответ о запуске');
 await panel.getByRole('button',{name:'Проверить запуск расчёта'}).click();
 await expect(panel.getByRole('alert')).toContainText('результат относится к этим порциям');await expect(page).toHaveURL(/manual_basis_id=/);
 state.role='analyst';ctl.otherResult=false;await page.goto('/procurement/'+planId);
 await expect(page.getByTestId('sealed-manual-basis')).toContainText('Обед');await expect(page.getByRole('button',{name:'Утвердить план',exact:true})).toBeDisabled();
 await page.goto(destination);await expect(page.getByRole('status').filter({hasText:'Ручной расчёт закупки для этого филиала недоступен'})).toBeVisible();
 await expect(panel).toHaveCount(0);
});

test('budget recovery opens the same saved portions and proposed budget for review without launching a purchase',async({page})=>{
 const{state,ctl,panel}=await setup(page);ctl.recovery=true;
 await page.goto('/procurement/'+planId);
 await page.getByRole('button',{name:'Открыть новый расчёт с этим бюджетом',exact:true}).click();
 await expect(panel.getByLabel('Бюджет закупки, ₸')).toHaveValue('100.00');
 await expect(panel).toContainText('Проверьте сумму перед запуском расчёта');
 const params=new URL(page.url()).searchParams;
 expect(Object.fromEntries(params)).toEqual({basis:'manual',branch_id:branch,manual_basis_id:savedId,budget:'100.00'});
 await expect(panel.getByRole('button',{name:'Рассчитать закупку по этим порциям'})).toBeEnabled();
 await page.getByText('Все дни и версии',{exact:true}).click();
 await expect(page.getByRole('row').filter({hasText:'Порции введены вручную'})).toContainText('01.01.2026');
 ctl.stale=true;await page.goto('/procurement/'+planId);
 await expect(page.getByTestId('sealed-manual-basis')).toBeVisible();
 await expect(page.getByRole('button',{name:'Открыть новый расчёт с этим бюджетом',exact:true})).toHaveCount(0);
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});
