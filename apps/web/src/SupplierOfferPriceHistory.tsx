import {useEffect,useRef,useState} from 'react';
import type {Context,Row} from './shared';
import {catalogId,catalogSourceKnown} from './manualImport';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import {supplierOfferBillionths} from './compareSupplierOffers';

export type OfferHistoryPair={supplierId:string;supplierName:string;ingredientId:string;ingredientName:string;unit:string;price:string};
type Props={c:Context;pair:OfferHistoryPair;onClose:()=>void};
type Cursor={before:number;head:number;expectedPrice:string};
const size=10;
const amount=supplierOfferBillionths;
const pos=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
function validPage(data:Row|null,c:Context,p:OfferHistoryPair,cursor:Cursor|undefined){
 if(!data||data.branch_id!==c.branch||data.supplier_id!==p.supplierId||data.ingredient_id!==p.ingredientId||
  data.public_context?.organization_id!==c.user.organization_id||data.public_context.branch_id!==c.branch||
  !matchesWorkspaceSource(data.public_context,c)||!Array.isArray(data.items)||data.items.length>size)return false;
 const {items,history_start:start,head_revision:head,next_before_revision:next}=data;
 if(start==='unverified')return !cursor&&head===null&&data.current_unit_cost_kzt===null&&data.unit===null&&!items.length&&next===null;
 if(data.unit!==p.unit||amount(data.current_unit_cost_kzt)===null)return false;
 if(start==='no_recorded_revision')return !cursor&&head===0&&!items.length&&next===null;
 if(!['recorded_creation','previous_price_undated'].includes(start)||!pos(head)||cursor&&head!==cursor.head)return false;
 const first=cursor?cursor.before-1:head;
 if(items.length!==Math.min(first,size)||amount(items[0]?.unit_cost_kzt)!==amount(cursor?cursor.expectedPrice:data.current_unit_cost_kzt))return false;
 for(const [i,row] of items.entries()){
  if(!row||row.revision!==first-i||typeof row.actor_id!=='string'||!row.actor_id.trim()||typeof row.recorded_at!=='string'||
   !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.recorded_at)||!Number.isFinite(Date.parse(row.recorded_at))||amount(row.unit_cost_kzt)===null)return false;
  if(i&&amount(items[i-1].previous_unit_cost_kzt)!==amount(row.unit_cost_kzt))return false;
  if(row.kind==='created'){
   if(row.revision!==1||start!=='recorded_creation'||row.reason!==null||row.previous_unit_cost_kzt!==null)return false;
  }else if(row.kind!=='price_changed'||typeof row.reason!=='string'||row.reason.trim().length<3||
   amount(row.previous_unit_cost_kzt)===null||amount(row.previous_unit_cost_kzt)===amount(row.unit_cost_kzt)||
   row.revision===1&&start!=='previous_price_undated')return false;
 }
 const last=items.at(-1)!.revision;
 return last>1?next===last:next===null;
}

function recordedTime(value:string,c:Context){
 const zone=c.dataContext?.timezone;
 if(zone)try{return new Date(value).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone})+' ('+zone+')'}catch{/* Use the offset in the original timestamp. */}
 return value;
}

export default function SupplierOfferPriceHistory(props:Props){
 const {c,pair}=props;
 if(!['admin','manager','analyst'].includes(c.user?.role)||!catalogSourceKnown(c)||!catalogId.test(pair.supplierId)||
  !catalogId.test(pair.ingredientId)||!['kg','L'].includes(pair.unit)||amount(pair.price)===null)return null;
 return <History key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.source,
  c.dataContext?.usage_mode,c.revision,pair.supplierId,pair.ingredientId,pair.unit,pair.price])} {...props}/>;
}

