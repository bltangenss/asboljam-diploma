import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const day='2026-01-01',old={branch_id:'B-1',ingredient_id:'0002',lot_id:'00019',snapshot_date:day,
 expiry_date:'2026-01-07',on_hand_qty:'1.2500000000E+0',unit:'L',data_origin:'SYNTHETIC'};
const href='/imports?kind=inventory_lots&mode=correction&entry=count-quantity&count_branch=B-1&count_date='+day+'&ingredient_id=0002&lot_id=00019';
const form=(page:Page)=>page.getByTestId('stock-count-correction');
type Control={corrupt:string;duplicate:boolean;stale:boolean;lost:boolean;wrongReceipt:boolean;unconfirmed:boolean;omit:boolean;tooLarge:boolean};
async function setup(page:Page,role='warehouse',lang='ru'){
 const state=fixture(role),control:Control={corrupt:'',duplicate:false,stale:false,lost:false,wrongReceipt:false,unconfirmed:false,omit:false,tooLarge:false};
 const other=Array.from({length:200},(_,i)=>({...old,ingredient_id:'0001',lot_id:i===0?'00019':'F'+i,unit:'kg',on_hand_qty:'5',ingredient_name:'Ұн'}));
 let batch:Record<string,any>={};
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await install(page,state,async(route,r)=>{
  const result=(v:unknown)=>route.fulfill({json:v});
  if(r.path==='/inventory'){
   const q=new URL(route.request().url()).searchParams;
   const all=[...other,...(control.omit?[]:[{...(control.duplicate?other[0]:old),ingredient_name:'Сүт'}])];
   const first=Number(q.get('cursor')),limit=Number(q.get('limit')||50);
   await result({...origin,items:all.slice(first,first+limit),total:control.tooLarge?10001:all.length,next_cursor:first+limit<all.length?String(first+limit):null});return true;
  }
  if(r.path==='/imports/preview'){
   const [head,line]=r.body.csv_text.trim().split('\n');
   const parsed=Object.fromEntries(head.split(',').map((s:string,i:number)=>[s,line.split(',')[i]]));
   const after={...parsed,...(control.corrupt==='expiry'?{expiry_date:'2026-01-08'}:{})},
    before={...old,...(control.corrupt==='before'?{on_hand_qty:'8'}:{}),...(control.corrupt==='extra'?{legacy_measurement:'preserve'}:{})};
   batch={id:'batch-quantity',actor_id:control.corrupt==='actor'?'other':'stock-user',kind:'inventory_lots',mode:'correction',status:'preview',
    can_commit:true,valid:true,row_count:1,scan_complete:true,validation_complete:true,reason:r.body.reason,branch_ids:['B-1'],
    period:{from:day,to:day},counts:{new:0,updated:1,unchanged:0,conflicting:0},errors:[],source:{...r.body.source,...origin,source_contract:control.corrupt==='source'?{}:null},
    changes:[{key:JSON.stringify([old.branch_id,old.ingredient_id,old.lot_id,day]),operation:'update',before,after}],preview:[parsed]};
   await result(batch);return true;
  }
  const receipt={id:'batch-quantity',status:'committed',row_count:1,inserted_rows:0,updated_rows:1,unchanged_rows:0};
  if(r.path==='/imports/batch-quantity/commit'){
   if(control.stale)await route.fulfill({status:409,json:{detail:{code:'STALE_IMPORT',message:'Changed'}}});
   else if(control.lost)await route.abort('failed');else await result(receipt);
   return true;
  }
  if(r.path==='/imports/batch-quantity'){
   await result(control.unconfirmed?batch:{...batch,status:'committed',can_commit:false,receipt:control.wrongReceipt?{...receipt,updated_rows:0,unchanged_rows:1}:receipt});return true;
  }
  return false;
 });
 await page.setViewportSize({width:390,height:844});return {state,control};
}
async function fill(page:Page,quantity='0'){
 const f=form(page);await f.getByLabel('Исправленное количество (L)').fill(quantity);
 await page.getByLabel('Причина исправления').fill('Исправлена ошибка исходного измерения.');
 return f.getByRole('button',{name:'Проверить исправление количества'});
}
const review=(p:Page)=>p.locator('.import-review');

