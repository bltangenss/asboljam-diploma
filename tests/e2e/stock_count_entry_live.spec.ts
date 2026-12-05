import {test,expect,type Page,type Locator} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

// Explicit opt-in only: a NEW generated REAL/TEST fixture under .cache and its
// isolated live API/web. The lost-response case commits on the real server;
// only delivery of that confirmed response is aborted. No mock operational data.
test.skip(process.env.ASBOLJAM_STOCK_COUNT_ENTRY_E2E!=='1','Requires explicit opt-in and a new isolated artificial REAL/TEST fixture.');
async function get(page:Page,route:string){const response=await page.request.get('/api/v1'+route);expect(response.status()).toBe(200);return response.json()}
function databaseFacts(fixture:any){
 const script=`import json,sqlite3,sys\nfrom pathlib import Path\np=Path(sys.argv[1]).resolve()\nassert p.is_relative_to(Path('.cache').resolve()) and p.is_file()\nwith sqlite3.connect(p.as_uri()+'?mode=ro',uri=True) as db:\n org=sys.argv[2]\n tables=['stock_movements','stock_count_anchors','stock_ledgers','record_revisions','import_receipts','jobs','plans']\n result={t:db.execute('SELECT COUNT(*) FROM '+t+' WHERE organization_id=?',(org,)).fetchone()[0] for t in tables}\n result['inventory_rows']=[json.loads(r[0]) for r in db.execute(\"SELECT data FROM operational_records WHERE organization_id=? AND kind='inventory_lots' ORDER BY natural_key\",(org,))]\n result['committed_imports']=db.execute(\"SELECT COUNT(*) FROM import_batches WHERE organization_id=? AND status='committed'\",(org,)).fetchone()[0]\nprint(json.dumps(result))`;
 const result=spawnSync('python',['-X','utf8','-c',script,fixture.database,fixture.organization_id],{encoding:'utf8'});
 expect(result.status,result.stderr).toBe(0);return JSON.parse(result.stdout);
}
async function openCount(page:Page){
 await page.goto('/imports?kind=inventory_lots&entry=count');
 const form=page.getByTestId('stock-count-entry');await expect(form).toBeVisible();return form;
}
async function fillLot(row:Locator,ingredient:string,lot:string,expiry:string,quantity:string){
 await row.getByRole('combobox',{name:'Ингредиент',exact:true}).selectOption(ingredient);
 await row.getByRole('textbox',{name:'Партия',exact:true}).fill(lot);
 await row.getByLabel('Годен до',{exact:true}).fill(expiry);
 await row.getByRole('textbox',{name:/^Посчитано, /}).fill(quantity);
}

