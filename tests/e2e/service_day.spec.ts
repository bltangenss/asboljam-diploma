import {test,expect,type Page} from '@playwright/test';

// Artificial REAL/TEST data only. API and worker semantics have separate isolated tests.
const today='2026-09-30',yesterday='2026-09-29',tomorrow='2026-10-01';
const source={source_id:'artificial-fixture',mapping_version:'1',branch_id:'001',purpose:'test_fixture',version:1};
const entry={meal_id:'0009',state:'sold',units_sold:7,available_portions:10,stockout_flag:0,stockout_time:null,replenished_time:null,promo:0,price_kzt:'1250.10'};
const proof={id:'finalization-fixture',business_date:today,closure_version:2,mode:'service_end_declared',declared_at_utc:'2026-09-30T17:00:00Z',declared_by:'fixture-manager',reason:'Обслуживание закончено, продажи проверены',active:true,revoked_at:null,revoked_reason:null};

async function install(page:Page,{lang='ru',closed=false,loseClose=false,loseSave=false,holdClose=false,expired=false,missingProof=false,defaultYesterday=false}:{lang?:'kk'|'ru';closed?:boolean;loseClose?:boolean;loseSave?:boolean;holdClose?:boolean;expired?:boolean;missingProof?:boolean;defaultYesterday?:boolean}={}){
 await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
 const state={version:closed?2:1,status:closed?'closed':'draft',active:closed&&!expired,day:today,closeCalls:0,saveCalls:0,entry:{...entry},saveKey:'',saveReceipt:null as any,releaseClose:()=>{},requests:[] as {path:string;body:any;key:string|null}[],proof:{...proof,active:closed&&!expired,revoked_at:expired?'2026-09-30T18:00:00Z':null,revoked_reason:expired?'Повторное открытие':null} as any};
 const context=()=>({version:1,mode:'real_business',data_origin:'REAL',usage_mode:'TEST',timezone:'Asia/Qyzylorda',currency:'KZT',branch_id:'001',history_start:'2026-06-01',history_end:state.active?today:yesterday,forecast_origin:state.active?today:yesterday,target_date:state.active?tomorrow:today,inventory_date:today,inventory_dates:[today],dates_editable:true,operations_enabled:true,business_date:state.day,source,max_forecast_origin:state.active?today:yesterday,current_finalization:state.active&&!missingProof?{id:proof.id,business_date:today,closure_version:2,mode:proof.mode,declared_at_utc:proof.declared_at_utc}:null,today_forecast_unavailable_reason:state.active?null:expired?'DAY_FINALIZATION_REVOKED':'DAY_FINALIZATION_REQUIRED'});
 const view=(requestedDay=today)=>({branch_id:'001',business_date:requestedDay,default_date:defaultYesterday?yesterday:state.day,data_origin:'REAL',closable:true,supports_finalization:true,service_end_required:state.day===requestedDay,finalization:requestedDay===today&&(state.status==='closed'||state.proof.revoked_at)?state.proof:null,status:requestedDay===today?state.status:'empty',version:requestedDay===today?state.version:0,is_open:requestedDay===today?1:null,meals:[{meal_id:'0009',meal_name:'Тест тағамы',base_price_kzt:'1250.10',entry:requestedDay===today?state.entry:null,recorded:null,reference:{}}],completeness:{complete:requestedDay===today},closed_by:requestedDay===today&&state.status==='closed'?'fixture-manager':null,closed_at:requestedDay===today&&state.status==='closed'?proof.declared_at_utc:null,reason:null,batch_ids:[]});
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');
  if(request.method()!=='GET'){
   const body=request.postDataJSON();state.requests.push({path,body,key:request.headers()['idempotency-key']||null});
   if(path==='/day-close'&&request.method()==='PUT'){
    ++state.saveCalls;const key=request.headers()['idempotency-key'];
    if(key!==state.saveKey){state.version=body.expected_version+1;state.entry=body.lines[0];state.saveKey=key;state.saveReceipt=structuredClone(view(body.business_date));if(loseSave&&state.saveCalls===1)return route.abort('failed')}
    return route.fulfill({json:state.saveReceipt});
   }
   if(path==='/day-close/close'){
    ++state.closeCalls;
    if(holdClose)await new Promise<void>(resolve=>{state.releaseClose=resolve});
    if(state.closeCalls===1){state.status='closed';state.version=body.expected_version+1;state.active=true;state.proof={...proof,closure_version:state.version};if(loseClose){state.day=tomorrow;return route.abort('failed')}}
    return route.fulfill({json:view()});
   }
   if(path==='/day-close/reopen'){state.status='draft';++state.version;state.active=false;state.proof={...proof,active:false,revoked_at:'2026-09-30T18:00:00Z',revoked_reason:body.reason};return route.fulfill({json:view()})}
   if(path==='/forecasts')return route.fulfill({json:{run_id:'service-forecast-run'}});
   return route.fulfill({status:400,json:{detail:{code:'FIXTURE_UNEXPECTED_MUTATION'}}});
  }
  let json:any={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'fixture-manager',organization_id:'service-fixture',email:'fixture@example.invalid',role:'manager',branch_ids:['001']},csrf_token:'fixture-service-csrf'};
  if(path==='/settings')json={organization:{id:'service-fixture',name:'Artificial service test',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'real_only'},onboarding:{branch_count:1,data_policy:'real_only'},data_context:{...context(),branch_id:url.searchParams.has('branch_id')?'001':null}};
  if(path==='/branches')json={items:[{branch_id:'001',branch_name:'Artificial service test'}],total:1};
  if(path==='/day-close')json=view(url.searchParams.get('business_date')||(defaultYesterday?yesterday:state.day));
  if(path==='/forecasts'&&state.active)json={items:[{id:'evening-forecast',branch_id:'001',target_date:tomorrow,forecast_origin:today,model:'seasonal_naive_7',data_origin:'REAL',usage_mode:'TEST',input_freshness:'unchanged',predictions:[]}],total:1};
  if(path==='/forecasts/evening-forecast')json={id:'evening-forecast',branch_id:'001',target_date:tomorrow,forecast_origin:today,model:'seasonal_naive_7',data_origin:'REAL',usage_mode:'TEST',input_freshness:'unchanged',predictions:[]};
  if(path==='/runs/service-forecast-run')json={id:'service-forecast-run',run_id:'service-forecast-run',kind:'forecast',status:'queued',result_id:null,error:null};
  if(path==='/workday-tasks')json={branch_id:'001',business_date:today,data_origin:'REAL',usage_mode:'TEST',planning_context:{origin:state.active?today:yesterday,target_date:state.active?tomorrow:today,mode:state.active?'service_end_declared':'calendar_elapsed',finalization_id:state.active?proof.id:null},items:[],readiness:{inventory:{status:'incomplete',date:state.active?tomorrow:today}}};
  await route.fulfill({json});
 });return state;
}
async function review(page:Page){await page.goto('/day-close');await page.getByRole('button',{name:'Проверить',exact:true}).click()}
async function acknowledge(page:Page){await page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/}).check();await page.getByRole('textbox',{name:'Основание завершения обслуживания',exact:true}).fill(proof.reason)}

