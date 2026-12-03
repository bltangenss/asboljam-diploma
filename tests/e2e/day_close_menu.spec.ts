import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const code=(n:number)=>String(n).padStart(4,'0');
const meal=(page:Page,id:string)=>page.locator('[data-menu-meal="'+id+'"]');
const label=(page:Page)=>page.getByRole('searchbox',{name:'Название или код блюда'});
const only=(page:Page)=>page.getByRole('button',{name:/^Требуют заполнения/});
const sale={state:'sold',units_sold:0,available_portions:0,stockout_flag:0,stockout_time:null,replenished_time:null,promo:0,price_kzt:'0'};
async function setup(page:Page,lang='ru',scenario:'default'|'stale_reason'|'adjacent'='default'){
 const s=fixture('manager'),names=Array.from({length:110},(_,i)=>({meal_id:code(i),meal_name:i===7||i===109?'Бауырсақ':'Тағам '+code(i),
  base_price_kzt:'1250',reference:{},recorded:null}));
 const entries:Record<string,any>=Object.fromEntries(names.map(m=>[m.meal_id,{meal_id:m.meal_id,state:'not_offered'}]));
 entries['0007']={...sale,meal_id:'0007',price_kzt:null};entries['0017']={...sale,meal_id:'0017',units_sold:3,available_portions:2};
 entries['0055']={...sale,meal_id:'0055',kitchen:{opening_portions:0,prepared_portions:3,leftover_portions:2,waste_portions:0,
  staff_portions:0,other_out_portions:0,waste_reason:null,waste_note:null,other_out_reason:null}};
 if(scenario==='stale_reason')Object.assign(entries['0055'].kitchen,{leftover_portions:3,waste_reason:'expired'});
 if(scenario==='adjacent')for(const id of ['0008','0009','0010'])entries[id]=null;
 entries['0101']=null;entries['0109']={meal_id:'0109',...sale};
 const view=(branch:string)=>({branch_id:branch,business_date:'2026-01-01',default_date:'2026-01-01',data_origin:'SYNTHETIC',
  closable:true,status:'draft',version:s.version,is_open:1,meals:names.map(m=>({...m,entry:entries[m.meal_id]})),batch_ids:[]});
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await install(page,s,async(route,r)=>{
  if(r.path!=='/day-close')return false;
  if(r.method==='PUT'){for(const entry of r.body.lines)entries[entry.meal_id]=entry;s.version++}
  const branch=new URL(route.request().url()).searchParams.get('branch_id')||r.body?.branch_id||'B-1';
  await route.fulfill({json:view(branch)});return true;
 });
 await page.setViewportSize({width:390,height:844});await page.goto('/day-close?date=2026-01-01');
 return s;
}

