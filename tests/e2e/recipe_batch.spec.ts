import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

async function setup(page:Page){
 const state=fixture('warehouse'),mode={invalid:false,hang:false};
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,state,async(route,request)=>{
  if(request.path!=='/stock/recipe-requirements')return false;
  if(mode.hang)return true;
  const count=request.body.portions['M-1'];
  await route.fulfill({json:{branch_id:request.body.branch_id,business_date:request.body.business_date,public_context:origin,
   portions:request.body.portions,versions:{'M-1':'kitchen-2'},
   requirements:[{ingredient_id:'I-1',unit:'kg',gross_required:mode.invalid?'99':String(count/10)},
    {ingredient_id:'I-2',unit:'L',gross_required:String(count/20)}],
   recipe_evidence:{version:'recipe-stock-v1',rounding:'ceil_9_decimal_places_after_ingredient_aggregation',
    rows:[{meal_id:'M-1',recipe_version:'kitchen-2',ingredient_id:'I-1',portions:count,net_qty_per_portion:'0.08',yield_factor:'0.8',unit:'kg'},
     {meal_id:'M-1',recipe_version:'kitchen-2',ingredient_id:'I-2',portions:count,net_qty_per_portion:'0.05',yield_factor:'1',unit:'L'}]}}});
  return true;
 });
 await page.goto('/inventory?task=recipes');
 const recipes=page.locator('#stock-active-recipes');
 await expect(recipes).toHaveAttribute('open','');
 await recipes.getByRole('combobox').first().selectOption('M-1');
 const batch=page.getByTestId('recipe-batch');await batch.locator('summary').click();
 return {state,mode,batch};
}

test('cook scales a dated recipe, applies yield once and keeps kg and L separate',async({page})=>{
 const {state,batch}=await setup(page);
 await batch.getByLabel('Количество порций').fill('20');
 await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(batch.getByRole('row',{name:/Flour fixture/})).toContainText('2 kg');
 await expect(batch.getByRole('row',{name:/Oil fixture/})).toContainText('1 L');
 await expect(batch).toContainText('kitchen-2');
 await batch.getByLabel('Количество порций').fill('30');
 await expect(batch.getByRole('table')).toHaveCount(0);
 await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(batch.getByRole('row',{name:/Oil fixture/})).toContainText('1,5 L');
 expect(state.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/stock/recipe-requirements','/stock/recipe-requirements']);
 await page.getByLabel('Филиал',{exact:true}).selectOption('B-2');
 await expect(page.getByTestId('recipe-batch')).toHaveCount(0);
});

test('a stalled recipe calculation releases the form and can be retried',async({page})=>{
 await page.addInitScript(()=>{
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout=(ms:number)=>timeout(ms===30000?300:ms);
 });
 const {mode,batch}=await setup(page);
 mode.hang=true;
 await batch.getByLabel('Количество порций').fill('20');
 await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(batch.getByRole('alert')).toContainText('Расчёт по рецепту не получен');
 await expect(batch.getByLabel('Количество порций')).toBeEnabled();
 mode.hang=false;
 await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(batch.getByRole('table')).toBeVisible();
});

test('unconfirmed recipe quantities stay hidden and invalid portions cannot be sent',async({page})=>{
 const {mode,batch,state}=await setup(page);
 mode.invalid=true;
 for(const count of ['0','-2','1.5','1000000001']){
  await batch.getByLabel('Количество порций').fill(count);
  await expect(batch.getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();
 }
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
 await batch.getByLabel('Количество порций').fill('20');
 await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(batch.getByRole('alert')).toContainText('Расчёт по рецепту не получен');
 await expect(batch.getByRole('table')).toHaveCount(0);
 mode.invalid=false;
 await batch.getByRole('button',{name:'Рассчитать',exact:true}).click();
 await expect(batch.getByRole('table')).toBeVisible();
});
