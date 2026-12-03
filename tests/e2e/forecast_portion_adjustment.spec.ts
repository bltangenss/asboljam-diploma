import {test,expect,type Page} from '@playwright/test';
import {fixture,install,origin} from './stockLedgerFixture';

const id='saved-offset',end='2025-12-31',target='2026-01-01',start='2025-12-04',model='rolling_mean_28';
const dataHash='a'.repeat(64),evidenceHash='c'.repeat(64);
const savedSource={source_id:'test-portions',branch_id:'B-1',mapping_version:'v1',purpose:'test_fixture',version:1};
const available={version:1,status:'ready',reason:null,observations:56,meal_count:2,test_days:28,evidence_sha256:evidenceHash};
type Options={role?:string;kk?:boolean;freshness?:'changed'|'unknown';legacy?:boolean;real?:boolean;oldSource?:boolean;
 delay?:Promise<void>;alter?:(report:any)=>void};

function scores(days:{base:number;actual:number}[],delta:number,under:number,over:number){
 if(!days.length)return null;
 const s={under_portions:0,over_portions:0,below_days:0,equal_days:0,above_days:0,score:0};
 for(const {base,actual} of days){
  const diff=actual-Math.max(0,base+delta);
  s.under_portions+=Math.max(0,diff);s.over_portions+=Math.max(0,-diff);
  if(diff>0)s.below_days++;else if(diff<0)s.above_days++;else s.equal_days++;
 }
 s.score=s.under_portions*under+s.over_portions*over;return s;
}
async function setup(page:Page,options:Options={}){
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),options.kk?'kk':'ru');
 const state=fixture(options.role||'manager'),requests:URL[]=[];
 const source=options.real?{...origin,data_origin:'REAL',usage_mode:'TEST',source:savedSource}:origin;
 const exec={...source,organization_id:'stock-fixture',branch_id:'B-1',origin:end,target_date:target};
 const dishes=[{meal_id:'001',meal_name:'Манты',point_forecast:4.5},{meal_id:'002',meal_name:'Лагман',point_forecast:0.25}];
 await install(page,state,async(route,req)=>{
  if(options.real&&req.path==='/settings'){
   const current=new URL(route.request().url()).searchParams.get('branch_id')||'B-1';
   await route.fulfill({json:{organization:{id:'stock-fixture',name:'Точки',timezone:source.timezone,currency:'KZT',status:'active',data_policy:'real_only'},
    onboarding:{branch_count:2},data_context:{...source,source:{...savedSource,branch_id:current,...(options.oldSource?{mapping_version:'v2'}:{})},
    version:1,branch_id:current,mode:'real_business',operations_enabled:true,business_date:target,forecast_origin:end,target_date:target,inventory_date:target,inventory_dates:[target],dates_editable:true}}});return true;
  }
  if(req.path==='/forecasts/'+id){await route.fulfill({json:{id,branch_id:'B-1',origin:end,target_date:target,model,metrics:[],predictions:dishes,
   ...source,execution_context:exec,input_freshness:options.freshness||'unchanged',metadata:{test_start:start,test_end:end,data_hash:dataHash,...(options.legacy?{}:{portion_adjustment:available})}}});return true}
  if(req.path==='/meals'){await route.fulfill({json:{items:dishes,total:2}});return true}
  if(req.path==='/forecasts/'+id+'/portion-adjustment'){
   const u=new URL(route.request().url()),p=u.searchParams;requests.push(u);if(options.delay)await options.delay;
   const dish=dishes.find(d=>d.meal_id===p.get('meal_id'))!,delta=Number(p.get('delta')),under=Number(p.get('underage_weight')),over=Number(p.get('overage_weight'));
   const days=Array.from({length:28},(_,i)=>i<14?{cohort:'no_stockout',base:12,actual:10}:{cohort:'stockout',base:10,actual:12});
   const report={...source,forecast_id:id,branch_id:'B-1',meal_id:dish.meal_id,model,origin:end,target_date:target,method:'fixed_holdout_portion_offset_v1',
    delta,underage_weight:under,overage_weight:over,status:'ready',reason:null,data_hash:dataHash,test_start:start,test_end:end,observations:28,
    evidence_sha256:evidenceHash,baseline_target_portions:Math.round(dish.point_forecast),adjusted_target_portions:Math.max(0,Math.round(dish.point_forecast)+delta),
    cohorts:['all','no_stockout','stockout','unknown'].map(cohort=>{const subset=days.filter(d=>cohort==='all'||cohort===d.cohort);
     return {cohort,observations:subset.length,baseline:scores(subset,0,under,over),adjusted:scores(subset,delta,under,over)}})};
   options.alter?.(report);await route.fulfill({json:report});return true;
  }
  return false;
 });await page.goto('/forecasts/'+id);
 return {requests,state};
}
const panel=(page:Page)=>page.getByTestId('portion-adjustment');
async function open(page:Page,kk=false){await page.locator('summary').filter({hasText:kk?'Порцияға түзетуді тексеру':'Проверить поправку к порциям'}).click();return panel(page)}
const result=(page:Page)=>page.getByTestId('portion-adjustment-result');

