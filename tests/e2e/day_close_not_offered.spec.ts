import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const id=(i:number)=>String(i).padStart(4,'0');
const group=(p:Page)=>p.getByTestId('day-close-not-offered');
const row=(p:Page,i:number)=>p.locator('[data-menu-meal="'+id(i)+'"]');
const sale={state:'sold',units_sold:2,available_portions:2,stockout_flag:0,promo:0,price_kzt:'100'};
type MenuOptions={lang?:string;role?:string;extraFacts?:boolean;holdSave?:Promise<void>;closed?:boolean;longLastMeal?:boolean};
async function setup(page:Page,options:MenuOptions={}){
 const s=fixture(options.role||'manager');
 const entries:Record<string,any>={'0000':{meal_id:'0000',...sale},'0001':{meal_id:'0001',state:null,units_sold:0,price_kzt:'0'}};
 const recorded:Record<string,any>={};
 if(options.extraFacts){
  entries['0000'].reference={planned_portions:50};entries['0000'].metadata='read-only hint';
  const values=[{promo:0},{stockout_flag:false},{stockout_time:'13:30'},{replenished_time:'15:00'},
   {kitchen:{prepared_portions:0}},{unserved_portions:0},{available_portions:0},{price_kzt:'0'},{state:'not_offered'}];
  values.forEach((patch,i)=>entries[id(i+2)]={meal_id:id(i+2),...patch});
  recorded['0011']={units_sold:0};
 }
 const view=(branch:string)=>({branch_id:branch,business_date:'2026-01-01',default_date:'2026-01-01',data_origin:'SYNTHETIC',
  closable:true,status:options.closed?'closed':'draft',version:s.version,is_open:1,batch_ids:[],
  meals:Array.from({length:101},(_,i)=>({meal_id:id(i),meal_name:i===100&&options.longLastMeal?'Длинное'.repeat(30):i>=2&&i<6?'Гарнир':'Блюдо '+id(i),base_price_kzt:'0',
   reference:{previous_day_units_sold:0,planned_portions:5},entry:entries[id(i)]??null,recorded:recorded[id(i)]??null}))});
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),options.lang||'ru');
 await install(page,s,async(route,r)=>{
  if(r.path!=='/day-close')return false;
  if(r.method==='PUT'){
   await options.holdSave;
   for(const e of r.body.lines)entries[e.meal_id]=e;s.version++;
  }
  const branch=new URL(route.request().url()).searchParams.get('branch_id')||r.body?.branch_id||'B-1';
  await route.fulfill({json:view(branch)});return true;
 });
 await page.setViewportSize({width:390,height:844});await page.goto('/day-close?date=2026-01-01');
 await expect(page.locator('.day-close-head h1')).toBeVisible();
 return s;
}
async function open(p:Page){await group(p).locator('summary').click()}
const writes=(s:ReturnType<typeof fixture>)=>s.requests.filter(r=>r.method!=='GET');

