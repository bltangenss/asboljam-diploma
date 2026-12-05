import {expect,test,type Page} from '@playwright/test';
import {fixture,install} from './stockLedgerFixture';

async function setup(page:Page,role='warehouse',lang='ru'){
 const state=fixture(role);
 await page.addInitScript(l=>localStorage.setItem('asboljam-language',l),lang);
 await install(page,state);return state;
}
test('warehouse desktop groups and section links preserve inventory import, recipe costs, read-only bookings and shift sheets',async({page})=>{
 const state=await setup(page);await page.goto('/dashboard');
 const nav=page.getByRole('navigation',{name:'Рабочий день',exact:true}),links=page.getByRole('navigation',{name:'Навигация раздела'});
 await expect(nav.getByRole('button')).toHaveText(['Сегодня','Склад','Данные']);
 await links.getByRole('link',{name:'Банкеты и заказы'}).click();
 await expect(nav.getByRole('button',{name:'Сегодня'})).toHaveAttribute('aria-current','page');
 await expect.poll(()=>state.requests.some(r=>r.path==='/meal-reservations')).toBe(true);
 await expect(page.getByRole('button',{name:/Добавить заказ/})).toHaveCount(0);
 await nav.getByRole('button',{name:'Склад'}).click();await links.getByRole('link',{name:'Листы смены'}).click();
 await expect(nav.getByRole('button',{name:'Склад'})).toHaveAttribute('aria-current','page');
 await expect(links.getByRole('link',{name:'Прогноз и приготовление'})).toHaveCount(0);
 await nav.getByRole('button',{name:'Данные'}).click();
  await expect(links.getByRole('link')).toHaveText(['Добавить данные','Стоимость рецептов','CSV и исправления']);
 await expect(page.locator('main a[href="/sales"], main a[href="/reports"]')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Перейти к плану дня'})).toHaveCount(0);
 await page.getByRole('link',{name:/Добавить посчитанные остатки/}).click();
 await expect(page.getByLabel('Данные',{exact:true})).toHaveValue('inventory_lots');
 await page.goto('/profile');await expect(page.locator('.profile-page')).toBeVisible();await expect(page.getByText('Журнал действий',{exact:true})).toHaveCount(0);
 expect(state.requests.filter(r=>['/dashboard','/forecasts','/sales','/reports','/audit'].includes(r.path))).toHaveLength(0);
});
test('Kazakh mobile navigation, drawer and command search respect warehouse permissions',async({page})=>{
 await page.setViewportSize({width:390,height:844});await setup(page,'warehouse','kk');await page.goto('/dashboard');
 await expect(page.getByRole('navigation',{name:'Жылдам навигация'}).getByRole('button')).toHaveText(['Бүгін','Қойма','Деректер','Тағы']);
 await page.getByRole('button',{name:'Мәзірді ашу'}).click();
 const drawer=page.getByRole('dialog');await expect(drawer.getByRole('navigation').getByRole('button')).toHaveText(['Бүгін','Қойма','Деректер','Профиль']);
 await page.keyboard.press('Escape');await page.keyboard.press('Control+k');
 const dialog=page.getByRole('dialog'),input=dialog.getByRole('combobox');
 await input.fill('Бүгін');await expect(dialog.getByRole('option',{name:/Бүгін/})).toBeVisible();
 await input.fill('Банкеттер');await expect(dialog.getByRole('option')).toHaveCount(1);
 await input.fill('Сатып алуды есептеу');await expect(dialog.getByRole('option')).toHaveCount(0);
});
test('warehouse direct links to financial pages and other import kinds show a local explanation before any restricted API call',async({page})=>{
 const state=await setup(page);
 for(const section of ['forecasts/another','procurement/missing','audit','suppliers','recipes','day-close','sales','reports','kitchen-losses']){
  await page.goto('/'+section);
  await expect(page.getByTestId('role-route-unavailable')).toContainText('Этот раздел недоступен для вашей роли.');
 }
 await page.getByRole('button',{name:'Перейти на «Сегодня»'}).click();
 await expect(page.getByTestId('warehouse-today')).toBeVisible();
 await page.goto('/imports?kind=daily_sales');
 await page.getByTestId('role-route-unavailable').getByRole('button',{name:'Открыть импорт остатков'}).click();
 await expect(page.getByLabel('Данные',{exact:true})).toHaveValue('inventory_lots');
 await page.goto('/inventory?forecast=private-forecast&production_plan_id=private-basis');
 await expect(page.locator('.reference-inventory')).toBeVisible();
 await page.getByRole('button',{name:'Обновить через CSV'}).click();
 await expect(page.getByLabel('Данные',{exact:true})).toHaveValue('inventory_lots');
 expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({kind:'inventory_lots',return:'inventory',return_branch:'B-1'});
 expect(state.requests.filter(r=>/^\/(forecasts|plans|audit|suppliers|recipes|day-close|sales|reports|kitchen-losses|production-plans)(\/|$)/.test(r.path))).toHaveLength(0);
});
for(const role of ['manager','analyst'])test(role+' can open planning, audit and reports',async({page})=>{
 await setup(page,role);await page.goto('/reports');
 const nav=page.getByRole('navigation',{name:'Рабочий день',exact:true});
 await expect(nav.getByRole('button')).toHaveText(['Сегодня','Прогноз','Склад','Закупки','Данные']);
 await expect(page.getByRole('navigation',{name:'Навигация раздела'}).getByRole('link',{name:'Точность прогноза'})).toBeVisible();
 await page.goto('/profile');await expect(page.locator('.profile-audit').getByRole('button',{name:'Журнал действий'})).toBeVisible();
 await page.goto('/forecasts');await expect(page.locator('main h1')).toBeVisible();
 await expect(page.getByTestId('role-route-unavailable')).toHaveCount(0);
});
