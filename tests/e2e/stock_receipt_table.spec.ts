import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const headers=['Код ингредиента','Код партии','Единица измерения','Срок годности','Принятое количество','Цена за единицу, ₸'];
const table=(...records:string[][])=>[headers,...records].map(row=>row.join('\t')).join('\n');
const item=(id:string,lot:string,unit:string,amount:string,price='')=>[id,lot,unit,'01.02.2026',amount,price];
const form=(page:Page)=>page.locator('#stock-document');
const paste=(page:Page)=>form(page).getByTestId('stock-receipt-paste');
const text=(page:Page)=>paste(page).getByRole('textbox',{name:'Строки накладной из Excel',exact:true});
const add=(page:Page)=>paste(page).getByRole('button',{name:'Добавить строки в черновик',exact:true});
const preview=(page:Page)=>form(page).getByRole('button',{name:'Проверить документ',exact:true});
const requests=(state:ReturnType<typeof fixture>)=>state.requests.filter(r=>r.method==='POST');

async function setup(page:Page,options:{kk?:boolean;loseFirst?:boolean}={}){
 const state=fixture('warehouse');let lost=false;
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.kk?'kk':'ru');
 await install(page,state,async(route,req)=>{
  if(req.path==='/stock/catalog'){
   await route.fulfill({json:{ingredients:[{ingredient_id:'0007',ingredient_name:'Тестовая мука',unit:'kg'},
    {ingredient_id:'0008',ingredient_name:'Тестовое масло',unit:'L'}],meals:[],public_context:origin}});return true;
  }
  if(options.loseFirst&&!lost&&req.path==='/stock/movements'&&req.method==='POST'){lost=true;await route.abort('failed');return true}
  return false;
 });
 await page.goto('/inventory?task=receipt');
 await form(page).getByRole('combobox',{name:options.kk?'Кіріс негізі':'Основание прихода',exact:true}).selectOption('external_invoice');
 return state;
}
async function identify(page:Page){
 await form(page).getByLabel('Номер исходного документа',{exact:true}).fill('00009/А');
 await form(page).getByLabel('Причина документа',{exact:true}).fill('Получены и измерены партии накладной');
}
async function open(page:Page){await paste(page).locator('summary').filter({hasText:'Вставить таблицу из Excel'}).click()}
async function manual(page:Page){
 const doc=form(page);
 await doc.getByRole('combobox',{name:'Ингредиент 1',exact:true}).selectOption('0007');
 await doc.getByLabel('Партия 1',{exact:true}).fill('MANUAL');
 await doc.getByLabel('Срок годности 1',{exact:true}).fill('2026-02-02');
 await doc.getByLabel('Количество 1',{exact:true}).fill('1.25');
}

test('pasting invalidates the old preview; accepted lines keep leading zeros, separate kg/L, zero and unknown prices',async({page})=>{
 const state=await setup(page);await identify(page);await manual(page);await preview(page).click();
 const review=page.getByRole('region',{name:'Проверка перед проведением',exact:true});await expect(review).toBeVisible();
 await open(page);await text(page).fill(table(item('0007','000015','кг','2,000000001','0'),item('0008','000042','л','0,375')));
 await expect(review).toHaveCount(0);await expect(preview(page)).toBeDisabled();
 await expect(paste(page).getByTestId('stock-paste-checked')).toContainText('Не указана');
 await expect(form(page).locator('fieldset.stock-line')).toHaveCount(1);expect(requests(state)).toHaveLength(1);
 await add(page).click();await expect(form(page).locator('fieldset.stock-line')).toHaveCount(3);
 await expect(form(page).getByLabel('Партия 1',{exact:true})).toHaveValue('MANUAL');
 await expect(form(page).getByLabel('Партия 2',{exact:true})).toHaveValue('000015');
 await expect(form(page).getByLabel('Срок годности 2',{exact:true})).toHaveValue('2026-02-01');
 await form(page).getByLabel('Количество 3',{exact:true}).fill('0.5');
 await preview(page).click();await expect(review).toBeVisible();expect(requests(state)).toHaveLength(2);
 const body=requests(state)[1].body;
 expect(body.lines).toEqual([{ingredient_id:'0007',lot_id:'MANUAL',unit:'kg',expiry_date:'2026-02-02',quantity:'1.25'},
  {ingredient_id:'0007',lot_id:'000015',unit:'kg',expiry_date:'2026-02-01',quantity:'2.000000001',unit_cost_kzt:'0'},
  {ingredient_id:'0008',lot_id:'000042',unit:'L',expiry_date:'2026-02-01',quantity:'0.5'}]);
 expect(state.postCount).toBe(0);
});