test('manager compares rounded portions, 28-day weighted errors and stockout groups without writing',async({page})=>{
 const {requests,state}=await setup(page);await expect(panel(page)).toHaveCount(0);
 const p=await open(page),delta=p.getByRole('spinbutton',{name:'Поправка, порций',exact:true}),weights=p.getByRole('combobox',{name:'Вес ошибки',exact:true});
 expect(requests).toHaveLength(0);await expect(delta).toHaveValue('0');
 await delta.fill('3');await weights.selectOption('3:1');expect(requests).toHaveLength(0);
 await p.getByRole('button',{name:'Сравнить на прошлых продажах',exact:true}).click();
 await expect(result(page).locator('.portion-target dd')).toHaveText(['5','8']);
 expect(Object.fromEntries(requests[0].searchParams)).toEqual({branch_id:'B-1',meal_id:'001',delta:'3',underage_weight:'3',overage_weight:'1'});
 const all=result(page).getByRole('table').first(),score=all.getByRole('row',{name:/Условные штрафные баллы/});
 await expect(score.getByRole('cell')).toHaveText(['112','84']);
 const unknown=result(page).locator('details').filter({hasText:'Дни без сведений о дефиците'});await unknown.locator('summary').click();
 await expect(unknown).toContainText('дней с таким признаком нет');await expect(unknown.getByRole('table')).toHaveCount(0);
 await expect(result(page)).toContainText('полный спрос неизвестен');
 await weights.selectOption('1:3');await expect(result(page)).toHaveCount(0);
 await delta.fill('-51');await expect(p.getByRole('button')).toBeDisabled();await delta.fill('1.5');await expect(p.getByRole('button')).toBeDisabled();
 await delta.fill('-50');await p.getByRole('combobox',{name:'Блюдо',exact:true}).selectOption('002');expect(requests).toHaveLength(1);
 await p.getByRole('button').click();await expect(result(page).locator('.portion-target dd')).toHaveText(['0','0']);
 expect(state.requests.filter(req=>req.method==='POST')).toHaveLength(0);
});

test('Kazakh analyst reads the comparison at phone width; offline invalidates it until another click',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const {requests}=await setup(page,{kk:true,real:true,role:'analyst'});const p=await open(page,true);
 await p.getByRole('button',{name:'Өткен сатылыммен салыстыру'}).click();
 await expect(result(page)).toContainText('04.12.2025');await expect(p).toContainText('REAL / TEST');
 expect(await result(page).evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
 await context.setOffline(true);await expect(p).toContainText('интернетке қосылыңыз');await expect(result(page)).toHaveCount(0);
 await context.setOffline(false);await expect(p.getByRole('button')).toBeEnabled();expect(requests).toHaveLength(1);await expect(result(page)).toHaveCount(0);
});

test('changed meal discards a late answer and changing branch does not replay a previous selection',async({page})=>{
 let release!:()=>void;const delay=new Promise<void>(r=>{release=r});const {requests}=await setup(page,{delay,real:true});const p=await open(page);
 await p.getByRole('button').click();await expect.poll(()=>requests.length).toBe(1);
 await p.getByRole('combobox',{name:'Блюдо',exact:true}).selectOption('002');release();await expect(result(page)).toHaveCount(0);
 await p.getByRole('button').click();await expect(result(page)).toContainText('Условные штрафные баллы');expect(requests).toHaveLength(2);
 await page.keyboard.press('Escape');await page.getByRole('combobox',{name:'Филиал',exact:true}).selectOption('B-2');
 await expect(result(page)).toHaveCount(0);expect(requests).toHaveLength(2);
});

for(const [kind,settings,message] of [
 ['legacy',{legacy:true},'не сохранены данные за 28 дней'],
 ['REAL mapping',{real:true,oldSource:true},'источник данных изменился'],
] as const){test('withholds comparison for '+kind,async({page})=>{
 const {requests}=await setup(page,settings);const p=await open(page);await expect(p).toContainText(message);
 await expect(p.getByRole('button')).toHaveCount(0);expect(requests).toHaveLength(0);
})}
test('warehouse has no forecast portion scenario action',async({page})=>{
 const {requests}=await setup(page,{role:'warehouse'});await expect(page.locator('summary').filter({hasText:'Проверить поправку к порциям'})).toHaveCount(0);expect(requests).toHaveLength(0);
});
for(const freshness of ['changed','unknown'] as const){test('reads the archived holdout with '+freshness+' current input freshness',async({page})=>{
 const {requests,state}=await setup(page,{real:true,freshness});const p=await open(page);
 await expect(p).toContainText(freshness==='changed'?'Исходные данные с тех пор изменились':'Текущая актуальность исходных данных не подтверждена');
 await expect(p).toContainText('Сравнение использует значения, сохранённые при расчёте');expect(requests).toHaveLength(0);
 await p.getByRole('button',{name:'Сравнить на прошлых продажах'}).click();await expect(result(page)).toContainText('04.12.2025');
 expect(state.requests.filter(r=>r.method==='POST')).toHaveLength(0);
})}
const corrupt={
 'evidence hash':(r:any)=>{r.evidence_sha256='d'.repeat(64)},
 'model':(r:any)=>{r.model='other'},
 'target':(r:any)=>{r.adjusted_target_portions=888},
 'current mapping':(r:any)=>{r.source={...r.source,mapping_version:'other'}},
 'scope':(r:any)=>{r.meal_id='other'},
 'weights':(r:any)=>{r.overage_weight=3},
 'cohort sum':(r:any)=>{for(const v of [r.cohorts[0].baseline,r.cohorts[0].adjusted]){v.under_portions+=3;v.score+=3}},
 'penalty':(r:any)=>{r.cohorts[1].baseline.score++},
};
for(const [kind,alter] of Object.entries(corrupt)){test('rejects incompatible '+kind,async({page})=>{
 const {requests}=await setup(page,{alter,real:true});const p=await open(page);await p.getByRole('button').click();
 await expect(p.getByRole('alert')).toContainText('Не удалось подтвердить');await expect(result(page)).toHaveCount(0);expect(requests).toHaveLength(1);
})}
