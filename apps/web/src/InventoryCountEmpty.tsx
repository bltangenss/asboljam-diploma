import {useEffect,useState,type ReactNode} from 'react';
import {api,date,type Context,type Row} from './shared';
import {stockDay} from './stockCountCorrectionBasis';
import {matchesWorkspaceSource} from './workspaceSource';

/** A delayed response for a previous branch, date, cursor or identity must never label the current day. */
export function useCountedInventory(c:Context,enabled:boolean,cursor:string){
 const day=c.inventoryDate,dc=c.dataContext;
 const path=enabled&&c.branch&&stockDay(day)?'/inventory?'+new URLSearchParams({
  branch_id:c.branch,limit:'50',cursor:cursor||'0',date_from:day,date_to:day
 }):null;
 const scope=JSON.stringify([path,c.user.id,c.user.organization_id,c.user.role,dc?.source,dc?.data_origin,dc?.usage_mode,c.revision]);
 const [response,setResponse]=useState<{scope:string;data:Row|null;error:unknown}|null>(null);
 useEffect(()=>{
  if(!path)return;
  const controller=new AbortController(),session=api.csrf;
  let active=true;
  const timeout=window.setTimeout(()=>controller.abort(),30000);
  api.request<Row>(path,{signal:controller.signal}).then(data=>{
   if(active&&session===api.csrf)setResponse({scope,data,error:null});
  }).catch(error=>{if(active&&session===api.csrf)setResponse({scope,data:null,error})})
    .finally(()=>window.clearTimeout(timeout));
  return()=>{active=false;window.clearTimeout(timeout);controller.abort()};
 },[path,scope]);
 return response?.scope===scope&&path?{data:response.data,error:response.error,loading:false}:{data:null,error:null,loading:!!path};
}

type EmptyKind='missing'|'empty'|'page'|'unknown';
export function countEmptyKind(c:Context,page:Row|null,cursor:string):EmptyKind|null{
 const dc=c.dataContext;
 if(!dc||dc.branch_id!==c.branch||!matchesWorkspaceSource(dc,c))return 'unknown';
 if(!c.inventoryDate)return Array.isArray(dc.inventory_dates)&&!dc.inventory_dates.length?'missing':'unknown';
 if(!stockDay(c.inventoryDate)||!Array.isArray(page?.items)||page.branch_id!=null&&page.branch_id!==c.branch||
    page.snapshot_date!=null&&page.snapshot_date!==c.inventoryDate||
    page.data_origin!=null&&page.data_origin!==dc.data_origin||page.usage_mode!=null&&page.usage_mode!==dc.usage_mode)return 'unknown';
 if(page.items.length)return null;
 if(page.data_origin!==dc.data_origin||page.usage_mode!==dc.usage_mode)return 'unknown';
 if(cursor&&cursor!=='0')return 'page';
 return page.total===0&&page.next_cursor===null?'empty':'unknown';
}

export default function InventoryCountEmpty({c,kind,action,onFirst}:{c:Context;kind:EmptyKind;action?:ReactNode;onFirst:()=>void}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const title=kind==='missing'?w('Қалдықты санау күні әлі тіркелмеген','Ещё нет даты пересчёта'):
  kind==='empty'?w('Бұл күнге партиялар тіркелмеген','За эту дату партии не записаны'):
  kind==='page'?w('Бұл бетте партиялар жоқ','На этой странице нет партий'):
  w('Қалдық туралы дерек расталмады','Данные об остатках не подтверждены');
 return <div className="stock-count-empty" data-testid="stock-count-empty">
  <div role="status"><h3>{title}</h3>
   <p>{c.t('branch')} · {c.branchName||c.branch}{c.branchName&&c.branchName!==c.branch?' ('+c.branch+')':''}
    {stockDay(c.inventoryDate)&&<> · <time dateTime={c.inventoryDate}>{date(c.inventoryDate)}</time></>}</p>
   <p>{kind==='page'?w('Жазбаларды тексеру үшін бірінші бетке оралыңыз.','Откройте первую страницу, чтобы проверить список.'):
    kind==='unknown'?w('Нақты саналған мөлшерді осы жауаптан тексеру мүмкін болмады.','По полученным данным проверить фактическое количество партий и их остатки не удалось.'):
    w('Нақты өлшенген мөлшер енгізілгенше қалдық белгісіз. Саналған қор нөл болса, ол 0 деп көрсетіледі.',
      'Фактический остаток неизвестен, пока по партии не внесли измеренное количество. Если при пересчёте получили ноль, его указывают явно.')}</p>
  </div>
  {kind==='page'?<button type="button" className="button secondary" onClick={onFirst}>{w('Бірінші бетті ашу','Открыть первую страницу')}</button>:
   kind==='unknown'?<button type="button" className="button secondary" onClick={c.refresh}>{w('Қалдықты қайта тексеру','Проверить остатки ещё раз')}</button>:action}
 </div>;
}