function History({c,pair:p,onClose}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [pages,setPages]=useState<Cursor[]>([]),[attempt,setAttempt]=useState(0);
 const heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus()},[]);
 const cursor=pages.at(-1);
 const params=new URLSearchParams({branch_id:c.branch,supplier_id:p.supplierId,ingredient_id:p.ingredientId,limit:String(size)});
 if(cursor){params.set('before_revision',String(cursor.before));params.set('head_revision',String(cursor.head))}
 const state=useWorkdayData(c,c.online?'/supplier_offers/price-history?'+params:null,attempt,30000);
 const page=state.data,valid=validPage(page,c,p,cursor);
 function restart(){setPages([]);setAttempt(n=>n+1)}
 const title=w('Ұсыныс бағасының тарихы','История цены предложения');
 return <section className="reservation-card" aria-label={title}>
  <h3 ref={heading} tabIndex={-1}>{title}</h3><p>{p.supplierName} · {p.supplierId} / {p.ingredientName} · {p.ingredientId}</p>
  <p className="muted">{w('Ұйым анықтамалығы','Справочник организации')} · {c.branchName||c.branch} · {c.dataContext?.data_origin} / {c.dataContext?.usage_mode}
   {c.dataContext?.source&&' · '+c.dataContext.source.source_id}</p>
  {!c.online?<p role="status">{w('Баға тарихын жүктеу үшін желіге қосылыңыз.','Для загрузки истории цены подключитесь к сети.')}</p>:
   state.loading?<p role="status">{c.t('loading')}</p>:
   !valid||!page?<div className="alert warning" role="status"><p>{c.t('error_'+(['OFFER_NOT_FOUND','OFFER_HISTORY_CHANGED','OFFER_HISTORY_CURSOR_INVALID'].includes(state.error?.code)?
    state.error.code:'OFFER_HISTORY_UNVERIFIED'))}</p>
    <button type="button" className="text-button" onClick={restart}>{w('Тарихты жаңарту','Обновить историю')}</button></div>:
   page.history_start==='unverified'?<p className="alert warning" role="status">
    {w('Баға мен өлшем бірлігін ағымдағы дерек көзімен байланыстыратын жазба жоқ.','Для цены и единицы учёта нет подтверждённой записи из текущего источника.')}</p>:<>
    <p><strong>{w('Қазіргі баға','Текущая цена')} · {page.current_unit_cost_kzt} ₸ / {p.unit}</strong></p>
    {amount(page.current_unit_cost_kzt)!==amount(p.price)&&<p role="status" className="alert warning">
     {w('Салыстырудағы баға ескірген. Ұсыныстар тізімін жаңартыңыз.','Цена в сравнении устарела. Обновите список предложений.')}</p>}
    {page.history_start==='no_recorded_revision'?<p role="status">
     {w('Бағаның енгізілген күні белгісіз. Тіркелген өзгерістер жоқ.','Дата ввода этой цены неизвестна. Зарегистрированных изменений нет.')}</p>:<>
     <p className="muted">{w('Уақыт баға жүйеде тіркелген сәтті көрсетеді.','Указано время записи цены в системе.')}</p>
     <ol>{page.items.map((row:Row)=><li key={row.revision}>
      <strong>{row.kind==='created'?w('Алғашқы баға','Первая цена')+' · '+row.unit_cost_kzt:
       row.previous_unit_cost_kzt+' → '+row.unit_cost_kzt} ₸ / {p.unit}</strong>
      <div><time dateTime={row.recorded_at}>{recordedTime(row.recorded_at,c)}</time> · {w('Автор','Автор')} · {row.actor_id}</div>
      {row.reason&&(Array.from(row.reason).length>160?<details><summary>{w('Өзгерту себебі','Причина изменения')} · {Array.from(row.reason).slice(0,80).join('')}…</summary>
       <p>{row.reason}</p></details>:<p>{row.reason}</p>)}</li>)}</ol>
     {page.history_start==='previous_price_undated'&&page.next_before_revision===null&&
      <p>{w('Бірінші өзгеріске дейінгі бағаның енгізілген күні белгісіз.','Дата ввода цены, действовавшей до первого изменения, неизвестна.')}</p>}
     <div className="panel-actions">{cursor&&<button type="button" className="button secondary" onClick={()=>setPages(pages.slice(0,-1))}>
      {w('Кейінгі жазбалар','Более новые записи')}</button>}
      {page.next_before_revision!==null&&<button type="button" className="button secondary" onClick={()=>setPages([...pages,
       {before:page.next_before_revision,head:page.head_revision,expectedPrice:page.items.at(-1).previous_unit_cost_kzt}])}>
       {w('Алдыңғы жазбалар','Более ранние записи')}</button>}</div></>}
   </>}
  <button type="button" className="text-button" onClick={onClose}>{w('Тарихты жабу','Закрыть историю')}</button>
 </section>;
}
