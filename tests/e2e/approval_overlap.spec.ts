import {expect,test,type Page} from '@playwright/test';

const plan={id:'review-purchase',version:3,status:'ready',branch_id:'1',forecast_id:'forecast',target_date:'2026-01-01',
 data_origin:'SYNTHETIC',usage_mode:'DEMO',total_cost:'200',remaining_budget:'0',strategy:'point',constraints_valid:true,
 input_freshness:'unchanged',shortage_count:0,requirements:[{ingredient_id:'rice',unit:'kg',gross_required:'0.2',usable_stock:'0',purchased_qty:'0.2',shortage_qty:'0'}],
 lines:[{ingredient_id:'rice',unit:'kg',purchased_qty:'0.12',pack_qty:'0.12',packs:1,supplier_id:'one',line_cost_kzt:'120'},
        {ingredient_id:'rice',unit:'kg',purchased_qty:'0.080',pack_qty:'0.08',packs:1,supplier_id:'two',line_cost_kzt:'80'}]};
const row={ingredient_id:'rice',ingredient_name:'Рис',unit:'kg',candidate_qty:'0.2000',approved_qty:'0.300',possible_overlap_qty:'0.2',
 approved_plans:[{plan_id:'earlier-1',plan_version:2,approved_qty:'0.1'},{plan_id:'earlier-2',plan_version:2,approved_qty:'0.20'}]};
const document={plan_id:plan.id,plan_version:plan.version,branch_id:plan.branch_id,target_date:plan.target_date,
 data_origin:plan.data_origin,usage_mode:plan.usage_mode,source:null,status:'overlap',rows:[row],coverage:{checked_plans:2,incomplete_plans:0,limit_reached:false},reasons:[]};
async function install(page:Page,payload:object,lang:'kk'|'ru'='ru'){
 const writes:string[]=[],reads:string[]=[];
 await page.addInitScript(lang=>localStorage.setItem('asboljam-language',lang),lang);
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname.replace('/api/v1','');
  let json:unknown={items:[],total:0,next_cursor:null};
  if(req.method()!=='GET')writes.push(path);
  if(path==='/session/me')json={user:{id:'manager',organization_id:'demo',email:'manager@example.invalid',role:'manager',branch_ids:['1']},csrf_token:'demo-test'};
  if(path==='/settings')json={organization:{id:'demo',name:'Столовая',currency:'KZT',timezone:'Asia/Qyzylorda',data_policy:'synthetic_only'},onboarding:{branch_count:1,data_policy:'synthetic_only'}};
  if(path==='/branches')json={items:[{branch_id:'1',branch_name:'Учебный филиал'}],total:1};
  if(path==='/plans/'+plan.id)json=plan;
  if(path==='/plans/'+plan.id+'/approval-overlap'){reads.push(url.search);json=payload}
  await route.fulfill({json});
 });
 await page.goto('/procurement/'+plan.id);
 return {writes,reads};
}
const approve=(page:Page)=>page.locator('.approval-panel').getByRole('button',{name:'Утвердить план',exact:true});

test('earlier approvals appear only for an explicit approval review, with exact quantities and links, without changing any decision',async({page})=>{
 const {writes,reads}=await install(page,document);
 await page.locator('.approval-panel').getByRole('button',{name:/^Отклонить/}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog).toBeVisible();await expect(dialog.getByTestId('approval-overlap')).toHaveCount(0);expect(reads).toEqual([]);
 await page.keyboard.press('Escape');await approve(page).click();
 const panel=dialog.getByTestId('approval-overlap');
 await expect(panel).toContainText('В этом плане 0,2 kg · ранее утверждено 0,3 kg.');
 await panel.getByText('Возможное совпадение · 0,2 kg',{exact:true}).click();
 await expect(panel.getByRole('link',{name:/План earlier-1/})).toHaveAttribute('href','/procurement/earlier-1');
 await expect(panel.getByRole('link',{name:/План earlier-2/})).toContainText('0,2 kg');
 const confirm=dialog.getByRole('button',{name:'Утвердить план',exact:true});await expect(confirm).toBeDisabled();
 await dialog.locator('textarea').fill('Проверил потребность филиала');await expect(confirm).toBeEnabled();
 expect(reads).toEqual(['?branch_id=1&expected_version=3']);expect(writes).toEqual([]);
 await panel.getByRole('button',{name:'Обновить сверку',exact:true}).click();
 await expect(panel).toContainText('ранее утверждено 0,3 kg.');
 await expect(dialog.locator('textarea')).toHaveValue('Проверил потребность филиала');expect(reads).toHaveLength(2);expect(writes).toEqual([]);
});