test('reviews the visibly selected subset of 99 empty dishes and preserves two observed rows and the other unknowns',async({page})=>{
 const s=await setup(page);await open(page);const picker=group(page);
 await expect(picker.getByRole('checkbox')).toHaveCount(99);
 await expect(picker.getByRole('checkbox',{checked:true})).toHaveCount(0);
 await expect(picker.getByRole('button',{name:'Проверить выбранные блюда · 0'})).toBeDisabled();
 await picker.getByRole('button',{name:'Выбрать все показанные · 99'}).click();
 await picker.getByRole('searchbox').fill('гарнир');await expect(picker.getByRole('checkbox',{checked:true})).toHaveCount(4);
 await expect(picker.getByRole('status')).toHaveText('Снят выбор вне нового фильтра · 95');
 await picker.getByRole('checkbox',{name:'Гарнир · 0003'}).uncheck();
 await picker.getByRole('button',{name:'Проверить выбранные блюда · 3'}).click();
 await expect(picker.getByRole('heading')).toBeFocused();
 const listed=picker.getByRole('list',{name:'Блюда для подтверждения'});
 await expect(listed.getByRole('listitem')).toHaveText(['Гарнир · 0002','Гарнир · 0004','Гарнир · 0005']);
 await expect(row(page,2).getByRole('button',{name:'Не предлагалось'})).toHaveAttribute('aria-pressed','false');
 expect(writes(s)).toHaveLength(0);
 await picker.getByRole('button',{name:'Подтвердить отметку блюд · 3'}).click();
 await expect(picker.getByRole('status')).toContainText('В черновике отмечено «Не предлагалось» · 3');
 for(const n of [2,4,5])await expect(row(page,n).getByRole('button',{name:'Не предлагалось'})).toHaveAttribute('aria-pressed','true');
 for(const n of [1,3,100])await expect(row(page,n).getByRole('button',{name:'Не предлагалось'})).toHaveAttribute('aria-pressed','false');
 expect(writes(s)).toHaveLength(0);
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 await expect.poll(()=>writes(s).length).toBe(1);const [saved]=writes(s);
 expect([saved.method,saved.path]).toEqual(['PUT','/day-close']);expect(saved.body.lines).toHaveLength(5);
 expect(saved.body.lines.find((e:any)=>e.meal_id==='0000')).toMatchObject(sale);
 expect(saved.body.lines.find((e:any)=>e.meal_id==='0001')).toMatchObject({state:null,units_sold:0,price_kzt:'0'});
 expect(saved.body.lines.filter((e:any)=>e.state==='not_offered').map((e:any)=>e.meal_id)).toEqual(['0002','0004','0005']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('one independently edited dish invalidates the whole review and its fresh zero survives',async({page})=>{
 const s=await setup(page);await open(page);const picker=group(page);
 for(const n of [2,3])await picker.getByRole('checkbox',{name:'Гарнир · '+id(n)}).check();
 await picker.getByRole('button',{name:'Проверить выбранные блюда · 2'}).click();
 await row(page,2).getByRole('button',{name:'Продавалось'}).click();
 await row(page,2).getByLabel('Продано, порций').fill('0');
 await expect(picker.getByRole('status')).toContainText('Пересмотрите выбор');
 await expect(picker.getByRole('button',{name:/Подтвердить отметку/})).toHaveCount(0);
 await expect(row(page,3).getByRole('button',{name:'Не предлагалось'})).toHaveAttribute('aria-pressed','false');
 await picker.getByRole('button',{name:'Пересмотреть выбор'}).click();
 await expect(picker.getByRole('checkbox',{checked:true})).toHaveCount(0);
 await expect(picker.getByRole('checkbox',{name:'Гарнир · 0002'})).toHaveCount(0);
 await expect(row(page,2).getByLabel('Продано, порций')).toHaveValue('0');expect(writes(s)).toHaveLength(0);
});

test('protects recorded or partial rows including zero, false, time, kitchen and unserved counts, and resets branch choice in Kazakh',async({page})=>{
 const s=await setup(page,{lang:'kk',extraFacts:true});await open(page);const picker=group(page);
 await expect(picker.getByRole('checkbox')).toHaveCount(89);
 for(let n=0;n<=11;n++)await expect(picker.getByRole('checkbox',{name:new RegExp(id(n)+'$')})).toHaveCount(0);
 await picker.getByRole('checkbox',{name:/0012$/}).check();
 await picker.getByRole('button',{name:'Таңдалған тағамдарды тексеру · 1'}).click();
 await page.getByRole('combobox',{name:'Бөлімше',exact:true}).selectOption('B-2');
 await expect(picker.locator('summary')).toBeVisible();await expect(picker).not.toHaveAttribute('open','');
 await open(page);await expect(picker.getByRole('checkbox',{checked:true})).toHaveCount(0);
 await expect(picker.getByRole('button',{name:'Таңдалған тағамдарды тексеру · 0'})).toBeDisabled();
 expect(writes(s)).toHaveLength(0);
 await picker.getByRole('checkbox',{name:/0012$/}).check();
 await picker.getByRole('button',{name:'Таңдалған тағамдарды тексеру · 1'}).click();
 await picker.getByRole('button',{name:'Осы тағамдарды белгілеу · 1'}).click();
 const reloaded=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/v1/day-close'&&
  new URL(r.url()).searchParams.get('branch_id')==='B-2');
 await page.getByRole('button',{name:'Сақтау',exact:true}).click();
 expect((await reloaded).ok()).toBe(true);await expect(picker.locator('summary')).toBeVisible();
 await expect.poll(()=>writes(s).length).toBe(1);
 const lines=writes(s)[0].body.lines;expect(lines).toHaveLength(12);
 expect(lines.find((e:any)=>e.meal_id==='0000')).not.toHaveProperty('metadata');
 expect(lines.find((e:any)=>e.meal_id==='0000')).not.toHaveProperty('reference');
 expect(lines.find((e:any)=>e.meal_id==='0003')).toMatchObject({stockout_flag:false,state:null});
 expect(lines.find((e:any)=>e.meal_id==='0004')).toMatchObject({stockout_time:'13:30',state:null});
 expect(lines.find((e:any)=>e.meal_id==='0006')).toMatchObject({kitchen:{prepared_portions:0},state:null});
 expect(lines.find((e:any)=>e.meal_id==='0007')).toMatchObject({unserved_portions:0,state:null});
 expect(lines.find((e:any)=>e.meal_id==='0011')).toBeUndefined();
 expect(lines.find((e:any)=>e.meal_id==='0012')).toMatchObject({state:'not_offered'});
});

test('an in-flight save locks confirmation, and the newly saved version requires fresh selection',async({page})=>{
 let release!:()=>void;const held=new Promise<void>(r=>{release=r});
 const s=await setup(page,{holdSave:held});await open(page);const picker=group(page);
 await picker.getByRole('checkbox',{name:'Гарнир · 0005'}).check();
 await picker.getByRole('button',{name:'Проверить выбранные блюда · 1'}).click();
 await row(page,0).getByLabel('Было готово, порций').fill('3');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 try{
  await expect(picker.getByRole('button',{name:'Подтвердить отметку блюд · 1'})).toBeDisabled();
  await expect(row(page,5).getByRole('button',{name:'Не предлагалось'})).toHaveAttribute('aria-pressed','false');
 }finally{release()}
 await expect(page.getByRole('status').filter({hasText:'Черновик сохранён'})).toBeVisible();
 await expect(picker).not.toHaveAttribute('open','');await open(page);
 await expect(picker.getByRole('checkbox',{checked:true})).toHaveCount(0);
 expect(writes(s)).toHaveLength(1);expect(writes(s)[0].body.lines.find((e:any)=>e.meal_id==='0005')).toBeUndefined();
});

test('an analyst and a closed day have no group edit',async({page,context})=>{
 await setup(page,{role:'analyst'});await expect(row(page,2)).toBeAttached();await expect(group(page)).toHaveCount(0);
 const other=await context.newPage();await setup(other,{closed:true});
 await expect(other.locator('.day-close-card.is-closed')).toBeVisible();await expect(group(other)).toHaveCount(0);
});

test('a phone user can read the last long name, leave the reviewed list by keyboard, and go back without marking it',async({page})=>{
 const s=await setup(page,{longLastMeal:true});await open(page);const picker=group(page);
 await picker.getByRole('button',{name:'Выбрать все показанные · 99'}).click();
 await picker.getByRole('button',{name:'Проверить выбранные блюда · 99'}).click();
 const list=picker.getByRole('list',{name:'Блюда для подтверждения'});
 const confirm=picker.getByRole('button',{name:'Подтвердить отметку блюд · 99'});
 await expect.poll(()=>confirm.evaluate(el=>{
  const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2));
 })).toBe(true);
 await page.screenshot({path:test.info().outputPath('day-absence-review.png')});
 await page.keyboard.press('Tab');await expect(list).toBeFocused();
 await page.keyboard.press('End');
 await expect.poll(()=>list.evaluate(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-2)).toBe(true);
 const bounds=await list.evaluate(el=>{
  const box=el.getBoundingClientRect(),last=el.lastElementChild!.getBoundingClientRect();
  return {fits:box.left>=0&&box.right<=innerWidth&&el.scrollWidth===el.clientWidth,
   visible:last.bottom<=box.bottom+1&&last.bottom>box.top};
 });
 expect(bounds).toEqual({fits:true,visible:true});await page.keyboard.press('Tab');
 await expect(picker.getByRole('button',{name:'Изменить выбор'})).toBeFocused();
 await page.keyboard.press('Enter');await expect(picker.getByRole('searchbox')).toBeFocused();
 await expect(picker.getByRole('checkbox',{checked:true})).toHaveCount(99);expect(writes(s)).toHaveLength(0);
});