test('same-day service close needs explicit acknowledgement and reason, then enables tomorrow with exact evidence ID',async({page})=>{
 const state=await install(page);await review(page);
 const close=page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true});
 await expect(page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/})).not.toBeChecked();await expect(close).toBeDisabled();
 await page.getByRole('textbox',{name:'Основание завершения обслуживания',exact:true}).fill('  ');await page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/}).check();await expect(close).toBeDisabled();
 expect(state.requests).toHaveLength(0);await acknowledge(page);await close.click();
 await expect(page.getByText('Завершение дня подтверждено',{exact:true})).toBeVisible();
 const request=state.requests.find(row=>row.path==='/day-close/close');expect(request?.body).toEqual({branch_id:'001',business_date:today,expected_version:1,service_end:{acknowledge_service_finished:true,reason:proof.reason}});
 await page.getByRole('button',{name:'Перейти к прогнозу на 01.10.2026',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'Граница истории',exact:true})).toHaveValue(today);
 await page.getByRole('button',{name:'Рассчитать',exact:true}).click();
 expect(state.requests.find(row=>row.path==='/forecasts')?.body).toMatchObject({branch_id:'001',origin:today,expected_finalization_id:proof.id});
});

test('unconfirmed close retains exact acknowledgement, reason and idempotency key across midnight',async({page})=>{
 const state=await install(page,{loseClose:true});await review(page);await acknowledge(page);await page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true}).click();
 await expect(page.locator('.day-close-uncertain')).toBeVisible();await expect(page.getByRole('textbox',{name:'Основание завершения обслуживания',exact:true})).toBeDisabled();
 await page.getByRole('navigation',{name:'Рабочий день',exact:true}).getByRole('button',{name:'Данные',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('dialog').getByRole('button',{name:/Остаться|Вернуться/}).click();
 await page.getByRole('button',{name:'Повторить и проверить сохранение',exact:true}).click();await expect(page.locator('.is-closed')).toBeVisible();
 const closes=state.requests.filter(row=>row.path==='/day-close/close');expect(closes).toHaveLength(2);expect(closes[1]).toEqual(closes[0]);expect(state.version).toBe(2);
 await expect(page.locator('.day-close-context')).toContainText('30.09.2026');
});

