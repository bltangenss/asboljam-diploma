import type {Context} from './shared';
import type {OfferPriceBasis} from './supplierOfferPriceBasis';
import type {StockCountBasis} from './stockCountCorrectionBasis';
import {useLayoutEffect,useRef,useState} from 'react';

export type ManualImportControl = {dirty: () => boolean; discard: () => void; saved: () => void};
export type ManualCorrectionBasis=OfferPriceBasis|StockCountBasis;
export type ManualImportProps = {
  c: Context;
  disabled: boolean;
  confirmed: boolean;
  onInvalidate: () => void;
  onPreview: (csv: string,basis?:ManualCorrectionBasis) => Promise<void>;
  reason?:string;
  onControl: (control: ManualImportControl) => void;
  onNew: () => void;
};

export function importDecimal(value: string) {
  if (!/^\d+(?:[.,]\d{1,9})?$/.test(value) || value.length > 32) return null;
  const canonical = value.replace(',', '.');
  const [whole, fraction = ''] = canonical.split('.');
  const digits = whole.replace(/^0+(?=\d)/, '');
  if (digits.length > 13 || digits.length === 13 &&
      (digits > '1000000000000' || digits === '1000000000000' && /[1-9]/.test(fraction))) return null;
  return canonical;
}

export const catalogId=/^[A-Za-z0-9_-]{1,64}$/;
export function importCount(value:string){
 const digits=value.trim().replace(/^0+(?=\d)/,'');
 return /^\d{1,10}$/.test(digits)&&(digits.length<10||digits<='1000000000')?digits:null;
}

export function catalogSourceKnown(c:Context){
 const dc=c.dataContext,source=dc?.source;
 return Boolean(dc&&dc.branch_id===c.branch&&
  (dc.data_origin==='SYNTHETIC'&&dc.usage_mode==='DEMO'&&source===null||
   dc.data_origin==='REAL'&&source?.branch_id===c.branch&&!!source.source_id&&!!source.mapping_version&&
    (dc.usage_mode==='TEST'&&source.purpose==='test_fixture'||dc.usage_mode==='PILOT'&&source.purpose==='pilot')));
}
export function manualCatalogAllowed(c:Context){
 return c.user?.role==='admin'&&c.dataContext?.operations_enabled===true&&catalogSourceKnown(c);
}

export function useManualRow<T>(empty:()=>T,{onControl,onInvalidate}:ManualImportProps){
 const [row,setRow]=useState<T>(empty),dirty=useRef(false);
 useLayoutEffect(()=>{
  onControl({dirty:()=>dirty.current,saved:()=>{dirty.current=false},discard:()=>{dirty.current=false;setRow(empty())}});
  return ()=>onControl({dirty:()=>false,saved:()=>{},discard:()=>{}});
 },[onControl,empty]);
 function edit(fields:Partial<T>){dirty.current=true;onInvalidate();setRow(current=>({...current,...fields}))}
 return {row,edit,setRow};
}
