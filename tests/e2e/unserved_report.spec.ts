import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const from='2025-12-28',to='2025-12-31',scope={...origin,date_from:from,date_to:to,branch_id:'B-1'};
const periods=[
 ['a','Сорпа',[['2025-12-30',7],['2025-12-29',0],['2025-12-28',null]]],
 ['b','Көже',[['2025-12-28',null]]],['c','Күріш',[['2025-12-28',0]]],
] as const;
function meal(id:string,name:string,counts:readonly (readonly [string,number|null])[]){
 const known=counts.filter(([,q])=>q!==null);
 return {meal_id:id,meal_name:name,stockout_days:counts.length,counted_cases:known.length,zero_cases:known.filter(([,q])=>q===0).length,
  unknown_cases:counts.length-known.length,unserved_from_counted:known.length?known.reduce((sum,[,v])=>sum+(v??0),0):null,
  observations:counts.map(([business_date,unserved_portions])=>({business_date,unserved_portions,closure_version:2,
   ...(id==='a'&&unserved_portions===7?{stockout_time:'13:30',replenished_time:'13:55',recorded_interval_minutes:25}:
     id==='a'&&unserved_portions===0?{stockout_time:'00:00',replenished_time:'00:00',recorded_interval_minutes:0}:{})}))};
}
const base={...scope,cursor:0,limit:25,next_cursor:null,total_meals:3,
 coverage:{calendar_days:4,closed_service_days:3,closed_without_service_days:0,draft_days:0,missing_days:1,excluded_closed_days:0,distinct_stockout_days:3},
 totals:{cases:5,counted_cases:3,zero_cases:2,unknown_cases:2,unserved_from_counted:7},meals:periods.map(([id,name,counts])=>meal(id,name,counts))};

async function prepare(page:Page,lang:'ru'|'kk',body:(cursor:number)=>any=()=>base){
 const calls:URLSearchParams[]=[];const store=fixture('analyst');
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await install(page,store,async(route,r)=>{
  const q=new URL(route.request().url()).searchParams;
  if(r.path==='/kitchen-losses'){
   await route.fulfill({json:{...scope,date_from:q.get('date_from')??from,date_to:q.get('date_to')??to,
     coverage:{closed_days:3,calendar_days:4,draft_days:0,missing_days:1,measured_meal_days:0,offered_meal_days:3,unmeasured_meal_days:3},
     totals:null,days:[],meals:[],reasons:[],issue_count:0}});return true;
  }
  if(r.path==='/kitchen-losses/unserved'){calls.push(q);await route.fulfill({json:body(Number(q.get('cursor')))});return true}
  if(r.path==='/day-close'){
   await route.fulfill({json:{...scope,business_date:q.get('business_date'),default_date:to,status:'closed',is_open:1,version:2,
     menu_basis:'closure_lines',closable:true,meals:[{meal_id:'a',meal_name:'Сорпа',entry:{state:'sold',stockout_flag:1,unserved_portions:7}}]}});return true;
  }
  return false;
 });
 await page.setViewportSize({width:390,height:844});await page.goto('/kitchen-losses?date_from='+from+'&date_to='+to);
 const panel=page.getByTestId('unserved-period'),toggle=panel.locator(':scope>summary');
 await expect(toggle).toBeVisible();expect(calls).toEqual([]);await toggle.focus();await page.keyboard.press('Enter');
 return {panel,calls,store};
}

