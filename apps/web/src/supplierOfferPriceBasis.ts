import {supplierOfferBillionths} from './compareSupplierOffers';
import {receiptAmount} from './receiptDecimals';
import type {Context,ImportBatchView,ImportReceipt,Row,WorkspaceDataContext} from './shared';

const fields=['supplier_id','ingredient_id','pack_qty','unit_cost_kzt','min_packs','max_packs','lead_time_days','data_origin'] as const;
type PriceRow=Record<typeof fields[number],string>;
export type OfferPriceBasis={old:PriceRow;nextPrice:string};

export function verifiedPriceRow(row:Row|null|undefined,supplier:string,ingredient:string,origin:string):PriceRow|null{
 if(!row||row.supplier_id!==supplier||row.ingredient_id!==ingredient||row.data_origin!==origin)return null;
 const qty=supplierOfferBillionths(row.pack_qty),price=supplierOfferBillionths(row.unit_cost_kzt);
 if(qty===null||qty<=0n||price===null)return null;
 const {min_packs:min,max_packs:max,lead_time_days:lead}=row;
 if(![min,max,lead].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=1e9)||min>max)return null;
 return {supplier_id:supplier,ingredient_id:ingredient,pack_qty:receiptAmount(qty),unit_cost_kzt:receiptAmount(price),
  min_packs:String(min),max_packs:String(max),lead_time_days:String(lead),data_origin:origin};
}
export function priceCsv({old,nextPrice}:OfferPriceBasis){
 return fields.join(',')+'\n'+fields.map(field=>field==='unit_cost_kzt'?nextPrice:old[field]).join(',')+'\n';
}
export function matchesPricePreview(batch:ImportBatchView,basis:OfferPriceBasis,c:Context,reason:string,sourceCode:string,mapping:string){
 const source=batch.source as (NonNullable<ImportBatchView['source']>&{usage_mode?:string;source_contract?:WorkspaceDataContext['source']})|undefined;
 const dc=c.dataContext,active=dc?.source,saved=source?.source_contract;
 if(!dc||dc.branch_id!==c.branch||!source||source.data_origin!==dc.data_origin||source.usage_mode!==dc.usage_mode||
  source.source_id!==sourceCode||source.mapping_version!==mapping)return false;
 if(active?(!saved||active.branch_id!==c.branch||saved.branch_id!==active.branch_id||saved.source_id!==active.source_id||
   saved.mapping_version!==active.mapping_version||saved.version!==active.version||saved.purpose!==active.purpose):saved!==null)return false;
 if(!batch.id||batch.kind!=='supplier_offers'||batch.mode!=='correction'||batch.valid!==true||!['preview','committed'].includes(batch.status||'')||
  batch.reason!==reason||batch.row_count!==1||batch.scan_complete!==true||batch.validation_complete!==true||
  batch.errors?.length!==0||batch.changes?.length!==1||batch.preview?.length!==1)return false;
 const change=batch.changes[0],{old,nextPrice}=basis;
 const canonical=(row:Row|null)=>verifiedPriceRow(row,old.supplier_id,old.ingredient_id,old.data_origin);
 const before=canonical(change.before),after=canonical(change.after),parsed=canonical(batch.preview[0]);
 const noChange=nextPrice===old.unit_cost_kzt;
 if(!before||!after||!parsed||change.key!==JSON.stringify([old.supplier_id,old.ingredient_id])||
  change.operation!==(noChange?'unchanged':'update')||batch.counts?.new!==0||batch.counts.updated!==(noChange?0:1)||
  batch.counts.unchanged!==(noChange?1:0))return false;
 return fields.every(field=>before[field]===old[field]&&after[field]===(field==='unit_cost_kzt'?nextPrice:old[field])&&parsed[field]===after[field]);
}
export function matchesPriceReceipt(batch:ImportBatchView,receipt:ImportReceipt|null|undefined){
 return receipt?.id===batch.id&&receipt.status==='committed'&&receipt.row_count===1&&receipt.inserted_rows===0&&
  receipt.updated_rows===batch.counts?.updated&&receipt.unchanged_rows===batch.counts?.unchanged;
}
