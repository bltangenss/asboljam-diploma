import {expect,test,type Page} from '@playwright/test';

const plan={id:'kitchen-one',forecast_id:'forecast-one',branch_id:'1',name:'Учебный обед',reason:'Управляющий выбрал порции',
  target_date:'2026-01-01',data_origin:'SYNTHETIC',usage_mode:'DEMO',input_freshness:'unchanged',
  portions:[{meal_id:'rice',meal_name:'Плов',forecast_point:24,portions:23}]};
const report={production_plan_id:plan.id,plan_name:plan.name,branch_id:plan.branch_id,target_date:plan.target_date,
  data_origin:'SYNTHETIC',usage_mode:'DEMO',source_plan_sha256:'a'.repeat(64),preview_fingerprint:'b'.repeat(64),
  status:'complete',settings:{common_minutes:'10.00',available_minutes_per_cook:30,planned_cooks:1},
  norms_source:null,rows:[{meal_id:'rice',meal_name:'Плов',portions:23,norm:{batch_size:10,minutes_per_batch:'8.50',setup_minutes:'2.00'},
    norm_source:'manual',batches:3,person_minutes:'27.50'}],missing_meal_ids:[],known_person_minutes:'37.50',total_person_minutes:'37.50',
  available_person_minutes:'30.00',minimum_cooks:2,shortage_minutes:'7.50',spare_minutes:'0.00'};
