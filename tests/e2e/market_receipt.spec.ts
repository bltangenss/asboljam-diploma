import {expect,test} from '@playwright/test';
import {doc,enter,fixture,install,origin,preview,receipt,task} from './stockLedgerFixture';

const market='internal_market_record';
const finalCheck='Сауда нүктесін және төленген бағаларды тексердім. Сатып алуды ішкі жазба бойынша тіркеймін.';
test('market record requires seller and price on each line, then explicit separate confirmation',async({page})=>{
 const state=fixture();await install(page,state);await enter(page);const form=doc(page);
 const validate=form.getByRole('button',{name:'Құжатты алдын ала тексеру'});
 await validate.click();await expect(page.getByRole('alert')).toContainText('Кірістің негізін таңдаңыз.');
 await receipt(page);await form.getByLabel('Кіріс негізі').selectOption(market);
 await form.getByLabel('Ішкі жазба нөмірі').fill(' MARKET-6 ');await validate.click();await expect(page.getByRole('alert')).toContainText('Сауда нүктесін немесе сатушыны көрсетіңіз.');
 await form.getByLabel('Сауда нүктесі немесе сатушы').fill('22-қатар');await validate.click();await expect(page.getByRole('alert')).toContainText('нақты сатып алу бағасын енгізіңіз.');
 expect(state.requests.filter(r=>r.path==='/stock/movements/preview')).toHaveLength(0);
 await form.getByLabel(/Нақты сатып алу бағасы 1/).fill('475,20');await preview(page);
 const checked=state.requests.find(r=>r.path==='/stock/movements/preview')!;
 expect(checked.body).toMatchObject({source_reference:'MARKET-6',receipt_basis:market,supplier_name:'22-қатар'});expect(checked.body).not.toHaveProperty('confirm_internal_receipt');
 const review=page.getByRole('region',{name:'Өткізер алдындағы тексеру'});
 await expect(review).toContainText('Базардағы сатып алу туралы ішкі жазба');await expect(review).toContainText('475.20');
 await review.getByLabel('Күнді, себебін, партиялар мен мөлшерлерді тексердім.').check();const post=review.getByRole('button',{name:'Құжатты өткізу'});
 await expect(post).toBeDisabled();await review.getByLabel(finalCheck).check();await expect(post).toBeEnabled();
 await form.getByLabel('Ішкі жазба нөмірі').fill('MARKET-7');await expect(review).toHaveCount(0);await preview(page);await expect(review.getByLabel(finalCheck)).not.toBeChecked();
 await review.getByLabel(finalCheck).check();await review.getByLabel('Күнді, себебін, партиялар мен мөлшерлерді тексердім.').check();await post.click();
 await expect.poll(()=>state.postCount).toBe(1);expect(state.requests.find(r=>r.path==='/stock/movements'&&r.method==='POST')?.body).toMatchObject({receipt_basis:market,confirm_internal_receipt:true,source_reference:'MARKET-7'});
 await expect(form.getByLabel('Кіріс негізі')).toHaveValue('');
});

test('receipt with replaced basis in its preview has no commit controls',async({page})=>{
 const state=fixture();await install(page,state,async(route,r)=>{
  if(r.path!=='/stock/movements/preview')return false;
  await route.fulfill({json:{operation:'movement',receipt_basis:'external_invoice',internal_number:r.body.source_reference,supplier_name:r.body.supplier_name,entries:r.body.lines}});return true;
 });
 await enter(page);await receipt(page);const form=doc(page);await form.getByLabel('Кіріс негізі').selectOption(market);
 await form.getByLabel('Сауда нүктесі немесе сатушы').fill('Market');await form.getByLabel(/Нақты сатып алу бағасы 1/).fill('4');
 await form.getByRole('button',{name:'Құжатты алдын ала тексеру'}).click();await expect(page.getByRole('alert')).toContainText('кіріс негізі немесе ішкі нөмір сәйкес келмеді');await expect(page.getByRole('button',{name:'Құжатты өткізу'})).toHaveCount(0);
});

test('history and prices filter receipt basis and preserve receipts with unknown origin',async({page})=>{
 const state=fixture('analyst'),calls:string[]=[];
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await install(page,state,async(route,r)=>{
  if(!['/stock/movements','/stock/purchase-prices'].includes(r.path))return false;
  const params=new URL(route.request().url()).searchParams,basis=params.get('receipt_basis');calls.push(r.path+' '+basis);
  const base={kind:'receipt',business_date:'2026-01-01',reason:'Fixture',ingredient_id:'I-1',lot_id:'Lot',unit:'kg',unit_cost_kzt:'150',supplier_name:'Trading outlet'};
  const rows=[{...base,id:'one',movement_id:'one',sequence:1,source_reference:'MARKET',receipt_basis:market,internal_number:'MARKET'},{...base,id:'two',movement_id:'two',sequence:2,source_reference:'OLD'}];
  await route.fulfill({json:{...origin,branch_id:'B-1',as_of:'2026-01-01',items:rows.filter(row=>!basis||(row.receipt_basis??'unspecified')===basis),next_cursor:null}});return true;
 });
 await page.goto('/inventory?task=history');const history=page.locator('#stock-history');
 await expect(history.getByRole('row').filter({hasText:'OLD'})).toContainText('Основание не указано');await history.getByLabel('Основание прихода').selectOption(market);
 await expect(history.getByRole('row').filter({hasText:'OLD'})).toHaveCount(0);await expect(history).toContainText('MARKET');expect(calls).toContain('/stock/movements '+market);
 await task(page,'prices');const prices=page.getByRole('region',{name:'Закупочные цены',exact:true});await prices.getByLabel('Основание прихода').selectOption('unspecified');
 await expect(prices).toContainText('OLD');await expect(prices.getByRole('row').filter({hasText:'MARKET'})).toHaveCount(0);expect(calls).toContain('/stock/purchase-prices unspecified');
});
