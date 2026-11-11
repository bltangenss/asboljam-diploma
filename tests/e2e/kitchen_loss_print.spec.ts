import {test,expect,type Page} from '@playwright/test';

// Generated read fixtures only. window.print is stubbed before the application loads.
type Options={lang?:'kk'|'ru';mode?:'afterprint'|'hold'|'throws';unknown?:boolean;many?:boolean;real?:boolean;foreign?:boolean;failed?:boolean};
const buttonName=(lang='ru')=>lang==='kk'?'Асүй есебін басып шығару':'Распечатать отчёт кухни';
const totals={opening_portions:0,prepared_portions:20,sold_portions:12,leftover_portions:3,waste_portions:2,staff_portions:2,other_out_portions:1};

async function install(page:Page,options:Options={}){
 await page.addInitScript(({lang,mode})=>{
  localStorage.setItem('asboljam-language',lang);
  const state=window as typeof window&{kitchenPrintCaptures:any[]};state.kitchenPrintCaptures=[];
  window.print=()=>{
   const sheet=document.querySelector<HTMLElement>('[data-testid="kitchen-loss-print-sheet"]')!;
   const table=sheet.querySelector('.kitchen-loss-print-meal-table')!,app=document.querySelector('#root')!;
   state.kitchenPrintCaptures.push({text:sheet.innerText,
    rows:Array.from(table?.querySelectorAll('tbody tr')||[]).map(row=>Array.from(row.querySelectorAll('th,td')).map(cell=>cell.textContent)),
    sheetDisplay:getComputedStyle(sheet).display,appDisplay:getComputedStyle(app).display,
    page:getComputedStyle(sheet).getPropertyValue('page'),
    headerDisplay:table?getComputedStyle(table.querySelector('thead')!).display:null,
    rowBreak:table?getComputedStyle(table.querySelector('tbody tr')!).breakInside:null});
   if(mode==='throws')throw new Error('Artificial print failure');
   if(mode==='afterprint')window.dispatchEvent(new Event('afterprint'));
  };
 },{lang:options.lang||'ru',mode:options.mode||'afterprint'});
 const state={mutations:[] as string[],gets:0,changed:false};
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');
  if(request.method()!=='GET')state.mutations.push(path);
  const branch=url.searchParams.get('branch_id')||'1';
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'print-analyst',organization_id:'print-kitchen-org',email:'print@example.invalid',role:'analyst',branch_ids:['1','2']},csrf_token:'generated-print-test-csrf'};
  if(path==='/settings')json={organization:{id:'print-kitchen-org',name:'Generated print fixture',status:'active',data_policy:'synthetic_only',timezone:'Asia/Qyzylorda',currency:'KZT'},onboarding:{branch_count:2,data_policy:'synthetic_only'},data_context:{version:1,mode:'synthetic_fixed',data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:branch,history_start:'2025-09-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:false,operations_enabled:true,business_date:null,source:null}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'Бауырдак · филиал 1'},{branch_id:'2',branch_name:'Второй филиал'}],total:2};
  if(path==='/kitchen-losses'){
   ++state.gets;
   if(options.failed)return route.fulfill({status:503,json:{detail:{code:'ARTIFICIAL_READ_FAILURE'}}});
   const measured=options.unknown?null:totals;
   const meals:any[]=[
    {meal_id:'0009',meal_name:state.changed?'Изменённое название':'Бургер',measured_days:options.unknown?0:1,unmeasured_days:options.unknown?1:0,excluded_days:0,totals:measured,waste_per_100_sold:options.unknown?null:16.67},
    {meal_id:'0010',meal_name:'Сорпа',measured_days:0,unmeasured_days:1,excluded_days:0,totals:null,waste_per_100_sold:null},
    {meal_id:'0011',meal_name:'Исправленная смена',measured_days:0,unmeasured_days:0,excluded_days:1,totals:null,waste_per_100_sold:null},
   ];
   if(options.many)for(let index=0;index<52;index++)meals.push({meal_id:'extra-'+index,meal_name:'Тағамның ұзын атауы / Длинное название блюда для проверки переноса строк '+index,measured_days:1,unmeasured_days:0,excluded_days:0,totals:Object.fromEntries(Object.keys(totals).map(key=>[key,0])),waste_per_100_sold:null});
   json={branch_id:options.foreign?'foreign':branch,date_from:url.searchParams.get('date_from')||'2025-12-26',date_to:url.searchParams.get('date_to')||'2026-01-01',data_origin:options.real?'REAL':'SYNTHETIC',usage_mode:options.real?'TEST':'DEMO',
    coverage:{calendar_days:7,closed_days:2,draft_days:1,missing_days:4,closed_without_service_days:0,offered_meal_days:meals.length,measured_meal_days:(options.unknown?0:1)+(options.many?52:0),unmeasured_meal_days:options.unknown?2:1,excluded_meal_days:1},
    totals:measured,waste_per_100_sold:options.unknown?null:16.67,reasons:options.unknown?[]:[{code:'overproduction',portions:2,meal_days:1}],meals,
    days:[{business_date:'2026-01-01',status:'closed',is_open:1,measured_meals:options.unknown?0:1,unmeasured_meals:1,excluded_meals:1,totals:measured}],
    issues:[{business_date:'2026-01-01',meal_id:'0011',code:'KITCHEN_FINALIZATION_INVALID'}],issue_count:1,quantity_unit:'cooked_portion',stock_posted:false};
  }
  await route.fulfill({json});
 });
 await page.goto('/kitchen-losses');
 await expect(page.getByRole('heading',{name:options.lang==='kk'?'Асүйдегі шығын':'Потери на кухне',exact:true})).toBeVisible();
 if(!options.failed&&!options.foreign)await expect(page.getByRole('button',{name:buttonName(options.lang),exact:true})).toBeEnabled();
 return state;
}
const captures=(page:Page)=>page.evaluate(()=>(window as typeof window&{kitchenPrintCaptures:any[]}).kitchenPrintCaptures);
async function cleaned(page:Page){await expect(page.getByTestId('kitchen-loss-print-sheet')).toHaveCount(0);await expect(page.locator('body')).not.toHaveClass(/kitchen-loss-print-active/)}
async function print(page:Page,lang='ru'){await page.emulateMedia({media:'print'});await page.getByRole('button',{name:buttonName(lang),exact:true}).click();await expect.poll(async()=>(await captures(page)).length).toBe(1)}

