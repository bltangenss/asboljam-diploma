import {test,expect} from '@playwright/test';
import {fixture,install,enter,doc,receipt,preview,confirm,task,origin} from './stockLedgerFixture';

const historyRow={movement_id:'incoming-1',business_date:'2026-01-01',ingredient_id:'I-1',lot_id:'batch-1',unit:'kg',source_reference:'INV-391',supplier_name:'Ақ бидай',unit_cost_kzt:'127.50',previous_unit_cost_kzt:'100',change_pct:'27.50'};

test('paid price and vendor follow receipt preview, changes invalidate it, zero survives posting',async({page})=>{
 const state=fixture();await install(page,state,async(route,r)=>{
  if(r.path!=='/stock/movements/preview')return false;
  await route.fulfill({json:{operation:'movement',supplier_invoice_number:r.body.supplier_invoice_number,source_reference:'FIXTURE-INTERNAL',receipt_basis:r.body.receipt_basis,preview_fingerprint:'f'.repeat(64),supplier_name:r.body.supplier_name,entries:r.body.lines.map((line:any)=>({...line,quantity_delta:line.quantity})),balances_after:[],balances_before:[]}});return true;
 });
 await enter(page);await receipt(page);
 const form=doc(page),vendor=form.getByLabel('Жеткізушінің атауы (міндетті емес)'),price=form.getByLabel('Нақты сатып алу бағасы 1 (₸/kg)');
 await vendor.fill(' Ақ бидай ');await price.fill('12,345');await form.getByRole('button',{name:'Құжатты алдын ала тексеру'}).click();
 await expect(page.getByRole('alert').filter({hasText:'екі ондық таңбамен'})).toBeVisible();expect(state.requests.some(r=>r.path==='/stock/movements/preview')).toBe(false);
 await price.fill('127,50');await preview(page);
 const review=page.getByRole('region',{name:'Өткізер алдындағы тексеру'});
 await expect(review).toContainText('127.50 ₸/kg');await expect(review).toContainText('Ақ бидай');
 await price.fill('0');await expect(review).toHaveCount(0);await preview(page);await confirm(page);
 await expect.poll(()=>state.postCount).toBe(1);const posted=state.requests.find(r=>r.path==='/stock/movements'&&r.method==='POST')!;
 expect(posted.body.lines[0].unit_cost_kzt).toBe('0');expect(posted.body.supplier_name).toBe('Ақ бидай');await expect(vendor).toHaveValue('');
});

test('optional fields stay absent on unpriced receipt and are stripped from waste',async({page})=>{
 const state=fixture();await install(page,state);await enter(page);await receipt(page);await preview(page);
 function latest(){return state.requests.filter(r=>r.path==='/stock/movements/preview').at(-1)!.body}
 expect(latest()).not.toHaveProperty('supplier_name');expect(latest().lines[0]).not.toHaveProperty('unit_cost_kzt');
 const form=doc(page);await form.getByLabel('Жеткізушінің атауы (міндетті емес)').fill('Өндіруші');await form.getByLabel('Нақты сатып алу бағасы 1 (₸/kg)').fill('400');
 await form.getByLabel('Қозғалыс түрі').selectOption('waste');await expect(form.getByLabel(/Нақты сатып алу бағасы/)).toHaveCount(0);
 await preview(page);expect(latest().kind).toBe('waste');expect(latest()).not.toHaveProperty('supplier_name');expect(latest().lines[0]).not.toHaveProperty('unit_cost_kzt');
});

test('price history shows a comparable change, exact supplier filter, missing price and source document',async({page})=>{
 const state=fixture('analyst');await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));await page.setViewportSize({width:390,height:844});
 const calls:URLSearchParams[]=[];await install(page,state,async(route,r)=>{
  if(r.path!=='/stock/purchase-prices')return false;
  const q=new URL(route.request().url()).searchParams;calls.push(q);
  const blank={...historyRow,movement_id:'old',lot_id:'old-lot',supplier_name:null,unit_cost_kzt:null,previous_unit_cost_kzt:null,change_pct:null};
  await route.fulfill({json:{...origin,branch_id:q.get('branch_id'),as_of:q.get('as_of'),items:q.get('ingredient_id')==='I-2'||q.get('branch_id')==='B-2'?[]:q.has('supplier_name')?[historyRow]:[historyRow,blank],next_cursor:null}});return true;
 });
 await page.goto('/inventory?task=prices');const panel=page.getByRole('region',{name:'Закупочные цены',exact:true});
 await expect(panel).toContainText('+27.50%');await expect(panel).toContainText('ранее 100 ₸/kg');await expect(panel).toContainText('INV-391');await expect(panel).toContainText('Цена неизвестна');
 await panel.getByLabel('Точное название поставщика').fill('Ақ бидай');await panel.getByRole('button',{name:'Применить фильтр'}).click();await expect.poll(()=>calls.at(-1)?.get('supplier_name')).toBe('Ақ бидай');await expect(panel.getByText('Цена неизвестна')).toHaveCount(0);
 await panel.getByLabel('По дату включительно').fill('2025-12-30');await expect.poll(()=>calls.at(-1)?.get('as_of')).toBe('2025-12-30');await panel.getByRole('combobox',{name:'Ингредиент',exact:true}).selectOption('I-2');await expect(panel).toContainText('приходы по этим условиям отсутствуют');
 await page.getByLabel('Филиал',{exact:true}).selectOption('B-2');await task(page,'prices');await expect(panel).toContainText('приходы по этим условиям отсутствуют');await expect(panel).not.toContainText('Ақ бидай');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(state.requests.some(r=>r.method==='POST')).toBe(false);
});

