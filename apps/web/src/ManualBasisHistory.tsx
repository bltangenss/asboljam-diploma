import {useState,type MouseEvent} from 'react';
import {date,type Context} from './shared';
import {stockDay} from './stockCountCorrectionBasis';
import {basisPage,historyUrl,phases,useHistoryPages,type ActivityCounts,type ActivityItem} from './manualBasisHistoryData';
import {receiptAmount} from './receiptDecimals';
import {supplierOfferBillionths} from './compareSupplierOffers';

const labels={
 queued:['Кезекте','В очереди'],running:['Есептелуде','В работе'],failed:['Қате','Ошибка'],
 ready:['Шешім күтілуде','Ждёт решения'],approved:['Бекітілді','Утверждено'],rejected:['Қабылданбады','Отклонено'],
};
const words=(c:Context,kk:string,ru:string)=>c.lang==='kk'?kk:ru;
const stamp=(c:Context,value:string)=>new Date(value).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC'});
export const basisHistoryLink=(branch:string,id?:string)=>'/procurement?'+new URLSearchParams({basis:'manual',branch_id:branch,...(id?{manual_basis_id:id}:{})});
function sameTab(e:MouseEvent<HTMLAnchorElement>){return e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey}

export function ManualActivitySummary({c,activity}:{c:Context;activity:ActivityCounts}){
 const states=phases.filter(key=>activity[key]>0).map(key=>labels[key][c.lang==='kk'?0:1]+' · '+activity[key]);
 const w=(kk:string,ru:string)=>words(c,kk,ru);
 if(!activity.complete||activity.unknown)states.push(w('Расталмаған есептер болуы мүмкін','Возможны непроверенные расчёты'));
 return <small>{states.length?states.join(' / '):w('Есептеу әлі басталмаған','Расчётов пока нет')}</small>;
}
export default function ManualBasisHistory({c,today}:{c:Context;today:string}){
 const w=(kk:string,ru:string)=>words(c,kk,ru),[day,setDay]=useState(today);
 const valid=stockDay(day)&&day<=today&&(c.dataContext?.data_origin==='REAL'||day===today);
 const page=useHistoryPages(c,valid?historyUrl('/procurement/manual-bases',c.branch,day):null,
  raw=>basisPage(raw,c,day),row=>row.id);
 return <section className="manual-history" data-testid="manual-basis-history">
  <h3>{w('Сақталған порциялар','Сохранённые порции')}</h3>
  <label>{w('Порциялар жоспарланған күн','На какой день запланированы порции')}<input type="date" max={today} value={day}
    disabled={c.dataContext?.data_origin==='SYNTHETIC'} onChange={e=>setDay(e.target.value)}/></label>
  {!valid&&<p role="status">{w('Бүгінгі немесе өткен күнді таңдаңыз.','Выберите сегодняшний или прошедший день.')}</p>}
  {valid&&page.loading&&<p role="status">{w('Сақталған порциялар жүктелуде…','Загружаем сохранённые порции…')}</p>}
  {valid&&page.error&&<p role="alert">{w('Тізімді толық тексеру мүмкін болмады.','Не удалось проверить список полностью.')} <button type="button" className="text-button" onClick={page.reload}>{c.t('retry')}</button></p>}
  {valid&&page.partial&&<p role="status">{w('Кейбір жазбалар расталмады. Тізім толық емес.','Некоторые записи не подтверждены. Список неполон.')}</p>}
  {valid&&page.loaded&&!page.partial&&!page.next&&!page.items.length&&<p role="status">{w('Бұл күнге сақталған порциялар әзірге жоқ.','На этот день пока нет сохранённых порций.')}</p>}
  {valid&&page.items.length>0&&<ul>{page.items.map(row=>{
   const href=basisHistoryLink(c.branch,row.id);
   return <li key={row.id}><a href={href} onClick={e=>{if(sameTab(e)){e.preventDefault();c.go(href)}}}>{row.name}</a>
    <span>{w('Тағамдар','Блюд')} · {row.meal_count} / {w('Порциялар','Порций')} · {row.total_portions}</span>
    <span>{w('Енгізген қызметкер','Внёс сотрудник')} · {row.actor_id} · <time dateTime={row.created_at}>{stamp(c,row.created_at)}</time></span>
    <ManualActivitySummary c={c} activity={row.activity}/></li>})}</ul>}
  {valid&&page.next&&!page.error&&<button className="text-button" type="button" disabled={page.loading} onClick={page.more}>{w('Келесі жазбалар','Показать ещё записи')}</button>}
 </section>;
}

export function ManualActivityRows({c,items,openResult,openRun,disabled}:{c:Context;items:ActivityItem[];
 openResult:(id:string)=>void;openRun:(id:string)=>void;disabled:boolean}){
 const w=(kk:string,ru:string)=>words(c,kk,ru);
 return <ul className="manual-activity-rows">{items.map(row=><li key={row.run_id}>
  <strong>{labels[row.status][c.lang==='kk'?0:1]}{row.plan_version? ' · v'+row.plan_version:''}</strong>
  <span><time dateTime={row.created_at}>{stamp(c,row.created_at)}</time> · {w('Бюджет','Бюджет')} {receiptAmount(supplierOfferBillionths(row.budget)!)} ₸</span>
  {row.plan_id?<a href={'/procurement/'+encodeURIComponent(row.plan_id)} aria-disabled={disabled||undefined} onClick={e=>{
   if(disabled){e.preventDefault();return}if(sameTab(e)){e.preventDefault();openResult(row.plan_id!)}
  }}>{w('Сатып алу есебін ашу','Открыть закупку')}</a>:
   <button type="button" disabled={disabled} className="text-button" onClick={()=>openRun(row.run_id)}>
    {row.status==='failed'?w('Есептеу қатесін қарау','Посмотреть ошибку расчёта'):w('Есептеу барысын ашу','Открыть ход расчёта')}</button>}
 </li>)}</ul>;
}