test('live manual count preserves exact facts, recovers a lost commit and rejects a conflicting batch atomically',async({page})=>{
 const fixture=JSON.parse(fs.readFileSync(process.env.ASBOLJAM_STOCK_COUNT_ENTRY_E2E_LOGIN||'.cache/night-stock-count-entry-live-login.json','utf8'));
 const artifactPrefix=process.env.ASBOLJAM_STOCK_COUNT_ENTRY_E2E_ARTIFACT_PREFIX||'.cache/night-stock-count-entry-live';
 expect(path.resolve(artifactPrefix).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 expect(fixture.data_origin).toBe('REAL');expect(fixture.usage_mode).toBe('TEST');expect(path.resolve(fixture.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const branch=encodeURIComponent(fixture.branch_id),settings=await get(page,'/settings?branch_id='+branch);
 expect(settings.data_context.business_date).toBe(fixture.business_date);expect(settings.data_context.data_origin).toBe('REAL');expect(settings.data_context.usage_mode).toBe('TEST');
 expect(settings.data_context.source.source_id).toBe(fixture.source.source_id);expect(settings.data_context.source.mapping_version).toBe(fixture.source.mapping_version);
 const session=await get(page,'/session/me'),origin=new URL(page.url()).origin;
 const post=(route:string,body:object,key?:string)=>page.request.post('/api/v1'+route,{headers:{Origin:origin,'X-CSRF-Token':session.csrf_token,...(key?{'Idempotency-Key':key}:{})},data:body});
 const before=databaseFacts(fixture);expect(before.inventory_rows).toHaveLength(fixture.baseline_inventory_rows);expect(before.committed_imports).toBe(0);
 for(const field of ['stock_movements','stock_count_anchors','stock_ledgers','record_revisions','import_receipts','jobs','plans'])expect(before[field]).toBe(0);
 if(fixture.only_prior_baseline){
  expect(settings.data_context.inventory_dates).toEqual([fixture.previous_date]);expect(before.inventory_rows.every((row:any)=>row.snapshot_date===fixture.previous_date)).toBe(true);
  await page.goto('/inventory');const selected=page.getByRole('combobox',{name:'Дата среза остатков',exact:true});await expect(selected).toHaveValue(fixture.previous_date);
  // Pin yesterday explicitly, then use in-app navigation so refresh cannot
  // silently reset that choice and conceal the saved-count return-date bug.
  await selected.selectOption(fixture.previous_date);await page.getByRole('button',{name:'Внести остатки на начало дня',exact:true}).click();
 }else await openCount(page);
 const form=page.getByTestId('stock-count-entry');await expect(form).toBeVisible();await expect(form.getByLabel('Дата начального остатка',{exact:true})).toHaveValue(fixture.business_date);
 await expect(form.getByLabel('Дата начального остатка',{exact:true})).toHaveAttribute('max',fixture.business_date);
 const rows=form.getByTestId('stock-count-row');await fillLot(rows.nth(0),fixture.flour_id,'LOT-NEW001',fixture.near_expiry_date,'0.123456789');
 await form.getByRole('button',{name:'Добавить партию',exact:true}).click();await fillLot(rows.nth(1),fixture.milk_id,'LOT-ZERO002',fixture.zero_expiry_date,'0');
 await form.getByRole('checkbox',{name:/на начало выбранного дня/}).check();
 await page.setViewportSize({width:390,height:844});await form.scrollIntoViewIfNeeded();await page.screenshot({path:artifactPrefix+'-mobile.png',fullPage:true});await page.setViewportSize({width:1440,height:1100});
 const previewReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/imports/preview'&&response.request().method()==='POST');
 await form.getByRole('button',{name:'Проверить пересчёт',exact:true}).click();const previewResponse=await previewReply;expect(previewResponse.status()).toBe(200);const preview=await previewResponse.json();
 expect(previewResponse.request().postDataJSON()).toMatchObject({kind:'inventory_lots',mode:'append',source:fixture.source});
 expect(preview.valid).toBe(true);expect(preview.can_commit).toBe(true);expect(preview.counts.new).toBe(2);expect(preview.counts.updated).toBe(0);expect(preview.branch_ids).toEqual(['001']);expect(preview.period).toEqual({from:fixture.business_date,to:fixture.business_date});
 expect(preview.preview).toEqual(expect.arrayContaining([
  expect.objectContaining({branch_id:'001',ingredient_id:'0007',lot_id:'LOT-NEW001',snapshot_date:fixture.business_date,expiry_date:fixture.near_expiry_date,on_hand_qty:'0.123456789',unit:'kg',data_origin:'REAL'}),
  expect.objectContaining({branch_id:'001',ingredient_id:'0008',lot_id:'LOT-ZERO002',snapshot_date:fixture.business_date,expiry_date:fixture.zero_expiry_date,on_hand_qty:'0',unit:'L',data_origin:'REAL'}),
 ]));expect(databaseFacts(fixture)).toEqual(before);
 let dropped=false,commitCalls=0,receipt:any,commitKey='';
 await page.route('**/api/v1/imports/*/commit',async route=>{
  ++commitCalls;expect(dropped).toBe(false);commitKey=route.request().headers()['idempotency-key'];expect(commitKey).toBeTruthy();
  const response=await route.fetch();expect(response.status()).toBe(200);receipt=await response.json();dropped=true;await route.abort('failed');
 });
 const review=page.locator('.import-review');await review.getByRole('button',{name:'Импортировать',exact:true}).click();
 await expect(review.getByRole('heading',{name:'Данные сохранены',exact:true})).toBeVisible();expect(dropped).toBe(true);expect(commitCalls).toBe(1);expect(receipt).toMatchObject({id:preview.id,status:'committed',inserted_rows:2,updated_rows:0});
 await page.unroute('**/api/v1/imports/*/commit');await page.screenshot({path:artifactPrefix+'-saved.png',fullPage:true});
 const stored=databaseFacts(fixture);expect(stored.inventory_rows).toHaveLength(before.inventory_rows.length+2);expect(stored.record_revisions).toBe(2);expect(stored.import_receipts).toBe(1);expect(stored.committed_imports).toBe(1);
 expect(stored.inventory_rows.find((row:any)=>row.lot_id==='LOT-PREV')).toEqual(before.inventory_rows.find((row:any)=>row.lot_id==='LOT-PREV'));
 const replay=await post('/imports/'+preview.id+'/commit',{},commitKey);expect(replay.status()).toBe(200);expect(await replay.json()).toEqual(receipt);expect(databaseFacts(fixture)).toEqual(stored);
 const inventoryReply=page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname==='/api/v1/inventory'&&url.searchParams.get('date_from')===fixture.business_date&&url.searchParams.get('date_to')===fixture.business_date});
 await review.getByRole('button',{name:/^(Посмотреть остатки|Вернуться к работе над планом)$/}).click();await expect(page).toHaveURL(/\/inventory(?:\?|$)/);
 await expect(page.getByRole('combobox',{name:'Дата среза остатков',exact:true})).toHaveValue(fixture.business_date);
 const inventoryResponse=await inventoryReply;expect(inventoryResponse.status()).toBe(200);const currentInventory=await inventoryResponse.json();expect(currentInventory.items.every((row:any)=>row.snapshot_date===fixture.business_date)).toBe(true);expect(currentInventory.items.map((row:any)=>row.lot_id)).toContain('LOT-NEW001');expect(currentInventory.items.map((row:any)=>row.lot_id)).not.toContain('LOT-PREV');await page.screenshot({path:artifactPrefix+'-inventory-return.png',fullPage:true});
 const expiry=await get(page,`/expiry-actions?branch_id=${branch}&snapshot_date=${fixture.business_date}&window_days=2`);
 expect(expiry.snapshot_date).toBe(fixture.business_date);expect(expiry.data_origin).toBe('REAL');expect(expiry.usage_mode).toBe('TEST');expect(expiry.snapshot.lot_count).toBe(stored.inventory_rows.filter((row:any)=>row.snapshot_date===fixture.business_date).length);expect(expiry.summary.zero_quantity_lots).toBe(1);
 expect(expiry.near_expiry.map((row:any)=>row.lot_id)).toEqual(['LOT-NEW001']);expect(expiry.near_expiry[0].on_hand_qty).toBe('0.123456789');expect(expiry.stock_posted).toBe(false);expect(expiry.journal.status).toBe('not_opened');
 await page.goto('/expiry-actions');await expect(page.getByLabel('Дата пересчёта',{exact:true})).toHaveValue(fixture.business_date);await expect(page.locator('.expiry-actions')).toContainText('LOT-NEW001');await expect(page.locator('.expiry-actions')).not.toContainText('LOT-PREV');await page.screenshot({path:artifactPrefix+'-expiry.png',fullPage:true});
 const conflicting=await openCount(page),conflictRows=conflicting.getByTestId('stock-count-row');
 await fillLot(conflictRows.nth(0),fixture.flour_id,fixture.conflict_lot_id||'LOT-EXIST',fixture.conflict_expiry_date||fixture.existing_expiry_date,'6');await conflicting.getByRole('button',{name:'Добавить партию',exact:true}).click();await fillLot(conflictRows.nth(1),fixture.milk_id,'LOT-NEVER',fixture.zero_expiry_date,'1.5');await conflicting.getByRole('checkbox',{name:/на начало выбранного дня/}).check();
 const rejectedReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/imports/preview'&&response.request().method()==='POST');await conflicting.getByRole('button',{name:'Проверить пересчёт',exact:true}).click();const rejectedResponse=await rejectedReply;expect(rejectedResponse.status()).toBe(200);const rejected=await rejectedResponse.json();
 expect(rejected.valid).toBe(false);expect(rejected.can_commit).toBe(false);expect(rejected.errors.some((error:any)=>error.code==='DUPLICATE_CONFLICT')).toBe(true);await expect(page.locator('.import-review').getByRole('button',{name:'Импортировать',exact:true})).toBeDisabled();
 const blocked=await post('/imports/'+rejected.id+'/commit',{},'artificial-conflict-must-not-commit');expect(blocked.status()).toBe(422);expect((await blocked.json()).detail.code).toBe('IMPORT_INVALID');expect(databaseFacts(fixture)).toEqual(stored);
 for(const field of ['stock_movements','stock_count_anchors','stock_ledgers','jobs','plans'])expect(stored[field]).toBe(0);expect(errors).toEqual([]);
 await page.goto('/inventory?task=balance');
 await page.getByRole('combobox',{name:'Дата среза остатков',exact:true}).selectOption(fixture.business_date);
 await page.getByRole('link',{name:'Исправить количество · '+fixture.flour_id+' · LOT-NEW001',exact:true}).click();
 const fix=page.getByTestId('stock-count-correction');
 await expect(fix).toContainText('0.123456789 kg');await expect(fix).toContainText(fixture.near_expiry_date);
 await fix.getByLabel('Исправленное количество (kg)').fill('0,000000001');
 await page.getByLabel('Причина исправления').fill('Исправлена запись первоначального измерения.');
 const checked=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/imports/preview'&&r.request().method()==='POST');
 await fix.getByRole('button',{name:'Проверить исправление количества'}).click();const change=await (await checked).json();
 expect(change).toMatchObject({kind:'inventory_lots',mode:'correction',valid:true,counts:{new:0,updated:1,unchanged:0}});
 expect(change.changes[0].before).toMatchObject({on_hand_qty:'0.123456789',expiry_date:fixture.near_expiry_date,unit:'kg'});
 expect(databaseFacts(fixture)).toEqual(stored);
 const submit=review.getByRole('button',{name:'Импортировать',exact:true});await expect(submit).toBeDisabled();
 await review.getByRole('checkbox').check();const sent=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/imports/'+change.id+'/commit');
 await submit.click();const realResponse=await sent;expect(realResponse.status()).toBe(200);const fixed=await realResponse.json();
 expect(fixed).toMatchObject({row_count:1,updated_rows:1,unchanged_rows:0,inserted_rows:0});
 await expect(fix).toContainText('Количество в срезе исправлено');
 const correctionKey=realResponse.request().headers()['idempotency-key'];expect(correctionKey).toBeTruthy();
 const repeatedCorrection=await post('/imports/'+change.id+'/commit',{},correctionKey);expect(await repeatedCorrection.json()).toEqual(fixed);
 const final=databaseFacts(fixture);
 expect(final.record_revisions).toBe(stored.record_revisions+1);
 expect(final.inventory_rows).toEqual(stored.inventory_rows.map((r:any)=>r.lot_id==='LOT-NEW001'?{...r,on_hand_qty:change.preview[0].on_hand_qty}:r));
 expect(['0.000000001','1E-9']).toContain(change.preview[0].on_hand_qty);
 for(const field of ['stock_movements','stock_count_anchors','stock_ledgers','jobs','plans'])expect(final[field]).toBe(stored[field]);
 await review.getByRole('button',{name:'Вернуться к исправленному срезу'}).click();
 await expect(page.getByRole('combobox',{name:'Дата среза остатков',exact:true})).toHaveValue(fixture.business_date);
 expect(errors).toEqual([]);
 fs.writeFileSync(artifactPrefix+'-result.json',JSON.stringify({artificial_fixture_only:true,data_origin:'REAL',usage_mode:'TEST',business_date:fixture.business_date,string_ids_preserved:true,decimal_quantity:'0.123456789',explicit_zero_preserved:true,preview_operational_writes:0,inserted_rows:receipt.inserted_rows,commit_response_dropped_and_recovered:dropped,commit_calls:commitCalls,exact_replay_equal:true,conflicting_batch_writes:0,inventory_rows:stored.inventory_rows.length,record_revisions:stored.record_revisions,stock_movements:0,stock_count_anchors:0,stock_ledgers:0,expiry_exact_date_verified:true,first_today_snapshot:fixture.only_prior_baseline===true,explicit_previous_selection:fixture.only_prior_baseline?fixture.previous_date:null,saved_return_selected_date:fixture.business_date,corrected_lot:{starting_quantity:'0.123456789',corrected_quantity:'0.000000001',revised_rows:fixed.updated_rows,exact_replay:true,final_inventory_rows:final.inventory_rows.length,final_record_revisions:final.record_revisions,stock_movements:final.stock_movements,stock_count_anchors:final.stock_count_anchors},browser_errors:errors},null,2));
});