const reason='Проверены доступные часы двух смен';
const sheet={...report,id:'sheet-one',reason,created_at:'2026-01-01T05:00:00Z'};
async function install(page:Page,mode:'missing-response'|'wrong-scope'|'foreign-preview'|'invalid-total'){
  await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
  const saves:{body:unknown;key:string|undefined}[]=[];
  await page.route('**/api/v1/**',async route=>{
    const request=route.request(), url=new URL(request.url());
    const endpoint=url.pathname.replace('/api/v1','');
    let response:unknown={items:[],total:0,next_cursor:null};
    if(endpoint==='/session/me')response={user:{id:'test',organization_id:'org',email:'viewer@example.invalid',role:'manager',branch_ids:['1','2']},csrf_token:'fixture-only'};
    if(endpoint==='/settings')response={organization:{id:'org',name:'Учебный филиал',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only'},
      onboarding:{branch_count:2,data_policy:'synthetic_only'},data_context:{version:1,mode:'synthetic_fixed',data_origin:'SYNTHETIC',usage_mode:'DEMO',
        branch_id:url.searchParams.get('branch_id')||'1',operations_enabled:true,target_date:plan.target_date,forecast_origin:'2025-12-31',
        history_start:'2025-10-01',history_end:'2025-12-31',inventory_date:plan.target_date,inventory_dates:[plan.target_date],dates_editable:false,business_date:null}};
    if(endpoint==='/branches')response={items:[{branch_id:'1',branch_name:'Первая'},{branch_id:'2',branch_name:'Вторая'}],total:2};
    if(endpoint==='/production-plans/'+plan.id)response=plan;
    if(endpoint==='/workload-sheets')response={items:saves.length?[sheet]:[],total:saves.length?1:0,next_cursor:null,branch_id:'1',data_origin:'SYNTHETIC',usage_mode:'DEMO'};
    if(endpoint==='/workload-sheets/'+sheet.id)response=mode==='wrong-scope'?{...sheet,branch_id:'2',reason:'Чужой комментарий не для выбранного филиала'}:sheet;
    if(endpoint==='/production-plans/'+plan.id+'/workload/preview'){
      response=mode==='foreign-preview'?{...report,production_plan_id:'another-plan',plan_name:'Чужой расчёт'}:
        mode==='invalid-total'?{...report,total_person_minutes:'11.00'}:report;
    }
    if(endpoint==='/production-plans/'+plan.id+'/workload'&&request.method()==='POST'){
      saves.push({key:request.headers()['idempotency-key'],body:request.postDataJSON()});
      if(saves.length===1&&mode==='missing-response')return route.abort('failed');
      return route.fulfill({json:sheet,status:201});
    }
    return route.fulfill({json:response});
  });
  return saves;
}
const save=(page:Page)=>page.getByRole('button',{name:'Сохранить лист смены',exact:true});
async function preview(page:Page){
  await page.goto('/workload?production_plan_id='+plan.id);
  await page.getByLabel('Общая подготовка и уборка, чел.-мин',{exact:true}).fill('10');
  await page.getByLabel('Рабочих минут на повара',{exact:true}).fill('30');
  await page.getByLabel('Запланировано поваров',{exact:true}).fill('1');
  await page.getByLabel('Порций в партии · Плов',{exact:true}).fill('10');
  await page.getByLabel('Чел.-мин на партию · Плов',{exact:true}).fill('8.50');
  await page.getByLabel('Подготовка блюда, чел.-мин · Плов',{exact:true}).fill('2');
  const received=page.waitForResponse(r=>r.url().endsWith('/workload/preview')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Проверить загрузку',exact:true}).click();
  await received;
}
test('the same save can be retried after its response is lost',async({page})=>{
  const saves=await install(page,'missing-response');
  await preview(page);
  await page.getByLabel('Причина сохранения',{exact:true}).fill(reason);
  await save(page).click();
  await expect(page.getByLabel('Рабочих минут на повара',{exact:true})).toBeDisabled();
  const retry=page.getByRole('button',{name:/Повторить.*сохранен|Проверить сохранение/i});
  await retry.click();
  await expect(page).toHaveURL(url=>url.searchParams.get('sheet')===sheet.id);
  expect(saves).toHaveLength(2);
  expect(saves[0].key).toBeTruthy();
  expect(saves[1]).toEqual(saves[0]);
  expect(saves[0].body).toMatchObject({branch_id:'1',expected_fingerprint:report.preview_fingerprint,reason});
});
test('opening a sheet cannot show detail returned for a different branch',async({page})=>{
  const saves=await install(page,'wrong-scope');
  const received=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/workload-sheets/'+sheet.id);
  await page.goto('/workload?sheet='+sheet.id);await received;
  await expect(page.getByText('Не удалось подтвердить документ для этого филиала.',{exact:true})).toBeVisible();
  await expect(page.getByText('Чужой комментарий не для выбранного филиала',{exact:true})).toHaveCount(0);
  await expect(page.getByText('Плов',{exact:true})).toHaveCount(0);
  expect(saves).toEqual([]);
});
for(const mode of ['foreign-preview','invalid-total'] as const)test('unusable workload preview cannot authorize a save: '+mode,async({page})=>{
  const saves=await install(page,mode);
  await preview(page);
  await expect(page.getByText('Расчёт для выбранного плана не подтверждён.',{exact:true})).toBeVisible();
  await expect(page.getByText('Чужой расчёт',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Расчёт загрузки',exact:true})).toHaveCount(0);
  const reasonField=page.getByLabel('Причина сохранения',{exact:true});
  await expect(reasonField).toBeDisabled();
  await expect(page.locator('button:not(:disabled)').filter({hasText:'Сохранить лист смены'})).toHaveCount(0);
  expect(saves).toEqual([]);
});

test('archived partial work shows only guaranteed staffing and shortage bounds',async({page})=>{
  const saves=await install(page,'missing-response');
  let archived:unknown=sheet;
  await page.route(/\/api\/v1\/workload-sheets\/sheet-one(?:\?|$)/,route=>route.fulfill({json:archived}));
  const untreated={meal_id:'soup',meal_name:'Суп',portions:8,norm:null,norm_source:null,batches:null,person_minutes:null};
  const result=page.getByRole('region',{name:'Расчёт загрузки',exact:true});
  const metric=(label:string)=>result.locator('dl > div').filter({has:page.getByText(label,{exact:true})}).locator('dd');
  for(const example of [
    {common:'10.00',known:'37.50',staff:'не менее 2',shortage:'не менее 7,50'},
    {common:'2.51',known:'30.01',staff:'не менее 2',shortage:'не менее 0,01'},
    {common:'2.50',known:'30.00',staff:'не менее 1',shortage:null},
    {common:'0.00',known:'0.00',staff:'—',shortage:null}
  ]){
    const rice=example.known==='0.00'?{...report.rows[0],person_minutes:'0.00',
      norm:{batch_size:10,minutes_per_batch:'0.00',setup_minutes:'0.00'}}:report.rows[0];
    archived={...sheet,status:'incomplete',settings:{...sheet.settings,common_minutes:example.common},
      rows:[rice,untreated],missing_meal_ids:[untreated.meal_id],known_person_minutes:example.known,
      total_person_minutes:null,minimum_cooks:null,shortage_minutes:null,spare_minutes:null};
    await page.goto('/workload?sheet='+sheet.id);
    await expect(metric('Минимум поваров')).toHaveText(example.staff);
    await expect(metric('Свободно, чел.-мин')).toHaveCount(0);
    if(example.shortage){
      await expect(metric('Дефицит по известным работам, чел.-мин')).toHaveText(example.shortage);
      await expect(result.getByRole('status')).toContainText('превышают доступное время смены');
      if(example.known==='37.50'){
        await page.getByTitle('Переключить язык',{exact:true}).click();
        const kkResult=page.getByRole('region',{name:'Жүктеме есебі',exact:true});
        await expect(kkResult.getByText('кемінде 7,50',{exact:true})).toBeVisible();
        await expect(kkResult.getByText('кемінде 2',{exact:true})).toBeVisible();
      }
    }else{
      await expect(metric('Дефицит по известным работам, чел.-мин')).toHaveCount(0);
      await expect(result.getByRole('status')).toContainText('Пока нельзя подтвердить');
    }
  }
  archived=sheet;
  await page.goto('/workload?sheet='+sheet.id);
  await expect(metric('Минимум поваров')).toHaveText('2');
  await expect(metric('Не хватает, чел.-мин')).toHaveText('7,50');
  expect(saves).toEqual([]);
});
