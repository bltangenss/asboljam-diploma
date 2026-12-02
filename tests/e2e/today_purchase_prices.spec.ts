import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const row={ingredient_id:'I-1',ingredient_name:'Мука',supplier_name:'Рынок №5',unit:'kg',unit_cost_kzt:'111.25',
 previous_unit_cost_kzt:'100.00',delta_kzt:'11.25',change_pct:'11.25',quantity:'4',additional_cost_kzt:'45.00',business_date:'2026-01-01',previous_business_date:'2025-12-30'};
async function mount(page:Page,mode:'rise'|'old'|'empty',role='manager',language='ru'){
 const state=fixture(role);
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),language);
 await install(page,state,async(route,req)=>{
  const branch=new URL(route.request().url()).searchParams.get('branch_id')||'B-1';
  if(req.path==='/workday/purchase-price-rises'){
   const rows=branch==='B-1'&&mode!=='empty'?[row,{...row,ingredient_id:'I-2',ingredient_name:'Масло',previous_unit_cost_kzt:'0.00',delta_kzt:'111.25',change_pct:null}]:[];
   await route.fulfill({json:{...origin,currency:'KZT',branch_id:branch,business_date:mode==='old'?'2025-12-31':'2026-01-01',items:rows,total:rows.length}});return true;
  }
  return false;
 });
 await page.goto('/dashboard');return state;
}
test('fresh purchase rises show paid amounts and a direct price history link; zero has no percent',async({page})=>{
 await mount(page,'rise');const panel=page.getByTestId('today-price-rises');await expect(panel).toContainText('Что сегодня подорожало');
 await expect(panel).toContainText('Рынок №5');await expect(panel).toContainText('30.12.2025 · 100.00 ₸/kg');await expect(panel).toContainText('+45.00 ₸');await expect(panel).toContainText('процент не определён');
 await panel.getByRole('button',{name:'История цен филиала'}).click();await expect(page).toHaveURL(/task=prices&price_branch=B-1&price_date=2026-01-01/);
 await expect(page.getByRole('region',{name:'Закупочные цены',exact:true}).getByLabel('По дату включительно')).toHaveValue('2026-01-01');
});
test('switches branch without retaining original prices and supports a quiet workday',async({page})=>{
 const state=await mount(page,'rise','manager','kk');const panel=page.getByTestId('today-price-rises');await expect(panel).toContainText('Бүгін қандай өнім қымбаттады');
 await page.getByLabel('Бөлімше',{exact:true}).selectOption('B-2');await expect(panel).toHaveCount(0);
 await expect.poll(()=>state.requests.filter(r=>r.path==='/workday/purchase-price-rises').length).toBeGreaterThan(1);
 await expect(page.getByText('Рынок №5')).toHaveCount(0);
});
test('stale response is never presented as a current warning',async({page})=>{
 await mount(page,'old');await expect(page.getByText('Не удалось сравнить сегодняшние закупочные цены.')).toBeVisible();await expect(page.getByTestId('today-price-rises')).toHaveCount(0);
});
test('warehouse role does not request the management dashboard signal',async({page})=>{
 const state=await mount(page,'empty','warehouse');await expect(page.locator('.app-header')).toBeVisible();expect(state.requests.some(r=>r.path==='/workday/purchase-price-rises')).toBe(false);
});
