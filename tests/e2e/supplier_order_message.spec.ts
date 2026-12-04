import {expect,test,type Page} from '@playwright/test';

const planId='order-note-check';
function line(supplier:string){
  return {supplier_id:supplier,supplier_name:'Vendor '+supplier,ingredient_id:'I'+supplier,unit:'kg',
    packs:3,pack_qty:'0.75',purchased_qty:'2.25',unit_cost_kzt:'537.21',line_cost_kzt:'1208.7225'};
}
async function install(page:Page, lang:'kk'|'ru'){
  const state={reads:[] as URL[],writes:[] as string[],failure:'' as ''|'scope'|'stale',wait:null as Promise<void>|null};
  await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
  await page.route('**/api/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname.slice('/api/v1'.length);
    if(req.method()!=='GET')state.writes.push(path);
    const plan={id:planId,branch_id:'001',forecast_id:'f',version:2,status:'approved',target_date:'2026-01-01',
      data_origin:'SYNTHETIC',usage_mode:'DEMO',created_at:'2026-01-01T01:00:00+00:00',strategy:'point',budget:'150000',
      total_cost:'2417.445',remaining_budget:'147582.555',shortage_count:0,constraints_valid:true,
      input_freshness:'unchanged',solver_status:'optimal',requirements:[],lines:[line('007'),line('008')]};
    if(path==='/plans/'+planId+'/supplier-order'){
      state.reads.push(url);
      if(state.wait)await state.wait;
      if(state.failure==='stale')return route.fulfill({status:409,json:{detail:{code:'STALE_VERSION'}}});
      const supplier=url.searchParams.get('supplier_id'),language=url.searchParams.get('language');
      const scope={organization:'test-org',branch:state.failure==='scope'?'other':'001',plan:planId,version:2,supplier,language};
      const text=(language==='ru'?'Демонстрационная заявка':'Демонстрациялық өтінім')+' (SYNTHETIC / DEMO)\nVendor '+supplier+'\n1208.7225 ₸';
      return route.fulfill({contentType:'text/plain; charset=utf-8',headers:{'X-Predas-Order-Scope':JSON.stringify(scope)},body:text});
    }
    let json:any={items:[],total:0,next_cursor:null};
    if(path==='/session/me')json={user:{id:'reviewer',organization_id:'test-org',role:'analyst',email:'reader@example.invalid',branch_ids:['001','002']},csrf_token:'test-only'};
    if(path==='/settings')json={organization:{id:'test-org',name:'Demo',timezone:'Asia/Qyzylorda',currency:'KZT',status:'active',data_policy:'synthetic_only'},
      onboarding:{branch_count:2,data_policy:'synthetic_only'},data_context:{data_origin:'SYNTHETIC',usage_mode:'DEMO',source:null,
        operations_enabled:true,branch_id:url.searchParams.get('branch_id')||'001',inventory_dates:['2026-01-01'],target_date:'2026-01-01',forecast_origin:'2025-12-31'}};
    if(path==='/branches')json={items:[{branch_id:'001',branch_name:'A'},{branch_id:'002',branch_name:'B'}],total:2};
    if(path==='/plans/'+planId)json=plan;
    if(path==='/plans')json={items:[plan],total:1};
    await route.fulfill({json});
  });
  await page.goto('/procurement/'+planId);
  const first=page.locator('.supplier-order-group').filter({has:page.getByRole('heading',{name:/Vendor 007/})});
  const toggle=first.getByRole('button',{name:(lang==='kk'?'Жеткізушіге арналған мәтін':'Текст для поставщика')+' · Vendor 007'});
  await expect(toggle).toBeVisible();
  return {state,first,toggle};
}

test('Russian supplier message reads only the opened recipient and copies the exact preview on demand',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async(text:string)=>{
    document.body.dataset.supplierClipboard=text;
  }}}));
  const {state,first,toggle}=await install(page,'ru');
  expect(state.reads).toHaveLength(0);
  await toggle.click();
  const preview=first.getByRole('textbox',{name:'Проверьте перед передачей'});
  await expect(preview).toHaveValue(/Vendor 007/);
  await expect(preview).toHaveJSProperty('readOnly',true);
  expect(await preview.inputValue()).not.toContain('Vendor 008');
  expect(Object.fromEntries(state.reads[0].searchParams)).toEqual({supplier_id:'007',version:'2',language:'ru',format:'text'});
  expect(await page.locator('body').getAttribute('data-supplier-clipboard')).toBeNull();
  await first.getByRole('button',{name:'Скопировать заявку'}).click();
  await expect(first.getByRole('status')).toHaveText('Текст заявки скопирован.');
  expect(await page.locator('body').getAttribute('data-supplier-clipboard')).toBe(await preview.inputValue());
  await toggle.click();
  await expect(preview).toHaveCount(0);
  expect(state.reads).toHaveLength(1);expect(state.writes).toEqual([]);
});

test('Kazakh mobile supplier message selects the whole preview for manual copying',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:undefined}));
  const {first,toggle,state}=await install(page,'kk');
  await toggle.click();
  const field=first.getByRole('textbox',{name:'Жіберер алдында тексеріңіз'});
  await expect(field).toHaveValue(/Демонстрациялық өтінім/);
  await first.getByRole('button',{name:'Өтінімді көшіру'}).click();
  await expect(first.getByRole('status')).toContainText('Мәтін таңдалды');
  expect(await field.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd,document.activeElement===el]))
    .toEqual([0,(await field.inputValue()).length,true]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(state.writes).toEqual([]);
});

test('foreign scope and a stale approval never expose copyable text, retry refetches the approval',async({page})=>{
  const {first,toggle,state}=await install(page,'ru');
  state.failure='scope';await toggle.click();
  await expect(first.getByRole('alert')).toHaveText('Не удалось открыть текст заявки.');
  await expect(first.getByRole('textbox')).toHaveCount(0);
  state.failure='stale';await first.getByRole('button',{name:'Повторить'}).click();
  await expect(first.getByRole('alert')).toContainText('действующую утверждённую версию');
  await expect(first.getByRole('button',{name:'Скопировать заявку'})).toHaveCount(0);
  state.failure='';await first.getByRole('button',{name:'Повторить'}).click();
  await expect(first.getByRole('textbox')).toHaveValue(/Vendor 007/);
  expect(state.reads).toHaveLength(3);expect(state.writes).toEqual([]);
});

test('an in-flight response cannot restore the previous language when switching workspace language',async({page})=>{
  const {first,toggle,state}=await install(page,'ru');
  let finish!:()=>void;
  state.wait=new Promise<void>(resolve=>{finish=resolve});
  await toggle.click();await expect.poll(()=>state.reads.length).toBe(1);
  await page.getByTitle('Переключить язык').click();
  await expect(first.getByRole('button',{name:'Жеткізушіге арналған мәтін · Vendor 007'})).toHaveAttribute('aria-expanded','false');
  state.wait=null;finish();
  await expect(first.getByRole('textbox')).toHaveCount(0);
  await first.getByRole('button',{name:'Жеткізушіге арналған мәтін · Vendor 007'}).click();
  await expect(first.getByRole('textbox')).toHaveValue(/Демонстрациялық өтінім/);
  expect(state.reads.map(url=>url.searchParams.get('language'))).toEqual(['ru','kk']);expect(state.writes).toEqual([]);
});
