import {expect,test,type Page} from '@playwright/test';
import path from 'node:path';
import {fixture,install,origin} from './stockLedgerFixture';

const base={branch_id:'B-1',snapshot_date:'2026-01-01',expiry_date:'2026-01-05',data_origin:'SYNTHETIC'};
// /inventory exposes the operational row's natural key. A supplier can label milk and flour with the same lot code.
const rows=[
 {...base,ingredient_id:'0007',ingredient_name:'Flour',lot_id:'LOT-01',on_hand_qty:'10',unit:'kg'},
 {...base,ingredient_id:'0008',ingredient_name:'Milk',lot_id:'LOT-01',on_hand_qty:'0.25',unit:'L'},
 {...base,ingredient_id:'0009',ingredient_name:'Salt',lot_id:'TAIL',on_hand_qty:'3',unit:'kg'}
];
async function openTable(page:Page){
 const state=fixture('warehouse'),duplicates:string[]=[];
 page.on('console',message=>{if(message.text().includes('same key'))duplicates.push(message.text())});
 await page.addInitScript(()=>{localStorage.setItem('asboljam-language','ru');localStorage.setItem('asboljam-stock-view','table')});
 await install(page,state,async(route,r)=>{
  if(r.path!=='/inventory')return false;
  await route.fulfill({json:{...origin,items:rows,total:3,next_cursor:null}});return true;
 });
 await page.goto('/inventory?task=balance');
 const table=page.locator('.stock-shelf table');await expect(table.locator('tbody tr')).toHaveCount(3);
 return {table,duplicates};
}

test('inventory shows both same-code lots with the correct quantity and correction link for each ingredient',async({page})=>{
 const {table,duplicates}=await openTable(page);
 for(const item of rows){
  const line=table.getByRole('row').filter({has:page.getByRole('cell',{name:item.ingredient_name,exact:true})});
  await expect(line.getByRole('cell',{name:item.on_hand_qty,exact:true})).toBeVisible();
  await expect(line.getByRole('cell',{name:item.unit,exact:true})).toBeVisible();
  const link=line.getByRole('link',{name:'Исправить количество · '+item.ingredient_id+' · '+item.lot_id,exact:true});
  const query=new URL((await link.getAttribute('href'))!,page.url()).searchParams;
  expect([query.get('count_branch'),query.get('ingredient_id'),query.get('lot_id'),query.get('count_date')]).toEqual(
   [item.branch_id,item.ingredient_id,item.lot_id,item.snapshot_date]);
 }
 expect(duplicates).toEqual([]);
});

test('a shared Table removes the old row and its link after reordering lots, and still prioritizes document IDs',async({page})=>{
 const {duplicates}=await openTable(page);
 const moduleUrl='/@fs/'+path.join(__dirname,'fixtures','stockTableHarness.tsx').replaceAll('\\','/');
 const render=await page.evaluateHandle(async url=>{
  const {mountStockTable}=await import(url);
  const host=document.createElement('section');host.id='stock-table-refresh-test';document.body.append(host);
  return mountStockTable(host) as (items:Record<string,unknown>[])=>void;
 },moduleUrl);
 const table=page.locator('#stock-table-refresh-test table'),ids=table.locator('tbody tr td:first-child');
 await render.evaluate((show,items)=>show(items),rows);await expect(ids).toHaveText(['0007','0008','0009']);
 await render.evaluate((show,items)=>show(items),[rows[2],rows[1]]);
 await expect(ids).toHaveText(['0009','0008']);await expect(table.getByRole('link',{name:'Edit 0007',exact:true})).toHaveCount(0);
 await expect(table.getByRole('link',{name:'Edit 0008',exact:true})).toHaveAttribute('href','?item=0008');

 // Multiple documents may reference the same counted lot. A document ID remains its primary identity.
 const docs=['first','second','last'].map(id=>({...rows[0],id}));
 await render.evaluate((show,items)=>show(items),docs);
 await expect(table.getByRole('link')).toHaveText(['Edit first','Edit second','Edit last']);
 await render.evaluate((show,items)=>show(items),[docs[2],docs[1]]);
 await expect(table.getByRole('link')).toHaveText(['Edit last','Edit second']);expect(duplicates).toEqual([]);
});
