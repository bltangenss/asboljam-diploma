import {expect,test} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';
import {ingredientTarget,kk,navigate,procurementSuppliers,ru} from './ownerPriceNavigation';

test('a mobile analyst reaches the comparison even when the supplier offer directory is empty',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.addInitScript(()=>localStorage.setItem('asboljam-language','kk'));
 const state=fixture('analyst');await install(page,state);
 await page.goto('/');await procurementSuppliers(page,kk);await page.getByRole('button',{name:kk.actual}).click();
 const url=new URL(page.url());expect(url.pathname).toBe('/inventory');
 expect(Object.fromEntries(url.searchParams)).toEqual({task:'prices',compare:'suppliers',price_branch:'B-1',price_date:'2026-01-01'});
 await expect(page.getByRole('combobox',{name:kk.ingredient})).toHaveValue('');
 await expect(page.getByRole('button',{name:kk.suppliersSubmit})).toBeDisabled();
 await expect(page.getByRole('note').filter({hasText:'Тек жасанды деректер'})).toBeVisible();
 expect(state.requests.some(r=>r.path==='/stock/supplier-price-comparison'||r.method!=='GET')).toBe(false);
});

test('changing the price basis preserves only the local target input, and changing branch clears it',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 const state=fixture('manager'),calls:URLSearchParams[]=[];
 let release=()=>{};const gate=new Promise<void>(done=>{release=done});
 await install(page,state,async(route,r)=>{
  if(r.path!=='/cost-insights')return false;
  const q=new URL(route.request().url()).searchParams,pct=q.get('ingredient_cost_target_pct');
  const row={meal_id:'0007',meal_name:'Тестовое блюдо',status:'complete',recipe_source:'canonical_csv',recipe_version:'v1',
   catalog_price_kzt:'1000',estimated_ingredient_cost_kzt:'100',ingredient_cost_share_pct:'10.00',known_ingredient_subtotal_kzt:'100',
   catalog_price_less_ingredients_kzt:'900',ingredients:[],missing_ingredient_ids:[],ingredient_cost_target:{status:'within',allowed_ingredient_cost_kzt:'125.00',
   remaining_ingredient_budget_kzt:'25.00',minimum_menu_price_kzt:'800.00'}};
  if(pct){calls.push(q);if(calls.length===1)await gate}
  await route.fulfill({json:{...origin,branch_id:q.get('branch_id'),recipe_date:q.get('recipe_date'),price_basis:q.get('price_basis'),
   ingredient_cost_target_pct:pct,coverage:{meals:1,costed_meals:1,missing_recipe:0,incomplete_prices:0},meals:[row]}});return true;
 });
 await page.goto('/');await ingredientTarget(page,ru);
 const input=page.getByRole('textbox',{name:ru.percent}),results=page.getByRole('region',{name:ru.results});
 await input.fill('12,50');await page.getByRole('button',{name:ru.compare}).click();
 await expect.poll(()=>calls.length).toBe(1);
 await page.getByRole('combobox',{name:ru.basis}).selectOption('last_receipt');
 await expect(input).toHaveValue('12,50');release();await expect(results).toHaveCount(0);
 expect(calls).toHaveLength(1);await page.getByRole('button',{name:ru.compare}).click();await expect(results).toContainText('Ниже цели');
 await page.getByRole('combobox',{name:'Филиал',exact:true}).selectOption('B-2');
 const summary=page.locator('summary').filter({hasText:ru.target});await expect(summary).toBeVisible();await expect(input).toHaveCount(0);
 await summary.click();await expect(input).toHaveValue('');await expect(results).toHaveCount(0);
 expect(calls.map(q=>[q.get('price_basis'),q.get('branch_id'),q.get('ingredient_cost_target_pct')])).toEqual([
  ['current_supplier_offers','B-1','12.50'],['last_receipt','B-1','12.50']]);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('leaving a shift for price comparison keeps unsaved work until the manager chooses to discard it',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 const state=fixture('manager');await install(page,state,async(route,r)=>{
  if(r.path!=='/day-close')return false;
  await route.fulfill({json:{branch_id:'B-1',business_date:'2026-01-01',default_date:'2026-01-01',data_origin:'SYNTHETIC',status:'draft',version:1,
   closable:true,is_open:null,meals:[{meal_id:'0001',meal_name:'Тест',base_price_kzt:'100',entry:null,reference:{}}]}});return true;
 });
 await page.goto('/');await page.getByRole('button',{name:'Закрыть день',exact:true}).click();
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();await navigate(page,ru,'purchase');
 const dialog=page.getByRole('dialog',{name:'Несохранённые изменения'});
 await dialog.getByRole('button',{name:'Остаться на странице'}).click();await expect(page).toHaveURL(/\/day-close$/);
 await expect(page.getByRole('button',{name:'Да, работало'})).toHaveAttribute('aria-pressed','true');
 await navigate(page,ru,'purchase');await dialog.getByRole('button',{name:'Отменить изменения и перейти'}).click();
 await page.getByRole('navigation',{name:ru.section}).getByRole('link',{name:ru.suppliers}).click();
 await page.getByRole('button',{name:ru.actual}).click();await expect(page.getByRole('combobox',{name:ru.ingredient})).toBeVisible();
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
