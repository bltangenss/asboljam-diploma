import {useEffect,useState} from 'react';
import {api,type Context,type Row} from './shared';

// Hide a previous branch/account immediately, before the replacement effect runs.
export function useWorkdayData(c:Context,path:string|null,revision=0,timeoutMs?:number){
 const scope=JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,path,c.revision,revision,timeoutMs]);
 const [state,setState]=useState<{scope:string;data:Row|null;error:any;loading:boolean}>({scope:'',data:null,error:null,loading:!!path});
 useEffect(()=>{
  let active=true;const controller=new AbortController();
  setState({scope,data:null,error:null,loading:!!path});
  const timer=path&&timeoutMs?window.setTimeout(()=>controller.abort(),timeoutMs):undefined;
  if(path)void api.request<Row>(path,{signal:controller.signal})
   .then(data=>{if(active)setState({scope,data,error:null,loading:false})})
   .catch(error=>{if(active)setState({scope,data:null,error,loading:false})})
   .finally(()=>window.clearTimeout(timer));
  return()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[scope,path,timeoutMs]);
 return state.scope===scope?state:{scope,data:null,error:null,loading:!!path};
}
