import {expect,test,type Page} from '@playwright/test';

const branch='0007',mapping={source_id:'venue-onboarding',mapping_version:'v1',branch_id:branch,purpose:'test_fixture',version:1};
const path='/imports?kind=branches&entry=first-branch';
type Scope='real'|'demo'|'no-source'|'unconfigured'|'hidden-branch'|'manager';
async function setup(page:Page,scope:Scope,lang:'ru'|'kk'='ru'){
 const real=scope==='real'||scope==='no-source',policy=scope==='unconfigured'?'unconfigured':real?'real_only':'synthetic_only';
 const state={committed:false,grant:false,substitute:false,remapped:false,title:'',expected:real?branch:'007',writes:[] as {path:string;body:any;key:string|undefined}[]};
 await page.addInitScript(v=>localStorage.setItem('asboljam-language',v),lang);
 await page.setViewportSize({width:390,height:844});
 await page.route('**/api/v1/**',async route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname.replace('/api/v1',''),body=req.postData()?req.postDataJSON():null;
  const origin=scope==='unconfigured'?null:real?'REAL':'SYNTHETIC',mode=origin==='REAL'?'TEST':origin==='SYNTHETIC'?'DEMO':null;
  const role=scope==='manager'?'manager':'admin';
  if(req.method()!=='GET')state.writes.push({path:p,body,key:req.headers()['idempotency-key']});
  let json:any={items:[],total:0,next_cursor:null};
  if(p==='/session/me')json={user:{id:'first-admin',organization_id:'first-venue',email:'first@example.invalid',role,branch_ids:state.grant?[state.expected]:[]},csrf_token:'first-fixture'};
  if(p==='/settings'){
   const id=u.searchParams.get('branch_id');
   expect(!id||state.grant&&id===state.expected).toBeTruthy();
   json={organization:{id:'first-venue',name:'Generated fixture',status:'active',currency:'KZT',timezone:'Asia/Qyzylorda',data_policy:policy},
    onboarding:{can_import_branches:role==='admin'&&!!origin,branch_count:state.committed||scope==='hidden-branch'?1:0,data_policy:policy,needs_menu:state.committed},
    data_context:{version:1,mode:real?'real_business':origin?'synthetic_fixed':'unconfigured',data_origin:origin,usage_mode:mode,source:scope==='real'?{...mapping,mapping_version:state.remapped?'v2':mapping.mapping_version}:null,
     branch_id:id,currency:'KZT',timezone:'Asia/Qyzylorda',operations_enabled:!!origin,dates_editable:real,history_start:null,history_end:null,inventory_dates:[],
     inventory_date:null,forecast_origin:null,target_date:null,business_date:real?'2026-01-01':null}};
  }
  if(p==='/branches'&&state.committed&&state.grant)json={items:[{branch_id:state.expected,branch_name:state.title}],total:1,next_cursor:null};
  if(p==='/imports/preview'){
   const id=state.substitute?'foreign':state.expected;
   json={id:'first-preview',kind:'branches',status:'preview',mode:'append',row_count:1,valid:true,can_commit:true,errors:[],
    counts:{parsed:1,new:1},source:{...body.source,data_origin:origin,usage_mode:mode,source_contract:real?mapping:null},branch_ids:[id],preview:[{branch_id:id,branch_name:state.title,data_origin:origin}]};
  }
  if(p==='/imports/first-preview/commit'){
   state.committed=true;json={status:'committed',id:'first-preview',row_count:1,inserted_rows:1,updated_rows:0,unchanged_rows:0};
  }
  await route.fulfill({json});
 });
 return state;
}

