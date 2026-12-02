import {expect,test} from '@playwright/test';

const branch='1',meal='soup',ingredient='rice';
const kitchen={id:'human-plan',forecast_id:'forecast',branch_id:branch,target_date:'2026-01-01',
 name:'23 порции по решению кухни',portions:[{meal_id:meal,portions:23}]};
const plan={id:'short-plan',version:1,branch_id:branch,forecast_id:'forecast',target_date:'2026-01-01',
 usage_mode:'DEMO',data_origin:'SYNTHETIC',status:'ready',strategy:'point',budget:'500',total_cost:'500',
 remaining_budget:'0',demand_basis:'production_plan',production_plan_id:kitchen.id,production_plan_evidence:kitchen,
 solver_status:'optimal',constraints_valid:true,input_freshness:'unchanged',shortage_count:1,
 lines:[{ingredient_id:ingredient,supplier_id:'fixture-supplier',unit:'kg',packs:1,pack_qty:'0.5',purchased_qty:'0.5',line_cost_kzt:'500'}],
 requirements:[{ingredient_id:ingredient,ingredient_name:'Рис',unit:'kg',gross_required:'2.3',usable_stock:'0.400',purchased_qty:'0.500',shortage_qty:'1.4'}]};
const ready={plan_id:plan.id,plan_version:1,branch_id:branch,forecast_id:plan.forecast_id,
 production_plan_id:kitchen.id,target_date:plan.target_date,data_origin:'SYNTHETIC',usage_mode:'DEMO',
 method:'reserved_maxmin_portions_v1',status:'ready',reason:null,bookings_basis:'not_recorded',
 requested_total:23,allocated_total:9,minimum_share:{numerator:9,denominator:23},total_optimal:true,
 rows:[{meal_id:meal,meal_name:'Суп',requested_portions:23,confirmed_minimum:null,allocated_portions:9,reduction_portions:14}],
 ingredients:[{ingredient_id:ingredient,ingredient_name:'Рис',unit:'kg',usable_stock:'0.4',planned_delivery:'0.5',
  available_qty:'0.9',used_qty:'0.9',remaining_qty:'0',minimum_required_qty:null,minimum_short_qty:null}]};
const missing='Для этой закупки не удалось подтвердить меню по сохранённым исходным данным.';

for(const scenario of [
 {name:'a calculation for a different purchase is discarded',overrides:{plan_id:'another-plan'},expected:missing},
 {name:'another purchase version is discarded',overrides:{plan_version:2},expected:missing},
 {name:'a report from another branch is discarded',overrides:{branch_id:'other-branch'},expected:missing},
 {name:'another recipe plan is discarded',overrides:{production_plan_id:'other-kitchen'},expected:missing},
 {name:'a substituted dish is discarded even at identical portions',overrides:{rows:[{...ready.rows[0],meal_id:'different-soup'}]},expected:missing},
 {name:'a mismatched allocated sum is discarded',overrides:{allocated_total:10},expected:missing},
 {name:'an ingredient substituted under the original purchase ID is discarded',overrides:{ingredients:[{...ready.ingredients[0],ingredient_id:'cooking-oil'}]},expected:missing},
 {name:'litres substituted for the original kilograms are discarded',overrides:{ingredients:[{...ready.ingredients[0],unit:'L'}]},expected:missing},
 {name:'a different counted stock is discarded even with internally consistent totals',overrides:{ingredients:[{...ready.ingredients[0],usable_stock:'0.41',available_qty:'0.91',remaining_qty:'0.01'}]},expected:missing},
 {name:'a different planned delivery is discarded even with internally consistent totals',overrides:{ingredients:[{...ready.ingredients[0],planned_delivery:'0.6',available_qty:'1.0',remaining_qty:'0.1'}]},expected:missing},
 {name:'missing historical input is reported without values',overrides:{status:'unavailable',reason:'snapshot_unavailable',bookings_basis:null,rows:[],ingredients:[]},expected:'Исходный снимок расчёта неполон.'},
 {name:'a feasible incumbent is labelled without an optimality claim',overrides:{total_optimal:false},expected:'максимум общего числа порций не подтверждён.'},
]){
 test(scenario.name,async({page})=>{
  const reads:string[]=[],writes:string[]=[];
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  await page.route('**/api/v1/**',async route=>{
   const r=route.request(),url=new URL(r.url()),resource=url.pathname.replace('/api/v1','');
   if(r.method()!=='GET')writes.push(resource);
   let result:unknown={items:[],total:0,next_cursor:null};
   if(resource==='/session/me')result={user:{id:'operator',organization_id:'test-org',email:'operator@fixture.invalid',role:'analyst',branch_ids:[branch]},csrf_token:'synthetic-only'};
   if(resource==='/settings')result={organization:{id:'test-org',name:'Синтетическая столовая',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only'},onboarding:{branch_count:1,data_policy:'synthetic_only'}};
   if(resource==='/branches')result={items:[{branch_id:branch,branch_name:'Тестовый филиал'}],total:1};
   if(resource==='/plans')result={items:[plan],total:1,next_cursor:null};
   if(resource==='/plans/'+plan.id)result=plan;
   if(resource==='/plans/'+plan.id+'/kitchen-capacity'){reads.push(url.search);result={...ready,...scenario.overrides}}
   await route.fulfill({json:result});
  });
  await page.goto('/procurement/'+plan.id);
  const panel=page.getByRole('region',{name:'Чего не хватит',exact:true}).locator('.procurement-menu-capacity');
  await expect(panel.locator('summary').first()).toBeVisible();
  expect(reads).toEqual([]);
  await panel.locator(':scope>summary').click();await expect(panel).toContainText(scenario.expected);
  if(scenario.overrides.total_optimal===false){
   await expect(panel).toContainText('9 / 23');await expect(panel).toContainText('брони отдельно не зафиксированы');
  }else{
   await expect(panel).not.toContainText('9 / 23');await expect(panel.getByRole('table')).toHaveCount(0);
  }
  expect(reads).toEqual(['?branch_id=1']);expect(writes).toEqual([]);
 });
}
