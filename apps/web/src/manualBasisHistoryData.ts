import {useEffect,useRef,useState} from 'react';
import {api,type Context,type Row} from './shared';
import {manualId} from './manualProcurementBasis';
import {matchesWorkspaceSource} from './workspaceSource';
import {supplierOfferBillionths} from './compareSupplierOffers';

export const historyLimit=20;
export const phases=['queued','running','failed','ready','approved','rejected'] as const;
type Phase=typeof phases[number];
export type ActivityCounts=Record<Phase|'unknown',number>&{complete:boolean};
export type BasisItem={id:string;name:string;actor_id:string;created_at:string;meal_count:number;total_portions:number;preview_fingerprint:string;activity:ActivityCounts};
export type ActivityItem={status:Phase;run_id:string;plan_id:string|null;plan_version:number|null;budget:string;created_at:string};
export type HistoryPage<T>={items:T[];next:string|null;partial:boolean;unknown:number};
type PageState<T>=HistoryPage<T>&{loading:boolean;error:boolean;loaded:boolean;first:string;reload:()=>void;more:()=>void};
const nonnegative=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const obj=(x:unknown):x is Row=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const time=(x:unknown)=>typeof x==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x));
const sha=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const label=(s:unknown,max:number)=>typeof s==='string'&&!!s.trim()&&s.length<=max;
function scopeMatches(value:unknown,c:Context,day:string):value is Row{
 if(!obj(value)||value.organization_id!==c.user.organization_id||value.branch_id!==c.branch||value.target_date!==day||
   !obj(value.public_context)||value.public_context.organization_id!==c.user.organization_id||value.public_context.branch_id!==c.branch||
   value.public_context.timezone!==c.dataContext?.timezone||value.public_context.currency!==c.dataContext?.currency||
   !matchesWorkspaceSource(value.public_context,c)||!Array.isArray(value.items)||value.items.length>historyLimit||typeof value.partial!=='boolean')return false;
 return value.next_cursor===null||typeof value.next_cursor==='string'&&value.next_cursor.length>0&&value.next_cursor.length<=512;
}
export function basisPage(value:unknown,c:Context,day:string):HistoryPage<BasisItem>{
 if(!scopeMatches(value,c,day))throw Error('scope');
 for(const row of value.items){
  const counts=row?.activity;
  if(!obj(row)||!manualId(row.id)||!label(row.name,120)||!label(row.actor_id,128)||!time(row.created_at)||
    !sha(row.preview_fingerprint)||!nonnegative(row.meal_count)||row.meal_count<1||row.meal_count>1000||
    !nonnegative(row.total_portions)||row.total_portions<1||row.total_portions>row.meal_count*1_000_000_000||
    !obj(counts)||typeof counts.complete!=='boolean'||!nonnegative(counts.unknown)||!phases.every(k=>nonnegative(counts[k])))throw Error('row');
 }
 return {items:value.items,next:value.next_cursor,partial:value.partial,unknown:0};
}
export function activityPage(value:unknown,c:Context,day:string,basis:string,seal:string):HistoryPage<ActivityItem>{
 if(!scopeMatches(value,c,day)||value.basis_id!==basis||value.preview_fingerprint!==seal||!nonnegative(value.unknown_count))throw Error('scope');
 for(const row of value.items){
  const amount=supplierOfferBillionths(row?.budget);
  if(!obj(row)||!phases.some(s=>s===row.status)||!manualId(row.run_id)||!time(row.created_at)||
    amount===null||amount>1_000_000_000_000_000_000n||amount%10_000_000n!==0n)throw Error('row');
  const finished=['ready','approved','rejected'].includes(row.status);
  if(finished?(!manualId(row.plan_id)||!Number.isSafeInteger(row.plan_version)||row.plan_version<1):row.plan_id!==null||row.plan_version!==null)throw Error('link');
 }
 return {items:value.items,next:value.next_cursor,partial:value.partial,unknown:value.unknown_count};
}
export function historyUrl(path:string,branch:string,day?:string,cursor?:string|null){
 const params=new URLSearchParams({branch_id:branch,limit:String(historyLimit)});
 if(day)params.set('target_date',day);if(cursor)params.set('cursor',cursor);
 return path+'?'+params;
}
export const pageMark=<T,>(page:HistoryPage<T>)=>JSON.stringify([page.items,page.next!==null,page.partial,page.unknown]);

export function useHistoryPages<T>(c:Context,path:string|null,parse:(v:unknown)=>HistoryPage<T>,keyOf:(v:T)=>string):PageState<T>{
 const [generation,setGeneration]=useState(0),[cursor,setCursor]=useState<{identity:string;value:string}|null>(null);
 const dc=c.dataContext;
 const identity=JSON.stringify([path,c.branch,c.user.organization_id,c.user.id,c.user.role,dc?.branch_id,dc?.data_origin,dc?.usage_mode,
  dc?.currency,dc?.timezone,dc?.source,dc?.business_date,api.csrf,c.online,c.revision,generation]);
 const empty:HistoryPage<T>={items:[],next:null,partial:false,unknown:0};
 const [result,setResult]=useState<{identity:string;cursor:string|null;page:HistoryPage<T>;first:string;seen:string[];keys:string[];failed:boolean}|null>(null);
 const read=useRef({parse,keyOf});read.current={parse,keyOf};
 const current=result?.identity===identity?result:null;
 // On a new scope always start at its first page; an old cursor cannot choose a page in a different branch.
 const position=cursor?.identity===identity?cursor.value:null;
 useEffect(()=>{
  if(!path||!c.online)return;
  const controller=new AbortController(),token=api.csrf;let active=true;
  const timer=window.setTimeout(()=>controller.abort(),30000);
  const requested=position?path+'&'+new URLSearchParams({cursor:position}):path;
  void api.request<Row>(requested,{signal:controller.signal}).then(raw=>{
   if(!active||api.csrf!==token)return;
   const page=read.current.parse(raw);
   const previous=position?current:null,seen=new Set(previous?.seen||[]),keys=new Set(previous?.keys||[]);
   if(position&&previous?.page.next!==position||page.next&&(seen.has(page.next)||page.next===position))throw Error('cursor');
   if(position)seen.add(position);
   for(const row of page.items){const key=read.current.keyOf(row);if(keys.has(key))throw Error('duplicate');keys.add(key)}
   const first=previous?.first??pageMark(page);
   setResult({identity,cursor:position,page:{items:[...(previous?.page.items??[]),...page.items],next:page.next,
    partial:!!previous?.page.partial||page.partial,unknown:(previous?.page.unknown??0)+page.unknown},first,seen:[...seen],keys:[...keys],failed:false});
  }).catch(()=>{if(active&&api.csrf===token)setResult({identity,cursor:position,page:current?.page||empty,first:current?.first||'',
    seen:current?.seen||[],keys:current?.keys||[],failed:true})}).finally(()=>window.clearTimeout(timer));
  return()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[identity,position]);
 const ready=!!current&&current.cursor===position&&!current.failed;
 return {...(current?.page||empty),loading:!!path&&c.online&&!ready&&!current?.failed,
  error:!!path&&(!c.online||!!current?.failed),loaded:ready,first:current?.first||'',
  reload:()=>{setCursor(null);setGeneration(v=>v+1)},more:()=>{if(ready&&current.page.next)setCursor({identity,value:current.page.next})}};
}
