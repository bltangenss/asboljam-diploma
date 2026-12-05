import {expect, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {navigate, ru} from './ownerPriceNavigation';

test.skip(!process.env.PREDAS_SUPPLIER_ENTRY_FIXTURE, 'Requires a new artificial REAL/TEST kitchen');

test('admin checks and saves a supplier and two exact offers without placing an order or changing stock', async ({page}) => {
  const fixture = JSON.parse(readFileSync(process.env.PREDAS_SUPPLIER_ENTRY_FIXTURE!, 'utf8'));
  expect(path.resolve(fixture.database).startsWith(path.resolve('.cache') + path.sep)).toBe(true);
  expect([fixture.data_origin, fixture.usage_mode]).toEqual(['REAL', 'TEST']);
  await page.setViewportSize({width: 390, height: 844});
  await page.addInitScript(() => localStorage.setItem('asboljam-language', 'ru'));
  await page.goto('/');
  await page.locator('input[type=email]').fill(fixture.email);
  await page.locator('input[type=password]').fill(fixture.password);
  await page.getByRole('button', {name: 'Войти в систему', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Сегодня', exact: true})).toBeVisible();
  const branch = encodeURIComponent(fixture.branch_id);
  async function getRows(kind: string) {
    const response = await page.request.get('/api/v1/' + kind + '?branch_id=' + branch + '&limit=200');
    expect(response.status(), kind).toBe(200);
    const result = await response.json();
    expect(result.next_cursor).toBeNull();
    return result.items as Record<string, unknown>[];
  }
  const snapshot = await getRows('inventory');
  const purchases = await getRows('plans');
  const supplierId = '00081';
  // Directly seeded fixture ingredients have no import revision. Introduce the
  // L ingredient through the same authenticated, reviewed API a REAL tenant uses.
  const liquidId='00082';
  const session=await (await page.request.get('/api/v1/session/me')).json();
  const headers={Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf_token};
  const material=await page.request.post('/api/v1/imports/preview',{headers,data:{kind:'ingredients',mode:'append',source:fixture.source,
    csv_text:'ingredient_id,ingredient_name,unit,reference_cost_kzt,shelf_life_days,yield_factor,storage_capacity,data_origin\n'+
      liquidId+',Тестовое молоко,L,900,5,1,100,REAL\n'}});
  expect(material.status()).toBe(200);
  const checkedMaterial=await material.json();
  expect(checkedMaterial).toMatchObject({kind:'ingredients',can_commit:true,source:fixture.source,counts:{new:1}});
  const materialReceipt=await page.request.post('/api/v1/imports/'+checkedMaterial.id+'/commit',{
    headers:{...headers,'Idempotency-Key':crypto.randomUUID()}});
  expect(await materialReceipt.json()).toMatchObject({id:checkedMaterial.id,status:'committed',inserted_rows:1});
  const newSuppliers = async () => (await getRows('suppliers')).filter(row => row.supplier_id === supplierId);
  const newOffers = async () => (await getRows('supplier_offers')).filter(row => row.supplier_id === supplierId);
  expect(await newSuppliers()).toEqual([]);
  const review = page.locator('.import-review');
  async function preview(button: string, kind: string) {
    const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/imports/preview' && r.request().method() === 'POST');
    await page.getByRole('button', {name: button, exact: true}).click();
    const response = await sent;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().source).toMatchObject(fixture.source);
    const result = await response.json();
    expect(result).toMatchObject({kind, valid: true, can_commit: true, counts: {new: 1}});
    return result.id as string;
  }
  async function commit(batch: string, update = false) {
    const route = '/api/v1/imports/' + batch + '/commit';
    const saved = page.waitForResponse(r => new URL(r.url()).pathname === route && r.request().method() === 'POST');
    await review.getByRole('button', {name: 'Импортировать', exact: true}).click();
    const response = await saved;
    expect(response.status()).toBe(200);
    const receipt = await response.json();
    expect(receipt).toMatchObject({id: batch, inserted_rows: update ? 0 : 1, updated_rows: update ? 1 : 0, status: 'committed'});
    await expect(review.getByRole('heading', {name: 'Данные сохранены'})).toBeVisible();
    const headers = await response.request().allHeaders();
    const replay = await page.request.post(route, {headers: {Origin: new URL(page.url()).origin,
      'X-CSRF-Token': headers['x-csrf-token'], 'Idempotency-Key': headers['idempotency-key']}});
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toEqual(receipt);
  }
  await navigate(page, ru, 'data');
  await page.getByText('Справочники и первая загрузка', {exact: true}).click();
  await page.locator('a[href="/imports?kind=suppliers&entry=suppliers"]').click();
  const supplier = page.getByRole('region', {name: 'Ручной ввод поставщика', exact: true});
  await supplier.getByLabel('Код поставщика').fill(supplierId);
  await supplier.getByLabel('Название поставщика').fill('Сынақ, "Поставка"');
  await supplier.getByLabel('Срок поставки по умолчанию, дней').fill('2');
  const supplierBatch = await preview('Проверить поставщика', 'suppliers');
  expect(await newSuppliers()).toEqual([]);
  await commit(supplierBatch);
  expect(await newSuppliers()).toEqual([expect.objectContaining({supplier_name: 'Сынақ, "Поставка"', lead_time_days: 2, offers: []})]);
  await review.getByRole('button', {name: 'Добавить предложение поставщика', exact: true}).click();
  const entries = [
    {id: fixture.ingredient_id, unit: 'kg', quantity: '2.5', price: '125.50', packCost: '313.75', lead: 0},
    {id: liquidId, unit: 'L', quantity: '0.75', price: '980.40', packCost: '735.3', lead: 2},
  ];
  for (const [index, entry] of entries.entries()) {
    if (index) await page.goto('/imports?kind=supplier_offers&entry=supplier-offers');
    const form = page.getByRole('region', {name: 'Ручной ввод предложения', exact: true});
    await expect(form).toBeVisible();
    await expect(form.getByRole('combobox')).toHaveCount(2);
    await form.getByRole('combobox', {name: /^Поставщик/}).selectOption(supplierId);
    await form.getByRole('combobox', {name: /^Ингредиент/}).selectOption(entry.id);
    await form.getByLabel('Количество в упаковке, ' + entry.unit).fill(entry.quantity.replace('.', ','));
    await form.getByLabel('Цена за 1 ' + entry.unit + ', ₸').fill(entry.price.replace('.', ','));
    await form.getByLabel('Минимум упаковок').fill('2');
    await form.getByLabel('Максимум упаковок').fill('8');
    await form.getByLabel('Срок по предложению, дней').fill(String(entry.lead));
    await expect(form.getByTestId('supplier-pack-cost')).toHaveText(entry.packCost + ' ₸');
    const batch = await preview('Проверить предложение', 'supplier_offers');
    expect(await newOffers()).toHaveLength(index);
    await commit(batch);
    const offers = await newOffers();
    expect(offers).toHaveLength(index + 1);
    const offer = offers.find(row => row.ingredient_id === entry.id);
    expect(offer).toMatchObject({supplier_id: supplierId, ingredient_id: entry.id, data_origin: 'REAL',
      pack_qty: entry.quantity, min_packs: 2, max_packs: 8, lead_time_days: entry.lead, unit: entry.unit});
    expect(typeof offer?.unit_cost_kzt).toBe('string');
    expect(String(offer?.unit_cost_kzt).replace(/0+$/, '')).toBe(entry.price.replace(/0+$/, ''));
  }
  expect((await newSuppliers())[0].offers).toHaveLength(2);
  await page.goto('/suppliers');
  const comparison=page.getByTestId('supplier-offer-comparison');
  await comparison.locator('summary').click();
  const ingredient=comparison.getByRole('combobox',{name:'Ингредиент'});
  for(const [i,terms] of entries.entries()){
    await ingredient.selectOption(terms.id);
    await comparison.getByLabel('Нужно купить, '+terms.unit,{exact:true}).fill(i?'1':'3');
    const offer=comparison.locator('tbody tr').filter({has:page.getByText(supplierId,{exact:true}).and(page.locator('th small'))});
    await expect(offer.getByRole('cell').nth(1)).toHaveText('2');
    await expect(offer.getByRole('cell').nth(3)).toHaveText(i?'1470.6 ₸':'627.5 ₸');
    await expect(offer).toContainText(i?'Срок поставки, дней · 2':'Полное количество · срок 0 дней');
  }
  const existing=await newOffers();
  const line=comparison.locator('tbody tr').filter({has:page.getByText(supplierId,{exact:true}).and(page.locator('th small'))});
  await line.getByRole('link',{name:'Обновить цену'}).click();
  const price=page.getByRole('region',{name:'Изменение цены предложения'});
  await expect(price.getByLabel('Поставщик',{exact:true})).toHaveValue(supplierId);
  await expect(price.getByLabel('Ингредиент',{exact:true})).toHaveValue(entries[1].id);
  await expect(price.getByLabel('Новая цена (₸ / L)')).toHaveValue('');
  await price.getByLabel('Новая цена (₸ / L)').fill('1000,000000001');
  await page.getByLabel('Причина исправления').fill('Новый прайс поставщика для тестовой кухни');
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/imports/preview'&&r.request().method()==='POST');
  await price.getByRole('button',{name:'Проверить изменение цены'}).click();
  const response=await pending;
  expect(response.status()).toBe(200);
  const result=await response.json();
  expect(result).toMatchObject({kind:'supplier_offers',mode:'correction',valid:true,counts:{new:0,updated:1},source:fixture.source});
  expect(await newOffers()).toEqual(existing);
  await expect(review.getByRole('button',{name:'Импортировать',exact:true})).toBeDisabled();
  await review.getByRole('checkbox').check();
  await commit(result.id,true);
  const corrected=existing.map(o=>o.ingredient_id===entries[1].id?{...o,unit_cost_kzt:'1000.000000001'}:o);
  expect(await newOffers()).toEqual(corrected);
  await review.getByRole('button',{name:'Посмотреть предложения',exact:true}).click();
  await comparison.locator('summary').click();
  await ingredient.selectOption(liquidId);
  const chooser=comparison.getByLabel('История цены у поставщика',{exact:true});
  const history=comparison.getByRole('region',{name:'История цены предложения'});
  await chooser.selectOption(supplierId);
  await expect(history).toContainText('980.4 → 1000.000000001 ₸ / L');
  await expect(history).toContainText('Новый прайс поставщика для тестовой кухни');
  await expect(history).toContainText(session.user.id);await expect(history).toContainText('REAL / TEST');
  await expect(history.getByRole('listitem')).toHaveCount(2);
  await expect(history.getByRole('listitem').last()).toContainText('Первая цена · 980.4');
  await expect(history.locator('time')).toHaveCount(2);
  await history.getByRole('button',{name:'Закрыть историю'}).click();
  await ingredient.selectOption(entries[0].id);await chooser.selectOption(supplierId);
  await expect(history).toContainText('нет подтверждённой записи из текущего источника');
  await expect(history.getByRole('listitem')).toHaveCount(0);
  expect(await getRows('inventory')).toEqual(snapshot);
  expect(await getRows('plans')).toEqual(purchases);
});
