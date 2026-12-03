import {expect,test,type Page,type Locator} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

async function visibleFocus(target:Locator){
 await expect(target).toBeFocused();
 const inside=await target.evaluate(node=>{
  const box=node.getBoundingClientRect(),header=document.querySelector('.app-header')!,nav=document.querySelector('.bottom-nav');
  return box.top>=header.getBoundingClientRect().bottom&&box.bottom<=(nav?.getBoundingClientRect().top||window.innerHeight);
 });
 expect(inside).toBe(true);
}
async function enter(page:Page){
 await page.setViewportSize({width:390,height:844});
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/imports?kind=ingredients&entry=ingredients');
 await expect(page.getByRole('heading',{name:'Ввод ингредиентов'})).toBeVisible();
 const form=page.getByRole('region',{name:'Ручной ввод ингредиентов'});
 await form.getByLabel('Код ингредиента').fill('0007');
 await form.getByLabel('Название ингредиента').fill('Масло');
 await form.getByLabel('Единица учёта').selectOption('L');
 await form.getByLabel('Справочная цена за единицу, ₸').fill('0');
 await form.getByLabel(/Срок хранения/).fill('7');
 await form.getByLabel(/Выход после обработки/).fill('100');
 await form.getByLabel('Вместимость хранения (л)').fill('18');
 return form.getByRole('button',{name:'Проверить ингредиенты'});
}
const batch={id:'focus-fixture',kind:'ingredients',status:'preview',mode:'append',valid:true,can_commit:true,
 row_count:1,counts:{parsed:1,new:1},errors:[],preview:[{ingredient_id:'0007',ingredient_name:'Масло',unit:'L'}]};
test('keyboard preview and status recovery position the fresh receipt between the two mobile bars',async({page},testInfo)=>{
 const state=fixture('admin');let saved=false;
 await install(page,state,async(route,r)=>{
  if(r.path==='/imports/preview'){await route.fulfill({json:batch});return true}
  if(r.path==='/imports/focus-fixture/commit'){await route.abort('failed');return true}
  if(r.path==='/imports/focus-fixture'){const receipt={id:batch.id,status:'committed',inserted_rows:1};
   await route.fulfill({json:saved?{...batch,status:'committed',can_commit:false,receipt}:batch});return true}
  return false;
 });
 const check=await enter(page);
 await check.press('Enter');
 const review=page.locator('.import-review');
 await visibleFocus(review.getByRole('heading',{name:'Проверено. Можно сохранить.'}));
 if(process.env.PREDAS_CAPTURE_FOCUS==='1')await page.screenshot({path:testInfo.outputPath('synthetic-ingredient-preview-390.png'),animations:'disabled'});
 expect(state.requests.filter(r=>r.method==='POST').map(r=>r.path)).toEqual(['/imports/preview']);
 await review.getByRole('button',{name:'Импортировать',exact:true}).press('Enter');
 await visibleFocus(review.getByRole('heading',{name:'Нужно проверить результат сохранения'}));
 saved=true;await review.getByRole('button',{name:'Проверить состояние импорта',exact:true}).press('Enter');
 await visibleFocus(review.getByRole('heading',{name:'Данные сохранены'}));
 expect(state.requests.filter(r=>r.method==='POST').map(r=>r.path)).toEqual(['/imports/preview','/imports/focus-fixture/commit']);
});
test('request errors are visible; delayed preview does not take keyboard focus from a navigation decision',async({page})=>{
 const state=fixture('admin');let fail=true,started!:()=>void,release!:()=>void;
 const held=new Promise<void>(r=>{release=r}),seen=new Promise<void>(r=>{started=r});
 await install(page,state,async(route,r)=>{
  if(r.path!=='/imports/preview')return false;
  if(fail){await route.fulfill({status:500,json:{detail:{code:'TEST_PREVIEW_FAILED'}}});return true}
  started();await held;await route.fulfill({json:batch});return true;
 });
 const check=await enter(page);await check.press('Enter');
 await visibleFocus(page.getByRole('alert').filter({hasText:/Сервер не смог/}));
 fail=false;await check.press('Enter');await seen;
 await page.locator('.bottom-nav').getByRole('button',{name:'Склад'}).click();
 const dialog=page.getByRole('dialog'),stay=dialog.getByRole('button',{name:'Остаться на странице'});
 await expect(stay).toBeFocused();release();
 await expect(page.locator('.import-review')).toBeVisible();await expect(stay).toBeFocused();
 await stay.press('Enter');await expect(dialog).toHaveCount(0);
 await expect(page).toHaveURL(/entry=ingredients/);await expect(page.locator('.import-review h2')).not.toBeFocused();
 const field=page.getByLabel('Название ингредиента');await field.fill('Масло 2');
 await expect(field).toBeFocused();await expect(page.locator('.import-review')).toHaveCount(0);
});
for(const usage of ['DEMO','TEST'] as const)test('the '+usage+' origin warning on Today is readable on its actual background',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await install(page,fixture('analyst'),async(route,r)=>{
  if(usage==='DEMO'||r.path!=='/settings')return false;
  const branch=new URL(route.request().url()).searchParams.get('branch_id');
  await route.fulfill({json:{organization:{id:'stock-fixture',data_policy:'real_only',name:'TEST fixture',status:'active',currency:'KZT',timezone:'Asia/Qyzylorda'},
   onboarding:{branch_count:2,data_policy:'real_only'},data_context:{version:1,mode:'real_business',data_origin:'REAL',usage_mode:'TEST',
    source:{source_id:'mock',mapping_version:'v1',branch_id:'B-1',purpose:'test_fixture',version:1},branch_id:branch,timezone:'Asia/Qyzylorda',currency:'KZT',
    operations_enabled:true,dates_editable:true,history_start:null,history_end:null,forecast_origin:null,target_date:null,inventory_date:null,inventory_dates:[],business_date:'2026-01-01'}}});
  return true;
 });
 await page.goto('/dashboard');
 const note=page.locator('.today-page .today-source-note');
 await expect(note).toContainText(usage==='DEMO'?'жасанды деректер':'TEST');
 const ratio=await note.evaluate(el=>{
  function luminance(rgb:string){
   const c=rgb.match(/\d+(\.\d+)?/g)!.slice(0,3).map(v=>Number(v)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
   return .2126*c[0]+.7152*c[1]+.0722*c[2];
  }
  let parent:Element|null=el;
  while(parent&&getComputedStyle(parent).backgroundColor==='rgba(0, 0, 0, 0)')parent=parent.parentElement;
  if(!parent)throw new Error('Missing background');
  const ink=luminance(getComputedStyle(el).color),paper=luminance(getComputedStyle(parent).backgroundColor);
  return (Math.max(ink,paper)+.05)/(Math.min(ink,paper)+.05);
 });
 expect(ratio).toBeGreaterThanOrEqual(4.5);
});
