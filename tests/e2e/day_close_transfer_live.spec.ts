import {test,expect,type Page} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

// Prepare a fresh store with prepare_stock_e2e.py --real-test --day-close-transfer.
// ASBOLJAM_TRANSFER_UNICODE_E2E=1 selects a tab-separated UTF-16LE file with a BOM.
// Actual API and browser; no route interception, clock patching or enterprise data.
test.skip(process.env.ASBOLJAM_TRANSFER_E2E!=='1','Requires a new isolated artificial REAL/TEST fixture and separately running API/web.');
async function get(page:Page,route:string){const response=await page.request.get('/api/v1'+route);expect(response.status()).toBe(200);return response.json()}

test('live sparse CSV fills only the draft, then manual facts close today and appear in the kitchen report',async({page})=>{
 const fixture=JSON.parse(fs.readFileSync(process.env.ASBOLJAM_TRANSFER_E2E_LOGIN||'.cache/night-transfer-live-login.json','utf8'));
 expect(fixture.data_origin).toBe('REAL');expect(fixture.usage_mode).toBe('TEST');expect(path.resolve(fixture.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));
 await page.goto('/');await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);await page.getByRole('button',{name:'Войти в систему',exact:true}).click();await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const branch=encodeURIComponent(fixture.branch_id),today=fixture.business_date,salesPath=`/sales?branch_id=${branch}&date_from=${today}&date_to=${today}`;
 const workspace=await get(page,'/settings?branch_id='+branch);expect(workspace.data_context.business_date).toBe(today);
 const originalSales=await get(page,'/sales?branch_id='+branch),originalImports=await get(page,'/imports?branch_id='+branch);expect((await get(page,salesPath)).total).toBe(0);
 await page.goto('/day-close');await page.getByLabel('Дата',{exact:true}).fill(today);await expect(page.locator('.day-close-context')).toContainText(today.split('-').reverse().join('.'));
 const initialDraft=await get(page,`/day-close?branch_id=${branch}&business_date=${today}`);expect(initialDraft.version).toBe(0);expect(initialDraft.status).toBe('none');
 await page.getByRole('button',{name:'Выбрать и проверить CSV',exact:true}).click();const panel=page.getByRole('region',{name:'Продажи кассы в черновик',exact:true});
 const unicode=process.env.ASBOLJAM_TRANSFER_UNICODE_E2E==='1';
 const headers=unicode?['Код блюда','Сатылған порция саны','Цена порции, ₸','Сату күні','Код филиала','Происхождение данных','Выручка']:['meal_code','sold','unit_price','DATE','BRANCH_ID','DATA_ORIGIN','revenue'];
 const separator=unicode?'\t':';',fileName='generated-only-sparse-sales.'+(unicode?'txt':'csv');
 const table=[headers,[fixture.meal_id,'20','1250,10',today,fixture.branch_id,'REAL','25002,00']].map(row=>row.join(separator)).join('\r\n')+'\r\n';
 const csv=unicode?'sep='+separator+'\r\n'+table:table;
 const raw=unicode?Buffer.from('\ufeff'+csv,'utf16le'):Buffer.from(csv);
 const fileEvidence={received_file_sha256:createHash('sha256').update(raw).digest('hex'),received_file_encoding:unicode?'utf-16-le':'utf-8'};
 await panel.getByLabel('CSV файл продаж',{exact:true}).setInputFiles({name:fileName,mimeType:'text/plain',buffer:raw});
 await expect(panel.getByRole('combobox',{name:'Разделитель',exact:true})).toHaveValue(separator);
 await panel.getByRole('button',{name:'Прочитать колонки',exact:true}).click();
 for(const [index,label] of ['Код блюда','Продано порций','Цена порции, ₸'].entries()){
  const field=panel.getByRole('combobox',{name:label,exact:true});
  if(unicode)await expect(field).toHaveValue(headers[index]);
  else await field.selectOption(headers[index]);
 }
 await expect(panel.getByRole('combobox',{name:'Дата в файле',exact:true})).toHaveValue(headers[3]);await expect(panel.getByRole('combobox',{name:'Происхождение данных в файле',exact:true})).toHaveValue(headers[5]);
 await panel.getByRole('checkbox',{name:'Пропустить: '+headers[6],exact:true}).check();await panel.getByRole('combobox',{name:'Десятичный разделитель',exact:true}).selectOption(',');await panel.getByRole('checkbox',{name:/Подтверждаю: файл относится/}).check();
 const previewReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/day-close/transfer/preview'&&response.request().method()==='POST');await panel.getByRole('button',{name:'Проверить перенос в черновик',exact:true}).click();
 const previewResponse=await previewReply;expect(previewResponse.status()).toBe(200);const preview=await previewResponse.json();expect(preview).toMatchObject({valid:true,can_apply:true,draft_only:true,operational_writes:false,expected_version:0,counts:{filled_fields:2,matched_meals:1}});
 expect(preview).toMatchObject(fileEvidence);
 expect(preview.received_text_sha256).toBe(createHash('sha256').update(csv,'utf8').digest('hex'));
 expect(preview.preview[0]).toMatchObject({meal_id:fixture.meal_id,units_sold:20,price_kzt:'1250.10'});await expect(panel.getByRole('cell',{name:'1250.10',exact:true})).toBeVisible();
 expect((await get(page,salesPath)).total).toBe(0);expect((await get(page,`/day-close?branch_id=${branch}&business_date=${today}`)).version).toBe(0);expect((await get(page,'/imports?branch_id='+branch)).total).toBe(originalImports.total);
 await page.screenshot({path:'.cache/night-transfer-live-preview.png',fullPage:true});
 await panel.getByRole('checkbox',{name:/Добавлю только пустые значения/}).check();const appliedReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/day-close/transfer/apply'&&response.request().method()==='POST');await panel.getByRole('button',{name:'Заполнить пустые значения в черновике',exact:true}).click();
 const appliedResponse=await appliedReply;expect(appliedResponse.status()).toBe(200);const applied=await appliedResponse.json();expect(applied).toMatchObject({branch_id:fixture.branch_id,business_date:today,version:1,status:'draft',is_open:null,transfer:{proposal_sha256:preview.proposal_sha256,draft_only:true,filled_fields:2}});
 const transferred=applied.meals.find((row:any)=>row.meal_id===fixture.meal_id).entry;expect(transferred.units_sold).toBe(20);expect(transferred.price_kzt).toBe('1250.10');for(const field of ['state','available_portions','stockout_flag','promo','kitchen'])expect(transferred[field]??null).toBeNull();
 await expect(page.getByRole('region',{name:'Данные файла в черновике',exact:true})).toContainText(`${fixture.meal_id}: продано 20 · цена 1250.10 ₸`);await expect(page.getByRole('dialog')).toHaveCount(0);await page.screenshot({path:'.cache/night-transfer-live-draft.png',fullPage:true});
 expect((await get(page,salesPath)).total).toBe(0);expect((await get(page,'/sales?branch_id='+branch)).total).toBe(originalSales.total);expect((await get(page,'/imports?branch_id='+branch)).total).toBe(originalImports.total);expect((await get(page,'/stock/movements?branch_id='+branch)).total).toBe(0);
 const audit=await get(page,'/audit?branch_id='+branch),transferEvents=audit.items.filter((event:any)=>event.action==='day_close.sales_file_prefilled');expect(transferEvents).toHaveLength(1);
 const evidence=transferEvents[0].details;for(const key of ['proposal_sha256','received_text_sha256','mapping_sha256'])expect(evidence[key]).toMatch(/^[a-f0-9]{64}$/);
 expect(applied.transfer).toMatchObject(fileEvidence);expect(evidence).toMatchObject(fileEvidence);
 for(const key of ['csv_text','file_base64','filename','mapping','lines','preview','meal_id','price_kzt','units_sold'])expect(evidence).not.toHaveProperty(key);expect(JSON.stringify(evidence)).not.toContain(csv);expect(JSON.stringify(evidence)).not.toContain(fileName);
 const localState=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));expect(localState).not.toContain(csv);expect(localState).not.toContain(fileName);
 await page.getByRole('button',{name:'Да, работало',exact:true}).click();const meal=page.locator('.day-close-meal').filter({hasText:fixture.meal_name||'Artificial fixture meal'});await meal.getByRole('button',{name:'Продавалось',exact:true}).click();await expect(meal.getByLabel('Продано, порций',{exact:true})).toHaveValue('20');await expect(meal.getByLabel('Цена, ₸',{exact:true})).toHaveValue('1250.10');await expect(meal.getByLabel('Было готово, порций',{exact:true})).toHaveValue('');
 await meal.getByLabel('Было готово, порций',{exact:true}).fill('30');await page.getByRole('button',{name:'Ничего не закончилось',exact:true}).click();await page.getByRole('button',{name:'Акций не было',exact:true}).click();
 await meal.getByRole('checkbox',{name:'Учитывать приготовление и остатки',exact:true}).check();for(const [label,quantity] of [['Остаток на начало','0'],['Приготовлено за день','30'],['Остаток на конец','6'],['Списано','2'],['Питание персонала','2'],['Прочий расход','0']])await meal.getByLabel(label,{exact:true}).fill(quantity);await meal.getByRole('combobox',{name:'Причина списания',exact:true}).selectOption('overproduction');
 await page.getByRole('button',{name:'Проверить',exact:true}).click();const close=page.getByRole('button',{name:'Завершить обслуживание и закрыть день',exact:true});await expect(close).toBeDisabled();await page.getByRole('checkbox',{name:/Обслуживание этой даты завершено/}).check();await page.getByRole('textbox',{name:'Основание завершения обслуживания',exact:true}).fill('Искусственная проверка: кассовые продажи сверены, обслуживание завершено');
 const closedReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/day-close/close'&&response.request().method()==='POST');await close.click();const closedResponse=await closedReply;expect(closedResponse.status()).toBe(200);const closed=await closedResponse.json();expect(closed).toMatchObject({status:'closed',version:3,finalization:{active:true,mode:'service_end_declared',business_date:today}});await expect(page.locator('.is-closed')).toBeVisible();
 const sales=await get(page,salesPath);expect(sales.total).toBe(1);expect(sales.items[0]).toMatchObject({meal_id:fixture.meal_id,units_sold:20,available_portions:30,price_kzt:'1250.10',stockout_flag:0,promo:0,is_open:1,data_origin:'REAL'});
 const report=await get(page,'/kitchen-losses?branch_id='+branch);expect(report.date_to).toBe(today);expect(report.coverage.measured_meal_days).toBe(1);expect(report.totals).toMatchObject({sold_portions:20,prepared_portions:30,leftover_portions:6,waste_portions:2,staff_portions:2});
 await page.getByRole('button',{name:'Открыть отчёт о потерях',exact:true}).click();await expect(page.getByRole('heading',{name:'Потери на кухне',exact:true})).toBeVisible();await expect(page.getByLabel('По дату',{exact:true})).toHaveValue(today);await expect(page.getByRole('row').filter({hasText:fixture.meal_name||'Artificial fixture meal'})).toContainText('20');
 await page.goto('/kitchen-losses');await expect(page.getByLabel('По дату',{exact:true})).toHaveValue(today);await expect(page.getByRole('region',{name:'Полнота учёта',exact:true})).toContainText('1 / 1');await page.screenshot({path:'.cache/night-transfer-live-kitchen-today.png',fullPage:true});
 expect((await get(page,'/stock/movements?branch_id='+branch)).total).toBe(0);expect(errors).toEqual([]);
 fs.writeFileSync('.cache/night-transfer-live-result.json',JSON.stringify({artificial_fixture_only:true,data_origin:'REAL',usage_mode:'TEST',business_date:today,preview_draft_only:preview.draft_only,transferred_fields:2,draft_version:applied.version,unknown_fields_preserved:true,operational_rows_before_close:0,closed_version:closed.version,operational_rows_after_close:sales.total,transfer_audit_hashes_only:true,kitchen_report_default_date:report.date_to,kitchen_measured_days:report.coverage.measured_meal_days,kitchen_totals:report.totals,stock_movements:0,browser_errors:errors},null,2));
});
