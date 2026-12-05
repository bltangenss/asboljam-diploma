import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const link='/imports?kind=supplier_offers&mode=correction&entry=supplier-price&supplier_id=00081&ingredient_id=0007&price_branch=B-1';
const old={supplier_id:'00081',ingredient_id:'0007',pack_qty:'1.5000000000E+0',unit_cost_kzt:'9.99999999999E+2',
 min_packs:0,max_packs:20,lead_time_days:2,data_origin:'SYNTHETIC'};
async function setup(page:Page,lang='ru',role='admin'){
 const state=fixture(role),control={corrupt:'',lost:false,wrongReceipt:false,duplicate:false,stale:false};
 type Preview=Record<string,any>;
 let preview:Preview|null=null;
 await page.addInitScript(v=>localStorage.setItem('asboljam-language',v),lang);
 await install(page,state,async(route,r)=>{
  const respond=(obj:unknown)=>route.fulfill({json:obj});
  if(['/suppliers','/ingredients'].includes(r.path)){
   const items=r.path==='/suppliers'?[{supplier_id:'00081',supplier_name:'Тест',lead_time_days:0,data_origin:'SYNTHETIC',offers:control.duplicate?[old,old]:[old]}]:
    [{ingredient_id:'0007',ingredient_name:'Сүт',unit:'L',data_origin:'SYNTHETIC'}];
   await respond({...origin,items,next_cursor:null,total:1});return true;
  }
  if(r.path==='/imports/preview'){
   const csv=r.body.csv_text.split('\n')[1].split(',');
   const next={...old,unit_cost_kzt:csv[3],pack_qty:csv[2]};
   const before={...old,...(control.corrupt==='old'?{unit_cost_kzt:'78'}:{})};
   const after={...next,...(control.corrupt==='terms'?{lead_time_days:7}:{})};
   const same=csv[3]==='999.999999999';
   preview={id:'batch-priced',status:'preview',kind:'supplier_offers',mode:'correction',reason:r.body.reason,scan_complete:true,validation_complete:true,
    row_count:1,errors:[],valid:true,can_commit:true,source:{...r.body.source,data_origin:'SYNTHETIC',usage_mode:'DEMO',source_contract:control.corrupt==='scope'?{}:null},
    counts:{parsed:1,new:0,updated:same?0:1,unchanged:same?1:0},preview:[next],changes:[{key:'["00081","0007"]',operation:same?'unchanged':'update',before,after}]};
   await respond(preview);return true;
  }
  if(r.path==='/imports/batch-priced/commit'){
   if(control.stale){await route.fulfill({status:409,json:{error:{code:'STALE_IMPORT',message:'Changed'}}});return true}
   if(control.lost){await route.abort('failed');return true}
   await respond({id:'batch-priced',status:'committed',row_count:1,updated_rows:preview?.counts.updated,inserted_rows:0,unchanged_rows:preview?.counts.unchanged});return true;
  }
  if(r.path==='/imports/batch-priced'){
   await respond({...preview,id:control.wrongReceipt?'different':'batch-priced',status:'committed',can_commit:false,
    receipt:{id:'batch-priced',status:'committed',row_count:1,updated_rows:1,inserted_rows:0,unchanged_rows:0}});return true;
  }
  return false;
 });
 return {state,control};
}
async function fill(page:Page,price='0'){
 const form=page.getByRole('region',{name:'Изменение цены предложения'});
 await form.getByLabel('Новая цена (₸ / L)').fill(price);
 await page.getByLabel('Причина исправления').fill('Новый прайс');
 return form.getByRole('button',{name:'Проверить изменение цены'});
}
test('аралас жазылған бағадан нөлге: себеп, бастапқы нөлдер, салыстыру және қолмен растау',async({page})=>{
 const {state}=await setup(page,'kk');await page.goto(link+'&price=87');
 const form=page.getByRole('region',{name:'Ұсыныс бағасын түзету'}),check=form.getByRole('button',{name:'Баға өзгерісін тексеру'});
 await expect(form.getByLabel('Жаңа баға (₸ / L)')).toHaveValue('');
 await expect(form).toContainText('999.999999999 ₸ / L');
 await form.getByLabel('Жаңа баға (₸ / L)').fill('0');await expect(check).toBeDisabled();
 await page.getByLabel('Түзету себебі').fill('Жаңа баға');await check.click();
 const sent=state.requests.find(r=>r.path==='/imports/preview')!.body;
 expect(sent.csv_text).toBe('supplier_id,ingredient_id,pack_qty,unit_cost_kzt,min_packs,max_packs,lead_time_days,data_origin\n00081,0007,1.5,0,0,20,2,SYNTHETIC\n');
 expect(sent).toMatchObject({mode:'correction',reason:'Жаңа баға',source:{source_id:'manual_supplier_offer_price',mapping_version:'canonical-v1'}});
 const review=page.locator('.import-review');await expect(review.locator('.import-change-list')).toContainText('9.99999999999E+2');
 const save=review.getByRole('button').filter({has:page.locator('svg.lucide-database')});await expect(save).toBeDisabled();
 await review.getByRole('checkbox').check();await save.click();await expect(review).toContainText('Деректер сақталды');
 expect(state.requests.filter(r=>r.path.endsWith('/commit')).map(r=>r.key)).toEqual([expect.any(String)]);
});
for(const corrupt of ['old','terms','scope']){
 test('подмена '+corrupt+' требует новой сверки',async({page})=>{
  const {control,state}=await setup(page);control.corrupt=corrupt;await page.goto(link);await (await fill(page,'0,000000001')).click();
  await expect(page.getByRole('alert')).toContainText('не совпали с просмотренными данными');
  await expect(page.locator('.import-review')).toHaveCount(0);
  control.corrupt='';await page.getByRole('button',{name:'Обновить предложение',exact:true}).click();
  await expect(page.getByLabel('Новая цена (₸ / L)')).toHaveValue('');
  await (await fill(page,'0,000000001')).click();await expect(page.locator('.import-review')).toContainText('Проверено. Можно сохранить.');
  expect(state.requests.filter(r=>r.path.endsWith('/commit'))).toHaveLength(0);
 });
}
test('прямая ссылка другого филиала, повторяющаяся пара и неподходящие роли',async({page})=>{
 const {control,state}=await setup(page);await page.goto(link.replace('B-1','B-2'));
 const form=page.getByRole('region',{name:'Изменение цены предложения'});
 await expect(form.getByLabel('Поставщик',{exact:true})).toHaveValue('');
 control.duplicate=true;await page.goto(link);await expect(form).toContainText('для этой пары не подтверждены');
 await expect(form.getByLabel('Новая цена (₸ / L)')).toHaveCount(0);
 for(const role of ['manager','analyst','warehouse']){state.role=role;await page.goto(link);
  await expect(page.getByRole('heading',{name:'Обновить цену предложения'})).toHaveCount(0);
  await expect(page.locator('.import-builder select option[value="supplier_offers"]')).toHaveCount(0)}
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
test('неопределённое сохранение требует совпадения пакетной квитанции и не вызывает повторного commit',async({page})=>{
 const {control,state}=await setup(page);control.lost=true;control.wrongReceipt=true;await page.goto(link);await (await fill(page)).click();
 const review=page.locator('.import-review');await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Не удалось сверить статус');
 await expect(page.getByLabel('Новая цена (₸ / L)')).toBeDisabled();
 control.wrongReceipt=false;await review.getByRole('button',{name:'Проверить состояние импорта',exact:true}).click();
 await expect(review).toContainText('Данные сохранены');expect(state.requests.filter(r=>r.path.endsWith('/commit'))).toHaveLength(1);
});
test('после конкурентного обновления сохранение требует нового preview',async({page})=>{
 const {control,state}=await setup(page);control.stale=true;await page.goto(link);await (await fill(page)).click();
 const review=page.locator('.import-review'),save=review.getByRole('button',{name:'Импортировать',exact:true});
 await review.getByRole('checkbox').check();await save.click();await expect(save).toBeDisabled();
 await expect(review.getByRole('heading',{name:'Данные сохранены'})).toHaveCount(0);
 expect(state.requests.filter(r=>r.path.endsWith('/commit'))).toHaveLength(1);
});
test('равная девятизначная цена классифицируется как неизменённая',async({page})=>{
 const {state}=await setup(page);await page.goto(link);await (await fill(page,'999,999999999')).click();
 const review=page.locator('.import-review');await expect(review.getByRole('checkbox')).toBeVisible();
 await expect(review.locator('.import-change-list')).toContainText('999.999999999');
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(review.getByRole('heading',{name:'Данные сохранены'})).toBeVisible();
 expect(state.requests.filter(r=>r.path.endsWith('/commit'))).toHaveLength(1);
});
