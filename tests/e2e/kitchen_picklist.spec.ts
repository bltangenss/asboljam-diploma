import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

type Doc=Record<string,any>;
const day='2026-01-01',plan='saved-shift',hash='b'.repeat(64),anchor=null;
const choice={id:'choice-1',version:1,production_plan_id:plan,forecast_id:'forecast-1',target_date:day,data_origin:'SYNTHETIC',usage_mode:'DEMO'};
const working=()=>({version:1,selection:{...choice},history:[{...choice}],selection_freshness:'unchanged'});
const lots=()=>[
 {lot_id:'early',expiry_date:day,on_hand_qty:'9007199.000000001',pick_qty:'9007199.000000001'},
 {lot_id:'later',expiry_date:'2026-01-05',on_hand_qty:'4',pick_qty:'0.000000001'},
];
function report():Doc{
 return {plan_id:plan,branch_id:'B-1',target_date:day,business_today:day,status:'ready',reason:null,
  checked_at:'2026-01-01T08:12:30Z',name:'Morning shift',data_origin:'SYNTHETIC',usage_mode:'DEMO',
  source:{fingerprint:hash,plan_sha256:hash,recipes_sha256:hash,counted_sha256:hash,position_sha256:hash,
   ledger_id:'ledger',anchor_id:anchor,journal_version:2,through_sequence:1},
  meals:[{meal_id:'meal',meal_name:'Rice plate',portions:5,recipe_version:'r1'}],
  rows:[{ingredient_id:'rice',ingredient_name:'Rice',unit:'kg',gross_required:'9007199.000000002',available_qty:'9007203.000000001',
   pick_qty:'9007199.000000002',short_qty:'0',lots:lots()}]};
}
async function setup(page:Page,lang='ru'){
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),lang);
 const state=fixture('warehouse');
 const data:{working:Doc;report:Doc;hold?:Promise<void>}={working:working(),report:report()};
 await install(page,state,async(route,request)=>{
  if(request.path==='/working-plan'){await route.fulfill({json:data.working});return true}
  if(request.path==='/production-plans/'+plan+'/picklist'){
   expect(new URL(route.request().url()).searchParams.get('working_version')).toBe('1');
   if(data.hold)await data.hold;
   await route.fulfill({json:data.report});return true;
  }
  return false;
 });
 await page.goto('/inventory');const tool=page.getByTestId('warehouse-picklist');
 await expect(tool).toBeVisible();expect(state.requests.some(r=>r.path.endsWith('/picklist'))).toBe(false);
 await tool.locator('summary').first().click();
 return {tool,data,state,refresh:tool.getByRole('button',{name:lang==='kk'?'Қалдықты жаңарту':'Обновить остатки'})};
}

test('offline immediately hides the sheet and reconnect waits for a newly scoped stock request',async({page,context})=>{
 const {tool,data,refresh,state}=await setup(page);
 await expect(tool.getByRole('table')).toBeVisible();
 await expect(tool).toContainText('9');await context.setOffline(true);
 await expect(tool).toContainText('Когда сеть вернётся');await expect(refresh).toBeDisabled();await expect(tool.getByRole('table')).toHaveCount(0);
 let release!:()=>void;data.hold=new Promise<void>(resolve=>release=resolve);
 data.report={...report(),status:'unavailable',reason:'usage_already_posted',rows:[],source:null};
 const newRead=page.waitForRequest(r=>r.url().includes('/picklist?'));await context.setOffline(false);await newRead;
 try{await expect(tool.getByRole('table')).toHaveCount(0);await expect(tool.getByText('По учтённым остаткам сырья хватает на выбранные порции.')).toHaveCount(0)}
 finally{release()}
 await expect(tool).toContainText('Расход по блюдам плана уже проведён');
 expect(state.requests.filter(r=>r.path==='/working-plan')).toHaveLength(2);
 expect(state.requests.filter(r=>r.path.endsWith('/picklist'))).toHaveLength(2);
 expect(state.requests.every(r=>r.method==='GET')).toBe(true);
});

