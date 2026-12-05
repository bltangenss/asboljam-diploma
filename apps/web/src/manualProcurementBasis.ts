import type {Context,Row} from './shared';
import {catalogId} from './manualImport';
import {matchesWorkspaceSource} from './workspaceSource';
import {stockDay} from './stockCountCorrectionBasis';
import {supplierOfferBillionths} from './compareSupplierOffers';

export type ManualPortion={meal_id:string;portions:number};
export type ManualBasisInput={branch_id:string;target_date:string;name:string;reason:string;portions:ManualPortion[]};
export type ManualBasis={
 organization_id:string;branch_id:string;target_date:string;name:string;reason:string;preview_fingerprint:string;
 demand_basis:'manual_portions';portions:(ManualPortion&{meal_name:string})[];
 requirements:{ingredient_id:string;ingredient_name:string;unit:'kg'|'L';gross_required:string}[];
 recipe_evidence:{versions:Record<string,string>};public_context:Row;
};
export type SavedManualBasis=ManualBasis&{id:string;version:'manual-basis-v1';actor_id:string;created_at:string};
export type ManualBasisView=SavedManualBasis&{input_freshness:'unchanged'|'changed'|'unknown'};
const SHA=/^[a-f0-9]{64}$/;
const obj=(x:unknown):x is Row=>x!==null&&typeof x==='object'&&!Array.isArray(x);
export const manualId=(x:unknown):x is string=>typeof x==='string'&&catalogId.test(x);
const label=(x:unknown,max:number,min=1):x is string=>typeof x==='string'&&x.trim().length>=min&&x.length<=max;
const positive=(x:unknown)=>(supplierOfferBillionths(x)??0n)>0n;
export function manualTarget(c:Context):string|null{
 const dc=c.dataContext;
 if(!dc||!c.user?.organization_id||!manualId(c.branch)||dc.branch_id!==c.branch||c.workspaceBlocked||!dc.operations_enabled||
    !matchesWorkspaceSource(dc,c))return null;
 return dc.mode==='synthetic_fixed'&&dc.target_date==='2026-01-01'?'2026-01-01':
   dc.mode==='real_business'&&stockDay(dc.business_date)?dc.business_date:null;
}

export function manualPreview(value:unknown,c:Context,day:string,input?:ManualBasisInput):value is ManualBasis{
 if(!obj(value)||value.organization_id!==c.user.organization_id||value.branch_id!==c.branch||!stockDay(day)||
    value.target_date!==day||value.demand_basis!=='manual_portions'||!label(value.name,120)||!label(value.reason,1000,3)||
    !label(value.preview_fingerprint,64,64)||!SHA.test(value.preview_fingerprint))return false;
 const ctx=value.public_context;
 if(!obj(ctx)||ctx.version!=='manual-procurement-v1'||ctx.manual_kind!=='manual_portions'||ctx.date_policy!=='manual_target'||
   ctx.organization_id!==c.user.organization_id||ctx.branch_id!==c.branch||ctx.target_date!==day||ctx.inventory_snapshot_date!==day||
   ctx.currency!==c.dataContext?.currency||ctx.timezone!==c.dataContext?.timezone||!matchesWorkspaceSource(ctx,c))return false;
 if(input&&(value.name!==input.name||value.reason!==input.reason||input.branch_id!==c.branch||input.target_date!==day))return false;
 const rows=value.portions,needs=value.requirements,evidence=value.recipe_evidence,versions=evidence?.versions;
 if(!Array.isArray(rows)||!rows.length||rows.length>1000||!Array.isArray(needs)||!needs.length||!obj(versions)||
    evidence.version!=='recipe-stock-v1'||evidence.rounding!=='ceil_9_decimal_places_after_ingredient_aggregation'||
    typeof evidence.dated_fingerprint!=='string'||!SHA.test(evidence.dated_fingerprint)||!Array.isArray(evidence.rows))return false;
 const requested=input?new Map(input.portions.map(row=>[row.meal_id,row.portions])):undefined;
 const selected=new Map<string,number>(),ingredients=new Map<string,string>();
 if((requested&&requested.size!==rows.length)||Object.keys(versions).length!==rows.length)return false;
 for(const row of rows){
  if(!obj(row)||!manualId(row.meal_id)||selected.has(row.meal_id)||!label(row.meal_name,1000)||
    !Number.isSafeInteger(row.portions)||row.portions<0||row.portions>1_000_000_000||
    !Object.hasOwn(versions,row.meal_id)||!label(versions[row.meal_id],255)||requested&&requested.get(row.meal_id)!==row.portions)return false;
  selected.set(row.meal_id,row.portions);
 }
 for(const row of needs){
  if(!obj(row)||!manualId(row.ingredient_id)||ingredients.has(row.ingredient_id)||!label(row.ingredient_name,1000)||
    !['kg','L'].includes(row.unit)||!positive(row.gross_required))return false;
  ingredients.set(row.ingredient_id,row.unit);
 }
 const pairs=new Set<string>(),measuredMeals=new Set<string>(),measuredIngredients=new Set<string>();
 for(const row of evidence.rows){
  if(!obj(row)||!manualId(row.meal_id)||!manualId(row.ingredient_id)||!selected.has(row.meal_id)||row.portions<=0||
    selected.get(row.meal_id)!==row.portions||versions[row.meal_id]!==row.recipe_version||
    !ingredients.has(row.ingredient_id)||ingredients.get(row.ingredient_id)!==row.unit||
    !positive(row.net_qty_per_portion)||!positive(row.yield_factor)||(supplierOfferBillionths(row.yield_factor)??0n)>1_000_000_000n)return false;
  const key=row.meal_id+'\0'+row.ingredient_id;
  if(pairs.has(key))return false;
  pairs.add(key);measuredMeals.add(row.meal_id);measuredIngredients.add(row.ingredient_id);
 }
 return measuredIngredients.size===ingredients.size&&[...selected].every(([meal,n])=>n===0||measuredMeals.has(meal));
}

export function savedManualBasis(value:unknown,c:Context,id:unknown,day:string):value is SavedManualBasis{
 if(!obj(value)||!manualId(id)||value.id!==id||value.version!=='manual-basis-v1'||
   !label(value.actor_id,128)||typeof value.created_at!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/.test(value.created_at)||
   !Number.isFinite(Date.parse(value.created_at)))return false;
 return value.created_at===value.public_context?.as_of_utc&&
  (value.public_context?.data_origin!=='REAL'||value.public_context.as_of_date===day)&&manualPreview(value,c,day);
}

export function validManualBudget(value:string){
 if(!/^\d{1,10}(?:\.\d{1,2})?$/.test(value))return false;
 const [units,part='']=value.split('.');
 return BigInt(units)*100n+BigInt(part.padEnd(2,'0'))<=100_000_000_000n;
}
