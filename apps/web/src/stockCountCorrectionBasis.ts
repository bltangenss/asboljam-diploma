import {catalogId,catalogSourceKnown} from './manualImport';
import {supplierOfferBillionths} from './compareSupplierOffers';
import {receiptAmount} from './receiptDecimals';
import {matchesWorkspaceSource} from './workspaceSource';
import type {Context,ImportBatchView,ImportReceipt,Row} from './shared';

const fields=['branch_id','ingredient_id','lot_id','snapshot_date','expiry_date','on_hand_qty','unit','data_origin'] as const;
export type CountLot=Record<typeof fields[number],string>;
export type StockCountBasis={old:CountLot;nextQuantity:string};

export function stockDay(day:unknown):day is string{
 if(typeof day!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(day))return false;
 const stamp=Date.parse(day+'T00:00:00Z');
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===day;
}
export function countCorrectionAllowed(c:Context){
 return !c.workspaceBlocked&&['admin','manager','warehouse'].includes(c.user?.role)&&c.dataContext?.operations_enabled===true&&catalogSourceKnown(c);
}
export function countedDay(c:Context,day:string){
 const dc=c.dataContext;
 return Boolean(dc&&stockDay(day)&&Array.isArray(dc.inventory_dates)&&dc.inventory_dates.includes(day)&&
  (dc.data_origin==='SYNTHETIC'?day==='2026-01-01':stockDay(dc.business_date)&&day<=dc.business_date));
}
export function lotQuantity(value:unknown){
 const scaled=supplierOfferBillionths(value);
 return scaled===null?null:receiptAmount(scaled);
}
export function countLot(row:Row|null|undefined,branch:string,day:string,origin:string|null|undefined):CountLot|null{
 if(!row||!catalogId.test(branch)||row.branch_id!==branch||!stockDay(day)||row.snapshot_date!==day||
  typeof row.ingredient_id!=='string'||!catalogId.test(row.ingredient_id)||typeof row.lot_id!=='string'||!catalogId.test(row.lot_id)||
  !stockDay(row.expiry_date)||!['kg','L'].includes(row.unit)||!['REAL','SYNTHETIC'].includes(row.data_origin)||row.data_origin!==origin)return null;
 const quantity=lotQuantity(row.on_hand_qty);
 return quantity===null?null:{branch_id:branch,ingredient_id:row.ingredient_id,lot_id:row.lot_id,snapshot_date:day,
  expiry_date:row.expiry_date,on_hand_qty:quantity,unit:row.unit,data_origin:row.data_origin};
}
export const lotPair=(ingredient:string,lot:string)=>JSON.stringify([ingredient,lot]);
export function correctionCsv({old,nextQuantity}:StockCountBasis){
 return fields.join(',')+'\n'+fields.map(key=>key==='on_hand_qty'?nextQuantity:old[key]).join(',')+'\n';
}
export function matchesCountPreview(batch:ImportBatchView,basis:StockCountBasis,c:Context,reason:string,sourceId:string,mapping:string){
 const {old,nextQuantity}=basis,source=batch.source as Row|undefined,change=batch.changes?.[0];
 if(!countCorrectionAllowed(c)||!countedDay(c,old.snapshot_date)||!source||source.source_id!==sourceId||source.mapping_version!==mapping||
  source.currency!==c.dataContext?.currency||source.timezone!==c.dataContext?.timezone||
  !matchesWorkspaceSource({data_origin:source.data_origin,usage_mode:source.usage_mode,source:source.source_contract},c)||
  !batch.id||(batch as Row).actor_id!==c.user.id||batch.kind!=='inventory_lots'||batch.mode!=='correction'||batch.valid!==true||
  !['preview','committed'].includes(batch.status||'')||batch.can_commit!==(batch.status==='preview')||
  batch.reason!==reason||batch.row_count!==1||batch.scan_complete!==true||batch.validation_complete!==true||batch.errors?.length!==0||
  batch.period?.from!==old.snapshot_date||batch.period?.to!==old.snapshot_date||batch.branch_ids?.length!==1||batch.branch_ids[0]!==c.branch||
  batch.changes?.length!==1||batch.preview?.length!==1||!change||change.operation!=='update'||
  change.key!==JSON.stringify([c.branch,old.ingredient_id,old.lot_id,old.snapshot_date])||
  batch.counts?.updated!==1||batch.counts.new!==0||batch.counts.unchanged!==0||batch.counts.conflicting!==0||
  nextQuantity===old.on_hand_qty||lotQuantity(nextQuantity)!==nextQuantity)return false;
 const verify=(r:Row|null)=>countLot(r,c.branch,old.snapshot_date,c.dataContext?.data_origin);
 // These are raw operational rows. A quantity-only form cannot drop an unfamiliar stored field.
 const known=new Set<string>(fields);
 if([change.before,change.after,batch.preview[0]].some(r=>!r||Object.keys(r).some(key=>!known.has(key))))return false;
 const before=verify(change.before),after=verify(change.after),parsed=verify(batch.preview[0]);
 return Boolean(before&&after&&parsed&&fields.every(k=>before[k]===old[k]&&after[k]===(k==='on_hand_qty'?nextQuantity:old[k])&&parsed[k]===after[k]));
}
export function matchesCountReceipt(batch:ImportBatchView,receipt:ImportReceipt|null|undefined){
 return receipt?.id===batch.id&&receipt.status==='committed'&&receipt.row_count===1&&receipt.updated_rows===1&&
  receipt.inserted_rows===0&&receipt.unchanged_rows===0;
}
