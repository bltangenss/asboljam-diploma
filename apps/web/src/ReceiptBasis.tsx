import {stockText} from './stockCopy';
import type {Lang} from './shared';

export function receiptNumber(row:{supplier_invoice_number?:string|null;source_reference?:string|null}){
 return row.supplier_invoice_number??row.source_reference;
}

export function receiptBasisLabel(value:unknown,lang:Lang){
 const s=stockText(lang);
 if(value==='external_invoice'||value==='internal_market_record')return s(value);
 return value==null||value==='unspecified'?s('receiptBasisUnknown'):s('unknown');
}

export function ReceiptBasisField({lang,value,onChange,filter=false}:{lang:Lang;value:string;onChange:(v:string)=>void;filter?:boolean}){
 const s=stockText(lang);
 return <label>{s('receiptBasis')}<select value={value} onChange={e=>onChange(e.target.value)}>
  <option value="">{s(filter?'allReceiptBases':'chooseReceiptBasis')}</option>
  <option value="external_invoice">{s('external_invoice')}</option>
  <option value="internal_market_record">{s('internal_market_record')}</option>
  {filter&&<option value="unspecified">{s('receiptBasisUnknown')}</option>}
 </select></label>;
}
