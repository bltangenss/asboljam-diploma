import {expect, test} from '@playwright/test';

const fixturePlan = {
  id:'budget-example',branch_id:'1',forecast_id:'forecast-example',target_date:'2026-01-01',data_origin:'SYNTHETIC',
  input_freshness:'unchanged',status:'ready',version:1,budget:'5000',strategy:'point',shortage_count:1,
  total_cost:'0',remaining_budget:'5000',constraints_valid:true,solver_status:'optimal',lines:[],
  requirements:[{ingredient_id:'rice',ingredient_name:'Рис',unit:'kg',shortage_qty:'2'}],
};
const covered = {
  method:'minimum_pack_budget_v1',status:'covered',currency:'KZT',original_budget_kzt:'5000',
  minimum_purchase_cost_kzt:'5200.00',budget_to_enter_kzt:'5200.00',extra_budget_kzt:'200.00',issues:[],
  orders:[{ingredient_id:'rice',supplier_id:'shop',supplier_name:'Поставщик',packs:4,purchased_qty:'2',line_cost_kzt:'5200'}],
};
const states = [
  {name:'a supply constraint explains the physical reason',report:{...covered,status:'physical_limit',issues:[{ingredient_id:'rice',reason:'no_same_day_offer'}]},message:'Нет доступного предложения с поставкой в нужный день.'},
  {name:'a search cutoff is not a verified budget',report:{...covered,status:'search_incomplete',issues:[{ingredient_id:'rice',reason:'search_limit'}]},message:'Слишком много сочетаний упаковок для полной проверки.'},
  {name:'a stale result keeps its evidence read-only',report:covered,freshness:'changed',message:'Минимальный бюджет'},
  {name:'an analyst can inspect the pack calculation',report:covered,role:'analyst',message:'Минимальный бюджет'},
  {name:'a budget above the input limit cannot open the form',report:{...covered,budget_to_enter_kzt:'1000000000.01'},message:'Минимальный бюджет'},
  {name:'an incomplete calculation cannot advertise a minimum',report:{...covered,status:'verification_failed'},message:'Подтвердить бюджет для полного покрытия не удалось.'},
  {name:'a legacy calculation has no recovery evidence',report:null,message:''},
];

for(const s of states)test(s.name,async({page})=>{
  const writes:string[]=[];
  const plan={...fixturePlan,input_freshness:s.freshness??'unchanged',budget_recovery:s.report};
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await page.route('**/api/v1/**',async route=>{
    const request=route.request(), path=new URL(request.url()).pathname.replace('/api/v1','');
    if(request.method()!=='GET')writes.push(path);
    let response:unknown={items:[],total:0,next_cursor:null};
    if(path==='/session/me')response={user:{id:'viewer',organization_id:'org',email:'fixture@example.invalid',role:s.role??'manager',branch_ids:['1']},csrf_token:'fixture-only'};
    if(path==='/settings')response={organization:{id:'org',name:'Учебный пример',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only'},onboarding:{branch_count:1,data_policy:'synthetic_only'}};
    if(path==='/branches')response={items:[{branch_id:'1',branch_name:'Учебный филиал'}],total:1};
    if(path==='/plans')response={items:[plan],total:1,next_cursor:null};
    if(path==='/plans/'+plan.id)response=plan;
    await route.fulfill({json:response});
  });
  await page.goto('/procurement/'+plan.id);
  await expect(page.getByRole('heading',{name:'Чего не хватит · 1',exact:true})).toBeVisible();
  const panel=page.getByRole('region',{name:'Бюджет и условия поставки',exact:true});
  if(s.message){
    await expect(panel).toContainText(s.message);
    if(s.role==='analyst'){
      await panel.getByText('Какие упаковки вошли в расчёт',{exact:true}).click();
      await expect(panel.getByRole('row',{name:/Рис Поставщик 4 2 kg/})).toBeVisible();
    }
  }else await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Открыть новый расчёт с этим бюджетом',exact:true})).toHaveCount(0);
  expect(writes).toEqual([]);
});
