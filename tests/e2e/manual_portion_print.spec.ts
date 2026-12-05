import {expect,test,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const branch='B-1',org='stock-fixture',basisId='basis-001',planId='plan-001',date='2026-01-01',path='/procurement/manual-bases';
const route='/procurement?basis=manual&branch_id='+branch+'&manual_basis_id='+basisId;
const button=(page:Page,kk=false)=>page.getByRole('button',{name:kk?'Аспазға арналған мәзірді басып шығару':'Распечатать меню для повара',exact:true});
const counter=(page:Page)=>page.evaluate(()=>(window as typeof window&{printCalls:number}).printCalls);
async function setup(page:Page,{real=false,kk=false,rows=3,role='manager'}={}){
 const state=fixture(role),args={corrupt:false},day=real?'2026-12-04':date;
 const source=real?{source_id:'kitchen-register',mapping_version:'v007',branch_id:branch,version:1,purpose:'test_fixture'}:null;
 const ctx={...origin,source,data_origin:real?'REAL':'SYNTHETIC',usage_mode:real?'TEST':'DEMO'};
 const menu=Array.from({length:rows},(_,i)=>({meal_id:'M'+String(i+1).padStart(4,'0'),
  meal_name:i===rows-1?'Соңғы тағам END-OF-MENU':i===0?'Ұзын атау '+('Қазақстандық'.repeat(48)):'Блюдо '+(i+1),
  portions:i===1?0:i<6?1_000_000_000:1}));
 const stamp=day+'T16:45:00+00:00';
 const basis={id:basisId,version:'manual-basis-v1',organization_id:org,branch_id:branch,target_date:day,name:'Обед в центральном зале',
  reason:'Порции подтвердил управляющий.',demand_basis:'manual_portions',actor_id:'staff-007',created_at:stamp,input_freshness:real?'changed':'unchanged',
  preview_fingerprint:'f'.repeat(64),portions:menu,
  public_context:{...ctx,version:'manual-procurement-v1',manual_kind:'manual_portions',date_policy:'manual_target',
   organization_id:org,branch_id:branch,target_date:day,inventory_snapshot_date:day,as_of_utc:stamp,as_of_date:day},
  requirements:[{ingredient_id:'007',ingredient_name:'Рис',unit:'kg',gross_required:String(menu.reduce((sum,row)=>sum+row.portions,0))}],
  recipe_evidence:{versions:Object.fromEntries(menu.map(r=>[r.meal_id,r.meal_id==='M0001'?'R'.repeat(180):'v1'])),
   version:'recipe-stock-v1',rounding:'ceil_9_decimal_places_after_ingredient_aggregation',dated_fingerprint:'a'.repeat(64),
   rows:menu.filter(r=>r.portions>0).map(r=>({...r,recipe_version:r.meal_id==='M0001'?'R'.repeat(180):'v1',
    ingredient_id:'007',unit:'kg',net_qty_per_portion:'1',yield_factor:'1'}))}};
 await page.addInitScript(lang=>{localStorage.setItem('asboljam-language',lang);
  const w=window as typeof window&{printCalls:number};w.printCalls=0;window.print=()=>{++w.printCalls};
 },kk?'kk':'ru');
 await install(page,state,async(r,req)=>{
  const respond=async(json:any)=>{await r.fulfill({json});return true};
  if(real&&req.path==='/settings')return respond({organization:{id:org,name:'Fixture',status:'active',data_policy:'real_only',currency:'KZT',timezone:ctx.timezone},
   onboarding:{branch_count:1},data_context:{version:1,mode:'real_business',...ctx,branch_id:branch,target_date:null,business_date:'2026-12-05',
    operations_enabled:true,dates_editable:true,inventory_dates:[],inventory_date:null,history_start:null,history_end:null,forecast_origin:null}});
  const evidence=args.corrupt?{...basis,public_context:{...basis.public_context,branch_id:'OTHER'}}:basis;
  if(req.path===path+'/'+basisId)return respond(evidence);
  if(req.path===path+'/'+basisId+'/activity')return respond({branch_id:branch,organization_id:org,basis_id:basisId,
   target_date:day,preview_fingerprint:basis.preview_fingerprint,items:[],total:0,next_cursor:null,...ctx});
  if(req.path==='/plans/'+planId)return respond({id:planId,branch_id:branch,target_date:day,forecast_id:null,
   manual_basis_id:basisId,manual_basis_evidence:evidence,demand_basis:'manual_portions',input_freshness:'unchanged',
   status:'ready',version:1,strategy:'point',budget:'100',total_cost:'0',shortage_count:0,requirements:[],lines:[],...ctx});
  return false;
 });
 return {args,state,menu,paper:page.getByTestId('manual-portion-paper')};
}

test('all 1000 named rows, explicit zero and exact total reach a paginated kitchen sheet',async({page})=>{
 const {state,menu,paper}=await setup(page,{rows:1000});
 await page.setViewportSize({width:390,height:844});await page.goto(route);
 const print=button(page);await expect(print).toBeEnabled();await print.scrollIntoViewIfNeeded();
 const rect=await print.boundingBox();expect(rect!.x).toBeGreaterThanOrEqual(0);expect(rect!.x+rect!.width).toBeLessThanOrEqual(390);
 await print.focus();await page.keyboard.press('Enter');await expect.poll(()=>counter(page)).toBe(1);
 await page.emulateMedia({media:'print'});await expect(paper).toBeVisible();
 await expect(paper.getByRole('heading',{level:1})).toHaveText('Ручное меню на 01.01.2026');
 await expect(paper).toContainText('Branch one (B-1)');await expect(paper).toContainText('SYNTHETIC / DEMO');
 await expect(paper).toContainText('staff-007');await expect(paper).toContainText('21:45');await expect(paper).toContainText('Asia/Almaty');
 await expect(paper.locator('tbody tr')).toHaveCount(1000);
 const printed=await paper.locator('tbody tr').evaluateAll(rows=>rows.map(r=>[
  r.querySelector('th')!.firstChild!.textContent,r.querySelector('small')!.textContent,r.lastElementChild!.textContent]));
 const number=new Intl.NumberFormat('ru-RU');
 expect(printed).toEqual(menu.map(r=>[r.meal_name,r.meal_id,number.format(r.portions)]));
 expect(await paper.locator('.manual-portion-totals').textContent()).toContain('Всего порций · '+number.format(menu.reduce((a,b)=>a+b.portions,0)));
 expect(await paper.locator('thead').evaluate(el=>getComputedStyle(el).display)).toBe('table-header-group');
 expect(await paper.locator('tr').nth(1).evaluate(el=>getComputedStyle(el).breakInside)).toBe('avoid');
 expect(await page.locator('#root').evaluate(el=>getComputedStyle(el).display)).toBe('none');
 if(process.env.MANUAL_MENU_PRINT_PDF)await page.pdf({path:process.env.MANUAL_MENU_PRINT_PDF,preferCSSPageSize:true,printBackground:true});
 await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));await page.emulateMedia({media:'screen'});
 await expect(paper).toHaveCount(0);await expect(print).toBeEnabled();
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('the Kazakh historical copy keeps the saved source and can be dismissed when afterprint never arrives',async({page})=>{
 const {paper,state}=await setup(page,{real:true,kk:true,role:'analyst'});
 await page.goto(route);await button(page,true).click();await expect.poll(()=>counter(page)).toBe(1);
 await expect(paper).toContainText('04.12.2026 күнгі қолмен енгізілген мәзір');await expect(paper).toContainText('Мұрағат көшірмесі');
 await expect(paper).toContainText('REAL / TEST');await expect(paper).toContainText('kitchen-register · v007');
 await expect(paper).toContainText('бастапқы деректер өзгерді');await expect(paper).toContainText('ауысымды жапқанда');
 await expect(button(page,true)).toBeDisabled();
 await page.getByRole('button',{name:'Баспа көшірмесін жабу'}).click();
 await expect(paper).toHaveCount(0);await button(page,true).click();await expect.poll(()=>counter(page)).toBe(2);
 await page.locator('.cabinet-switch select').selectOption('B-2');
 await expect(paper).toHaveCount(0);expect(await page.locator('body').evaluate(b=>b.classList.contains('production-print-active'))).toBe(false);
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});

test('an invalid saved scope cannot print; an open decision blocks the verified plan copy',async({page})=>{
 const {args,paper,state}=await setup(page);
 args.corrupt=true;await page.goto(route);await expect(page.getByRole('alert')).toBeVisible();await expect(button(page)).toHaveCount(0);
 args.corrupt=false;await page.goto('/procurement/'+planId);
 const detail=page.getByTestId('sealed-manual-basis');await detail.locator(':scope > summary').click();await expect(button(page)).toBeEnabled();
 await button(page).click();await expect.poll(()=>counter(page)).toBe(1);await expect(paper).toHaveCount(1);
 await page.getByRole('button',{name:'Закрыть печатную копию'}).click();
 await page.locator('.decision-bar button').last().click();
 await expect(page.getByRole('dialog')).toBeVisible();await expect(detail.locator('.manual-portion-print-action > button')).toBeDisabled();
 expect(state.requests.filter(r=>r.method!=='GET')).toEqual([]);
});
