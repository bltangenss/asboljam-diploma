import {test,expect,type Page} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test.skip(process.env.ASBOLJAM_EXPIRY_E2E!=='1','Requires explicitly isolated synthetic expiry fixtures and API/web servers.');
async function get(page:Page,route:string){const response=await page.request.get('/api/v1'+route);expect(response.status()).toBe(200);return response.json()}

test('real HTTP expiry review preserves counted dates, separates expired lots and never posts stock',async({page})=>{
 const fixturePath=process.env.ASBOLJAM_EXPIRY_E2E_LOGIN||'.cache/night-expiry-live-login.json',fixture=JSON.parse(fs.readFileSync(fixturePath,'utf8'));
 expect(fixture.data_origin).toBe('SYNTHETIC');expect(fixture.baseline_date).toBe('2026-01-01');expect(path.resolve(fixture.database).startsWith(path.resolve('.cache')+path.sep)).toBe(true);
 const errors:string[]=[],writes:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{if(request.method()!=='GET'&&request.url().includes('/api/v1/')&&!request.url().endsWith('/session/login'))writes.push(new URL(request.url()).pathname)});
 await page.addInitScript(()=>localStorage.setItem('asboljam-language','ru'));await page.goto('/expiry-actions');
 await page.locator('input[type=email]').fill(fixture.email);await page.locator('input[type=password]').fill(fixture.password);await page.getByRole('button',{name:'Войти в систему',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible();
 const warning=page.getByTestId('task-LOTS_EXPIRING');
 await expect(warning).toContainText('Просрочено партий — 1. Срок истекает сегодня — 0, в следующие два дня — 1.');
 await warning.getByRole('button',{name:'Проверить партии'}).click();
 await expect(page).toHaveURL(new RegExp('/expiry-actions\\?branch_id='+fixture.branch_id+'&snapshot_date=2026-01-01$'));
 const root=page.getByTestId('expiry-actions');
 await expect(root.getByRole('heading',{level:1})).toHaveText('Что использовать первым');await expect(root.getByLabel('Дата пересчёта',{exact:true})).toHaveValue('2026-01-01');
 const branch=encodeURIComponent(fixture.branch_id),read=()=>get(page,`/expiry-actions?branch_id=${branch}&snapshot_date=2026-01-01&window_days=2`);
 const before=await get(page,'/stock/movements?branch_id='+branch),result=await read();
 expect(result.actions_ready).toBe(true);expect(result.business_today).toBe('2026-01-01');expect(result.snapshot.latest_available_date).toBe('2026-01-02');expect(result.snapshot.missing_ingredient_ids).toEqual(['unknown-generated-stock']);
 expect(result.near_expiry).toHaveLength(1);expect(result.near_expiry[0]).toMatchObject({on_hand_qty:'10',expiry_date:'2026-01-03',recipes:[{meal_id:fixture.meal_id}]});
 expect(result.expired).toHaveLength(1);expect(result.expired[0].recipes).toBeUndefined();expect(result.unit_totals).toEqual([{unit:'kg',near_expiry_qty:'10',expired_qty:'2'}]);
 await expect(page.locator('.expiry-expired')).toContainText('expired-generated-lot');await expect(page.locator('.expiry-expired')).not.toContainText('Artificial stock meal');
 await expect(root).toContainText('Остатки части ингредиентов неизвестны');await expect(root.getByRole('button',{name:'Открыть планирование кухни',exact:true})).toBeVisible();
 const candidates=root.getByRole('region',{name:'Партии с близким сроком',exact:true});
 const search=candidates.getByRole('searchbox',{name:'Поиск по ингредиенту, партии или блюду'});
 await search.fill(fixture.meal_id);
 await expect(candidates.getByRole('article')).toHaveCount(1);
 await expect(candidates.getByRole('article')).toContainText(result.near_expiry[0].lot_id);
 await search.fill('expired-generated-lot');
 await expect(candidates.getByRole('status')).toContainText('0 / 1');
 await expect(page.locator('.expiry-expired')).toContainText('expired-generated-lot');
 await candidates.getByRole('button',{name:'Очистить поиск'}).click();
 await page.screenshot({path:'.cache/night-expiry-live-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:'.cache/night-expiry-live-mobile.png',fullPage:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await root.getByLabel('Дата пересчёта',{exact:true}).fill('2025-12-31');await root.getByRole('button',{name:'Показать',exact:true}).click();
 await expect(root.getByRole('alert')).toContainText('На эту дату нет посчитанного остатка');await expect(page.locator('.expiry-lot')).toHaveCount(0);await expect(page.locator('.expiry-summary')).toHaveCount(0);
 await root.getByLabel('Дата пересчёта',{exact:true}).fill('2026-01-01');await root.getByRole('button',{name:'Показать',exact:true}).click();await expect(page.locator('.expiry-lot').first()).toBeVisible();
 await page.reload();await expect(root.getByLabel('Дата пересчёта',{exact:true})).toHaveValue('2026-01-01');expect(await read()).toEqual(result);
 const after=await get(page,'/stock/movements?branch_id='+branch);expect(after).toEqual(before);expect(after.total).toBe(0);expect(writes).toEqual([]);expect(errors).toEqual([]);
 fs.writeFileSync('.cache/night-expiry-live-result.json',JSON.stringify({data_origin:'SYNTHETIC',branch_id:fixture.branch_id,snapshot_date:result.snapshot_date,business_today:result.business_today,near_expiry:result.summary.near_expiry_lots,expired:result.summary.expired_lots,unknown_ingredients:result.snapshot.missing_ingredient_ids.length,stock_movements:after.total,operational_write_requests:writes.length},null,2));
});
