import {expect,test,type Page} from '@playwright/test';

const date='2026-01-01',day='/sales?cash_day='+date+'&cash_view=drawer',endpoint='/cash-drawer-day',branch='1';
const missing=['opening_kzt','sales_before_refunds_kzt','refunds_kzt','paid_in_kzt','paid_out_excluding_collection_kzt','collected_kzt'];
const current={branch_id:branch,business_date:date,data_origin:'SYNTHETIC',usage_mode:'DEMO',source:null,timezone:'Asia/Qyzylorda',
 current_source:true,scope:'all_branch_till_drawers',currency:'KZT',scope_token:'e'.repeat(64),archive_id:null,archived_sources:[],
 status:'missing',version:0,recorded_at:null,reason:null,report:null,write_allowed:true};
const counted={opening:null,cash_tender:null,movements:null,counted:{amount_kzt:'0.00',reference:'COUNT-0'},expected_kzt:null,difference_kzt:null,missing_fields:missing};
const saved={...current,version:1,status:'incomplete',recorded_at:'2026-01-01T14:00:00Z',report:counted,archive_id:'active-head'};
const archive={archive_id:'old-source',data_origin:'REAL',usage_mode:'TEST',source:{source_id:'old-register',mapping_version:'v1',branch_id:branch,purpose:'test_fixture',version:1},timezone:'Asia/Qyzylorda',last_recorded_at:'2026-01-01T10:00:00Z'};
async function install(page:Page,initial:any=current,options:{mode?:'lost'|'stale';past?:object;role?:string;lang?:string}={}){
 let state=structuredClone(initial);const commands:{path:string;body:any;key:string|undefined}[]=[];
 const read:string[]=[];
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),options.lang||'ru');
 await page.route('**/api/v1/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname.replace('/api/v1','');
  let json:unknown={items:[],total:0,next_cursor:null};
  if(path==='/session/me')json={user:{id:'user',organization_id:'fixture',email:'user@cash-fixture.invalid',role:options.role||'manager',branch_ids:[branch]},csrf_token:'cash-fixture'};
  if(path==='/settings')json={organization:{id:'fixture',name:'Учебная столовая',currency:'KZT',timezone:'Asia/Qyzylorda',data_policy:'synthetic_only'},onboarding:{branch_count:1,data_policy:'synthetic_only'}};
  if(path==='/branches')json={items:[{branch_id:branch,branch_name:'Касса'}],total:1};
  if(path===endpoint||path===endpoint+'/void'){
   if(request.method()==='GET'){read.push(url.search);json=url.searchParams.get('archive_id')?options.past:state}
   else{
    const body=request.postDataJSON();commands.push({path,body,key:request.headers()['idempotency-key']});
    if(options.mode==='stale'&&commands.length===1){state={...saved,version:2,reason:'Проверка смены'};return route.fulfill({status:409,json:{detail:{code:'DRAWER_VERSION_CONFLICT'}}})}
    const voided=path.endsWith('/void');
    state={...saved,version:body.expected_version+1,status:voided?'voided':'incomplete',reason:body.reason??null,
     report:voided?null:{...counted,counted:{...body.counted,amount_kzt:Number(body.counted.amount_kzt).toFixed(2)}}};
    if(options.mode==='lost'&&commands.length===1)return route.abort('failed');json=state;
   }
  }
  await route.fulfill({json});
 });
 await page.goto(day);return {commands,read};
}

test('lost drawer write keeps the exact command through navigation; a real zero is distinct from missing components',async({page})=>{
 const {commands}=await install(page,current,{mode:'lost'}),area=page.getByTestId('cash-drawer-day');
 await area.getByRole('button',{name:'Внести сверку',exact:true}).click();const group=area.getByRole('group',{name:'Пересчёт на конец дня',exact:true});
 await group.getByLabel('Фактически пересчитано наличных, ₸').fill('0');const save=area.getByRole('button',{name:'Сохранить сверку наличности',exact:true});
 await expect(save).toBeDisabled();await group.getByLabel('Внутренний номер документа').fill('COUNT-0');await save.click();
 await expect(area).toContainText('Сохранение не подтверждено');await page.getByRole('button',{name:'Вернуться к сводке по всем оплатам'}).click();
 const dialog=page.getByRole('dialog');await expect(dialog.getByRole('button',{name:'Отменить изменения и перейти'})).toHaveCount(0);
 await dialog.getByRole('button',{name:'Остаться на странице'}).click();await area.getByRole('button',{name:'Повторить ту же команду'}).click();
 await expect(area).toContainText('Версия сверки сохранена');await expect(area).toContainText('0,00 ₸');await expect(area).toContainText('Не хватает данных');
 expect(commands).toHaveLength(2);expect(commands[0]).toEqual(commands[1]);expect(commands[0].key).toBeTruthy();
 expect(commands[0].body).toMatchObject({opening:null,cash_tender:null,movements:null,counted:{amount_kzt:'0.00',reference:'COUNT-0'},expected_version:0});
});

