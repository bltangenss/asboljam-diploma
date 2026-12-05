import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const supplierPath='/imports?kind=suppliers&entry=suppliers',offerPath='/imports?kind=supplier_offers&entry=supplier-offers';
async function setup(page:Page,{lang='ru',role='admin',bad=false}={}){
 const state=fixture(role),control={bad,conflict:false,reads:[] as string[]},saved={supplier_id:'0001',ingredient_id:'0009',data_origin:'SYNTHETIC'};
 const offers=[saved];let candidate:{supplier_id:string;ingredient_id:string;data_origin:string}|null=null;
 await page.setViewportSize({width:390,height:844});await page.addInitScript(v=>localStorage.setItem('asboljam-language',v),lang);
 await install(page,state,async(route,r)=>{
  const url=new URL(route.request().url()),cursor=url.searchParams.get('cursor');
  if(['/suppliers','/ingredients'].includes(r.path)&&cursor!==null){
   expect(url.searchParams.get('branch_id')).toBe('B-1');expect(url.searchParams.get('limit')).toBe('200');control.reads.push(r.path+'@'+cursor);
   const list=r.path==='/suppliers'?
    [{supplier_id:'1',supplier_name:'Жеткізуші',lead_time_days:2,offers:[]},
     {supplier_id:'0001',supplier_name:'Жеткізуші',lead_time_days:0,offers}]:
    [{ingredient_id:'007',ingredient_name:'Ұн',unit:'kg'},
     {ingredient_id:'0008',ingredient_name:'Май',unit:'L'},{ingredient_id:'0009',ingredient_name:'Сорпа',unit:'L'}];
   const i=Number(cursor),items=list.slice(i,i+1).map(row=>({...row,data_origin:'SYNTHETIC'}));
   await route.fulfill({json:{...origin,items,total:list.length,next_cursor:i+1<list.length?(control.bad&&r.path==='/ingredients'?'0':String(i+1)):null}});return true;
  }
  if(r.path==='/imports/manual-supplier-preview/commit'&&candidate){
   offers.push(candidate);candidate=null;await route.fulfill({json:{status:'committed',id:'manual-supplier-preview',inserted_rows:1,updated_rows:0,unchanged_rows:0}});return true;
  }
  if(r.path!=='/imports/preview')return false;
  if(r.body.kind==='supplier_offers'){
   const [supplier_id,ingredient_id]=r.body.csv_text.split('\n')[1].split(',');
   candidate={supplier_id,ingredient_id,data_origin:'SYNTHETIC'};
  }
  const errors=control.conflict?[{row:2,field:'supplier_id',code:'DUPLICATE_CONFLICT',message:'Конфликт'}]:[];
  await route.fulfill({json:{id:'manual-supplier-preview',kind:r.body.kind,status:'preview',mode:'append',valid:!errors.length,can_commit:!errors.length,
   row_count:1,counts:{parsed:1,new:errors.length?0:1,updated:0,unchanged:0,conflicting:errors.length},errors,preview:[],source:r.body.source,branch_ids:[],scan_complete:true}});return true;
 });
 return {state,control};
}
test('ввод поставщика сохраняет код, кавычки, нулевой срок и не обещает исправление занятого ключа',async({page})=>{
 const {state,control}=await setup(page);await page.goto('/data');
 await page.getByText('Справочники и первая загрузка',{exact:true}).click();
 await page.getByRole('link',{name:'Добавить поставщика',exact:true}).click();
 const form=page.getByRole('region',{name:'Ручной ввод поставщика'}),check=form.getByRole('button',{name:'Проверить поставщика'});
 await form.getByLabel('Код поставщика').fill('0012');await form.getByLabel('Название поставщика').fill('ТОО "Овощи, КЗ"');
 await form.getByLabel('Срок поставки по умолчанию, дней').fill('-1');await expect(check).toBeDisabled();
 await form.getByLabel('Срок поставки по умолчанию, дней').fill('0');control.conflict=true;await check.click();
 const review=page.locator('.import-review');await expect(review).toContainText('Для новой записи нужен уникальный ключ.');
 await expect(review).not.toContainText('используйте режим исправления');
 const post=state.requests.find(r=>r.path==='/imports/preview')!.body;
 expect(post).toMatchObject({kind:'suppliers',mode:'append',source:{source_id:'manual_suppliers',mapping_version:'canonical-v1'}});
 expect(post.csv_text).toBe('supplier_id,supplier_name,lead_time_days,data_origin\n0012,"ТОО ""Овощи, КЗ""",0,SYNTHETIC\n');
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(1);
 await form.getByLabel('Код поставщика').fill('0013');await expect(review).toHaveCount(0);
});
test('толық тізімнен таңдалған ұсыныстың қаптамасы дәл есептеледі, бірлік ауысқанда ескі сандар көшпейді',async({page})=>{
 const {state,control}=await setup(page,{lang:'kk'});await page.goto(offerPath);
 const form=page.getByRole('region',{name:'Ұсынысты қолмен енгізу'}),field=(label:string)=>form.getByLabel(label,{exact:true});
 await field('Жеткізуші').selectOption('0001');await field('Ингредиент').selectOption('007');
 expect(control.reads).toEqual(expect.arrayContaining(['/suppliers@1','/ingredients@2']));
 await expect(field('Ұсыныс бойынша мерзім, күн')).toHaveValue('');
 await field('Қаптамадағы мөлшер, kg').fill('999999999999.999999999');await field('1 kg бағасы, ₸').fill('0.000000001');
 await expect(form.getByTestId('supplier-pack-cost')).toHaveText('999.999999999999999999 ₸');
 await field('Қаптамадағы мөлшер, kg').fill('0,000000001');await field('1 kg бағасы, ₸').fill('0,000000001');
 await expect(form.getByTestId('supplier-pack-cost')).toHaveText('0.000000000000000001 ₸');
 await field('Қаптаманың ең аз саны').fill('1');await field('Қаптаманың ең көп саны').fill('0');await field('Ұсыныс бойынша мерзім, күн').fill('0');
 const check=form.getByRole('button',{name:'Ұсынысты тексеру'});await expect(check).toBeDisabled();
 await field('Қаптаманың ең аз саны').fill('0');await check.click();await expect(page.locator('.import-review')).toBeVisible();
 const post=state.requests.find(r=>r.path==='/imports/preview')!.body;
 expect(post.source).toMatchObject({source_id:'manual_supplier_offers',mapping_version:'canonical-v1'});
 expect(post.csv_text).toBe('supplier_id,ingredient_id,pack_qty,unit_cost_kzt,min_packs,max_packs,lead_time_days,data_origin\n0001,007,0.000000001,0.000000001,0,0,0,SYNTHETIC\n');
 await field('Ингредиент').selectOption('0008');await expect(page.locator('.import-review')).toHaveCount(0);
 await expect(field('Қаптамадағы мөлшер, L')).toHaveValue('');await expect(field('1 L бағасы, ₸')).toHaveValue('');
 await expect(check).toBeDisabled();await field('Ингредиент').selectOption('0009');await expect(form).toContainText('сақталған ұсынысы бар');
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(1);
});
test('повторяющийся курсор скрывает частичный каталог, повторная загрузка открывает форму',async({page})=>{
 const {state,control}=await setup(page,{bad:true});await page.goto(offerPath);
 const form=page.getByRole('region',{name:'Ручной ввод предложения'});
 await expect(form).toContainText('Не удалось проверить полные справочники.');
 await expect(form.getByRole('combobox')).toHaveCount(0);await expect(form.getByRole('button',{name:'Проверить предложение'})).toBeDisabled();
 control.bad=false;await form.getByRole('button',{name:'Повторить загрузку'}).click();
 await form.getByLabel('Поставщик',{exact:true}).selectOption('0001');await form.getByLabel('Ингредиент',{exact:true}).selectOption('0008');
 await expect(form.getByLabel('Количество в упаковке, L')).toBeEnabled();expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
test('управляющему недоступна ручная запись поставщиков и предложений по прямой ссылке',async({page})=>{
 const {state}=await setup(page,{role:'manager'});
 for(const route of [supplierPath,offerPath]){
  await page.goto(route);await expect(page.locator('main')).toBeVisible();
  await expect(page.getByRole('region',{name:/Ручной ввод (поставщика|предложения)/})).toHaveCount(0);
 }
 expect(state.requests.filter(r=>r.method!=='GET')).toHaveLength(0);
});
test('после сохранения следующего предложения остаётся поставщик и сверяется обновлённый список пар',async({page})=>{
 const {state}=await setup(page);await page.goto(offerPath);
 const form=page.getByRole('region',{name:'Ручной ввод предложения'}),field=(label:string)=>form.getByLabel(label,{exact:true});
 await field('Поставщик').selectOption('0001');await field('Ингредиент').selectOption('007');
 for(const [label,value] of [['Количество в упаковке, kg','2'],['Цена за 1 kg, ₸','0'],['Минимум упаковок','0'],['Максимум упаковок','2'],['Срок по предложению, дней','0']]){
  await field(label).fill(value);
 }
 await form.getByRole('button',{name:'Проверить предложение'}).click();await expect(page.locator('.import-review')).toBeVisible();
 await page.getByRole('button',{name:'Импортировать',exact:true}).click();
 await page.getByRole('button',{name:'Добавить ещё предложение',exact:true}).click();
 await expect(field('Поставщик')).toHaveValue('0001');await expect(field('Ингредиент')).toHaveValue('');
 await field('Ингредиент').selectOption('007');await expect(form).toContainText('Для этой пары уже сохранено предложение.');
 await field('Ингредиент').selectOption('0008');await expect(field('Цена за 1 L, ₸')).toHaveValue('');
 expect(state.requests.filter(r=>r.method!=='GET').map(r=>r.path)).toEqual(['/imports/preview','/imports/manual-supplier-preview/commit']);
});
