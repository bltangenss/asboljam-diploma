import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const id='settlement-A',baseline={id,branch_id:'B-1',channel_code:'WOLT',report_reference:'A-1',period_start:'2025-12-26',period_end:'2026-01-01',currency:'KZT',status:'reported',version:1,
 correction_reason:null,recorded_at:'2026-01-01T03:00:00Z',...origin,report:{complete:true,sales_after_discounts_kzt:'999999999999.99',refunds_kzt:'0.01',commission_kzt:'0.02',other_withholdings_kzt:'0.03',compensation_kzt:'0.04',
 expected_payout_kzt:'999999999999.97',bank_match:'unmatched',bank_transfers:[],actual_transfer_kzt:null,discrepancy_kzt:null,match_status:'awaiting_transfer'}};
async function setup(page:Page,role='manager',failure:''|'conflict'|'lost'|'reference'=''){
 const state=fixture(role);let current:any=baseline,attempt=0;const commands:any[]=[];
 await install(page,state,async(route,r)=>{
  if(!r.path.startsWith('/platform-settlements'))return false;
  const u=new URL(route.request().url());
  if(r.method==='GET'){const json=r.path.endsWith(id)?{...current,history:[current]}:{branch_id:'B-1',...origin,business_today:'2026-01-01',scenario_date:'2026-01-01',write_allowed:role==='manager',date_from:u.searchParams.get('date_from'),date_to:u.searchParams.get('date_to'),items:[current],total:1,next_cursor:null};await route.fulfill({json});return true}
  commands.push(r);attempt++;
  if(failure==='conflict'){await route.fulfill({status:409,json:{detail:{code:'SETTLEMENT_VERSION_CONFLICT'}}});return true}
  if(failure==='lost'&&attempt===1){await route.abort('failed');return true}
  const b=r.body;
  current={...baseline,version:b.expected_version+1,correction_reason:b.correction_reason,report:{...baseline.report,bank_match:'exclusive_complete',bank_transfers:b.bank_transfers,actual_transfer_kzt:'-0.02',discrepancy_kzt:'-999999999999.99',match_status:'difference'}};
  if(failure==='reference')current.report.bank_transfers=current.report.bank_transfers.map((t:any)=>({...t,bank_reference:t.bank_reference+'X'}));
  await route.fulfill({json:current});return true;
 });
 return {commands,state};
}
async function open(page:Page,lang='ru'){
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 await page.goto('/sales');const box=page.getByTestId('platform-settlements');await box.locator(':scope>summary').click();return box;
}
async function editTransfers(page:Page){
 const box=await open(page);await box.getByRole('button',{name:'WOLT · A-1'}).click();await box.getByRole('button',{name:'Исправить отчёт'}).click();const form=box.getByTestId('settlement-form');
 await form.getByLabel('Состояние переводов').selectOption('exclusive_complete');
 await form.getByLabel('Сумма, ₸ 1',{exact:true}).fill('999999999999,97');await form.getByLabel('Внутренний номер операции 1').fill('ABC-1');
 await form.getByRole('button',{name:'Добавить перевод'}).click();await form.getByLabel('Сумма, ₸ 2',{exact:true}).fill('-999999999999,99');await form.getByLabel('Внутренний номер операции 2').fill('abc-1');
 await expect(form.getByRole('alert')).toContainText('свой внутренний номер');await form.getByLabel('Внутренний номер операции 2').fill('ABC-2');
 await form.getByLabel('Причина исправления').fill('Все переводы подтверждены');await form.getByLabel('Я проверил все суммы отчёта площадки.').check();await form.getByLabel('Я проверил, что перечислены все переводы и каждый относится только к этому отчёту.').check();
 return {box,form};
}
test('Большие подписанные операции сверяются до тиына, после потери ответа повторяется ровно та же команда',async({page})=>{
 const {commands}=await setup(page,'manager','lost');const {box,form}=await editTransfers(page);
 await expect(form).toContainText('Сумма банка · -0.02 ₸. Банк минус отчёт · -999999999999.99 ₸.');
 await form.getByRole('button',{name:'Сохранить отчёт площадки'}).click();await expect(form).toContainText('Сохранение не подтверждено');
 await expect(form.getByLabel('Возвраты',{exact:true})).toBeDisabled();await form.getByRole('button',{name:'Повторить ту же команду'}).click();await expect(box).toContainText('Отчёт площадки сохранён');
 expect(commands).toHaveLength(2);expect(commands[1].key).toBe(commands[0].key);expect(commands[1].body).toEqual(commands[0].body);
 await expect(box.getByTestId('settlement-outcomes')).toContainText('-999999999999.99 ₸');
});
test('Конфликт версии сохраняет поля формы и исключает повторное подтверждение устаревшего отчёта',async({page})=>{
 const {commands}=await setup(page,'manager','conflict');const {form}=await editTransfers(page);
 await form.getByRole('button',{name:'Сохранить отчёт площадки'}).click();await expect(form).toContainText('Версия отчёта или его источник изменились');
 await expect(form.getByLabel('Сумма, ₸ 2',{exact:true})).toHaveValue('-999999999999,99');await expect(form.getByRole('button',{name:'Сохранить отчёт площадки'})).toBeDisabled();expect(commands).toHaveLength(1);
});
test('Совпадающей суммы банка недостаточно для подтверждения, если номера операций изменились',async({page})=>{
 await setup(page,'manager','reference');const {box,form}=await editTransfers(page);
 await form.getByRole('button',{name:'Сохранить отчёт площадки'}).click();
 await expect(form).toContainText('Сохранение не подтверждено');await expect(form.getByLabel('Внутренний номер операции 1')).toBeDisabled();
 await expect(box).not.toContainText('Отчёт площадки сохранён.');
});
test('Аналитик читает несверенный отчёт на KK без сумм банка или прав ввода',async({page})=>{
 const {state}=await setup(page,'analyst');await page.setViewportSize({width:390,height:844});
 const box=await open(page,'kk');await box.getByRole('button',{name:'WOLT · A-1'}).click();
 await expect(box.getByTestId('settlement-outcomes')).toContainText('Әлі салыстырылмаған');await expect(box.getByRole('button',{name:'Платформа есебін енгізу'})).toHaveCount(0);await expect(box.getByTestId('settlement-form')).toHaveCount(0);
 expect(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
});
test('Кладовщик не вызывает финансовый API',async({page})=>{
 const {state}=await setup(page,'warehouse');await page.goto('/sales');await expect(page.locator('main')).toBeVisible();await expect(page.getByTestId('platform-settlements')).toHaveCount(0);expect(state.requests.some(r=>r.path.startsWith('/platform-settlements'))).toBe(false);
});