test('a cook moves through 110 dishes without losing focus when a price becomes valid, and saves the entire draft',async({page})=>{
 const s=await setup(page);
 await expect(only(page)).toHaveText('Требуют заполнения · 4');await only(page).click();
 await expect(page.locator('[data-menu-meal]')).toHaveCount(4);
 await label(page).fill('0007');const price=meal(page,'0007').getByLabel('Цена, ₸',{exact:true});
 await price.fill('1.2.3');await expect(meal(page,'0007')).toContainText('Проверьте цену');await expect(only(page)).toContainText('4');
 await price.fill('0');await expect(price).toBeFocused();await expect(price).toHaveValue('0');await expect(only(page)).toContainText('3');
 await expect(meal(page,'0007')).toContainText('Блюдо заполнено');
 await meal(page,'0007').getByRole('button',{name:'Следующее незаполненное блюдо'}).click();
 await expect(label(page)).toHaveValue('');await expect(meal(page,'0017')).toBeFocused();await expect(meal(page,'0007')).toHaveCount(0);
 await meal(page,'0017').getByLabel('Было готово, порций').fill('3');await expect(only(page)).toContainText('2');
 await meal(page,'0017').getByRole('button',{name:'Следующее незаполненное блюдо'}).click();
 await expect(meal(page,'0055')).toBeFocused();await meal(page,'0055').getByLabel('Остаток на конец').fill('3');
 await expect(only(page)).toContainText('1');await meal(page,'0055').getByRole('button',{name:'Следующее незаполненное блюдо'}).click();
 await expect(meal(page,'0101')).toBeFocused();await meal(page,'0101').getByRole('button',{name:'Не предлагалось'}).click();
 await expect(only(page)).toContainText('0');await meal(page,'0101').getByRole('button',{name:'Вернуться к фильтру'}).click();
 await expect(page.getByText('Все блюда заполнены.',{exact:false})).toBeVisible();await expect(only(page)).toBeFocused();
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Черновик сохранён'})).toBeVisible();
 const [save]=s.requests.filter(r=>r.method!=='GET');expect(save.method).toBe('PUT');expect(save.body.lines).toHaveLength(110);
 expect(save.body.lines.find((r:any)=>r.meal_id==='0007')).toMatchObject({units_sold:0,price_kzt:'0'});
 expect(save.body.lines.find((r:any)=>r.meal_id==='0109')).toMatchObject({available_portions:0,units_sold:0,price_kzt:'0'});
 expect(save.body.lines.find((r:any)=>r.meal_id==='0055').kitchen.leftover_portions).toBe(3);
 expect(s.requests.some(r=>r.path==='/day-close/close')).toBe(false);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('search can hide a kitchen or sales error but review still locates each one and rejects closing',async({page})=>{
 const s=await setup(page);
 await label(page).fill('  БАУЫРСАҚ ');await expect(page.locator('[data-menu-meal]')).toHaveCount(2);
 await label(page).fill('0109');await expect(meal(page,'0109').getByLabel('Продано, порций')).toHaveValue('0');
 await only(page).click();await expect(page.getByText('По этим условиям блюд нет.',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 const review=page.locator('.day-close-review');await expect(review.getByRole('button',{name:'Закрыть день'})).toBeDisabled();
 await expect(review).toContainText('Тағам 0055: не сходится баланс порций кухни');
 await expect(review).toContainText('Тағам 0017: продано больше, чем было готово');await expect(review).toContainText('Тағам 0101');
 await review.getByRole('button',{name:/^Исправить блюдо Бауырсақ \(0007\)/}).click();
 await expect(meal(page,'0007')).toBeFocused();await expect(meal(page,'0109')).not.toBeFocused();
 await meal(page,'0007').getByLabel('Цена, ₸',{exact:true}).fill('600');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 await expect(review.getByRole('button',{name:/^Исправить блюдо Бауырсақ \(0007\)/})).toHaveCount(0);
 await review.getByRole('button',{name:/^Исправить блюдо Тағам 0055/}).click();
 await expect(meal(page,'0055')).toBeFocused();
 await expect(meal(page,'0007').getByLabel('Цена, ₸',{exact:true})).toHaveValue('600');
 expect(s.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('Kazakh view resets filters on a branch change and explicitly navigates between unfinished dishes',async({page})=>{
 const s=await setup(page,'kk');
 const search=page.getByRole('searchbox',{name:'Тағам атауы немесе коды'}),filter=page.getByRole('button',{name:/^Толтыруды қажет етеді/});
 await page.getByRole('button',{name:'Тексеру',exact:true}).click();
 await page.getByRole('button',{name:/^Тағамды түзету Бауырсақ \(0007\)/}).click();
 await expect(meal(page,'0007')).toBeFocused();
 await filter.click();await search.fill('0109');await expect(page.locator('[data-menu-meal]')).toHaveCount(0);
 await page.getByRole('button',{name:'Келесі толтырылмаған тағам'}).click();
 await expect(meal(page,'0007')).toBeFocused();await expect(search).toHaveValue('');
 await search.fill('0055');await page.getByRole('combobox',{name:'Бөлімше',exact:true}).selectOption('B-2');
 await expect(search).toHaveValue('');await expect(filter).toHaveAttribute('aria-pressed','false');await expect(page.locator('[data-menu-meal]')).toHaveCount(110);
 expect(s.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('the review distinguishes a balanced kitchen with an invalid expense reason from a portions imbalance',async({page})=>{
 await setup(page,'ru','stale_reason');await only(page).click();await label(page).fill('0055');
 await expect(meal(page,'0055')).toContainText('Баланс порций сходится');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 const issue=page.locator('.day-close-review li').filter({hasText:'Тағам 0055'});
 await expect(issue).toContainText('проверьте поля учёта кухни');await expect(issue).toContainText('Причина списания');await expect(issue).not.toContainText('не сходится баланс');
});

test('each consecutive tap reaches its own dish when the previous finished card leaves the mobile list',async({page})=>{
 await setup(page,'ru','adjacent');await only(page).click();
 for(const id of ['0008','0009','0010']){
  const choose=meal(page,id).getByRole('button',{name:'Не предлагалось',exact:true});
  await choose.click();await expect(choose).toHaveAttribute('aria-pressed','true');await expect(meal(page,id)).toContainText('Блюдо заполнено');
 }
 await expect(only(page)).toHaveText('Требуют заполнения · 4');
});