test('edited sales autosave before service close without opening a navigation discard dialog',async({page})=>{
 const state=await install(page,{holdClose:true});await page.goto('/day-close');await page.getByLabel('Продано, порций',{exact:true}).fill('8');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();await acknowledge(page);await page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true}).click();
 await expect.poll(()=>state.closeCalls).toBe(1);await expect(page.getByRole('dialog')).toHaveCount(0);
 expect(state.requests.filter(row=>row.path==='/day-close')).toHaveLength(1);expect(state.requests.find(row=>row.path==='/day-close')?.body.lines[0].units_sold).toBe(8);
 expect(state.requests.find(row=>row.path==='/day-close/close')?.body.expected_version).toBe(2);state.releaseClose();
 await expect(page.locator('.is-closed')).toBeVisible();expect(state.version).toBe(3);await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('lost intermediate draft reply retries the exact save and preserves service acknowledgement until close',async({page})=>{
 const state=await install(page,{loseSave:true});await page.goto('/day-close');await page.getByLabel('Продано, порций',{exact:true}).fill('8');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();await acknowledge(page);await page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true}).click();
 await expect(page.locator('.day-close-uncertain')).toBeVisible();expect(state.closeCalls).toBe(0);await expect(page.getByRole('dialog')).toHaveCount(0);
 await page.getByRole('button',{name:'Повторить и проверить сохранение',exact:true}).click();await expect(page.locator('.day-close-uncertain')).toHaveCount(0);
 await expect(page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/})).toBeChecked();await expect(page.getByRole('textbox',{name:'Основание завершения обслуживания',exact:true})).toHaveValue(proof.reason);
 const saves=state.requests.filter(row=>row.path==='/day-close');expect(saves).toHaveLength(2);expect(saves[1]).toEqual(saves[0]);expect(state.version).toBe(2);await expect(page.getByRole('dialog')).toHaveCount(0);
 await page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true}).click();await expect(page.locator('.is-closed')).toBeVisible();expect(state.version).toBe(3);
 const close=state.requests.find(row=>row.path==='/day-close/close');expect(close?.body).toMatchObject({business_date:today,expected_version:2,service_end:{acknowledge_service_finished:true,reason:proof.reason}});
});

