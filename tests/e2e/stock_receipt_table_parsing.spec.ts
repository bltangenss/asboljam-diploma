import {expect,test} from '@playwright/test';
import {parseReceiptTable,receiptFields} from '../../apps/web/src/stockReceiptTable';

const catalog=new Map([['0007','kg'],['OIL','L']]);
const header=receiptFields.join('\t'),day='2026-09-01';
const flour=['0007','00042','кг','01.09.2026','2,000000001','1\u202f250,10'];
const oil=['OIL','00042','л',day,'1','0'];
const table=(...rows:string[][])=>[header,...rows.map(row=>row.join('\t'))].join('\r\n');

test('receipt paste keeps text identifiers, exact quantities, free and unknown prices, including same-day expiry',()=>{
 const result=parseReceiptTable(table(flour,oil,['OIL','00043','L',day,'2','']),catalog,[],day);
 expect(result.errorCount).toBe(0);
 expect(result.lines).toEqual([
  {ingredient_id:'0007',lot_id:'00042',unit:'kg',expiry_date:day,quantity:'2.000000001',unit_cost_kzt:'1250.10'},
  {ingredient_id:'OIL',lot_id:'00042',unit:'L',expiry_date:day,quantity:'1',unit_cost_kzt:'0'},
  {ingredient_id:'OIL',lot_id:'00043',unit:'L',expiry_date:day,quantity:'2'},
 ]);
 const optional='Жарамдылық мерзімі\tКод партии\tПринятое количество\tИнгредиент коды\tЕдиница измерения\n2026-09-03\tB-7\t12\t0007\tkg';
 expect(parseReceiptTable(optional,catalog,[],day).lines).toEqual([{ingredient_id:'0007',lot_id:'B-7',unit:'kg',expiry_date:'2026-09-03',quantity:'12'}]);
});

test('receipt paste never partially imports an unknown ingredient, repeated lot, invalid price, wrong unit or expired lot',()=>{
 const existing=parseReceiptTable(table(flour),catalog,[],day).lines;
 const bad=parseReceiptTable(table(oil,flour,['XX','UNKNOWN','kg',day,'1','0'],['0007','WRONG','L','31.08.2026','1','12.999']),catalog,existing,day);
 expect(bad.lines).toEqual([]);
 expect(bad.errors).toEqual([{row:3,reason:'duplicate'},{row:4,reason:'ingredient'},
  {row:5,reason:'unit'},{row:5,reason:'date'},{row:5,reason:'price'}]);
 expect(parseReceiptTable(table(oil,oil),catalog,[],day).errors).toEqual([{row:3,reason:'duplicate'}]);
 const unknown='ingredient_id\tlot_id\tunit\texpiry_date\tquantity\tВыручка\n'+flour.join('\t');
 expect(parseReceiptTable(unknown,catalog,[],day).errors).toEqual([{row:1,reason:'columns'}]);
});

test('receipt paste enforces the document limit and exact supported numerical boundaries',()=>{
 const oversized='я'.repeat(131073);
 expect(parseReceiptTable(oversized,catalog,[],day).errors).toEqual([{row:1,reason:'limit'}]);
 const positions=Array.from({length:500},(_,i)=>['OIL',String(i),'L',day,'1','']);
 expect(parseReceiptTable(table(...positions),catalog,[],day).lines).toHaveLength(500);
 expect(parseReceiptTable(table(...positions,oil),catalog,[],day).errors).toEqual([{row:1,reason:'limit'}]);
 for(const invalid of ['1e6','12 34','-1','0','0.0000000001','1000000000000.000000001','1250.40 ₸']){
  expect(parseReceiptTable(table(['0007','Q','kg',day,invalid,'']),catalog,[],day).errors).toEqual([{row:2,reason:'quantity'}]);
 }
 expect(parseReceiptTable(table(['0007','Q','kg','31.02.2027','1','']),catalog,[],day).errors).toEqual([{row:2,reason:'date'}]);
 expect(parseReceiptTable(table(['0007','Q','kg',day,'1 000 000 000 000','']),catalog,[],day).lines[0].quantity).toBe('1000000000000');
});