test('first REAL branch is the registered code and enters menu only after the grant is refreshed',async({page})=>{
 const state=await setup(page,'real');
 await page.goto('/');
 const welcome=page.getByTestId('workspace-onboarding');
 await expect(welcome.getByRole('button',{name:'Импортировать CSV филиалов'})).toBeVisible();
 await welcome.getByRole('button',{name:'Ввести первый филиал',exact:true}).click();
 await expect(page).toHaveURL(/kind=branches&entry=first-branch/);
 const form=page.getByRole('region',{name:'Ручной ввод первого филиала'});
 const code=form.getByLabel('Код филиала'),title=form.getByLabel('Название филиала'),check=form.getByRole('button',{name:'Проверить филиал'});
 await expect(code).toHaveValue(branch);await expect(code).toHaveAttribute('readonly','');await expect(check).toBeDisabled();
 state.title='Кафе, "Шаңырақ"';await title.fill(state.title);expect(state.writes).toEqual([]);
 await check.click();const review=page.locator('.import-review');await expect(review).toBeVisible();
 expect(state.writes).toHaveLength(1);expect(state.writes[0].body).toMatchObject({kind:'branches',mode:'append',
  source:{source_id:mapping.source_id,mapping_version:mapping.mapping_version},csv_text:'branch_id,branch_name,data_origin\n0007,"Кафе, ""Шаңырақ""",REAL\n'});
 await review.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(review.getByRole('heading',{name:'Данные сохранены'})).toBeVisible();
 await expect(review.getByRole('button',{name:'Ввести меню'})).toBeDisabled();
 const refresh=review.getByRole('button',{name:'Обновить список филиалов'});await expect(refresh).toBeVisible();
 state.grant=true;state.remapped=true;await refresh.click();
 await expect(page.locator('.cabinet-name')).toContainText(state.title);
 await expect(review.getByRole('button',{name:'Ввести меню'})).toBeDisabled();await expect(refresh).toBeVisible();
 state.remapped=false;await refresh.click();
 await review.getByRole('button',{name:'Ввести меню'}).click();
 await expect(page).toHaveURL(/\/imports\?kind=meals&entry=menu$/);
 await expect(page.getByRole('region',{name:'Ручной ввод меню'})).toBeVisible();await expect(review).toHaveCount(0);
 expect(state.writes.map(r=>r.path)).toEqual(['/imports/preview','/imports/first-preview/commit']);expect(state.writes[1].key).toBeTruthy();
});

test('the synthetic code starts empty and a preview for another branch can never be committed',async({page})=>{
 const state=await setup(page,'demo','kk');await page.goto(path);
 const form=page.getByRole('region',{name:'Алғашқы бөлімшені қолмен енгізу'}),code=form.getByLabel('Бөлімше коды');
 await expect(code).toHaveValue('');await expect(code).toBeEditable();
 state.title='Бауырдақ';await form.getByLabel('Бөлімше атауы').fill(state.title);await code.fill('Қате/1');
 const preview=form.getByRole('button',{name:'Бөлімшені тексеру'});await expect(preview).toBeDisabled();
 await code.fill('007');state.substitute=true;await preview.click();
 await expect(page.getByRole('alert')).toContainText('енгізілген бөлімшемен');await expect(page.locator('.import-review')).toHaveCount(0);
 state.substitute=false;await preview.click();await expect(page.locator('.import-review')).toBeVisible();
 expect(state.writes[1].body).toMatchObject({source:{source_id:'manual_first_branch',mapping_version:'canonical-v1'},csv_text:'branch_id,branch_name,data_origin\n007,"Бауырдақ",SYNTHETIC\n'});
 await code.fill('008');await expect(page.locator('.import-review')).toHaveCount(0);
 expect(state.writes.map(r=>r.path)).toEqual(['/imports/preview','/imports/preview']);
});

for(const scope of ['no-source','unconfigured','hidden-branch','manager'] as const){
 test(scope+' cannot use the first-branch shortcut',async({page})=>{
  const state=await setup(page,scope);await page.goto('/');
  await expect(page.getByTestId('workspace-onboarding')).toBeVisible();
  await expect(page.getByRole('button',{name:'Ввести первый филиал',exact:true})).toHaveCount(0);
  await page.goto(path);
  await expect(scope==='no-source'||scope==='hidden-branch'?page.locator('.import-builder'):page.getByTestId('workspace-onboarding')).toBeVisible();
  await expect(page.getByRole('region',{name:'Ручной ввод первого филиала'})).toHaveCount(0);
  expect(state.writes).toEqual([]);
 });
}
