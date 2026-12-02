import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const row={ingredient_id:'I-1',ingredient_name:'Мука',supplier_name:'Рынок №5',unit:'kg',unit_cost_kzt:'111.25',
 previous_unit_cost_kzt:'100.00',delta_kzt:'11.25',change_pct:'11.25',quantity:'4',additional_cost_kzt:'45.00',business_date:'2026-01-01',previous_business_date:'2025-12-30',
 source_reference:'RECEIPT-2',previous_source_reference:'RECEIPT-1'};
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

const meal={meal_id:'D-1',meal_name:'Манты',recipe_version:'kitchen-v2',net_qty_per_portion:'0.12',yield_factor:'0.8',delta_per_portion_kzt:'1.69'};
const impact={recipe_date:'2026-01-01',recipe_mode:'dated_activations',menu_meals:8,assessed_meals:5,unassessed_meals:3,affected_total:1,meals:[meal]};

async function mountImpact(page:Page,expanded:Record<string,unknown>,locale='ru'){
 const state=fixture('manager'),requests:string[]=[];
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),locale);
 await install(page,state,async(route,req)=>{
  if(req.path!=='/workday/purchase-price-rises')return false;
  const params=new URL(route.request().url()).searchParams,isExpanded=params.get('include_recipe_impact')==='true';
  const base={...origin,branch_id:'B-1',business_date:'2026-01-01',currency:'KZT',items:[row],total:1};
  requests.push((isExpanded?'expanded':'summary')+':'+route.request().method());
  await route.fulfill({json:isExpanded?{...base,...expanded}:base});return true;
 });
 await page.goto('/dashboard');
 const panel=page.getByTestId('today-price-rises'),button=panel.getByRole('button',{name:locale==='kk'?'Қай тағамның құны өсті?':'Какие блюда подорожали?'});
 await expect(button).toBeVisible();
 expect(requests).not.toContain('expanded:GET');
 await button.click();
 return {panel,requests};
}
test('a price rise opens the affected portions on demand, shows missing recipes and separates unit price from food cost',async({page})=>{
 const {panel,requests}=await mountImpact(page,{items:[{...row,recipe_impact:impact}]});
 await expect(panel.getByRole('row',{name:/Манты/})).toContainText('+1,69 ₸');
 await expect(panel).toContainText('Блюд проверено · 5 / 8');await expect(panel).toContainText('без подтверждённой техкарты · 3');
 await panel.getByRole('button',{name:'Скрыть расчёт по блюдам'}).click();
 await expect(panel.getByRole('table')).toHaveCount(0);expect(requests.filter(path=>path.startsWith('expanded'))).toEqual(['expanded:GET']);
});
test('small positive portion costs stay visible on a narrow Kazakh screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {panel}=await mountImpact(page,{items:[{...row,recipe_impact:{...impact,meals:[{...meal,net_qty_per_portion:'0.0001',delta_per_portion_kzt:'0.00'}]}}]},'kk');
 await expect(panel.getByRole('row',{name:/Манты/})).toContainText('0,01 ₸-ден аз');
 expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
for(const [scenario,expanded] of Object.entries({
 reversed:{items:[],total:0},
 changedReceipt:{items:[{...row,source_reference:'RECEIPT-3',recipe_impact:impact}]},
 wrongSource:{data_origin:'REAL',usage_mode:'TEST',source:{version:1},items:[{...row,recipe_impact:impact}]},
 wrongCost:{items:[{...row,recipe_impact:{...impact,meals:[{...meal,delta_per_portion_kzt:'1.68'}]}}]},
 wrongCoverage:{items:[{...row,recipe_impact:{...impact,assessed_meals:2}}]},
})){
 test('inconsistent recipe price comparison offers a fresh read: '+scenario,async({page})=>{
  const {panel,requests}=await mountImpact(page,expanded);
  await expect(panel.getByText(/Не удалось подтвердить текущую версию/)).toBeVisible();
  await expect(panel.getByRole('table')).toHaveCount(0);
  await panel.getByRole('button',{name:'Обновить цены'}).click();
  await expect(panel.getByRole('button',{name:'Какие блюда подорожали?'})).toBeVisible();
  expect(requests.every(action=>action.endsWith(':GET'))).toBe(true);
 });
}
