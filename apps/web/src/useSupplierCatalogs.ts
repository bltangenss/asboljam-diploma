import {useLayoutEffect,useState} from 'react';
import {api,type Context,type Row} from './shared';
import {supplierCatalog} from './supplierOfferCatalog';

type Catalog={key:string;checkedAt:string;suppliers:Row[];ingredients:Row[]}|{key:string;failed:true};
export function useSupplierCatalogs(c:Context,enabled:boolean){
 const [attempt,setAttempt]=useState(0),[response,setResponse]=useState<Catalog|null>(null);
 const dc=c.dataContext;
 const scope=JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,dc?.data_origin,dc?.usage_mode,dc?.source,c.revision,c.online,enabled,attempt]);
 useLayoutEffect(()=>{
  setResponse(null);
  if(!enabled||!c.online)return;
  const controller=new AbortController(),session=api.csrf;
  const timer=window.setTimeout(()=>controller.abort(),30000);
  let active=true;
  void Promise.all([supplierCatalog('suppliers',c,controller.signal),supplierCatalog('ingredients',c,controller.signal)])
   .then(([suppliers,ingredients])=>{if(active)setResponse(session===api.csrf?{key:scope,checkedAt:new Date().toISOString(),suppliers,ingredients}:{key:scope,failed:true})})
   .catch(()=>{if(active)setResponse({key:scope,failed:true});controller.abort()})
   .finally(()=>window.clearTimeout(timer));
  return ()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[scope]);
 const result=response?.key===scope?response:null;
 return {catalog:result&&'suppliers' in result?result:null,failed:result!==null&&'failed' in result,retry:()=>setAttempt(v=>v+1)};
}