test('concurrent correction requires explicit review, and void keeps the latest stored reason',async({page})=>{
 const {commands}=await install(page,saved,{mode:'stale'}),area=page.getByTestId('cash-drawer-day');
 await area.getByRole('button',{name:'Аннулировать сверку',exact:true}).click();await area.getByLabel('Причина аннулирования').fill('Первоначальная причина');
 const submit=area.getByRole('button',{name:'Подтвердить аннулирование'});await submit.click();await expect(area).toContainText('Актуальная версия · 2');
 await expect(submit).toBeDisabled();await area.getByRole('button',{name:'Я сверил данные с этой версией'}).click();
 await expect(area.getByLabel('Причина аннулирования')).toHaveValue('');await area.getByLabel('Причина аннулирования').fill('Сверка задублирована');await submit.click();
 await expect(area).toContainText('Аннулирована');await expect(area).toContainText('Сверка задублирована');
 expect(commands.map(c=>c.body.expected_version)).toEqual([1,2]);expect(commands[1].key).not.toBe(commands[0].key);
});

for(const [title,patch] of [
 ['invented difference for incomplete evidence',{report:{...counted,difference_kzt:'0.00'}}],
 ['mixed register in synthetic context',{source:archive.source}],
 ['another branch',{branch_id:'2'}],
] as const)test('cash evidence rejects '+title,async({page})=>{
 const {commands}=await install(page,{...saved,...patch}),area=page.getByTestId('cash-drawer-day');
 await expect(area.getByRole('alert')).toContainText('Не удалось подтвердить сверку');await expect(area.locator('.cash-values')).toHaveCount(0);expect(commands).toEqual([]);
});

test('archive stays tied to its read-only source and cannot populate today’s form',async({page})=>{
 const other={...saved,...archive,current_source:false,scope_token:null,write_allowed:false};
 const {commands}=await install(page,{...current,archived_sources:[archive]},{past:other});
 const area=page.getByTestId('cash-drawer-day');await area.getByLabel('Источник сверки').selectOption(archive.archive_id);
 await expect(area).toContainText('Архив, только просмотр');await expect(area.getByRole('button',{name:'Исправить сверку'})).toHaveCount(0);
 await area.getByLabel('Источник сверки').selectOption('');await area.getByRole('button',{name:'Внести сверку'}).click();
 await expect(area.getByLabel('Фактически пересчитано наличных, ₸')).toHaveValue('');expect(commands).toEqual([]);
});

test('Kazakh analyst can read the counted zero in a compact layout without a writer form',async({page})=>{
 await page.setViewportSize({width:390,height:844});await install(page,{...saved,scope_token:null,write_allowed:false},{role:'analyst',lang:'kk'});
 const area=page.getByTestId('cash-drawer-day');await expect(area).toContainText('Дерек толық емес');await expect(area).toContainText('0,00 ₸');
 await expect(area.locator('form')).toHaveCount(0);expect(await area.evaluate(n=>n.scrollWidth<=n.clientWidth+1)).toBe(true);
});

for(const exists of [false,true])test('previous REAL cash date from a demo workspace is read-only; archive exists='+exists,async({page})=>{
 const {commands}=await install(page,current),old='2025-12-20',active=page.getByTestId('cash-day');
 const queried:string[]=[];
 await page.route('**/api/v1/cash-drawer-day?**',async route=>{
  const u=new URL(route.request().url());if(u.searchParams.get('business_date')!==old)return route.fallback();
  queried.push(u.search);expect(route.request().method()).toBe('GET');
  if(!exists)return route.fulfill({status:422,json:{detail:{code:'DEMO_DATE_FIXED'}}});
  return route.fulfill({json:u.searchParams.has('archive_id')?
   {...saved,...archive,business_date:old,current_source:false,write_allowed:false,scope_token:null}:
   {...current,business_date:old,write_allowed:false,scope_token:null,archived_sources:[archive]}});
 });
 await active.getByText('Архив прежнего источника за другую дату',{exact:true}).click();
 await active.getByLabel('Архивная дата кассы').fill(old);expect(queried).toEqual([]);
 await active.getByRole('button',{name:'Открыть для просмотра'}).click();
 await expect(active.getByLabel('Дата кассовой сводки')).toHaveValue(date);await expect(active.getByLabel('Дата кассовой сводки')).toHaveAttribute('readonly','');
 await expect(active).toContainText(exists?'Архив, только просмотр':'За выбранную дату нет доступного архива.');
 await expect(active.getByRole('button',{name:'Внести сверку'})).toHaveCount(0);await expect(active.getByRole('button',{name:'Исправить сверку'})).toHaveCount(0);
 expect(queried.length).toBe(exists?2:1);expect(commands).toEqual([]);
 await active.getByRole('button',{name:'Вернуться к сверке за текущий кассовый день'}).click();await expect(active.getByRole('button',{name:'Внести сверку'})).toBeVisible();
});