test('warehouse opens the correct lot on page two and confirms a single observed zero with a reason',async({page})=>{
 const {state}=await setup(page);await page.goto(href);const f=form(page);
 await expect(f).toContainText('1.25 L');await expect(f).toContainText(old.expiry_date);
 const qty=f.getByLabel('Исправленное количество (L)'),preview=f.getByRole('button',{name:'Проверить исправление количества'});
 await expect(qty).toHaveValue('');await expect(preview).toBeDisabled();
 expect(await f.getByLabel('Сохранённая партия').getByRole('option').count()).toBeLessThanOrEqual(102);
 await qty.fill('1,2500');await expect(f.getByRole('status').filter({hasText:'Это количество уже записано'})).toBeVisible();await expect(preview).toBeDisabled();
 await qty.fill('0');await expect(preview).toBeDisabled();
 await page.getByLabel('Причина исправления').fill('В журнале исходного измерения ноль.');
 await preview.click();const submit=review(page).getByRole('button',{name:'Импортировать',exact:true});
 await expect(submit).toBeDisabled();
 const writes=()=>state.requests.filter(r=>r.method!=='GET');expect(writes()).toHaveLength(1);
 expect(writes()[0].body).toMatchObject({kind:'inventory_lots',mode:'correction',source:{source_id:'manual_count_quantity',mapping_version:'canonical-v1'}});
 expect(writes()[0].body.csv_text.split('\n')[1]).toBe('B-1,0002,00019,2026-01-01,2026-01-07,0,L,SYNTHETIC');
 await review(page).getByRole('checkbox').check();await submit.click();
 await expect(f).toContainText('Количество в срезе исправлено');expect(writes()).toHaveLength(2);
 expect(writes()[1].key).toBeTruthy();expect(writes()[1].path).toBe('/imports/batch-quantity/commit');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.waitForLoadState('networkidle');
});

test('retains current lot evidence when an expiry, old quantity, actor or source unexpectedly changes in preview',async({page})=>{
 const {state,control}=await setup(page,'manager');await page.goto(href);const preview=await fill(page,'0,000000001');
 for(const issue of ['expiry','before','actor','source','extra']){
  control.corrupt=issue;await preview.click();
  await expect(page.getByRole('alert').filter({hasText:'Перечитайте срез'})).toBeVisible();
  await expect(review(page)).toHaveCount(0);
 }
 expect(state.requests.filter(r=>r.path.endsWith('/commit'))).toHaveLength(0);
});

test('rejects duplicate and missing lots and invalid route date or branch without submitting',async({page})=>{
 const {state,control}=await setup(page);control.duplicate=true;await page.goto(href);const f=form(page);
 await expect(f.getByRole('alert')).toContainText('Не удалось проверить все строки');
 control.duplicate=false;control.omit=true;await f.getByRole('button',{name:'Повторить загрузку'}).click();
 await expect(f.getByRole('alert')).toContainText('Выбранная партия в этом срезе не найдена.');
 control.tooLarge=true;await page.reload();await expect(f.getByRole('alert')).toContainText('больше 10 000');
 await expect(f.getByLabel('Сохранённая партия')).toHaveCount(0);control.tooLarge=false;
 for(const bad of [href.replace(day,'2026-02-30'),href.replace('count_branch=B-1','count_branch=B-2')]){
  await page.goto(bad);await expect(f.getByRole('status')).toContainText('дату или филиал подтвердить не удалось');
  await expect(f.getByRole('button',{name:'Проверить исправление количества'})).toHaveCount(0);
 }
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});

test('a stale commit cannot be retried unreviewed and a lost response needs its exact receipt',async({page})=>{
 const {state,control}=await setup(page,'admin');await page.goto(href);
 const preview=await fill(page,'1000000000000');await preview.click();
 const r=review(page),submit=r.getByRole('button',{name:'Импортировать',exact:true});
 await r.getByRole('checkbox').check();control.stale=true;await submit.click();
 await expect(submit).toBeDisabled();await expect(form(page)).not.toContainText('Количество в срезе исправлено');
 control.stale=false;control.lost=true;control.wrongReceipt=true;
 await form(page).getByRole('button',{name:'Перечитать срез'}).click();
 await form(page).getByLabel('Исправленное количество (L)').fill('0,000000001');await preview.click();await r.getByRole('checkbox').check();await submit.click();
 await expect(page.getByRole('alert').filter({hasText:'Не удалось сверить статус с этой поправкой'})).toBeVisible();
 await expect(form(page).getByLabel('Исправленное количество (L)')).toBeDisabled();
 const before=state.requests.filter(x=>x.path.endsWith('/commit')).length;control.wrongReceipt=false;
 await r.getByRole('button',{name:'Проверить состояние импорта'}).click();await expect(form(page)).toContainText('Количество в срезе исправлено');
 expect(state.requests.filter(x=>x.path.endsWith('/commit'))).toHaveLength(before);
 await page.waitForLoadState('networkidle');
});

