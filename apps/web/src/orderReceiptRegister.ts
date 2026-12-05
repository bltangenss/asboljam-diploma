import {type Context,type Row,shiftDate} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import type {ReceiptOrder} from './StockOrderFulfillment';

export type Decision='stopped'|'resumed';
export type Expectation={state:'unmarked'|Decision;version:number;actor_id:string|null;recorded_at:string|null;business_date:string|null;reason:string|null};
const nonEmpty=(v:unknown)=>typeof v==='string'&&!!v.trim();
export const validDay=(v:unknown):v is string=>typeof v==='string'&&v.length===10&&shiftDate(v,0)===v;
export const validReason=(v:unknown)=>typeof v==='string'&&[...v.trim()].length>=3&&[...v].length<=1000;

export function readExpectation(value:unknown,asOf:string):Expectation|null{
 if(!value||typeof value!=='object')return null;
 const e=value as Expectation;
 if(e.state==='unmarked')return e.version===0&&[e.actor_id,e.reason,e.recorded_at,e.business_date].every(v=>v===null)?e:null;
 if((e.state!=='stopped'&&e.state!=='resumed')||!Number.isSafeInteger(e.version)||e.version<1||!nonEmpty(e.actor_id)||
    !validDay(e.business_date)||e.business_date>asOf||!validReason(e.reason)||
    typeof e.recorded_at!=='string'||!Number.isFinite(Date.parse(e.recorded_at)))return null;
 return e;
}

export type ReceiptStatus='no_linked_receipts'|'partial'|'covered';
type Item=ReceiptOrder&{
 status:ReceiptStatus;active_receipt_count:number;reversed_receipt_count:number;ordered_line_count:number;
 open_line_count:number;extra_line_count:number;remaining:{kg:string;L:string};
 expectation:Expectation|null;
};
type Coverage={complete:boolean;limit_reached:boolean;unverified_plans:number;unverified_orders:number};
type Register={items:Item[];coverage:Coverage};
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const textId=(v:unknown)=>typeof v==='string'&&v.trim().length>0;
const quantity=(v:unknown)=>typeof v==='string'&&v.length<=48&&/^\d+(?:\.\d{1,9})?$/.test(v);

export function readOrderRegister(data:Row|null,c:Context,asOf:string,days:number):Register|null{
 if(!data||data.branch_id!==c.branch||data.as_of!==asOf||data.days!==days||data.date_from!==shiftDate(asOf,1-days)||
  !data.public_context||!matchesWorkspaceSource(data.public_context,c)||data.public_context.currency!=='KZT'||
  data.public_context.timezone!==c.dataContext?.timezone||!Array.isArray(data.items))return null;
 const coverage=data.coverage;
 if(!coverage||typeof coverage.complete!=='boolean'||typeof coverage.limit_reached!=='boolean'||
  !count(coverage.unverified_plans)||!count(coverage.unverified_orders)||
  (coverage.complete&&(coverage.limit_reached||coverage.unverified_plans>0||coverage.unverified_orders>0)))return null;
 const keys=new Set<string>();
 for(const row of data.items){
  if(!row||!textId(row.plan_id)||!textId(row.supplier_id)||!textId(row.supplier_name)||!count(row.plan_version)||row.plan_version<1||
   !textId(row.target_date)||shiftDate(row.target_date,0)!==row.target_date||row.target_date<data.date_from||row.target_date>asOf||
   ![row.ordered_line_count,row.open_line_count,row.extra_line_count,row.reversed_receipt_count,row.active_receipt_count].every(count)||
   row.ordered_line_count<1||row.open_line_count>row.ordered_line_count||!quantity(row.remaining?.kg)||!quantity(row.remaining?.L))return null;
  const hasRemainder=/[1-9]/.test(row.remaining.kg)||/[1-9]/.test(row.remaining.L);
  const expectedStatus=row.active_receipt_count===0?'no_linked_receipts':hasRemainder?'partial':'covered';
  if(hasRemainder!==(row.open_line_count>0)||row.status!==expectedStatus||
   (row.active_receipt_count===0&&(row.open_line_count!==row.ordered_line_count||row.extra_line_count!==0)))return null;
  const key=JSON.stringify([row.plan_id,row.plan_version,row.supplier_id]);
  if(keys.has(key))return null;
  keys.add(key);
 }
 return {items:data.items.map((row:Item)=>{
  const e=readExpectation(row.expectation,asOf);
  return {...row,expectation:e?.business_date&&e.business_date<row.target_date?null:e};
 }),coverage};
}
