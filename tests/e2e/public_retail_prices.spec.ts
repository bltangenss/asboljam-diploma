import {expect, test, type Page} from '@playwright/test';
import {fixture, install} from './stockLedgerFixture';

const copies = {
  ru: {title:'Розничные цены Кызылорды', day:'Показать публикации, вышедшие к дате',
    table:'Состав условной корзины', source:'Таблица БНС (XLSX)', provider:'Каталог публикаций БНС',
    archive:'последний выпуск архива', first:'Предыдущего месяца для сравнения нет',
    unknown:'ещё не был опубликован', choose:'Выберите дату', eggs:'Яйца', oil:'Масло',
    costHint:'Стоимость закупок и дефицит', tens:'2 × 10 шт.', perTen:'/ 10 шт.'},
  kk: {title:'Қызылордадағы бөлшек сауда бағалары', day:'Қай күнге дейінгі жарияланымдарды көрсету керек?',
    table:'Шартты себеттің құрамы', source:'ҰСБ кестесі (XLSX)', provider:'ҰСБ жарияланымдарының тізімі',
    archive:'мұрағаттағы соңғы шығарылым', first:'Салыстыруға алдыңғы ай жоқ',
    unknown:'ешбір шығарылым жарияланбаған', choose:'күнді таңдаңыз', eggs:'жұмыртқа', oil:'Күнбағыс майы',
    costHint:'Филиалдың сатып алу құны мен тапшылығы', tens:'2 × 10 дана', perTen:'/ 10 дана'},
} as const;
type Lang = keyof typeof copies;

async function openArchive(page:Page, lang:Lang, status=200) {
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(value=>localStorage.setItem('asboljam-language',value),lang);
  const state = fixture('analyst');
  await install(page,state,async (route,request)=>{
    if (request.path !== '/cost-insights') return false;
    const params = new URL(route.request().url()).searchParams;
    await route.fulfill({status,json:status===200 ? {
      branch_id:params.get('branch_id'), recipe_date:params.get('recipe_date'), price_basis:params.get('price_basis'),
      data_origin:'SYNTHETIC', usage_mode:'DEMO', meals:[], coverage:{costed_meals:0,meals:0},
    } : {detail:{code:'HTTP_REQUEST_FAILED'}}});
    return true;
  });
  await page.goto('/cost-insights');
  const panel = page.getByTestId('public-retail-prices');
  const toggle = panel.locator('summary');
  await expect(toggle).toContainText(copies[lang].title);
  await expect(panel.getByLabel(copies[lang].day)).toBeHidden();
  await page.waitForLoadState('networkidle');
  const requestCount = state.requests.length;
  const newRequests:string[] = [];
  page.on('request',r=>{
    if (['fetch','xhr'].includes(r.resourceType()) || new URL(r.url()).hostname === 'stat.gov.kz') {
      newRequests.push(r.url());
    }
  });
  await toggle.focus();
  await page.keyboard.press('Enter');
  const input = panel.getByLabel(copies[lang].day);
  const checkNoRequests = () => {
    expect(state.requests).toHaveLength(requestCount);
    expect(state.requests.filter(request=>request.method!=='GET')).toEqual([]);
    expect(newRequests).toEqual([]);
  };
  return {panel,input,checkNoRequests};
}

for (const lang of ['ru','kk'] as const) {
  const c = copies[lang];
  test('phone '+lang+' shows the published November basket on January 1 and December only on January 9',async({page})=>{
    const {panel,input,checkNoRequests} = await openArchive(page,lang);
    await expect(input).toHaveValue('2026-01-01');
    await expect(panel).toContainText(c.costHint);
    const result=panel.getByTestId('retail-total'), delta=panel.getByTestId('retail-change');
    const source=panel.getByRole('link',{name:c.source}), table=panel.getByRole('table',{name:c.table});
    await expect(result).toHaveText(/9\s?862 ₸/);
    await expect(delta).toContainText(/\+80 ₸ \(\+0[,.]82%\)/);
    await expect(source).toHaveAttribute('href','https://stat.gov.kz/api/iblock/element/358656/file/ru/');
    await expect(panel.locator('time[datetime="2025-11"]')).toContainText(lang==='kk'?'қараша':'ноябрь');
    await expect(panel.locator('time[datetime="2025-12-09"]')).toHaveText('09.12.2025');
    await expect(table.getByRole('row')).toHaveCount(6);
    const eggs=table.getByRole('row').filter({hasText:c.eggs}), oil=table.getByRole('row').filter({hasText:c.oil});
    await expect(eggs).toContainText(c.tens);
    await expect(eggs).toContainText(c.perTen);
    await expect(eggs.getByRole('cell').last()).toHaveText(/1\s?066 ₸/);
    await expect(oil.getByRole('cell').first()).toContainText('828 ₸');
    await expect(oil.getByRole('cell').first()).toContainText('/ л');
    await input.fill('2026-01-08');
    await expect(result).toHaveText(/9\s?862 ₸/);
    await input.fill('2026-01-09');
    await expect(result).toHaveText(/9\s?894 ₸/);
    await expect(delta).toContainText(/\+32 ₸ \(\+0[,.]32%\)/);
    await expect(panel).toContainText(c.archive);
    await expect(source).toHaveAttribute('href','https://stat.gov.kz/api/iblock/element/280686/file/ru/');
    await expect(panel.locator('time[datetime="2025-12"]')).toContainText(lang==='kk'?'желтоқсан':'декабрь');
    await expect(panel.locator('time[datetime="2026-01-09"]')).toHaveText('09.01.2026');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    checkNoRequests();
  });

  test('phone '+lang+' handles the first release, unknown date and archive end independently of the ingredient report',async({page})=>{
    const {panel,input,checkNoRequests}=await openArchive(page,lang,503);
    await input.fill('2025-02-09');
    await expect(panel.getByRole('status')).toContainText(c.unknown);
    await expect(panel.getByRole('table')).toHaveCount(0);
    await expect(panel.getByRole('link',{name:c.source})).toHaveCount(0);
    await expect(panel.getByRole('link',{name:c.provider})).toHaveAttribute('href',/^https:\/\/stat\.gov\.kz\//);
    await input.fill('2025-02-10');
    await expect(panel.getByTestId('retail-total')).toHaveText(/9\s?619 ₸/);
    await expect(panel.getByRole('status')).toContainText(c.first);
    await expect(panel.getByTestId('retail-change')).toHaveCount(0);
    await input.fill('2027-01-01');
    await expect(panel.getByTestId('retail-total')).toHaveText(/9\s?894 ₸/);
    await expect(panel.getByRole('status')).toContainText(c.archive);
    await input.fill('');
    await expect(panel.getByRole('status')).toContainText(c.choose);
    await expect(panel.getByTestId('retail-total')).toHaveCount(0);
    checkNoRequests();
  });
}