for(const example of [
 {name:'partial search without matching rows',patch:{status:'partial',rows:[],coverage:{...document.coverage,limit_reached:true},reasons:['scan_limit']},expected:'Остались непроверенные планы.'},
 {name:'unknown source of a legacy candidate',patch:{status:'unknown',rows:[],reasons:['candidate_source_unverified']},expected:'Источник данных этого плана не подтверждён.'},
 {name:'complete search without matching rows',patch:{status:'clear',rows:[]},expected:'В проверенных планах совпадающих позиций нет.'},
 {name:'wrong document version',patch:{plan_version:2},expected:'Не удалось сверить ранее утверждённые планы.'},
 {name:'swapped unit at the same plan version',patch:{rows:[{...row,unit:'L'}]},expected:'Не удалось сверить ранее утверждённые планы.'},
 {name:'disputed source plan sum',patch:{rows:[{...row,approved_qty:'0.31'}]},expected:'Не удалось сверить ранее утверждённые планы.'},
]){
 test('approval review handles '+example.name,async({page})=>{
  const {writes}=await install(page,{...document,...example.patch});
  await approve(page).click();const panel=page.getByTestId('approval-overlap');
  await expect(panel).toContainText(example.expected);await expect(panel.locator('ul')).toHaveCount(0);
  expect(writes).toEqual([]);
 });
}

test('Kazakh approval warning stays within the phone screen',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,document,'kk');
 await page.locator('.approval-panel').getByRole('button',{name:'Жоспарды бекіту',exact:true}).click();
 const panel=page.getByTestId('approval-overlap');await expect(panel).toContainText('Осы күнге бұрын не бекітілді?');
 await expect(panel).toContainText('бұрын бекітілген 0,3 kg');
 expect(await panel.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
});

test('browser Back and Forward never carry a purchase decision or acknowledgement between plan documents',async({page})=>{
 const {writes}=await install(page,document);
 const other={...plan,id:'second-purchase',version:9,shortage_count:1};
 await page.route('**/api/v1/plans/'+other.id,route=>route.fulfill({json:other}));
 await page.route('**/api/v1/plans/'+other.id+'/approval-overlap?**',route=>route.fulfill({json:{...document,plan_id:other.id,plan_version:other.version}}));
 await expect(approve(page)).toBeVisible();
 const detail=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/plans/'+other.id);
 await page.evaluate(id=>{history.pushState({},'','/procurement/'+id);dispatchEvent(new PopStateEvent('popstate'))},other.id);await detail;
 await approve(page).click();const dialog=page.getByRole('dialog');
 await dialog.locator('textarea').fill('Причина только для второго плана');await dialog.getByRole('checkbox').check();
 const back=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/plans/'+plan.id);
 await page.goBack();await back;await expect(page).toHaveURL(new RegExp(plan.id+'$'));
 await expect(dialog).toHaveCount(0,{timeout:2500});
 await approve(page).click();await expect(dialog.locator('textarea')).toHaveValue('');
 await dialog.locator('textarea').fill('Причина только для первого плана');
 const forward=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/plans/'+other.id);
 await page.goForward();await forward;await expect(dialog).toHaveCount(0,{timeout:2500});
 await approve(page).click();await expect(dialog.locator('textarea')).toHaveValue('');await expect(dialog.getByRole('checkbox')).not.toBeChecked();
 expect(writes).toEqual([]);
});

test('a newer plan version reported during review discards the old decision and requires a fresh shortage acknowledgement',async({page})=>{
 const {writes}=await install(page,document);
 await approve(page).click();const dialog=page.getByRole('dialog');
 await dialog.locator('textarea').fill('Причина исключительно для версии 3');
 const newer={...plan,version:4,shortage_count:1};
 await page.route('**/api/v1/plans/'+plan.id,route=>route.fulfill({json:newer}));
 await page.route('**/api/v1/plans/'+plan.id+'/approval-overlap?**',route=>{
  const version=new URL(route.request().url()).searchParams.get('expected_version');
  return version==='3'?route.fulfill({status:409,json:{detail:{code:'STALE_VERSION',message:'Changed'}}}):
   route.fulfill({json:{...document,plan_version:4}});
 });
 await dialog.getByTestId('approval-overlap').getByRole('button',{name:'Обновить сверку',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 await expect(page.getByText('План или его версия изменились. Откройте решение заново.',{exact:true})).toBeVisible();
 await approve(page).click();await expect(dialog.locator('.dialog-summary')).toContainText('4');
 await expect(dialog.locator('textarea')).toHaveValue('');await expect(dialog.getByRole('checkbox')).not.toBeChecked();
 await dialog.locator('textarea').fill('Проверил новую версию');const confirm=dialog.getByRole('button',{name:'Утвердить план',exact:true});
 await expect(confirm).toBeDisabled();await dialog.getByRole('checkbox').check();await expect(confirm).toBeEnabled();
 expect(writes).toEqual([]);
});