for(const lang of ['kk','ru'] as const) test('phone '+lang+' separates uncounted stockouts from observed zero and opens the corresponding archived day',async({page})=>{
 const {panel,calls,store}=await prepare(page,lang);
 await expect(panel.getByTestId('unserved-period-total')).toContainText('3');
 await expect(panel).toContainText((lang==='kk'?'Қызметкерлер тіркеген порциялар':'Не выдано по подсчитанным случаям')+' · 7');
 await expect(panel).toContainText((lang==='kk'?'Соның ішінде нөл порция тіркелді':'Из них записали ноль порций')+' · 2');
 const dishes=panel.locator('.unserved-meal-report>li'), soup=dishes.filter({hasText:'Сорпа'});
 await expect(soup.locator('summary')).toContainText(lang==='kk'?'Саналды · 2. Саналмады · 1':'Считали · 2. Не считали · 1');
 await expect(dishes.filter({hasText:'Көже'})).toContainText(lang==='kk'?'порциялар · белгісіз':'случаям · неизвестно');
 await expect(dishes.filter({hasText:'Күріш'})).toContainText(lang==='kk'?'порциялар · 0':'случаям · 0');
 await soup.locator('summary').click();const link=soup.getByRole('link',{name:'30.12.2025'});
 await expect(link).toHaveAttribute('href','/day-close?date=2025-12-30');
 const between=lang==='kk'?'Екі белгі арасы':'Между отметками';
 await expect(soup.getByRole('listitem').filter({hasText:'30.12.2025'})).toContainText(between+' · 25 мин');
 await expect(soup.getByRole('listitem').filter({hasText:'29.12.2025'})).toContainText(between+' · 0 мин');
 await expect(soup.getByRole('listitem').filter({hasText:'28.12.2025'})).toContainText(lang==='kk'?'саналмаған':'не считали');
 expect(calls.map(q=>Object.fromEntries(q))).toEqual([{branch_id:'B-1',date_from:from,date_to:to,cursor:'0',limit:'25'}]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await link.click();await expect(page).toHaveURL(/\/day-close\?date=2025-12-30$/);
 await expect(page.locator('.is-closed .day-unserved-list')).toContainText('Сорпа · 7');
 expect(store.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('an inconsistent reported time interval is withheld from the period report',async({page})=>{
 const body=structuredClone(base),obs=body.meals[0].observations[0];Object.assign(obs,{recorded_interval_minutes:100});
 const {panel}=await prepare(page,'ru',()=>body);
 await expect(panel.getByRole('alert')).toContainText('Не удалось подтвердить сведения');
 await expect(panel.locator('.unserved-meal-report')).toHaveCount(0);
});

test('a wrong subtotal or source remains unavailable until the user retries a verifiable response',async({page})=>{
 let mode='bad-sum';const {panel}=await prepare(page,'ru',()=>mode==='bad-sum'?{...base,totals:{...base.totals,unserved_from_counted:0}}
  :mode==='bad-scope'?{...base,branch_id:'B-2'}:base);
 const failure=panel.getByRole('alert');await expect(failure).toContainText('Не удалось подтвердить');
 await expect(panel.locator('.unserved-meal-report')).toHaveCount(0);
 mode='bad-scope';await failure.getByRole('button').click();await expect(failure).toContainText('Не удалось подтвердить');
 mode='ok';await failure.getByRole('button').click();await expect(panel.locator('.unserved-meal-report>li')).toHaveCount(3);
});

test('the second page keeps totals for the complete period and shows its own archive links',async({page})=>{
 const all=Array.from({length:26},(_,i)=>meal(String(i).padStart(3,'0'),'Тест '+i,[['2025-12-30',i]]));
 const {panel,calls}=await prepare(page,'ru',cursor=>({...base,cursor,total_meals:26,next_cursor:cursor===0?25:null,
  totals:{cases:26,counted_cases:26,zero_cases:1,unknown_cases:0,unserved_from_counted:325},coverage:{...base.coverage,distinct_stockout_days:1},
  meals:all.slice(cursor,cursor+25)}));
 await expect(panel).toContainText('Не выдано по подсчитанным случаям · 325');
 await expect(panel.locator('.unserved-meal-report>li')).toHaveCount(25);
 await panel.getByRole('button',{name:'Следующие блюда'}).click();
 await expect(panel.locator('.unserved-meal-report>li')).toHaveCount(1);
 const last=panel.locator('.unserved-meal-report summary');await expect(last).toContainText('Тест 25');
 await expect(panel).toContainText('Не выдано по подсчитанным случаям · 325');
 await last.click();await expect(panel.getByRole('link',{name:'30.12.2025'})).toHaveAttribute('href','/day-close?date=2025-12-30');
 await panel.getByRole('button',{name:'Предыдущие блюда'}).click();await expect(panel.locator('.unserved-meal-report>li')).toHaveCount(25);
 expect(calls.map(q=>q.get('cursor'))).toEqual(['0','25','0']);
});
