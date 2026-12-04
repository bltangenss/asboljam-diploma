import {expect,test} from '@playwright/test';
import {procurementProductionEvidence} from '../../apps/web/src/procurementProductionEvidence';
import {fixture,install,origin} from './stockLedgerFixture';

const purchaseId='request-one',branch='B-1',forecastId='forecast-one',date='2026-01-01';
const kitchen={id:'cooking-one',branch_id:branch,forecast_id:forecastId,target_date:date,basis:'manual_portions',
 name:'Сохранённая смена',...origin,portions:[{meal_id:'soup',meal_name:'Суп',portions:0}]};
const purchase={id:purchaseId,branch_id:branch,forecast_id:forecastId,target_date:date,demand_basis:'production_plan',
 production_plan_id:kitchen.id,production_plan_evidence:kitchen,status:'ready',version:1,...origin,
 input_freshness:'changed',lines:[],requirements:[],shortage_count:0,budget:'500',total_cost:'0'};

test('document identity accepts the saved variant even when the purchase is stale',()=>{
 expect(procurementProductionEvidence(purchase,purchaseId,branch)).toBe(kitchen);
 const wrapped={id:purchaseId,branch_id:branch,forecast_id:forecastId,result:{...purchase}};
 expect(procurementProductionEvidence(wrapped,purchaseId,branch)).toBe(kitchen);
 expect(kitchen.portions[0].portions).toBe(0);
});

test('document identity excludes the previous purchase and substitutes from the same branch',()=>{
 expect(procurementProductionEvidence(purchase,'request-two',branch)).toBeNull();
 expect(procurementProductionEvidence(purchase,undefined,branch)).toBeNull();
 expect(procurementProductionEvidence(purchase,purchaseId,'B-2')).toBeNull();
 for(const changed of [
  {id:'different-variant'}, {forecast_id:'different-forecast'}, {branch_id:'B-2'}, {target_date:'2026-01-02'},
 ]){
  const data={...purchase,production_plan_evidence:{...kitchen,...changed}};
  expect(procurementProductionEvidence(data,purchaseId,branch)).toBeNull();
 }
 for(const data of [{...purchase,production_plan_id:undefined},{...purchase,production_plan_evidence:null},
                    {...purchase,demand_basis:'forecast'},{...purchase,forecast_id:undefined}]){
  expect(procurementProductionEvidence(data,purchaseId,branch)).toBeNull();
 }
});

test('purchase detail offers the read-only chef message only for the linked saved variant',async({page})=>{
 const store=fixture('analyst');
 let response=purchase;
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,store,async(route,req)=>{
  if(req.path==='/plans/'+purchaseId){await route.fulfill({json:response});return true}
  return false;
 });
 await page.goto('/procurement/'+purchaseId);
 const evidence=page.getByTestId('production-saved');
 await expect(evidence).toContainText(kitchen.name);
 await evidence.getByText('Текст для повара',{exact:true}).click();
 await expect(evidence.getByRole('textbox',{name:'Сохранённый план порций'})).toHaveValue(/Суп \[soup\] — 0/);
 response={...purchase,production_plan_evidence:{...kitchen,id:'other-same-branch'}};
 await page.reload();
 await expect(page.getByText('Подробности основания приготовления недоступны.',{exact:true})).toBeVisible();
 await expect(evidence).toHaveCount(0);
 await expect(page.getByText('Текст для повара',{exact:true})).toHaveCount(0);
 expect(store.requests.filter(r=>r.method!=='GET')).toEqual([]);
});
