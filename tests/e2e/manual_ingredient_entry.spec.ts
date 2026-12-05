import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const path='/imports?kind=ingredients&entry=ingredients';
const source={source_id:'ingredient-sheet-fixture',mapping_version:'m1',purpose:'test_fixture',version:1};
async function setup(page:Page,lang:'kk'|'ru',real=false){
 const state=fixture('admin');
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 await page.setViewportSize({width:390,height:844});
 await install(page,state,async(route,req)=>{
  if(real&&req.path==='/settings'){
   const branch=new URL(route.request().url()).searchParams.get('branch_id')||'B-1';
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Ingredient TEST',data_policy:'real_only',status:'active',currency:'KZT',timezone:'Asia/Qyzylorda'},
    onboarding:{branch_count:2,data_policy:'real_only'},data_context:{version:1,mode:'real_business',data_origin:'REAL',usage_mode:'TEST',
     currency:'KZT',timezone:'Asia/Qyzylorda',branch_id:branch,source:{...source,branch_id:branch},operations_enabled:true,dates_editable:true,
     history_start:null,history_end:null,forecast_origin:null,target_date:null,inventory_date:null,inventory_dates:[],business_date:'2026-01-01'}}});
   return true;
  }
  if(req.path==='/imports/ingredient-preview/commit'){
   await route.fulfill({json:{id:'ingredient-preview',status:'committed',inserted_rows:1,updated_rows:0,unchanged_rows:0}});
   return true;
  }
  if(req.path!=='/imports/preview')return false;
  const count=req.body.csv_text.trim().split('\n').length-1;
  await route.fulfill({json:{id:'ingredient-preview',kind:'ingredients',status:'preview',mode:'append',valid:true,can_commit:true,
   row_count:count,counts:{parsed:count,new:count,unchanged:0,updated:0,conflicting:0},errors:[],preview:[],source:req.body.source,
   branch_ids:[],period:{from:null,to:null},scan_complete:true}});
  return true;
 });
 if(real){
  await page.goto('/data');
  const link=page.getByRole('link',{name:'Добавить ингредиенты вручную',exact:true,includeHidden:true});
  await expect(link).toBeHidden();
  await page.getByText('Справочники и первая загрузка',{exact:true}).click();
  await expect(link).toHaveAttribute('href',path);await link.click();
 }else await page.goto(path);
 return state;
}

