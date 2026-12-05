import {test,expect,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

const day='2026-01-01',meal='M-1',branch='B-1',origin={data_origin:'SYNTHETIC',usage_mode:'DEMO',timezone:'Asia/Almaty'};
const evidence={business_date:day,meal_id:meal,meal_name:'Rice',forecast_id:'forecast',forecast_point:17,actual_units:11,delta:6,
 forecast_kind:'synthetic_demo',fact_status:'closed',closure_status:'closed',closure_version:1,stockout:true,stockout_time:'13:30',...origin};
const sourceDay={date:day,branch_id:branch,closure_status:'closed',closure_version:1,forecast_kind:'synthetic_demo',matched_observations:1,
 missing_observations:0,exclusion_reasons:[],rows:[{...evidence,date:day,absolute_error:6}],...origin};
function note(id:string,version:number,text:string,when=day){
 return {id,version,classification:'observation',category:'queue',text,recorded_at:'2026-01-01T15:00:00Z',business_date:when,meal_id:meal,
  actor_id:'manager',revision_reason:null,evidence:{...evidence,business_date:when},fact_state:'unchanged',forecast_changed:false,closure_changed:false};
}
async function setup(page:Page,mode='success',role='manager'){
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 const state=fixture(role),requests:{body:any;key:string|undefined}[]=[],notes:any[]=[];
 const first={...note('before',1,'Initial shift observation','2025-12-25'),recorded_at:'2025-12-25T14:30:00Z'},latest={...note('after',2,'Late update','2025-12-25'),fact_state:'changed'};
 let hash='a'.repeat(64),v=0,failed=false;
 await install(page,state,async(route,req)=>{
  if(req.path==='/forecast-review'){
   await route.fulfill({json:{branch_id:branch,date_from:'2025-12-05',date_to:day,latest_closed_day:sourceDay,days:[sourceDay],history:[],rows:sourceDay.rows,summary:{},...origin}});return true;
  }
  if(req.path!=='/forecast-debrief')return false;
  if(req.method==='GET'){
   await route.fulfill({json:{branch_id:branch,business_date:day,meal_id:meal,evidence,evidence_fingerprint:hash,versions:{observation:v},
    notes,previous:[{latest,known_before_target:first}],can_record:role!=='analyst',unavailable_reason:null,next_cursor:null,...origin,
    ...(v?{}:{versions:{}})}});return true;
  }
  requests.push({body:req.body,key:req.key});
  if(mode==='conflict'&&!failed){hash='c'.repeat(64);v=1;notes.unshift(note('other',1,'From another manager'));failed=true;
   await route.fulfill({status:409,json:{detail:{code:'DEBRIEF_VERSION_CONFLICT',message:'Refresh'}}});return true}
  if(!notes.some(n=>n.id==='saved')){++v;notes.unshift(note('saved',v,req.body.text))}
  if(mode==='lost'&&!failed){failed=true;await route.abort('failed');return true}
  await route.fulfill({status:201,json:{branch_id:branch,note:notes[0]}});return true;
 });
 await page.goto('/');const review=page.getByTestId('forecast-review');await review.locator('summary').first().click();
 const tool=page.getByTestId('forecast-debrief');await expect(tool).toBeVisible();expect(state.requests.some(r=>r.path==='/forecast-debrief')).toBe(false);
 await tool.locator('summary').first().click();await expect(tool).toContainText('Прогноз минус продажи');
 return {tool,requests,state};
}

test('a lost save is replayed with exactly the original key and body',async({page})=>{
 const {tool,requests}=await setup(page,'lost');
 await tool.getByRole('combobox',{name:'Тема',exact:true}).selectOption('queue');await tool.getByLabel('Что вы наблюдали?').fill('У кассы стояли гости');
 await tool.getByRole('button',{name:'Сохранить запись'}).click();await expect(tool).toContainText('Ответ не подтверждён');
 await expect(tool.getByLabel('Что вы наблюдали?')).toBeDisabled();
 await tool.getByRole('button',{name:'Повторить тот же запрос'}).click();await expect(tool.getByText('У кассы стояли гости',{exact:true})).toBeVisible();
 expect(requests).toHaveLength(2);expect(requests[0]).toEqual(requests[1]);expect(requests[0].key).toBeTruthy();
});
test('a concurrent update keeps typed text, requires fresh evidence and explicit confirmation',async({page})=>{
 const {tool,requests}=await setup(page,'conflict');
 await tool.getByRole('combobox',{name:'Тема',exact:true}).selectOption('queue');await tool.getByLabel('Что вы наблюдали?').fill('Наблюдение управляющего');
 await tool.getByRole('button',{name:'Сохранить запись'}).click();await expect(tool).toContainText('Сверка или запись изменилась.');
 await tool.getByRole('button',{name:'Обновить сверку, сохранив текст'}).click();await expect(tool).toContainText('From another manager');
 await expect(tool.getByLabel('Что вы наблюдали?')).toHaveValue('Наблюдение управляющего');
 await tool.getByRole('button',{name:'Я проверил обновлённые данные'}).click();
 await tool.getByLabel('Почему меняете предыдущую версию').fill('Сверил с журналом');
 await tool.getByRole('button',{name:'Сохранить запись'}).click();await expect(tool.getByText('Наблюдение управляющего',{exact:true})).toBeVisible();
 expect(requests[1].key).not.toBe(requests[0].key);
 expect(requests[1].body).toMatchObject({expected_version:1,expected_evidence_fingerprint:'c'.repeat(64),revision_reason:'Сверил с журналом'});
});
test('analyst reads the actually available earlier version and explicitly opens the late correction',async({page})=>{
 const {tool,requests}=await setup(page,'success','analyst');
 await expect(tool.getByRole('button',{name:'Сохранить запись'})).toHaveCount(0);
 await expect(tool.getByText('Initial shift observation',{exact:true})).toBeVisible();await expect(tool.getByText('Late update',{exact:true})).toBeHidden();
 await tool.getByText('Посмотреть версию, внесённую позже',{exact:true}).click();
 await expect(tool.getByText('Late update',{exact:true})).toBeVisible();await expect(tool).toContainText('После записи изменились данные смены.');
 const revision=tool.getByRole('article').filter({hasText:'Late update'});
 await revision.getByText('Данные в момент записи',{exact:true}).click();
 await expect(revision).toContainText('Число невыданных порций в этой версии не сохранялось.');
 expect(requests).toHaveLength(0);
});