test('a preview that drops a requested invoice price cannot be posted',async({page})=>{
 const state=fixture();await install(page,state,async(route,r)=>{
  if(r.path!=='/stock/movements/preview')return false;
  await route.fulfill({json:{operation:'movement',receipt_basis:r.body.receipt_basis,preview_fingerprint:'d'.repeat(64),entries:r.body.lines.map(({unit_cost_kzt,...line}:any)=>({...line,quantity_delta:line.quantity}))}});return true;
 });
 await enter(page);await receipt(page);await doc(page).getByLabel('Нақты сатып алу бағасы 1 (₸/kg)').fill('23,00');
 await doc(page).getByRole('button',{name:'Құжатты алдын ала тексеру'}).click();await expect(page.getByRole('alert').filter({hasText:'баға сәйкес келмеді'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Өткізер алдындағы тексеру'})).toHaveCount(0);expect(state.postCount).toBe(0);
});

test('price-service error stays distinct from empty history and can be retried',async({page})=>{
 const state=fixture();let attempts=0;await install(page,state,async(route,r)=>{
  if(r.path!=='/stock/purchase-prices')return false;
  const asOf=new URL(route.request().url()).searchParams.get('as_of');
  if(++attempts===1)await route.fulfill({status:503,json:{detail:{code:'TEST_ERROR',message:'fixture'}}});
  else await route.fulfill({json:{...origin,branch_id:'B-1',as_of:asOf,items:[],total:0,next_cursor:null}});return true;
 });
 await page.goto('/inventory');await task(page,'prices');const panel=page.getByRole('region',{name:'Сатып алу бағалары',exact:true});
 await expect(panel.getByRole('alert')).toBeVisible();await panel.getByRole('button',{name:'Қайталау'}).click();await expect(panel).toContainText('кіріс деректері жоқ');await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('a supplier invoice keeps its leading zeros and a mismatched response can only retry the original command',async({page})=>{
 const state=fixture();
 const number='00042',vendor='Ақ бидай';
 let previewAttempts=0,postAttempts=0;
 await install(page,state,async(route,r)=>{
  if(r.path==='/stock/movements/preview'&&++previewAttempts===1){
   await route.fulfill({json:{operation:'movement',receipt_basis:'external_invoice',supplier_name:vendor,
    source_reference:'FIXTURE-INTERNAL',supplier_invoice_number:'42',entries:r.body.lines}});
   return true;
  }
  if(r.path==='/stock/movements'&&r.method==='POST'&&++postAttempts===1){
   await route.fulfill({json:{source_reference:'DIFFERENT-DOCUMENT',supplier_invoice_number:number,supplier_name:vendor}});
   return true;
  }
  return false;
 });
 await enter(page);await receipt(page);
 const form=doc(page),numberInput=form.getByLabel('Бастапқы құжат нөмірі',{exact:true});
 await numberInput.fill(number);
 await form.getByLabel('Жеткізушінің атауы (міндетті емес)').fill(vendor);
 await form.getByRole('button',{name:'Құжатты алдын ала тексеру'}).click();
 await expect(page.getByRole('alert').filter({hasText:'Нөмірді растау мүмкін болмады'})).toBeVisible();
 const review=page.getByRole('region',{name:'Өткізер алдындағы тексеру'});
 await expect(review).toHaveCount(0);
 await preview(page);
 await expect(review).toContainText('Жеткізуші жүкқұжатының нөмірі: '+number);
 await expect(review).not.toContainText('FIXTURE-INTERNAL');
 await confirm(page);
 await expect(page.getByRole('alert').filter({hasText:'сақталуы расталмады'})).toBeVisible();
 await expect(numberInput).toBeDisabled();
 await review.getByRole('button',{name:'Осы құжаттың нәтижесін растау'}).click();
 await expect(page.getByText('Құжат сақталды. Журнал жаңартылды.')).toBeVisible();
 const posts=state.requests.filter(r=>r.path==='/stock/movements'&&r.method==='POST');
 expect(posts).toHaveLength(2);
 expect(posts[0].key).toBeTruthy();
 expect(posts[1].key).toBe(posts[0].key);
 expect(posts[1].body).toEqual(posts[0].body);
 expect(posts[0].body).toMatchObject({supplier_invoice_number:number,supplier_name:vendor});
 expect(posts[0].body).not.toHaveProperty('source_reference');
});

test('a receipt preview must match the entered quantity to the ninth decimal and the lot expiry date',async({page})=>{
 const state=fixture();
 let attempts=0;
 await install(page,state,async(route,r)=>{
  if(r.path!=='/stock/movements/preview')return false;
  const line=r.body.lines[0];
  const entry={...line,quantity_delta:line.quantity};
  if(++attempts===1)entry.quantity_delta='2.000000002';
  else if(attempts===2)entry.expiry_date='2026-02-01';
  else return false;
  await route.fulfill({json:{operation:'movement',receipt_basis:r.body.receipt_basis,entries:[entry]}});
  return true;
 });
 await enter(page);await receipt(page);
 for(let attempt=0;attempt<2;attempt++){
  await doc(page).getByRole('button',{name:'Құжатты алдын ала тексеру'}).click();
  await expect(page.getByRole('alert').filter({hasText:'жарамдылық мерзімі, мөлшер'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Өткізер алдындағы тексеру'})).toHaveCount(0);
 }
 await preview(page);
 expect(state.postCount).toBe(0);
});