test('an analyst sees lots without a mutation and a Kazakh manager can distinguish matching lot codes by ingredient',async({page,context})=>{
 await setup(page,'analyst');await page.goto('/inventory?task=balance');
 await expect(page.getByRole('heading',{name:'Склад',exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:/Исправить количество/})).toHaveCount(0);
 await page.goto(href);await expect(form(page)).toHaveCount(0);
 const manager=await context.newPage();await setup(manager,'manager','kk');await manager.goto(href);
 const f=form(manager);await expect(f).toContainText('1.25 L');
 await f.getByLabel('Ингредиент немесе партия бойынша іздеу').fill('00019');const select=f.getByLabel('Сақталған партия');
 await expect(select.getByRole('option')).toHaveCount(3);await select.selectOption('["0001","00019"]');
 await expect(f).toContainText('5 kg');await expect(f.getByLabel('Түзетілген мөлшер (kg)')).toHaveValue('');
});

test('the same row can be opened from shelf and table, and an unconfirmed commit reuses its original batch and key',async({page})=>{
 const {state,control}=await setup(page);await page.goto('/inventory?task=balance');
 const link=page.getByRole('link',{name:'Исправить количество · 0001 · 00019',exact:true});
 await expect(link).toBeVisible();const rowHref=await link.getAttribute('href');expect(rowHref).toContain('count_date=2026-01-01');
 await page.getByRole('button',{name:'Таблица',exact:true}).click();await expect(link).toHaveAttribute('href',rowHref!);
 await link.focus();await page.keyboard.press('Enter');await expect(form(page)).toContainText('5 kg');
 await page.goto(href);await (await fill(page,'0.01')).click();
 const submit=review(page).getByRole('button',{name:'Импортировать',exact:true});
 await review(page).getByRole('checkbox').check();control.lost=true;control.unconfirmed=true;await submit.click();
 await expect(review(page).getByRole('button',{name:'Проверить состояние импорта'})).toBeVisible();
 await expect(form(page).getByLabel('Исправленное количество (L)')).toBeDisabled();control.lost=false;await submit.click();
 await expect(form(page)).toContainText('Количество в срезе исправлено');
 const commands=state.requests.filter(r=>r.path.endsWith('/commit'));
 expect(commands).toHaveLength(2);expect(commands[0].key).toBeTruthy();expect(commands[1]).toMatchObject({path:commands[0].path,key:commands[0].key,body:commands[0].body});
 await page.waitForLoadState('networkidle');
});

test('leaving a typed correction for the same date in another branch discards its values only on explicit confirmation',async({page})=>{
 const {state}=await setup(page);await page.goto(href);await fill(page,'7.111111111');
 const branch=page.getByRole('combobox',{name:'Филиал',exact:true});
 await branch.selectOption('B-2');let dialog=page.getByRole('dialog');
 await dialog.getByRole('button',{name:'Остаться на странице'}).click();
 await expect(form(page).getByLabel('Исправленное количество (L)')).toHaveValue('7.111111111');
 const preview=form(page).getByRole('button',{name:'Проверить исправление количества'});
 await preview.focus();await preview.evaluate(el=>el.scrollIntoView({block:'center'}));
 expect(await preview.evaluate(el=>{const b=el.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth&&
  el.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))})).toBe(true);
 await page.screenshot({path:test.info().outputPath('stock-count-correction-390.png')});
 await branch.selectOption('B-2');dialog=page.getByRole('dialog');
 await dialog.getByRole('button',{name:'Отменить изменения и перейти'}).click();
 await expect(form(page).getByRole('status')).toContainText('дату или филиал подтвердить не удалось');
 await expect(form(page).getByLabel('Исправленное количество (L)')).toHaveCount(0);
 await expect(page.getByLabel('Причина исправления')).toHaveValue('');expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
