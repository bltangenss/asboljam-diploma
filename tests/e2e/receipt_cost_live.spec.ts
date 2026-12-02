import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

// One newly created, disposable stock fixture per run (prepare_stock_e2e.py).
test.skip(!process.env.PREDAS_RECEIPT_FIXTURE,'Requires a fresh isolated synthetic receipt fixture');

test('a manager records two prices, checks their change and costs a recipe from receipts',async({page})=>{
 const fixture=JSON.parse(readFileSync(process.env.PREDAS_RECEIPT_FIXTURE!,'utf8'));
 expect(fixture.data_origin).toBe('SYNTHETIC');
 await page.goto('/inventory');
 await page.getByLabel('Электрондық пошта',{exact:true}).fill(fixture.email);
 await page.getByLabel('Құпиясөз',{exact:true}).fill(fixture.password);
 await page.getByRole('button',{name:'Жүйеге кіру',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Бүгін',exact:true})).toBeVisible();
 // Scope check before the first stock mutation; this test never accepts a user's DB.
 const session=await (await page.request.get('/api/v1/session/me')).json();
 expect(session.user.organization_id).toBe(fixture.organization_id);
 await page.goto('/inventory');
 await page.getByLabel('Құжаттың себебі',{exact:true}).filter({visible:true}).fill('Counted synthetic opening stock');
 await page.getByRole('button',{name:'Журнал ашуды алдын ала тексеру',exact:true}).click();
 const acknowledgement=page.getByLabel('Күнді, себебін, партиялар мен мөлшерлерді тексердім.',{exact:true});
 await acknowledgement.check();
 await page.getByRole('button',{name:'Журналды ашу',exact:true}).click();
 const form=page.locator('#stock-document');
 for(const [reference,price] of [['IN-001','1200'],['IN-002','1500']]){
  await page.locator('[data-stock-task="receipt"]').click();
  await form.getByLabel('Кіріс негізі').selectOption('external_invoice');
  await form.getByLabel('Бастапқы құжат нөмірі',{exact:true}).fill(reference);
  await form.getByLabel('Құжаттың себебі',{exact:true}).fill('Generated receipt price flow');
  await form.getByLabel(/Жеткізушінің атауы/).fill('Базар');
  await form.getByLabel('Ингредиент 1',{exact:true}).selectOption(fixture.ingredient_id);
  await form.getByLabel('Партия 1',{exact:true}).fill(fixture.lot_id);
  await form.getByLabel('Жарамдылық мерзімі 1',{exact:true}).fill(fixture.expiry_date);
  await form.getByLabel('Мөлшер 1',{exact:true}).fill('2');
  await form.getByLabel(/Нақты сатып алу бағасы 1/).fill(price);
  await form.getByRole('button',{name:'Құжатты алдын ала тексеру',exact:true}).click();
  await acknowledgement.check();
  const posted=page.waitForResponse(r=>r.url().endsWith('/stock/movements')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Құжатты өткізу',exact:true}).click();
  expect((await posted).status()).toBe(200);
  await expect(page.getByText('Құжат сақталды. Журнал жаңартылды.',{exact:true})).toBeVisible();
 }
 await page.locator('[data-stock-task="prices"]').click();
 const latest=page.getByRole('row').filter({hasText:'IN-002'});
 await expect(latest).toContainText('1500');
 await expect(latest).toContainText(/\+25(?:\.0+)?%/);
 await latest.getByRole('button',{name:'Тағамдарға әсері'}).click();
 const impact=page.getByRole('region',{name:'Бір порция құнының өзгеруі'});
 await expect(impact.locator('summary')).toContainText('+30.00 ₸');
 await impact.locator('summary').click();
 await expect(impact).toContainText('120.00 ₸ → 150.00 ₸');
 await page.goto('/cost-insights');
 const meal=page.getByTestId('cost-meal-'+fixture.meal_id);
 await expect(meal.getByTestId('ingredient-cost')).toHaveText('100 ₸');
 await page.getByLabel('Баға көзі').selectOption('last_receipt');
 await expect(meal.getByTestId('ingredient-cost')).toHaveText('150 ₸');
 await meal.locator(':scope > summary').click();
 await expect(meal).toContainText('IN-002');
 await expect(meal).toContainText('Базар');
 await page.getByLabel('Рецепт қолданылатын күн').fill('2025-12-31');
 await page.getByRole('button',{name:'Көрсету',exact:true}).click();
 await expect(meal.getByTestId('ingredient-cost')).toHaveText('—');
});
