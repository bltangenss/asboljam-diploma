import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const dates={date_from:'2025-12-26',date_to:'2026-01-01'},base={branch_id:'B-1',...dates,...origin};
const values={opening_portions:0,prepared_portions:12,sold_portions:6,leftover_portions:0,waste_portions:6,staff_portions:0,other_out_portions:0};
const mixed=[
 {reason:'overproduction',portions:3,fully_valued_portions:1,partially_valued_portions:1,unvalued_portions:1,
  fully_valued_cost_kzt:'12.35',partial_known_cost_kzt:'0.01',estimated_total_kzt:null},
 {reason:'quality',portions:2,fully_valued_portions:2,partially_valued_portions:0,unvalued_portions:0,
  fully_valued_cost_kzt:'0.00',partial_known_cost_kzt:null,estimated_total_kzt:'0.00'},
 {reason:'expired',portions:1,fully_valued_portions:1,partially_valued_portions:0,unvalued_portions:0,
  fully_valued_cost_kzt:'0.01',partial_known_cost_kzt:null,estimated_total_kzt:'0.01'},
];
const summary={measured_meal_days:5,observed_waste_portions:6,fully_valued_portions:4,partially_valued_portions:1,unvalued_portions:1,
 fully_valued_cost_kzt:'12.36',partial_known_cost_kzt:'0.01',estimated_total_kzt:null};
const zero={measured_meal_days:1,observed_waste_portions:0,fully_valued_portions:0,partially_valued_portions:0,unvalued_portions:0,
 fully_valued_cost_kzt:'0.00',partial_known_cost_kzt:null,estimated_total_kzt:'0.00'};
async function setup(page:Page,lang:string,scenario:()=> 'mixed'|'zero'|'legacy'|'unmeasured'){
 const state=fixture('analyst');
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await install(page,state,async(route,r)=>{
  const type=scenario(),measured=type==='unmeasured'?0:type==='mixed'?5:1;
  const coverage={calendar_days:7,closed_days:1,draft_days:0,missing_days:6,closed_without_service_days:0,offered_meal_days:5,
   measured_meal_days:measured,unmeasured_meal_days:5-measured,excluded_meal_days:0};
  if(r.path==='/kitchen-losses'){
   await route.fulfill({json:{...base,coverage,totals:!measured?null:{...values,waste_portions:type==='mixed'?6:0},reasons:type==='mixed'?mixed.map(row=>({code:row.reason,portions:row.portions,meal_days:1})):[],
    waste_per_100_sold:measured?0:null,meals:[],days:[],issues:[],issue_count:0}});return true;
  }
  if(r.path==='/kitchen-loss-valuation'){
   expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({branch_id:'B-1',...dates});
   await route.fulfill({json:{...base,coverage,summary:type==='mixed'?summary:zero,items:[],
    ...(type==='legacy'?{}:{by_reason:type==='mixed'?mixed:[]})}});return true;
  }
  return false;
 });
 await page.setViewportSize({width:390,height:844});await page.goto('/kitchen-losses');
 return state;
}

test('reason valuation separates known and missing costs and shows a measured zero total on mobile',async({page})=>{
 const state=await setup(page,'ru',()=>'mixed');
 const panel=page.getByRole('region',{name:'Стоимость сырья',exact:true});
 await expect(panel).toBeVisible();expect(state.requests.filter(r=>r.path==='/kitchen-loss-valuation')).toHaveLength(0);
 await panel.getByRole('button',{name:'Рассчитать стоимость'}).click();
 const section=panel.getByRole('region',{name:'Стоимость сырья по причинам'});
 const over=section.getByRole('row').filter({has:page.getByRole('rowheader',{name:'Приготовили слишком много'})});
 await expect(over.getByRole('cell').nth(0)).toContainText('Неизвестно');
 await expect(over.getByRole('cell').nth(1)).toContainText('12.35 ₸');await expect(over.getByRole('cell').nth(2)).toContainText('0.01 ₸');
 await expect(over.getByRole('cell').nth(3)).toHaveText('1');
 const quality=section.getByRole('row').filter({has:page.getByRole('rowheader',{name:'Не устроило качество'})});
 await expect(quality.getByRole('cell').first()).toContainText('0.00 ₸');await expect(section.getByRole('rowheader')).toHaveCount(3);
 await expect(section).toContainText('Остаток округления в тиынах');await expect(panel).toContainText('12.36 ₸');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const tableFrame=section.locator('.kitchen-table-wrap');
 const labelLeft=await over.getByRole('rowheader').evaluate(el=>el.getBoundingClientRect().left);
 await tableFrame.evaluate(el=>{el.scrollLeft=el.scrollWidth});
 expect(await tableFrame.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
 expect(await over.getByRole('rowheader').evaluate(el=>el.getBoundingClientRect().left)).toBeCloseTo(labelLeft,0);
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('Kazakh copy distinguishes a measured zero from no observations and keeps a legacy summary readable',async({page})=>{
 let scenario:'zero'|'legacy'|'unmeasured'='zero';await setup(page,'kk',()=>scenario);
 const panel=page.getByRole('region',{name:'Шикізат құны',exact:true});
 const section=panel.getByRole('region',{name:'Себептер бойынша шикізат құны'});
 await panel.getByRole('button',{name:'Құнын есептеу'}).click();await expect(section.getByRole('status')).toContainText('есептен шығарылған порциялар жоқ');
 await expect(section.getByRole('table')).toHaveCount(0);await expect(panel).toContainText('0.00 ₸');
 scenario='legacy';await panel.getByRole('button',{name:'Есепті жасыру'}).click();await panel.getByRole('button',{name:'Құнын есептеу'}).click();
 await expect(panel).toContainText('0.00 ₸');await expect(section).toHaveCount(0);
 scenario='unmeasured';await page.reload();
 await expect(page.getByRole('region',{name:'Есептің толықтығы'})).toBeVisible();await expect(panel).toHaveCount(0);
 await expect(page.locator('.kitchen-empty')).toBeVisible();
});