test('invalid or unaccepted data cannot be sent; selecting another branch clears the pasted text',async({page})=>{
 const state=await setup(page);await identify(page);await manual(page);await open(page);
 await text(page).fill(table(item('0008','0001','L','1'),item('0007','MANUAL','kg','1'),item('0007','0003','L','1')));
 await expect(paste(page).getByRole('alert')).toContainText('Строка 3');await expect(paste(page).getByRole('alert')).toContainText('Строка 4');
 await expect(add(page)).toBeDisabled();await expect(preview(page)).toBeDisabled();await expect(form(page).locator('fieldset.stock-line')).toHaveCount(1);
 await form(page).getByRole('combobox',{name:'Основание прихода',exact:true}).selectOption('internal_market_record');
 await expect(form(page).getByRole('combobox',{name:'Основание прихода',exact:true})).toHaveValue('external_invoice');
 await expect(page.getByText('Сначала добавьте вставленные строки или отмените вставку.',{exact:true})).toBeVisible();
 await paste(page).getByRole('button',{name:'Отменить вставку'}).click();await expect(preview(page)).toBeEnabled();
 await form(page).getByRole('combobox',{name:'Основание прихода',exact:true}).selectOption('internal_market_record');
 await expect(paste(page)).toHaveCount(0);await form(page).getByRole('combobox',{name:'Основание прихода',exact:true}).selectOption('external_invoice');
 await open(page);await text(page).fill('raw from first branch');await page.getByLabel('Филиал',{exact:true}).selectOption('B-2');
 await page.locator('[data-stock-task="receipt"]').click();
 await form(page).getByRole('combobox',{name:'Основание прихода',exact:true}).selectOption('external_invoice');
 await open(page);await expect(text(page)).toHaveValue('');await expect(form(page).getByLabel('Партия 1',{exact:true})).toHaveValue('');
 expect(requests(state)).toHaveLength(0);
});

test('phone pages keep absolute row indexes and bring hidden invalid lines back into view',async({page})=>{
 await page.setViewportSize({width:390,height:844});const state=await setup(page);await identify(page);await open(page);
 const rows=Array.from({length:14},(_,i)=>item('0007','L'+String(i+1).padStart(3,'0'),'kg','1'));
 await text(page).fill(table(...rows));await expect(paste(page)).toContainText('Показаны первые 5 строк');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await add(page).click();await expect(form(page).locator('fieldset.stock-line')).toHaveCount(12);
 await form(page).getByLabel('Количество 3',{exact:true}).fill('');await form(page).getByRole('button',{name:'Следующая страница'}).click();
 await expect(form(page).getByLabel('Партия 13',{exact:true})).toHaveValue('L013');await expect(form(page).locator('fieldset.stock-line')).toHaveCount(2);
 await preview(page).click();await expect(form(page).getByLabel('Количество 3',{exact:true})).toBeVisible();await expect(form(page).locator('#stock-line-2')).toBeFocused();
 await form(page).getByLabel('Количество 3',{exact:true}).fill('2');await form(page).getByRole('button',{name:'Добавить строку',exact:true}).click();
 await expect(form(page).getByLabel('Партия 15',{exact:true})).toHaveValue('');
 await form(page).getByRole('button',{name:/15$/}).click();await expect(form(page).getByLabel('Партия 14',{exact:true})).toHaveValue('L014');
 await preview(page).click();await expect(page.getByRole('region',{name:'Проверка перед проведением',exact:true})).toBeVisible();
 expect(requests(state)[0].body.lines).toHaveLength(14);expect(requests(state)[0].body.lines[2].quantity).toBe('2');
});

test('an uncertain movement keeps the accepted table frozen for an exact retry',async({page})=>{
 const state=await setup(page,{loseFirst:true});await identify(page);await open(page);await text(page).fill(table(item('0008','00009','л','1,2')));
 await add(page).click();await preview(page).click();const review=page.getByRole('region',{name:'Проверка перед проведением',exact:true});
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Провести документ',exact:true}).click();
 await expect(form(page).getByLabel('Количество 1',{exact:true})).toBeDisabled();
 await open(page);await expect(text(page)).toBeDisabled();
 const retry=review.getByRole('button',{name:'Подтвердить результат этого документа',exact:true});await expect(retry).toBeEnabled();await retry.click();
 await expect.poll(()=>state.postCount).toBe(1);const attempts=requests(state).filter(r=>r.path==='/stock/movements');
 expect(attempts).toHaveLength(2);expect(attempts[0].key).toBeTruthy();expect(attempts[1].key).toBe(attempts[0].key);
 expect(attempts[1].body).toEqual(attempts[0].body);
});

test('Kazakh headers and Kazakh paste controls accept an unknown price without recording it',async({page})=>{
 const state=await setup(page,{kk:true});
 await paste(page).locator('summary').filter({hasText:'Excel кестесін кірістіру'}).click();
 await paste(page).getByRole('textbox',{name:'Excel-дегі жүкқұжат жолдары',exact:true}).fill('Ингредиент коды\tПартия коды\tӨлшем бірлігі\tЖарамдылық мерзімі\tҚабылданған мөлшер\n0008\t00009\tл\t2026-02-01\t0,50');
 await expect(paste(page).getByTestId('stock-paste-checked')).toContainText('Көрсетілмеген');
 await paste(page).getByRole('button',{name:'Жолдарды жобаға қосу',exact:true}).click();await expect(form(page).locator('fieldset.stock-line')).toHaveCount(1);
 expect(requests(state)).toHaveLength(0);
});