test('partial, empty, conflicting or stale working-plan responses never become a confirmed choice',async({page})=>{
 const {tool,data,state,refresh}=await setup(page);
 await expect(tool.getByRole('table')).toBeVisible();
 const bad=[{}, {version:0,history:[]},{version:0,selection:null,history:[choice]},
  {...working(),selection:null},{...working(),version:2},{...working(),history:[]},{...working(),selection_freshness:null},
  {...working(),history:[{...choice,id:'different'}]},{...working(),selection:{...choice,usage_mode:'TEST'}}];
 for(const doc of bad){
  data.working=doc;const checked=page.waitForResponse(r=>r.url().includes('/working-plan?'));await refresh.click();await checked;
  await expect(tool).toContainText('Рабочий план не удалось подтвердить');await expect(tool.getByRole('table')).toHaveCount(0);
 }
 data.working={...working(),selection_freshness:'changed'};await refresh.click();await expect(tool).toContainText('Управляющему нужно сверить план');
 data.working={version:0,selection:null,history:[]};await refresh.click();await expect(tool).toContainText('ещё не выбрал рабочий план');
 expect(state.requests.filter(r=>r.path.endsWith('/picklist'))).toHaveLength(1);
});

test('preserves one-billionth quantities and refuses inconsistent units, lot sums, shortage status and source evidence',async({page})=>{
 const {tool,data,refresh}=await setup(page);
 await expect(tool.getByRole('table')).toBeVisible();await expect(tool).toContainText('9007199,000000002');
 const cases:[string,(r:Doc)=>void][]=[
  ['one billionth missing from lot sum',r=>r.rows[0].lots[1].pick_qty='0.000000002'],
  ['row balance identity',r=>r.rows[0].short_qty='0.000000001'],
  ['lot cannot issue more than on hand',r=>r.rows[0].lots[0].on_hand_qty='9007199'],
  ['duplicate ingredient across kg/L',r=>r.rows.push({...r.rows[0],unit:'L'})],
  ['lot unit conflicts',r=>r.rows[0].lots[0].unit='L'],
  ['lot ingredient conflicts',r=>r.rows[0].lots[1].ingredient_id='water'],
  ['duplicate lot',r=>r.rows[0].lots[1].lot_id='early'],
  ['unexpired FEFO order',r=>r.rows[0].lots.reverse()],
  ['expired lot',r=>r.rows[0].lots[0].expiry_date='2025-12-31'],
  ['bad expiry',r=>r.rows[0].lots[1].expiry_date='2026-02-30'],
  ['invalid upper-stock quantity',r=>r.rows[0].available_qty=r.rows[0].gross_required],
  ['partial first lot',r=>{r.rows[0].lots[0].pick_qty='9007199';r.rows[0].lots[1].pick_qty='0.000000002'}],
  ['sufficient row marked shortage',r=>r.status='shortage'],
  ['empty source claims ready',r=>r.source=null],
  ['missing source hash',r=>delete r.source.recipes_sha256],
  ['wrong source sequence',r=>r.source.through_sequence=r.source.journal_version],
  ['wrong business date',r=>r.business_today='2026-01-02'],
  ['another branch',r=>r.branch_id='B-2'],
  ['wrong usage mode',r=>r.usage_mode='TEST'],
  ['empty with saved stock',r=>r.status='empty'],
  ['unavailable with quantities',r=>{r.status='unavailable';r.reason='journal_missing'}],
 ];
 for(const [label,change] of cases){
  await test.step(label,async()=>{
   data.report=report();change(data.report);
   const done=page.waitForResponse(r=>r.url().includes('/picklist?'));await refresh.click();await done;
   await expect(tool).toContainText('Не удалось подтвердить данные склада');await expect(tool.getByRole('table')).toHaveCount(0);
  });
 }
 data.report={...report(),status:'empty',meals:[],rows:[],source:null};
 await refresh.click();await expect(tool).toContainText('В плане ноль порций');
 data.report={...report(),status:'unavailable',reason:'journal_missing',rows:[],source:null};
 await refresh.click();await expect(tool).toContainText('Откройте складской журнал');
});

test('distinguishes legitimate quantities in kg and L and a known zero stock in Kazakh',async({page})=>{
 const {tool,data,refresh}=await setup(page,'kk');
 await expect(tool.getByRole('table')).toBeVisible();
 data.report.rows.push({ingredient_id:'oil',ingredient_name:'Oil',unit:'L',gross_required:'0.000000002',
  available_qty:'0',pick_qty:'0',short_qty:'0.000000002',lots:[]});
 await refresh.click();await expect(tool).toContainText('Расталған қойма деректері жүктелмеді.');
 data.report.status='shortage';
 await refresh.click();await expect(tool).toContainText('Жарамды қор толық жетпейді');
 await expect(tool.getByRole('row').filter({hasText:'Oil'})).toContainText('0,000000002 л');
});