test('reopening refreshes authorization, removes tomorrow link and lowers forecast origin maximum',async({page})=>{
 const state=await install(page,{closed:true});await page.goto('/day-close');await page.getByRole('button',{name:'Открыть для исправления',exact:true}).click();
 await expect(page.getByText('Повторное открытие сделает прогнозы и планы приготовления',{exact:false})).toBeVisible();await page.getByRole('textbox',{name:'Почему открываете снова?',exact:true}).fill('Исправление искусственной проверки');await page.getByRole('button',{name:'Открыть снова',exact:true}).click();
 await expect(page.locator('.is-closed')).toHaveCount(0);expect(state.active).toBe(false);await page.goto('/forecasts');
 const origin=page.getByLabel('Граница истории',{exact:true});await expect(origin).toHaveAttribute('max',yesterday);await origin.fill(today);await expect(page.getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();expect(state.requests.filter(row=>row.path==='/forecasts')).toHaveLength(0);
});

test('a today limit without matching finalization cannot authorize same-day forecast',async({page})=>{
 const state=await install(page,{closed:true,missingProof:true});await page.goto('/forecasts');await page.getByLabel('Граница истории',{exact:true}).fill(today);await expect(page.getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();expect(state.requests).toHaveLength(0);
});

test('future origin stays disabled even after a valid service end',async({page})=>{
 const state=await install(page,{closed:true});await page.goto('/forecasts');const origin=page.getByLabel('Граница истории',{exact:true});await expect(origin).toHaveAttribute('max',today);await origin.fill(tomorrow);await expect(page.getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();expect(state.requests).toHaveLength(0);
});

test('tomorrow procurement stays blocked until an exact counted target-date snapshot exists',async({page})=>{
 const state=await install(page,{closed:true});await page.goto('/procurement?forecast=evening-forecast');
 await expect(page.getByRole('button',{name:'Рассчитать',exact:true})).toBeDisabled();await expect(page.getByText('Нет пересчитанного среза остатков на 01.10.2026. Закупка на завтра недоступна:',{exact:false})).toBeVisible();
 expect(state.requests.filter(request=>request.path==='/procurement')).toHaveLength(0);
 await page.goto('/forecasts/evening-forecast');await expect(page.getByRole('button',{name:'Остатки готовы — перейти к закупке',exact:true})).toBeDisabled();await expect(page.getByText('Закупка станет доступна после проверки фактических остатков на эту дату.',{exact:false})).toBeVisible();
});

test('evening task context names tomorrow while warehouse dates remain today',async({page})=>{
 await install(page,{closed:true});await page.goto('/dashboard');const tasks=page.getByTestId('workday-tasks');await expect(tasks).toContainText('Планирование на: 01.10.2026');await expect(tasks).toContainText('Сроки годности на складе проверяются относительно сегодняшнего дня.');await tasks.getByText('Готовность данных',{exact:true}).click();await expect(tasks.locator('.workday-readiness')).toContainText('Остатки Неполные · 01.10.2026');
});

test('Kazakh service attestation is explicit and readable at390px',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,{lang:'kk'});await page.goto('/day-close');await page.getByRole('button',{name:'Тексеру',exact:true}).click();
 const fieldset=page.getByRole('group',{name:'Бүгін қызмет көрсету аяқталды ма?',exact:true});await expect(fieldset).toBeVisible();await expect(fieldset.getByRole('checkbox')).not.toBeChecked();await expect(page.getByRole('button',{name:'Қызмет көрсетуді аяқтап, күнді жабу',exact:true})).toBeDisabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await fieldset.screenshot({path:'.cache/night-service-ui-attestation-kk.png'});
});


test('a default unfinished yesterday still allows choosing the actual business day for service close',async({page})=>{
 const state=await install(page,{defaultYesterday:true});await page.goto('/day-close');
 const day=page.getByLabel('Дата',{exact:true});await expect(day).toHaveValue(yesterday);await expect(day).toHaveAttribute('max',today);
 await day.fill(today);await expect(page.locator('.day-close-context')).toContainText('30.09.2026');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();
 await expect(page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/})).not.toBeChecked();
 await expect(page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true})).toBeDisabled();expect(state.requests).toHaveLength(0);
});