test('analyst prints full measured coverage and every meal with unknowns and exclusions',async({page})=>{
 const state=await install(page),before=state.gets;await print(page);const result=(await captures(page))[0];
 expect(result.text).toContain('Бауырдак · филиал 1');expect(result.text).toContain('26.12.2025 — 01.01.2026');expect(result.text).toContain('SYNTHETIC / DEMO');
 expect(result.text).toContain('Измерено сочетаний «блюдо × день»: 1 / 3');expect(result.text).toContain('Исключено из-за расхождений: 1');expect(result.text).toContain('Подтверждение завершения дня недействительно');expect(result.text).toContain('суммы по измеренным строкам «блюдо × день»');expect(result.text).toContain('16,67');expect(result.text).not.toContain('₸');
 expect(result.rows).toHaveLength(3);expect(result.rows[0].slice(1)).toEqual(['0','20','12','3','2','2','1']);expect(result.rows[1].slice(1)).toEqual(Array(7).fill('—'));
 expect(result.rows[2][0]).toContain('исключено 1');expect(result.appDisplay).toBe('none');expect(result.sheetDisplay).toBe('block');expect(result.page).toBe('kitchen-loss-sheet');expect(result.headerDisplay).toBe('table-header-group');expect(result.rowBreak).toBe('avoid');
 await cleaned(page);expect(state.gets).toBe(before);expect(state.mutations).toEqual([]);
});

test('Kazakh unknown measured totals remain dashes and REAL TEST is explicit',async({page})=>{
 const state=await install(page,{lang:'kk',real:true,unknown:true});await print(page,'kk');const result=(await captures(page))[0];
 expect(result.text).toContain('Асүйдегі шығын есебі');expect(result.text).toContain('REAL / TEST');expect(result.text).toContain('Шығын мөлшері белгісіз');expect(result.rows[0].slice(1)).toEqual(Array(7).fill('—'));expect(result.text).toContain('Себептер бойынша өлшенген дерек жоқ');await cleaned(page);expect(state.mutations).toEqual([]);
});

test('snapshot stays frozen while language, selected period and loaded report change',async({page})=>{
 const state=await install(page,{mode:'hold'});await print(page);const sheet=page.getByTestId('kitchen-loss-print-sheet'),original=await sheet.textContent();
 await page.emulateMedia({media:'screen'});state.changed=true;
 await page.getByLabel('С даты',{exact:true}).fill('2025-12-29');
 await page.getByRole('button',{name:'Показать',exact:true}).click();await expect(page.locator('.kitchen-table').first()).toContainText('Изменённое название');
 await page.locator('button.language').click();await expect(page.getByRole('button',{name:buttonName('kk'),exact:true})).toBeDisabled();expect(await sheet.textContent()).toBe(original);
 await page.emulateMedia({media:'print'});await expect(sheet).toContainText('Отчёт о потерях на кухне');await expect(sheet).not.toContainText('Изменённое название');
 await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await cleaned(page);expect(state.mutations).toEqual([]);
});

