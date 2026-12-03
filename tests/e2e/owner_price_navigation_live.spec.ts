import {expect,test,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {ingredientTarget,kk,navigate,procurementSuppliers,ru} from './ownerPriceNavigation';

const fixtureFile=process.env.PREDAS_OWNER_PRICE_NAV_FIXTURE;
test.skip(!fixtureFile,'Requires a fresh isolated REAL/TEST prepare_stock_e2e --day-close-transfer fixture');
const scenarios=[[390,'ru'],[1440,'kk'],[390,'kk'],[1440,'ru']] as const;
// All four cases read the same frozen receipts. This suite uses the generated fixture exactly once.
test.describe.configure({mode:'serial'});
let initialized=false;
async function seed(page:Page,f:Record<string,any>,headers:Record<string,string>){
 async function command(endpoint:string,body:Record<string,unknown>,extra:Record<string,boolean>={}){
  const route='/api/v1/stock/'+endpoint,preview=await page.request.post(route+'/preview',{headers,data:body});expect(preview.status()).toBe(200);
  const posted=await page.request.post(route,{headers:{...headers,'Idempotency-Key':randomUUID()},data:{...body,...extra,expected_fingerprint:(await preview.json()).preview_fingerprint}});
  expect(posted.status()).toBe(200);return posted.json();
 }
 const opened=await command('open',{branch_id:f.branch_id,baseline_date:f.baseline_date,reason:'Исходный пересчёт тестового филиала'});
 const line={ingredient_id:f.ingredient_id,unit:'kg',expiry_date:f.expiry_date,quantity:'1'};
 const common={branch_id:f.branch_id,kind:'receipt',business_date:f.baseline_date,reason:'Тестовая закупка по подтверждённому документу'};
 const market=await command('movements',{...common,expected_version:opened.version,receipt_basis:'internal_market_record',supplier_name:'Рынок А',source_reference:'STAND-12',
  lines:[{...line,lot_id:'MKT',unit_cost_kzt:'1700'}]},{confirm_internal_receipt:true});
 await command('movements',{...common,expected_version:market.version,receipt_basis:'external_invoice',supplier_name:'Ферма Б',supplier_invoice_number:'00012',
  lines:[{...line,lot_id:'FARM',unit_cost_kzt:'2200'}]});
}
for(const [width,lang] of scenarios)test('owner price workflows from Today '+width+' '+lang,async({page})=>{
 test.setTimeout(150000);expect(path.resolve(fixtureFile!)).toContain(path.sep+'.cache'+path.sep);
 const f=JSON.parse(readFileSync(fixtureFile!,'utf8'));expect(f.organization_id).toMatch(/^stock-browser-[a-f0-9]+$/);
 expect([f.data_origin,f.usage_mode]).toEqual(['REAL','TEST']);
 const t=lang==='ru'?ru:kk;
 await page.setViewportSize({width,height:width===390?844:1000});await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await page.goto('/');await page.locator('input[type=email]').fill(f.email);await page.locator('input[type=password]').fill(f.password);
 await page.locator('form.login-form button.primary').click();await expect(page.getByRole('heading',{name:t.today,exact:true})).toBeVisible();
 const identity=await (await page.request.get('/api/v1/session/me')).json();expect(identity.user.organization_id).toBe(f.organization_id);
 if(!initialized){await seed(page,f,{Origin:new URL(page.url()).origin,'X-CSRF-Token':identity.csrf_token});initialized=true}
 const requests:URL[]=[];const writes:string[]=[];
 page.on('request',r=>{const url=new URL(r.url());if(!url.pathname.startsWith('/api/v1/'))return;
  if(r.method()!=='GET')writes.push(url.pathname);else requests.push(url)});
 await expect(page.getByRole('note').filter({hasText:/TEST/}).first()).toBeVisible();
 await procurementSuppliers(page,t);
 const action=page.getByRole('button',{name:t.actual,exact:true});
 await action.click();await expect(page).toHaveURL(/\/inventory\?.*compare=suppliers/);
 await page.getByRole('combobox',{name:t.ingredient}).selectOption(f.ingredient_id);
 await page.getByRole('button',{name:t.suppliersSubmit}).click();
 const prices=page.getByRole('region',{name:t.rows});
 await expect(prices.getByRole('row',{name:/Рынок А/})).toContainText('1700');
 await expect(prices.getByRole('row',{name:/Ферма Б/})).toContainText('2200');
 const compared=requests.find(u=>u.pathname.endsWith('/stock/supplier-price-comparison'))!;
 expect(compared.searchParams.get('branch_id')).toBe(f.branch_id);expect(compared.searchParams.get('as_of')).toBe(f.business_date);
 expect(compared.searchParams.has('receipt_basis')).toBe(false);
 await navigate(page,t,'today');await expect(page.getByRole('heading',{name:t.today,exact:true})).toBeVisible();
 await ingredientTarget(page,t);
 const target=page.getByRole('textbox',{name:t.percent});
 await target.fill('12,50');await page.getByRole('button',{name:t.compare,exact:true}).click();
 const result=page.getByRole('region',{name:t.results});
 await expect(result.getByRole('row',{name:/Artificial stock meal/})).toContainText(lang==='ru'?'Ниже цели':'Межеден төмен');
 const newBasis=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname.endsWith('/cost-insights')&&u.searchParams.get('price_basis')==='last_receipt'&&!u.searchParams.has('ingredient_cost_target_pct')});
 await page.getByRole('combobox',{name:t.basis}).selectOption('last_receipt');await newBasis;
 await expect(result).toHaveCount(0);
 await expect(target,'Введённый владельцем процент сохраняется').toHaveValue('12,50');
 expect(requests.filter(u=>u.searchParams.has('ingredient_cost_target_pct'))).toHaveLength(1);
 await page.getByRole('button',{name:t.compare,exact:true}).click();
 await expect(result.getByRole('row',{name:/Artificial stock meal/})).toContainText(lang==='ru'?'Выше цели':'Межеден жоғары');
 const checks=requests.filter(u=>u.searchParams.has('ingredient_cost_target_pct'));
 expect(checks.map(u=>[u.searchParams.get('price_basis'),u.searchParams.get('branch_id'),u.searchParams.get('recipe_date'),u.searchParams.get('ingredient_cost_target_pct')]))
  .toEqual([['current_supplier_offers',f.branch_id,f.business_date,'12.50'],['last_receipt',f.branch_id,f.business_date,'12.50']]);
 expect(writes).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