test('Kazakh mobile ingredient entry encodes exact shelf, price, capacity and yield for kg and litres',async({page})=>{
 const state=await setup(page,'kk');
 const form=page.getByRole('region',{name:'Ингредиенттерді қолмен енгізу'});
 const check=form.getByRole('button',{name:'Ингредиенттерді тексеру'});
 const first=form.getByRole('group',{name:'Ингредиент 1',exact:true});
 await expect(first.getByLabel('Есеп бірлігі')).toHaveValue('');await expect(check).toBeDisabled();
 await expect(first.getByLabel('Өңдеуден кейінгі шығым, %')).toHaveValue('');
 await first.getByLabel('Ингредиент коды').fill('0007');
 await first.getByLabel('Ингредиент атауы').fill('Ұн, "Алтын"');
 await first.getByLabel('Есеп бірлігі').selectOption('kg');
 await first.getByLabel('Бірлікке анықтамалық баға, ₸').fill('999999999999,123456789');
 await first.getByLabel('Сақтау мерзімі, күн').fill('0');
 await first.getByLabel('Өңдеуден кейінгі шығым, %').fill('85,1234567');
 await first.getByLabel('Сақтау сыйымдылығы (кг)').fill('1000000000000');
 await expect(check).toBeEnabled();
 await form.getByRole('button',{name:'Ингредиент қосу'}).click();
 const second=form.getByRole('group',{name:'Ингредиент 2',exact:true});
 await expect(second.getByLabel('Ингредиент коды')).toBeFocused();await expect(check).toBeDisabled();
 await second.getByLabel('Ингредиент коды').fill('0007');
 await expect(form.getByRole('alert')).toContainText('Әр ингредиенттің коды әртүрлі');
 await second.getByLabel('Ингредиент коды').fill('0008');
 await second.getByLabel('Ингредиент атауы').fill('Май');
 await second.getByLabel('Есеп бірлігі').selectOption('L');
 await second.getByLabel('Бірлікке анықтамалық баға, ₸').fill('0');
 await second.getByLabel('Сақтау мерзімі, күн').fill('1000000000');
 await second.getByLabel('Өңдеуден кейінгі шығым, %').fill('100');
 await second.getByLabel('Сақтау сыйымдылығы (л)').fill('0,000000001');
 await check.click();
 await expect(page.locator('.import-review')).toBeVisible();
 const previews=state.requests.filter(r=>r.path==='/imports/preview');expect(previews).toHaveLength(1);
 expect(previews[0].body).toMatchObject({kind:'ingredients',mode:'append',source:{source_id:'manual_ingredients',mapping_version:'canonical-v1'}});
 expect(previews[0].body.csv_text).toBe('ingredient_id,ingredient_name,unit,reference_cost_kzt,shelf_life_days,yield_factor,storage_capacity,data_origin\n'+
  '0007,"Ұн, ""Алтын""",kg,999999999999.123456789,0,0.851234567,1000000000000,SYNTHETIC\n'+
  '0008,"Май",L,0,1000000000,1,0.000000001,SYNTHETIC\n');
 await second.getByLabel('Өңдеуден кейінгі шығым, %').fill('90');await expect(page.locator('.import-review')).toHaveCount(0);
 expect(state.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/imports/preview']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('changing units preserves separate drafts and rejects invalid limits before an explicitly sourced REAL preview',async({page})=>{
 const state=await setup(page,'ru',true);
 const form=page.getByRole('region',{name:'Ручной ввод ингредиентов'});
 const field=(name:string)=>form.getByLabel(name,{exact:true});
 const check=form.getByRole('button',{name:'Проверить ингредиенты'});
 await field('Код ингредиента').fill('009');
 await field('Название ингредиента').fill('Сироп');
 const unit=field('Единица учёта'),price=field('Справочная цена за единицу, ₸'),percent=field('Выход после обработки, %'),days=field('Срок хранения, дней');
 await unit.selectOption('kg');await price.fill('123,50');await field('Вместимость хранения (кг)').fill('4');
 await unit.selectOption('L');await expect(price).toHaveValue('');await expect(field('Вместимость хранения (л)')).toHaveValue('');
 await price.fill('1000000000000.000000001');await field('Вместимость хранения (л)').fill('0');
 await days.fill('7');await percent.fill('90');await expect(check).toBeDisabled();await expect(price).toHaveAttribute('aria-invalid','true');
 await price.fill('300,10');
 for(const bad of ['0','100.0000001','0,00000001','-1']){
  await percent.fill(bad);await expect(check).toBeDisabled();await expect(percent).toHaveAttribute('aria-invalid','true');
 }
 await percent.fill('0,0000001');
 for(const bad of ['1.2','-1','1000000001']){
  await days.fill(bad);await expect(check).toBeDisabled();await expect(days).toHaveAttribute('aria-invalid','true');
 }
 await days.fill('12');await field('Код ингредиента').fill('код/9');await expect(check).toBeDisabled();
 await field('Код ингредиента').fill('009');
 await unit.selectOption('kg');await expect(price).toHaveValue('123,50');await expect(field('Вместимость хранения (кг)')).toHaveValue('4');
 await unit.selectOption('L');await expect(price).toHaveValue('300,10');await expect(field('Вместимость хранения (л)')).toHaveValue('0');
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
 await check.click();await expect(page.locator('.import-review')).toBeVisible();
 const preview=state.requests.find(r=>r.path==='/imports/preview')!;
 expect(preview.body.source).toMatchObject({source_id:source.source_id,mapping_version:source.mapping_version});
 expect(preview.body.csv_text).toContain('009,"Сироп",L,300.10,12,0.000000001,0,REAL\n');
 expect(state.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/imports/preview']);
 await page.locator('.import-review').getByRole('button',{name:'Импортировать',exact:true}).click();
 await page.getByRole('button',{name:'Перейти к рецептам',exact:true}).click();
 await expect(page).toHaveURL(/\/recipes$/);
 expect(state.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/imports/preview','/imports/ingredient-preview/commit']);
});

for(const role of ['manager','analyst','warehouse']){
 test(role+' cannot enter organization ingredient master data through a manual-entry deep link',async({page})=>{
  const state=fixture(role);await install(page,state);await page.goto(path);
  if(role==='warehouse'){
   await expect(page.getByRole('region',{name:'Ингредиенттерді қолмен енгізу'})).toHaveCount(0);
   await page.getByRole('button',{name:'Қалдықтарды импорттау'}).click();
   await expect(page.locator('.import-builder select').first()).toHaveValue('inventory_lots');
  }
  await expect(page.locator('.import-builder')).toBeVisible();await expect(page.getByRole('region',{name:'Ингредиенттерді қолмен енгізу'})).toHaveCount(0);
  await expect(page.locator('.import-builder select').first().locator('option[value="ingredients"]')).toHaveCount(0);
  expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
 });
}