test('changing branch or leaving the report cleans the prior branch copy',async({page})=>{
 const state=await install(page,{mode:'hold'});await print(page);await page.emulateMedia({media:'screen'});
 await page.locator('.cabinet-switch select').selectOption('2');await cleaned(page);await expect(page.locator('.kitchen-coverage')).toContainText('Второй филиал');
 await page.emulateMedia({media:'print'});await page.getByRole('button',{name:buttonName(),exact:true}).click();await expect.poll(async()=>(await captures(page)).length).toBe(2);expect((await captures(page))[1].text).toContain('Второй филиал');
 await page.emulateMedia({media:'screen'});await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();await cleaned(page);expect(state.mutations).toEqual([]);
});

test('duplicate click is guarded and omitted afterprint can be closed explicitly',async({page})=>{
 const state=await install(page,{mode:'hold'});await page.emulateMedia({media:'print'});
 await page.evaluate(()=>{const button=Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(node=>node.textContent?.includes('Распечатать отчёт кухни'))!;button.click();button.click()});
 await expect.poll(async()=>(await captures(page)).length).toBe(1);await page.emulateMedia({media:'screen'});
 await expect(page.getByRole('button',{name:buttonName(),exact:true})).toBeDisabled();await page.getByRole('button',{name:'Закрыть печатную копию',exact:true}).click();await cleaned(page);
 await page.emulateMedia({media:'print'});await page.getByRole('button',{name:buttonName(),exact:true}).click();await expect.poll(async()=>(await captures(page)).length).toBe(2);await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await cleaned(page);expect(state.mutations).toEqual([]);
});

test('print failure and snapshot copy failure release the owner without mutations',async({page})=>{
 const state=await install(page,{mode:'throws'});await print(page);await cleaned(page);await expect(page.locator('.kitchen-loss-print-action').getByRole('alert')).toContainText('Не удалось открыть окно печати');
 await page.getByRole('button',{name:buttonName(),exact:true}).click();await expect.poll(async()=>(await captures(page)).length).toBe(2);await cleaned(page);
 await page.evaluate(()=>{const original=JSON.parse;JSON.parse=()=>{throw new Error('Artificial copy failure')};try{Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(node=>node.textContent?.includes('Распечатать отчёт кухни'))!.click()}finally{JSON.parse=original}});
 await cleaned(page);expect((await captures(page)).length).toBe(2);await expect(page.getByRole('button',{name:buttonName(),exact:true})).toBeEnabled();
 await page.getByRole('button',{name:buttonName(),exact:true}).click();await expect.poll(async()=>(await captures(page)).length).toBe(3);await cleaned(page);expect(state.mutations).toEqual([]);
});

test('all rows remain printable across multiple pages and mobile action stays within viewport',async({page})=>{
 const state=await install(page,{mode:'hold',many:true});await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:buttonName(),exact:true}).scrollIntoViewIfNeeded();const box=await page.getByRole('button',{name:buttonName(),exact:true}).boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(390);
 await page.screenshot({path:'.cache/night-kitchen-print-mobile.png'});
 await page.setViewportSize({width:1120,height:790});await print(page);await expect(page.locator('.kitchen-loss-print-meal-table tbody tr')).toHaveCount(55);
 expect((await captures(page))[0].rows.at(-1)[0]).toContain('extra-51');
 const layout=await page.getByTestId('kitchen-loss-print-sheet').evaluate(node=>({height:node.scrollHeight,width:node.scrollWidth,viewport:innerWidth,overflow:getComputedStyle(node).overflow}));expect(layout.height).toBeGreaterThan(1580);expect(layout.width).toBeLessThanOrEqual(layout.viewport);expect(layout.overflow).toBe('visible');
 await page.screenshot({path:'.cache/night-kitchen-print-first-view.png'});await page.screenshot({path:'.cache/night-kitchen-print-many-rows.png',fullPage:true});await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await cleaned(page);expect(state.mutations).toEqual([]);
});

for(const option of ['foreign','failed'] as const)test('unavailable or unconfirmed scoped report cannot print: '+option,async({page})=>{
 const state=await install(page,{[option]:true});await expect(page.getByRole('button',{name:buttonName(),exact:true})).toBeDisabled();expect(await captures(page)).toEqual([]);expect(state.mutations).toEqual([]);
});
