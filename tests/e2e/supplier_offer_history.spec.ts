import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

async function setup(page:Page,lang='ru',role='manager',enterQuantity=true){
 const state=fixture(role),control={mode:'full',wrong:'',head:12,long:false,reads:[] as string[]};
 const publicContext={organization_id:'stock-fixture',branch_id:'B-1',data_origin:'SYNTHETIC',usage_mode:'DEMO',source:null};
 const offer={supplier_id:'00081',ingredient_id:'0007',min_packs:0,max_packs:10,pack_qty:'2.5',unit_cost_kzt:'12',
  lead_time_days:0,data_origin:'SYNTHETIC'};
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await install(page,state,async(route,r)=>{
  if(['/ingredients','/suppliers'].includes(r.path)){
   const items=r.path==='/ingredients'?[{ingredient_id:'0007',ingredient_name:'Молоко',unit:'L',data_origin:'SYNTHETIC'}]:
    [{supplier_id:'00081',supplier_name:'Тест',lead_time_days:0,data_origin:'SYNTHETIC',offers:[offer]}];
   await route.fulfill({json:{...origin,items,total:1,next_cursor:null}});return true;
  }
  if(r.path!=='/supplier_offers/price-history')return false;
  const url=new URL(route.request().url()),q=url.searchParams;control.reads.push(q.toString());
  expect(q.get('branch_id')).toBe('B-1');expect(q.get('supplier_id')).toBe('00081');expect(q.get('ingredient_id')).toBe('0007');
  const before=Number(q.get('before_revision'))||control.head+1;
  if(q.has('head_revision')&&Number(q.get('head_revision'))!==control.head){
   await route.fulfill({status:409,json:{detail:{code:'OFFER_HISTORY_CHANGED',message:'Changed'}}});return true}
  const items=Array.from({length:Math.min(before-1,10)},(_,i)=>{
   const revision=before-i-1;
   return {revision,kind:'price_changed',previous_unit_cost_kzt:revision===1?'0.000000001':String(revision-1),
    unit_cost_kzt:String(revision),recorded_at:'2026-01-01T10:05:00+00:00',reason:'Прайс '+revision,actor_id:'operator'};
  });
  const full=control.mode==='full',unknown=control.mode==='unknown';
  if(control.long){items[0].reason='А'.repeat(950);items[0].unit_cost_kzt='999999999999.999999999'}
  const payload={branch_id:'B-1',supplier_id:control.wrong==='pair'?'other':'00081',ingredient_id:'0007',unit:unknown?null:'L',
   current_unit_cost_kzt:unknown?null:control.long?'999999999999.999999999':String(control.head),head_revision:full?control.head:unknown?null:0,
   history_start:full?'previous_price_undated':unknown?'unverified':'no_recorded_revision',items:full?items:[],
   next_before_revision:full&&before>11?items.at(-1)!.revision:null,
   public_context:{...publicContext,organization_id:control.wrong==='source'?'other':'stock-fixture'}};
  if(full&&control.wrong==='chain')items[2].previous_unit_cost_kzt='904';
  await route.fulfill({json:payload});return true;
 });
 await page.goto('/suppliers');const comparison=page.getByTestId('supplier-offer-comparison');
 await comparison.locator('summary').click();await comparison.getByLabel('Ингредиент',{exact:true}).selectOption('0007');
 if(enterQuantity)await comparison.getByLabel(lang==='kk'?'Сатып алуға қажет, L':'Нужно купить, L').fill('2');
 const button=comparison.getByRole('button',{name:lang==='kk'?'Баға тарихы':'История цены',exact:true});
 const history=comparison.getByRole('region',{name:lang==='kk'?'Ұсыныс бағасының тарихы':'История цены предложения',exact:true});
 if(enterQuantity)await expect(button).toBeVisible();
 expect(control.reads).toEqual([]);
 return {button,history,state,control,comparison};
}
test('управляющий читает регистрацию цены по одной паре, листает от новых к старым и закрывает без записи',async({page})=>{
 const {button,history,state,control}=await setup(page);await button.click();
 await expect(history).toContainText('Текущая цена · 12 ₸ / L');await expect(history.getByRole('listitem')).toHaveCount(10);
 await expect(history).toContainText('Прайс 12');
 await history.getByRole('button',{name:'Более ранние записи'}).click();await expect(history.getByRole('listitem')).toHaveCount(2);
 await expect(history).toContainText('0.000000001 → 1 ₸ / L');await expect(history).toContainText('Дата ввода цены, действовавшей до первого изменения, неизвестна.');
 expect(control.reads[1]).toContain('before_revision=3&head_revision=12');
 await history.getByRole('button',{name:'Более новые записи'}).click();await expect(history.getByRole('listitem')).toHaveCount(10);
 await history.getByRole('button',{name:'Закрыть историю'}).click();await expect(history).toHaveCount(0);
 await expect(button).toBeFocused();
 expect(state.requests.every(r=>r.method==='GET')).toBe(true);
});
test('появление новой цены между страницами ведёт к повторному чтению с головы',async({page})=>{
 const {button,history,control}=await setup(page);await button.click();await expect(history.getByRole('listitem')).toHaveCount(10);
 control.head=13;await history.getByRole('button',{name:'Более ранние записи'}).click();
 await expect(history).toContainText('Предложение изменилось');await expect(history.getByRole('listitem')).toHaveCount(0);
 await history.getByRole('button',{name:'Обновить историю'}).click();await expect(history).toContainText('Текущая цена · 13');
 await expect(history).toContainText('Цена в сравнении устарела.');
});
for(const wrong of ['pair','source','chain'])test('ошибочная история скрывает цены и причины: '+wrong,async({page})=>{
 const {button,history,control}=await setup(page);control.wrong=wrong;await button.click();
 await expect(history).toContainText('Не удалось подтвердить историю');await expect(history.getByRole('listitem')).toHaveCount(0);
 await expect(history).not.toContainText('Прайс 12');
 control.wrong='';await history.getByRole('button',{name:'Обновить историю'}).click();await expect(history).toContainText('Прайс 12');
});
test('аналитик көне бағамен және шығу тегі расталмаған бағамен танысады',async({page})=>{
 const {button,history,state,control}=await setup(page,'kk','analyst');control.mode='legacy';await button.click();
 await expect(history).toContainText('Бағаның енгізілген күні белгісіз.');await expect(history.locator('time')).toHaveCount(0);
 await history.getByRole('button',{name:'Тарихты жабу'}).click();control.mode='unknown';await button.click();
 await expect(history).toContainText('ағымдағы дерек көзімен байланыстыратын жазба жоқ.');
 await expect(history).not.toContainText('Қазіргі баға');expect(state.requests.every(r=>r.method==='GET')).toBe(true);
});
test('390 px: история открывается без количества, длинная причина и точная цена помещаются в экран',async({page},testInfo)=>{
 await page.setViewportSize({width:390,height:844});
 const {control,comparison,history}=await setup(page,'ru','manager',false);
 const chooser=comparison.getByLabel('История цены у поставщика',{exact:true});
 await expect(comparison.getByLabel('Нужно купить, L')).toHaveValue('');
 control.long=true;await chooser.selectOption('00081');
 await expect(history.getByRole('heading')).toBeFocused();
 await expect(history).toContainText('999999999999.999999999');
 const details=history.getByRole('listitem').first().locator('details');
 await expect(details.locator('p')).not.toBeVisible();
 await page.screenshot({path:testInfo.outputPath('history-390.png')});
 await details.locator('summary').click();
 await expect(details.locator('p')).toHaveText('А'.repeat(950));
 const dimensions=await history.evaluate(el=>({right:el.getBoundingClientRect().right,content:el.scrollWidth,width:el.clientWidth,
  document:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth}));
 expect(dimensions.right).toBeLessThanOrEqual(390);expect(dimensions.content).toBeLessThanOrEqual(dimensions.width+1);
 expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport+1);
 await history.getByRole('listitem').first().screenshot({path:testInfo.outputPath('history-reason-390.png')});
 await history.getByRole('button',{name:'Закрыть историю'}).click();await expect(chooser).toBeFocused();
 expect(control.reads).toHaveLength(1);
});
