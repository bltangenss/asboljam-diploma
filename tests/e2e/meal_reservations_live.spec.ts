import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

test.skip(!process.env.PREDAS_BOOKING_FIXTURE,'Requires an isolated synthetic reservation fixture');
test('a booking saved in Predas is counted on reload until the manager cancels it',async({page})=>{
 const f=JSON.parse(readFileSync(process.env.PREDAS_BOOKING_FIXTURE!,'utf8'));
 expect(f.data_origin).toBe('SYNTHETIC');
 await page.goto('/meal-reservations');await page.getByLabel('Электрондық пошта',{exact:true}).fill(f.email);
 await page.getByLabel('Құпиясөз',{exact:true}).fill(f.password);await page.getByRole('button',{name:'Жүйеге кіру',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Бүгін',exact:true})).toBeVisible();
 const session=await(await page.request.get('/api/v1/session/me')).json();
 expect(session.user.organization_id).toBe(f.organization_id);
 await page.goto('/meal-reservations?date=2026-01-01');await page.getByRole('button',{name:'Тапсырыс қосу',exact:true}).click();
 const ref='UI-'+randomUUID().slice(0,8);
 await page.getByLabel('Тапсырыс коды').fill(ref);
 await page.getByRole('combobox',{name:'Тағам 1',exact:true}).selectOption(f.meal_id);
 await page.getByLabel('Порция саны 1').fill('37');await page.getByRole('button',{name:'Тапсырысты растау',exact:true}).click();
 await expect(page.getByText('Тапсырыс расталды')).toBeVisible();await page.reload();
 await expect(page.locator('.reservation-totals')).toContainText('37');
 const list=async()=>await(await page.request.get('/api/v1/meal-reservations?'+new URLSearchParams({branch_id:f.branch_id,service_date:'2026-01-01'}))).json();
 const latest=await list();expect(latest.confirmed_portions).toContainEqual({meal_id:f.meal_id,portions:37});
 await page.getByRole('button',{name:'Тапсырыстың күшін жою · '+ref}).click();
 await page.getByLabel('Күшін жою себебі').fill('Іс-шара күні ауысты');
 await page.getByRole('button',{name:'Күшін жоюды растау',exact:true}).click();
 await expect(page.getByText('Тапсырыс күшін жойды')).toBeVisible();
 const cancelled=await list();expect(cancelled.confirmed_portions).toEqual([]);
 expect(cancelled.items.find((d:any)=>d.reference===ref)).toMatchObject({status:'cancelled',version:2,cancellation_reason:'Іс-шара күні ауысты'});
});
