import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const id='0007';
function seller(supplier_id:string,price:string,pack:string,min:number,max:number,lead:number){
 return {supplier_id,supplier_name:'Поставка '+supplier_id,data_origin:'SYNTHETIC',lead_time_days:0,
  offers:[{supplier_id,ingredient_id:id,data_origin:'SYNTHETIC',pack_qty:pack,unit_cost_kzt:price,min_packs:min,max_packs:max,lead_time_days:lead}]};
}
async function setup(page:Page,{kk=false,bad=false,admin=false}={}){
 const stock=fixture(admin?'admin':kk?'analyst':'manager'),control={bad,fullReads:[] as string[],newPrice:'',newPack:''};
 const suppliers=[seller('001','7','1',10,100,0),seller('10','9','2',0,100,0),seller('1','1','5',0,10,2),seller('02','1','2',0,1,0),seller('99-KZ-'+'0'.repeat(48),'5','0',0,1,0)];
 const ingredients=[{ingredient_id:id,ingredient_name:'Ұн',unit:'kg',data_origin:'SYNTHETIC'},{ingredient_id:'0008',ingredient_name:'Май',unit:'L',data_origin:'SYNTHETIC'}];
 await page.setViewportSize({width:390,height:844});await page.addInitScript(v=>localStorage.setItem('asboljam-language',v),kk?'kk':'ru');
 await install(page,stock,async(route,r)=>{
  if(!['/suppliers','/ingredients'].includes(r.path))return false;
  const u=new URL(route.request().url()),rows=r.path==='/ingredients'?ingredients:suppliers;
  const full=u.searchParams.has('cursor')&&u.searchParams.get('limit')==='200'&&u.searchParams.has('branch_id');
  if(full&&control.newPrice)suppliers[1].offers[0].unit_cost_kzt=control.newPrice;
  if(full&&control.newPack)suppliers[1].offers[0].pack_qty=control.newPack;
  const start=full?Number(u.searchParams.get('cursor')):0,n=full?2:rows.length,items=rows.slice(start,start+n);
  if(full)control.fullReads.push(r.path+'@'+start);
  await route.fulfill({json:{...origin,usage_mode:full&&control.bad&&start>0?'TEST':'DEMO',items,total:rows.length,
   next_cursor:start+n<rows.length?String(start+n):null}});return true;
 });
 await page.goto('/suppliers');const panel=page.getByTestId('supplier-offer-comparison');
 await expect(panel).toBeVisible();expect(control.fullReads).toEqual([]);
 await panel.locator('summary').focus();await page.keyboard.press('Enter');
 return {panel,control,stock};
}
for(const kk of [false,true])test('полная стоимость, MOQ, поздние и неполные предложения разделены '+(kk?'kk':'ru'),async({page})=>{
 const {panel,control,stock}=await setup(page,{kk}),w=(k:string,r:string)=>kk?k:r;
 const select=panel.getByRole('combobox',{name:w('Ингредиент','Ингредиент')});
 await select.selectOption(id);await panel.getByLabel(w('Сатып алуға қажет, kg','Нужно купить, kg'),{exact:true}).fill('4,5');
 await expect(panel).toContainText(w('Толық мөлшерге және нөл күндік мерзімге сай','Полное количество при сроке 0 дней')+' · 2 / 5');
 await expect(panel).toContainText('SYNTHETIC / DEMO');expect(control.fullReads).toContain('/suppliers@4');
 const table=panel.getByRole('table'),rows=table.locator('tbody tr');
 await expect(rows).toHaveCount(5);await expect(rows.nth(0).getByRole('rowheader')).toContainText('Поставка 10');
 await expect(panel.getByRole('link',{name:w('Бағаны жаңарту','Обновить цену')})).toHaveCount(0);
 await expect(rows.nth(0).getByRole('cell').nth(1)).toHaveText('3');await expect(rows.nth(0).getByRole('cell').nth(3)).toHaveText('54 ₸');
 await expect(rows.nth(1).getByRole('rowheader')).toContainText('Поставка 001');await expect(rows.nth(1)).toContainText('70 ₸');
 await expect(rows.nth(1)).toContainText(w('Артығы','Излишек')+' · 5.5 kg');
 const delayed=rows.filter({has:page.locator('th small').filter({hasText:/^1$/})});
 await expect(delayed).toContainText(w('Жеткізу мерзімі, күн','Срок поставки, дней')+' · 2');
 const short=rows.filter({hasText:'Поставка 02'});await expect(short).toContainText(w('Жетпейді','Не хватает')+' · 2.5 kg');
 await expect(short.getByRole('cell').nth(3)).toHaveText('—');
 await expect(rows.filter({hasText:'Поставка 99'})).toContainText(w('Ұсыныс шарттары расталмады','Условия предложения не подтверждены'));
 await select.selectOption('0008');const litres=panel.getByLabel(w('Сатып алуға қажет, L','Нужно купить, L'),{exact:true});
 await expect(litres).toHaveValue('');await expect(table).toHaveCount(0);await litres.fill('0');await expect(litres).toHaveAttribute('aria-invalid','true');
 await litres.fill('1');await expect(panel).toContainText(w('Бұл ингредиентке сақталған ұсыныс жоқ.','Для этого ингредиента нет сохранённых предложений.'));
 expect(stock.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
test('неполная или чужая страница не выдаёт более дорогого поставщика за лучший вариант',async({page})=>{
 const {panel,control,stock}=await setup(page,{bad:true});await expect(panel).toContainText('Не удалось проверить полный список предложений.');
 await expect(panel.getByRole('combobox')).toHaveCount(0);await expect(panel.getByRole('table')).toHaveCount(0);
 control.bad=false;await panel.getByRole('button',{name:'Повторить загрузку'}).click();
 await panel.getByRole('combobox',{name:'Ингредиент'}).selectOption(id);await panel.getByLabel('Нужно купить, kg').fill('1');
 await expect(panel.getByRole('table')).toBeVisible();await panel.locator('summary').click();
 expect(stock.requests.every(r=>r.method==='GET')).toBe(true);
});
test('обновление перечитывает цену, старый расчёт уходит при ошибке, длинная сумма и поставка доступны с клавиатуры',async({page})=>{
 const {panel,control}=await setup(page,{admin:true});const select=panel.getByRole('combobox',{name:'Ингредиент'});
 await select.selectOption(id);await panel.getByLabel('Нужно купить, kg',{exact:true}).fill('4,5');
 const table=panel.getByRole('table');await expect(table.locator('tbody tr').first()).toContainText('54 ₸');
 const firstRead=await panel.locator('time').getAttribute('datetime');expect(firstRead).toBeTruthy();
 control.newPrice=control.newPack='999999999999.999999999';await panel.getByRole('button',{name:'Обновить предложения'}).click();
 await expect(table.locator('tbody tr').first()).toContainText('Поставка 001');await expect(panel.locator('time')).not.toHaveAttribute('datetime',firstRead!);
 const row=table.locator('tbody tr').filter({hasText:'Поставка 10'});await expect(row).toContainText('999999999999999999998000.000000000000000001 ₸');
 await expect(row.getByRole('link',{name:'Обновить цену'})).toHaveAttribute('href','/imports?kind=supplier_offers&mode=correction&entry=supplier-price&supplier_id=10&ingredient_id=0007&price_branch=B-1');
 await expect(table.locator('tbody tr').filter({hasText:'Поставка 99'}).getByRole('link')).toHaveCount(0);
 const region=panel.getByRole('region',{name:'Расчёт по сохранённым предложениям'});
 await expect(region).toHaveAccessibleDescription(/Прокрутите таблицу/);await region.focus();
 for(let i=0;i<28;i++)await page.keyboard.press('ArrowRight');
 const last=table.getByRole('columnheader',{name:'Поставка',exact:true});
 await expect.poll(()=>last.evaluate(el=>{const r=el.getBoundingClientRect(),v=el.closest('[role=region]')!.getBoundingClientRect();
  return r.left>=v.left&&r.right<=Math.min(v.right+1,innerWidth)})).toBe(true);
 expect(await row.locator('.supplier-comparison-amount').evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().width<innerWidth)).toBe(true);
 expect(await panel.evaluate(el=>el.getBoundingClientRect().right<=innerWidth&&el.scrollWidth<=el.clientWidth+1)).toBe(true);
 control.bad=true;await panel.getByRole('button',{name:'Обновить предложения'}).click();
 await expect(panel).toContainText('Не удалось проверить полный список предложений.');await expect(table).toHaveCount(0);
});
