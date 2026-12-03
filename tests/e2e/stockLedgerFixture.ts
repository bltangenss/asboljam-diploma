import {expect,type Page,type Route} from '@playwright/test';

// Artificial browser fixtures only; server atomicity is verified by the Python/HTTP suites.
type RequestRecord={path:string;method:string;body:any;key:string|undefined};
export function fixture(role='admin',opened=true){return {role,opened,version:1,postCount:0,requests:[] as RequestRecord[],movements:[] as any[],recipes:[] as any[]}}
type State=ReturnType<typeof fixture>;
export const lot={ingredient_id:'I-1',lot_id:'LOT-1',unit:'kg',expiry_date:'2026-01-31',on_hand_qty:'10.000000001'};
export const origin={data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Almaty',currency:'KZT',source:null};
export async function install(page:Page,state:State,intercept?:(route:Route,request:RequestRecord)=>Promise<boolean>){
 await page.route('**/api/v1/**',async route=>{
  const r=route.request(),u=new URL(r.url()),path=u.pathname.replace('/api/v1',''),body=r.postData()?r.postDataJSON():null;
  const request={path,method:r.method(),body,key:r.headers()['idempotency-key']};state.requests.push(request);
  if(intercept&&await intercept(route,request))return;
  const invoice=body?.supplier_invoice_number?{supplier_invoice_number:body.supplier_invoice_number,source_reference:'FIXTURE-INTERNAL',supplier_name:body.supplier_name}:{};
  const branch=u.searchParams.get('branch_id')||body?.branch_id||'B-1';
  const user={id:'stock-user',email:'stock-fixture@example.invalid',organization_id:'stock-fixture',role:state.role,branch_ids:['B-1','B-2']};
  if(path==='/session/me'){await route.fulfill({json:{user,csrf_token:'stock-fixture-only'}});return}
  if(path==='/settings'){await route.fulfill({json:{organization:{id:user.organization_id,name:'Stock SYNTHETIC fixture',timezone:'Asia/Almaty',currency:'KZT',status:'active',data_policy:'synthetic_only',provenance:'demo_seed'},onboarding:{branch_count:2},data_context:{version:1,mode:'synthetic_fixed',...origin,branch_id:branch,history_start:'2025-09-01',history_end:'2025-12-31',forecast_origin:'2025-12-31',target_date:'2026-01-01',inventory_date:'2026-01-01',inventory_dates:['2026-01-01'],dates_editable:false,operations_enabled:true,business_date:null}}});return}
  if(path==='/branches'){await route.fulfill({json:{items:[{branch_id:'B-1',branch_name:'Branch one'},{branch_id:'B-2',branch_name:'Branch two'}],total:2,next_cursor:null}});return}
  if(path==='/inventory'){await route.fulfill({json:{items:[{...lot,ingredient_name:'Flour fixture',snapshot_date:'2026-01-01'}],total:1,next_cursor:null}});return}
  if(path==='/stock/catalog'){await route.fulfill({json:{ingredients:[{ingredient_id:'I-1',ingredient_name:'Flour fixture',unit:'kg',yield_factor:'0.8'},{ingredient_id:'I-2',ingredient_name:'Oil fixture',unit:'L',yield_factor:'1'}],meals:[{meal_id:'M-1',meal_name:'Meal fixture'}],...origin}});return}
  if(path==='/stock/ledger'){await route.fulfill({json:{ledger:state.opened?{id:'ledger-'+branch,branch_id:branch,baseline_date:'2026-01-01',version:state.version}:null,version:state.opened?state.version:null,baseline_freshness:state.opened?'unchanged':'unknown',context_freshness:'unchanged',opening:{date:u.searchParams.get('opening_date'),rows:state.opened?[lot]:null},latest:{through_business_date:'2026-01-01',rows:state.opened?[lot]:null},public_context:origin}});return}
  if(path==='/stock/open/preview'){await route.fulfill({json:{operation:'open',preview_fingerprint:'a'.repeat(64),baseline_date:body.baseline_date,baseline_rows:[lot],public_context:origin}});return}
  if(path==='/stock/open'){state.opened=true;state.postCount++;await route.fulfill({json:{ledger_id:'ledger-'+branch,branch_id:branch,version:1,baseline_date:body.baseline_date}});return}
  if(path==='/stock/movements/preview'){await route.fulfill({json:{operation:'movement',...invoice,receipt_basis:body.receipt_basis,internal_number:body.receipt_basis==='internal_market_record'?body.source_reference:null,supplier_name:body.supplier_name,preview_fingerprint:'b'.repeat(64),version:state.version,entries:body.kind==='reversal'?[{...lot,quantity_delta:'-2'}]:(body.lines||[]).map((line:any)=>({...line,quantity_delta:['waste','recipe_usage'].includes(body.kind)?'-'+line.quantity:line.quantity})),balances_before:[lot],balances_after:[{...lot,on_hand_qty:'12.000000001'}],recipe_evidence:body.kind==='recipe_usage'?{rows:[{meal_id:'M-1',recipe_version:'v1',ingredient_id:'I-1',net_qty_per_portion:'0.08',yield_factor:'0.8'}]}:null,public_context:origin}});return}
  if(path==='/stock/movements'&&request.method==='POST'){state.version++;state.postCount++;state.movements.unshift({...body,...invoice,id:'move-'+state.postCount,sequence:state.postCount,entries:body.lines?.map((line:any)=>({...line,quantity_delta:line.quantity}))||[]});await route.fulfill({json:{...invoice,ledger_id:'ledger-'+branch,movement_id:'move-'+state.postCount,version:state.version,sequence:state.postCount}});return}
  if(path==='/stock/movements'){await route.fulfill({json:{items:state.movements,total:state.movements.length,next_cursor:null}});return}
  if(path==='/stock/recipes'&&request.method==='GET'){await route.fulfill({json:{items:state.recipes,total:state.recipes.length,limit:100,offset:0,data_context:origin}});return}
  if(path==='/stock/recipes/preview'){await route.fulfill({json:{...body,version:body.expected_version,next_version:body.expected_version+1,preview_fingerprint:'c'.repeat(64),rows:body.rows.map((row:any)=>({...row,unit:'kg',captured_yield_factor:'0.8'})),data_context:origin}});return}
  if(path==='/stock/recipes'&&request.method==='POST'){state.recipes.unshift({...body,id:'recipe-'+state.recipes.length,version:body.expected_version+1,rows:body.rows.map((row:any)=>({...row,unit:'kg',captured_yield_factor:'0.8'}))});await route.fulfill({json:state.recipes[0]});return}
  if(path==='/stock/recipe-requirements'){await route.fulfill({json:{requirements:[{ingredient_id:'I-1',unit:'kg',gross_required:'0.2'}],recipe_evidence:{rows:[]}}});return}
  if(path==='/stock/reconciliation'){await route.fulfill({json:{status:'unresolved',target_date:u.searchParams.get('count_date'),baseline_date:'2026-01-01',lines:[{ingredient_id:'I-1',lot_id:'LOT-1',ledger:lot,counted:null,difference:null,status:'missing_count'},{ingredient_id:'I-2',lot_id:'LOT-2',ledger:{unit:'L',on_hand_qty:'0'},counted:{unit:'L',on_hand_qty:'0'},difference:'0',status:'matched'}]}});return}
  await route.fulfill({json:{items:[],total:0,next_cursor:null}});
 });
}
export async function task(page:Page,value:string){await page.locator(`[data-stock-task="${value}"]`).click()}
export async function enter(page:Page){await page.goto('/inventory');await task(page,'receipt');await expect(page.getByRole('heading',{name:'Қойма қозғалыстары',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Құжатты алдын ала тексеру',exact:true})).toBeEnabled()}
export const doc=(page:Page)=>page.locator('#stock-document');
export async function receipt(page:Page){const form=doc(page);await form.getByLabel('Кіріс негізі').selectOption('external_invoice');await form.getByLabel('Бастапқы құжат нөмірі',{exact:true}).fill('INVOICE-001');await form.getByLabel('Құжаттың себебі',{exact:true}).fill('Artificial receipt fixture');await form.getByLabel('Ингредиент 1',{exact:true}).selectOption('I-1');await form.getByLabel('Партия 1',{exact:true}).fill('LOT-1');await form.getByLabel('Жарамдылық мерзімі 1',{exact:true}).fill('2026-01-31');await form.getByLabel('Мөлшер 1',{exact:true}).fill('2.000000001')}
export async function preview(page:Page){await doc(page).getByRole('button',{name:'Құжатты алдын ала тексеру',exact:true}).click();await expect(page.getByRole('region',{name:'Өткізер алдындағы тексеру',exact:true})).toBeVisible()}
export async function confirm(page:Page){await page.getByLabel('Күнді, себебін, партиялар мен мөлшерлерді тексердім.',{exact:true}).check();await page.getByRole('button',{name:'Құжатты өткізу',exact:true}).click()}
