import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const route='/inventory?task=orders&branch_id=B-1&receipt_plan=PLAN-A&receipt_version=2&receipt_supplier=S-01';
const path='/suppliers/S-01/contact',basis='1'.repeat(64);
const order={supplier_id:'S-01',supplier_name:'Тест поставщик',plan_id:'PLAN-A',plan_version:2,target_date:'2026-01-01'};
const empty=()=>({person:null as string|null,phone:null as string|null,email:null as string|null,note:null as string|null});
async function setup(page:Page,role='admin',kk=false,directory=false){
 const state=fixture(role),control={fail:'',wrong:'',reads:0,messages:[] as string[],keys:[] as string[],version:0,values:empty()};
 let saved:Record<string,any>|null=null;
 await page.addInitScript(l=>{localStorage.setItem('asboljam-language',l);
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('manual')}}})},kk?'kk':'ru');
 await install(page,state,async(req,r)=>{
  if(r.path==='/suppliers'){
   await req.fulfill({json:{items:[{supplier_id:order.supplier_id,supplier_name:order.supplier_name,offers:[],data_origin:'SYNTHETIC'}],
    total:1,next_cursor:null,...origin}});return true;
  }
  if(r.path==='/stock/order-reconciliation'){
   await req.fulfill({json:{branch_id:'B-1',as_of:'2026-01-01',order,public_context:origin,
    rows:[{ingredient_id:'I-1',unit:'kg',extra_item:false,ordered_qty:'3',received_qty:'0',short_qty:'3',excess_qty:'0'}],
    receipts:[],totals:{actual_cost_kzt:null,known_cost_kzt:'0',unpriced_line_count:0}}});return true;
  }
  if(r.path!==path)return false;
  expect(new URL(req.request().url()).searchParams.get('branch_id')).toBe('B-1');
  if(r.method==='GET'){
   control.reads++;
   const has=Boolean(control.values.phone||control.values.email);
   await req.fulfill({json:{organization_id:'stock-fixture',branch_id:control.wrong==='branch'?'B-2':'B-1',...origin,
    supplier_id:'S-01',supplier_name:control.wrong==='name'?'Другой поставщик':order.supplier_name,version:control.version,basis,
    state:has?'saved':control.version?'cleared':'absent',contact:has?control.values:null,updated_by:control.version?'stock-user':null,
    updated_at:control.version?'2026-01-01T07:50:00+00:00':null}});return true;
  }
  expect(r.method).toBe('PUT');
  control.keys.push(r.key!);control.messages.push(JSON.stringify(r.body));
  if(['408','425','429','retry409'].includes(control.fail)){
   await req.fulfill({status:control.fail==='retry409'?409:Number(control.fail),
    json:{detail:{code:control.fail==='retry409'?'WRITE_CONCURRENT_RETRY':'TEMPORARILY_UNAVAILABLE'}}});return true;
  }
  if(control.fail==='forbidden'||control.fail==='stale'){await req.fulfill({status:control.fail==='stale'?409:403,json:{detail:{code:control.fail==='stale'?'SUPPLIER_CONTACT_VERSION':'ROLE_FORBIDDEN'}}});return true}
  if(saved&&r.key===control.keys[0]&&control.keys.length>1){
   await req.fulfill({json:saved});return true;
  }
  expect(r.body).toMatchObject({expected_version:control.version,expected_basis:basis});
  const next=empty();if(r.body.action!=='clear')for(const k of Object.keys(next) as (keyof typeof next)[])next[k]=r.body[k]||null;
  const changed=(Object.keys(next) as (keyof typeof next)[]).filter(k=>next[k]!==control.values[k]);
  if(changed.length){control.version++;control.values=next}
  saved={organization_id:'stock-fixture',branch_id:'B-1',supplier_id:'S-01',basis,version:control.version,changed_fields:changed};
  if(control.fail==='lost'){await req.abort();return true}
  await req.fulfill({json:saved});return true;
 });
 await page.goto(directory?'/suppliers':route);
 if(directory)await expect(page.getByRole('heading',{name:order.supplier_name,exact:true})).toBeVisible();
 else await expect(page.getByTestId('order-reconciliation')).toBeVisible();
 const title=(kk?'Жеткізушінің байланыс деректері':'Контакт поставщика')+' · '+order.supplier_name;
 return {control,state,button:page.getByRole('button',{name:title,exact:true}),panel:page.getByRole('region',{name:title,exact:true})};
}
test('admin вводит контакт, читает сервер после PUT и отдельно подтверждает очистку',async({page})=>{
 const {control,button,panel}=await setup(page);expect(control.reads).toBe(0);await button.click();
 await expect(panel).toContainText('Для этого филиала контакт ещё не указан.');
 await panel.getByRole('button',{name:'Добавить контакт'}).click();
 const save=panel.getByRole('button',{name:'Сохранить контакт'});await expect(save).toBeDisabled();
 await panel.getByLabel('Рабочая почта',{exact:true}).fill('unknown');await expect(save).toBeDisabled();
 await panel.getByLabel('Рабочая почта',{exact:true}).fill(' desk@example.invalid ');await panel.getByLabel('Заметка о связи',{exact:true}).fill('До полудня');
 await save.click();await expect(panel).toContainText('Карточка проверена.');expect(control.reads).toBe(2);
 await expect(panel.getByLabel('Рабочая почта',{exact:true})).toHaveValue('desk@example.invalid');
 await panel.getByRole('button',{name:'Скопировать · Рабочая почта'}).click();
 await expect(panel).toContainText('Текст выделен.');
 await panel.getByRole('button',{name:'Очистить контакт',exact:true}).click();
 await expect(panel).toContainText('Очистить все контактные данные');expect(control.keys).toHaveLength(1);
 await panel.getByRole('button',{name:'Отмена'}).click();await expect(panel.getByLabel('Рабочая почта',{exact:true})).toHaveValue('desk@example.invalid');
 await panel.getByRole('button',{name:'Очистить контакт',exact:true}).click();
 await panel.getByRole('button',{name:'Подтвердить очистку'}).click();await expect(panel).toContainText('Контактные данные очищены.');
 expect(JSON.parse(control.messages[1])).toEqual({action:'clear',expected_basis:basis,expected_version:1});
 expect(control.reads).toBe(3);
});
test('справочник даёт администратору контакт до первого заказа и предложения',async({page})=>{
 const {control,button,panel}=await setup(page,'admin',false,true);expect(control.reads).toBe(0);
 await expect(page.getByText(/У поставщика нет предложений/)).toBeVisible();
 await button.click();await panel.getByRole('button',{name:'Добавить контакт'}).click();
 await panel.getByLabel('Рабочая почта',{exact:true}).fill('orders@example.invalid');
 await panel.getByRole('button',{name:'Сохранить контакт'}).click();
 await expect(panel.getByLabel('Рабочая почта',{exact:true})).toHaveValue('orders@example.invalid');
 expect(control.reads).toBe(2);expect(control.keys).toHaveLength(1);
});
test('потерянный ответ и временный 403 восстанавливаются тем же ключом и полями',async({page})=>{
 const {control,button,panel}=await setup(page);await button.click();await panel.getByRole('button',{name:'Добавить контакт'}).click();
 await panel.getByLabel('Рабочий телефон',{exact:true}).fill('+7 (000) 000-00-01');control.fail='lost';
 await panel.getByRole('button',{name:'Сохранить контакт'}).click();
 const again=panel.getByRole('button',{name:'Повторить запрос'});await expect(again).toBeVisible();
 control.fail='forbidden';await again.click();await expect(again).toBeVisible();control.fail='';await again.click();
 await expect(panel).toContainText('Карточка проверена.');expect(control.keys).toHaveLength(3);
 expect(new Set(control.keys).size).toBe(1);expect(new Set(control.messages).size).toBe(1);expect(control.version).toBe(1);
});
test('конфликт скрывает устаревший черновик и требует повторно прочитать карточку',async({page})=>{
 const {control,button,panel}=await setup(page);control.values.phone='+7 000 000-00-01';control.version=1;
 await button.click();await panel.getByRole('button',{name:'Изменить контакт'}).click();
 await panel.getByLabel('Рабочий телефон',{exact:true}).fill('+7 000 000-00-02');control.fail='stale';control.values.phone='+7 000 000-00-03';control.version=2;
 await panel.getByRole('button',{name:'Сохранить контакт'}).click();await expect(panel).toContainText('права или источник могли измениться');
 await expect(panel.getByLabel('Рабочий телефон',{exact:true})).toHaveCount(0);await panel.getByRole('button',{name:'Обновить карточку'}).click();
 await expect(panel.getByLabel('Рабочий телефон',{exact:true})).toHaveValue('+7 000 000-00-03');expect(control.keys).toHaveLength(1);
});
test('после потери ответа 408, 425, 429 и временный конфликт сохраняют ключ исходного запроса',async({page})=>{
 const {control,button,panel}=await setup(page);await button.click();await panel.getByRole('button',{name:'Добавить контакт'}).click();
 await panel.getByLabel('Рабочая почта',{exact:true}).fill('staff@example.invalid');control.fail='lost';
 await panel.getByRole('button',{name:'Сохранить контакт'}).click();
 const retry=panel.getByRole('button',{name:'Повторить запрос'});
 for(const failure of ['408','425','429','retry409']){
  await expect(retry).toBeVisible();control.fail=failure;
  const response=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes(path));
  await retry.click();expect((await response).status()).toBe(failure==='retry409'?409:Number(failure));
 }
 control.fail='';await retry.click();await expect(panel).toContainText('Карточка проверена.');
 expect(control.keys).toHaveLength(6);expect(new Set(control.keys).size).toBe(1);expect(new Set(control.messages).size).toBe(1);expect(control.version).toBe(1);
});
for(const wrong of ['name','branch'])test('не показывать адрес из неверного '+wrong,async({page})=>{
 const {control,button,panel}=await setup(page,'manager');control.values.email='hidden@example.invalid';control.version=1;control.wrong=wrong;
 await button.click();await expect(panel).toContainText('Не удалось подтвердить карточку');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
 expect(control.keys).toHaveLength(0);
});
test('қойма қызметкері немесе талдаушы контактілерді оқымайды, менеджер тек көреді',async({page})=>{
 const {control,button,panel}=await setup(page,'manager',true);control.values.phone='+7 000 000-00-01';control.version=1;
 await button.click();await expect(panel.getByLabel('Жұмыс телефоны',{exact:true})).toHaveValue('+7 000 000-00-01');
 await expect(panel.getByRole('button',{name:'Контактіні өзгерту'})).toHaveCount(0);
 expect(control.keys).toHaveLength(0);
 for(const role of ['warehouse','analyst']){
  const actor=await page.context().newPage();const x=await setup(actor,role);await expect(x.button).toHaveCount(0);
  expect(x.control.reads).toBe(0);await actor.close();
 }
});
