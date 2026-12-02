import {useState} from 'react';
import {Truck} from 'lucide-react';
import {type Context,type Row,date,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import PlatformSettlementForm,{type EditSettlement} from './PlatformSettlementForm';
import {PlatformSettlementValues,statusLabel,validDay,validDocument,wFor} from './PlatformSettlementValues';
import './cash-day.css';

export default function PlatformSettlements(c:Context){
 const ctx=c.dataContext;
 if(!ctx?.operations_enabled||ctx.branch_id!==c.branch||!['admin','manager','analyst'].includes(c.user?.role)||ctx.source&&ctx.source.branch_id!==c.branch)return null;
 const today=ctx.data_origin==='SYNTHETIC'?'2026-01-01':ctx.business_date;
 if(!today)return null;
 return <SettlementWorkspace key={JSON.stringify([c.branch,c.user.organization_id,c.user.id,c.user.role,ctx.source,today])} c={c} today={today}/>;
}
function SettlementWorkspace({c,today}:{c:Context;today:string}){
 const w=wFor(c.lang);
 const [opened,setOpened]=useState(false),[visited,setVisited]=useState(false),[from,setFrom]=useState(shiftDate(today,-30)),[to,setTo]=useState(today);
 const [cursor,setCursor]=useState(0),[id,setId]=useState(''),[edit,setEdit]=useState<EditSettlement|null>(null),[history,setHistory]=useState(false);
 const [revision,setRevision]=useState(0),[notice,setNotice]=useState('');
 const refresh=()=>setRevision(n=>n+1),scope=(r:Row|null)=>r&&r.branch_id===c.branch&&r.data_origin===c.dataContext?.data_origin&&r.usage_mode===c.dataContext?.usage_mode;
 const datesOK=validDay(from)&&validDay(to)&&from<=to&&to<=today&&to<=shiftDate(from,365);
 const params=new URLSearchParams({branch_id:c.branch,date_from:from,date_to:to,limit:'25',cursor:String(cursor)});
 const list=useWorkdayData(c,visited&&datesOK?'/platform-settlements?'+params:null,revision);
 const detail=useWorkdayData(c,visited&&id?'/platform-settlements/'+encodeURIComponent(id)+'?'+new URLSearchParams({branch_id:c.branch,...(history?{include_history:'true'}:{})}):null,revision);
 const records=list.data,validList=scope(records)&&records!.date_from===from&&records!.date_to===to&&Array.isArray(records!.items)&&records!.items.every((r:Row)=>scope(r)&&validDocument(r,c.branch));
 const selected=detail.data&&scope(detail.data)&&detail.data.id===id&&validDocument(detail.data,c.branch)?detail.data:null;
 const canWrite=validList&&records!.write_allowed===true&&!c.workspaceBlocked&&['manager','admin'].includes(c.user.role);
 function select(next:string){setId(next);setHistory(false);setNotice('')}
 function dateFilter(value:string,side:'from'|'to'){if(side==='from')setFrom(value);else setTo(value);setId('');setCursor(0);setHistory(false);setNotice('')}
 function saved(doc:Row){
  setEdit(null);setId(doc.id);setCursor(0);setHistory(false);if(doc.period_end<from||doc.period_end>to){setFrom(shiftDate(doc.period_end,-30));setTo(doc.period_end)}
  setNotice(doc.status==='voided'?w('Платформа есебінің күші жойылды.','Отчёт площадки аннулирован.'):w('Платформа есебі сақталды.','Отчёт площадки сохранён.'));refresh();
 }
 const retry=<button type="button" className="text-button" onClick={refresh}>{c.t('retry')}</button>;
 return <details className="cash-workspace panel" data-testid="platform-settlements" open={opened} onToggle={e=>{setOpened(e.currentTarget.open);if(e.currentTarget.open)setVisited(true)}}>
  <summary><Truck size={21} aria-hidden="true"/><span><strong>{w('Жеткізу платформаларының төлемдері','Выплаты площадок доставки')}</strong><small>{w('Платформа есебі, ұсталымдар және банкке түскен сома','Отчёт площадки, удержания и поступления в банк')}</small></span></summary>
  {visited&&<div className="cash-body"><p className="cash-context">{c.branchName||c.branch} · {c.dataContext?.data_origin} / {c.dataContext?.usage_mode}. {w('Бұл салыстыру касса мен тағамның өзіндік құнын өзгертпейді.','Сверка ведётся отдельно от кассы и себестоимости блюд.')}</p>
   <div className="cash-fields"><label>{w('Есептің аяқталған күні, бастап','Отчёты с датой окончания от')}<input type="date" max={today} disabled={!!edit} value={from} onChange={e=>dateFilter(e.target.value,'from')}/></label>
    <label>{w('Есептің аяқталған күні, дейін','Отчёты с датой окончания по')}<input type="date" max={today} disabled={!!edit} value={to} onChange={e=>dateFilter(e.target.value,'to')}/></label></div>
   {!datesOK?<p role="alert">{w('Өткен 1–366 күннен тұратын кезеңді таңдаңыз.','Укажите период от 1 до 366 дней, заканчивающийся сегодня или раньше.')}</p>:list.loading?<p role="status">{c.t('loading')}</p>:!validList?<p role="alert">{w('Есептер жүктелмеді.','Отчёты не загрузились.')} {retry}</p>:<>
    {records!.items.length?<div className="cash-table"><table><thead><tr>{[w('Платформа есебі','Отчёт площадки'),w('Кезең','Период'),c.t('status')].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{records!.items.map((record:Row)=><tr key={record.id}><td><button className="text-button" disabled={!!edit} aria-pressed={id===record.id} onClick={()=>select(record.id)}>{record.channel_code} · {record.report_reference}</button></td><td>{date(record.period_start)} – {date(record.period_end)}</td><td>{statusLabel(record,c.lang)}</td></tr>)}</tbody></table></div>:<p>{w('Кезеңде платформа есебі енгізілмеген.','За выбранный период ещё нет отчётов площадки.')}</p>}
    {(cursor>0||records!.next_cursor!=null)&&<div className="cash-actions"><button className="text-button" disabled={!!edit||!cursor} onClick={()=>{setCursor(0);select('')}}>{w('Басына','К началу')}</button><button className="text-button" disabled={!!edit||records!.next_cursor==null} onClick={()=>{setCursor(records!.next_cursor);select('')}}>{w('Келесі','Дальше')}</button></div>}
    {canWrite&&!edit&&<button className="button secondary" onClick={()=>{select('');setEdit({mode:'write',record:null})}}>{w('Платформа есебін енгізу','Внести отчёт площадки')}</button>}
   </>}
   {notice&&<p className="alert success" role="status">{notice}</p>}
   {id&&(detail.loading?<p role="status">{c.t('loading')}</p>:!selected?<p role="alert">{w('Есептің нұсқасын жүктеу мүмкін болмады.','Не удалось открыть версию отчёта.')} {retry}</p>:<section data-testid="settlement-record" className="cash-record">
    <h3>{selected.channel_code} · {selected.report_reference}</h3><p>{date(selected.period_start)} – {date(selected.period_end)} · {w('Нұсқа','Версия')} {selected.version}</p>
    <PlatformSettlementValues doc={selected} lang={c.lang}/>
    {selected.correction_reason&&<p>{w('Себебі','Причина')} · {selected.correction_reason}</p>}
    {canWrite&&!edit&&<div className="cash-actions"><button className="button secondary" onClick={()=>{setNotice('');setEdit({mode:'write',record:selected})}}>{selected.status==='voided'?w('Есепті қалпына келтіру','Восстановить отчёт'):w('Есепті түзету','Исправить отчёт')}</button>
     {selected.status==='reported'&&<button className="text-button" onClick={()=>{setNotice('');setEdit({mode:'void',record:selected})}}>{w('Есептің күшін жою','Аннулировать отчёт')}</button>}</div>}
    <button className="text-button" disabled={!!edit} aria-expanded={history} onClick={()=>setHistory(v=>!v)}>{w('Есеп өзгерістерінің тарихы','История версий отчёта')}</button>
    {history&&(Array.isArray(selected.history)&&selected.history.every((r:Row)=>r.id===id&&scope(r)&&validDocument(r,c.branch))?<ol className="cash-history">{selected.history.map((r:Row)=><li key={r.version}><strong>{w('Нұсқа','Версия')} {r.version}</strong> · {date(r.period_start)} – {date(r.period_end)}
     {r.recorded_at&&<small> · <time dateTime={r.recorded_at}>{new Date(r.recorded_at).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC'})}</time></small>}
     {r.correction_reason&&<p>{r.correction_reason}</p>}<PlatformSettlementValues doc={r} lang={c.lang}/></li>)}</ol>:<p role="alert">{w('Нұсқалар тарихы жүктелмеді.','История версий недоступна.')} {retry}</p>)}
   </section>)}
   {edit&&<PlatformSettlementForm c={c} today={today} edit={edit} onClose={()=>setEdit(null)} onSaved={saved} onConflict={refresh}/>}
  </div>}
 </details>;
}
