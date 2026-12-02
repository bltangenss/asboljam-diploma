import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const day='2026-01-01';
const doc=(version:number,price='120.00')=>({version,status:'reported',report:{source_kind:'z_report',source_reference:'Z-1',currency:'KZT',all_registers_included:true,sale_receipt_count:1,sales_amount_kzt:price,refund_amount_kzt:'0.00',net_turnover_kzt:price,average_sale_receipt_kzt:price},recorded_at:'2026-01-01T00:00:00Z',correction_reason:version>1?'Изменение отчёта':null});
async function mount(page:Page,mode:'retry'|'conflict'|'quiet'|'changed_amount',lang='ru',role='manager'){
 const state=fixture(role);let version=mode==='quiet'?0:1,dropped=false;
 await page.addInitScript(language=>localStorage.setItem('asboljam-language',language),lang);
 await install(page,state,async(route,r)=>{
  if(r.path!=='/cash-day')return false;
  const scope={...origin,branch_id:'B-1',business_date:day,business_today:day,write_allowed:role==='manager',day_closed:false};
  if(r.method==='GET'){
   const item=version?doc(version):{version:0,status:'missing',report:null,recorded_at:null,correction_reason:null};
   await route.fulfill({json:{...scope,...item}});return true;
  }
  if(!dropped){dropped=true;version=2;
   if(mode==='retry')await route.abort('failed');
   else if(mode==='changed_amount')await route.fulfill({json:{...scope,...doc(version,'1.00'),correction_reason:r.body.correction_reason}});
   else await route.fulfill({status:409,json:{detail:{code:'CASH_VERSION_CONFLICT',message:'Changed'}}});
   return true;
  }
  version=r.body.expected_version+1;await route.fulfill({json:{...scope,...doc(version,r.body.sales_amount_kzt),correction_reason:r.body.correction_reason??null}});return true;
 });
 await page.goto('/sales');const area=page.getByTestId('cash-day');
 async function edit(){await area.locator('summary').first().click();await area.getByRole('button',{name:'Исправить сводку'}).click();await area.getByLabel('Оплаченные продажи после скидок, ₸').fill('150.00');await area.getByLabel('Причина исправления').fill('Новый итоговый отчёт');await area.getByLabel(/Я проверил, что учтены все кассы/).check()}
 return {area,state,edit};
}

test('a lost reply retains the exact command and idempotency key',async({page})=>{
 const {area,state,edit}=await mount(page,'retry');await edit();
 await area.getByRole('button',{name:'Сохранить кассовую сводку'}).click();await expect(area).toContainText('Сохранение не подтверждено');
 await expect(area.getByLabel('Оплаченные продажи после скидок, ₸')).toBeDisabled();await area.getByRole('button',{name:'Повторить ту же команду'}).click();
 await expect(area).toContainText('Кассовая сводка сохранена.');const posts=state.requests.filter(r=>r.path==='/cash-day'&&r.method==='POST');
 expect(posts).toHaveLength(2);expect(posts[1].key).toBe(posts[0].key);expect(posts[1].body).toEqual(posts[0].body);
});
test('a concurrent correction requires review, a new version and a new key',async({page})=>{
 const {area,state,edit}=await mount(page,'conflict');await edit();const save=area.getByRole('button',{name:'Сохранить кассовую сводку'});
 await save.click();await expect(area).toContainText('Актуальная версия · 2');await expect(save).toBeDisabled();await expect(area.getByLabel('Оплаченные продажи после скидок, ₸')).toHaveValue('150.00');
 await area.getByRole('button',{name:'Сверить мои значения с этой версией'}).click();await expect(save).toBeDisabled();await area.getByLabel(/Я проверил, что учтены все кассы/).check();
 await save.click();await expect(area).toContainText('Кассовая сводка сохранена.');const posts=state.requests.filter(r=>r.path==='/cash-day'&&r.method==='POST');expect(posts.map(r=>r.body.expected_version)).toEqual([1,2]);expect(posts[0].key).not.toBe(posts[1].key);
});
test('an acknowledgement with a different paid amount cannot confirm a correction',async({page})=>{
 const {area,edit}=await mount(page,'changed_amount');await edit();await area.getByRole('button',{name:'Сохранить кассовую сводку'}).click();
 await expect(area).toContainText('Сохранение не подтверждено');await expect(area).not.toContainText('Кассовая сводка сохранена.');
});
test('Kazakh synthetic day is fixed and an absent report has no numeric total',async({page})=>{
 const {area,state}=await mount(page,'quiet','kk','analyst');
 await expect(area.locator('summary').first()).toBeVisible();expect(state.requests.filter(r=>r.path==='/cash-day')).toHaveLength(0);
 await area.locator('summary').first().click();await expect(area).toContainText('Бұл күнге есеп енгізілмеген.');await expect(area.getByLabel('Касса күні')).toHaveAttribute('readonly','');
 await expect(area.locator('.cash-values')).toHaveCount(0);await expect(area.getByRole('button',{name:'Касса есебін енгізу'})).toHaveCount(0);
});
