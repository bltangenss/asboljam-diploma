import {useState} from 'react';
import {type Context,type Row,date} from './shared';
import {cashText} from './CashDayValues';
import CashDrawerForm from './CashDrawerForm';
import {drawerScope,DrawerValues,validDrawerRevision} from './CashDrawerValues';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import './cash-drawer.css';

const sourceName=(r:Row)=>[r.data_origin,r.usage_mode,r.source?.source_id,r.source?.mapping_version,r.timezone].filter(Boolean).join(' · ');
const sameBinding=(a:Row,b:Row)=>a.data_origin===b.data_origin&&a.usage_mode===b.usage_mode&&a.timezone===b.timezone&&
 ['source_id','mapping_version','branch_id','purpose','version'].every(k=>a.source?.[k]===b.source?.[k]);

export default function CashDrawerDay({c,day,archiveOnly=false}:{c:Context;day:string;archiveOnly?:boolean}){
 const w=cashText(c.lang),[history,setHistory]=useState(false),[archive,setArchive]=useState(''),[revision,retry]=useState(0);
 const [edit,setEdit]=useState<{base:Row;voiding:boolean}|null>(null),[notice,setNotice]=useState('');
 const url='/cash-drawer-day?'+new URLSearchParams({branch_id:c.branch,business_date:day});
 const current=useWorkdayData(c,url+(history&&!archive&&!archiveOnly?'&include_history=true':''),revision);
 const scoped=(r:Row|null)=>r&&r.branch_id===c.branch&&r.business_date===day&&r.scope===drawerScope&&r.currency==='KZT'&&validDrawerRevision(r);
 const head=current.data;
 const validHead=head&&scoped(head)&&head.current_source===true&&matchesWorkspaceSource(head,c)&&
  head.timezone===(c.dataContext?.timezone||'UTC')&&Array.isArray(head.archived_sources)&&
  head.archived_sources.every((s:Row)=>s&&typeof s.archive_id==='string'&&s.archive_id&&typeof s.last_recorded_at==='string'&&
   (s.data_origin==='SYNTHETIC'?s.source===null&&s.usage_mode==='DEMO':s.data_origin==='REAL'&&['TEST','PILOT'].includes(s.usage_mode)&&s.source?.branch_id===c.branch));
 const selected=archive||(archiveOnly&&validHead?head.archived_sources[0]?.archive_id:'')||'';
 const past=useWorkdayData(c,selected?url+'&archive_id='+encodeURIComponent(selected)+(history?'&include_history=true':''):null,revision);
 const reference=validHead&&head.archived_sources.find((r:Row)=>r.archive_id===selected);
 const archived=past.data;
 const validArchive=reference&&archived&&scoped(archived)&&archived.current_source===false&&archived.write_allowed===false&&
  archived.scope_token===null&&archived.archive_id===selected&&sameBinding(archived,reference);
 const doc=selected?(validArchive?archived:null):(!archiveOnly&&validHead?head:null),loading=current.loading||(selected&&past.loading);
 const noArchive=archiveOnly&&!selected&&(current.error?.code==='DEMO_DATE_FIXED'||validHead);
 const editable=!archiveOnly&&doc?.current_source===true&&doc.write_allowed===true&&typeof doc.scope_token==='string'&&doc.scope_token.length>0&&
  ['admin','manager'].includes(c.user.role)&&!c.workspaceBlocked;
 const refresh=()=>retry(v=>v+1);
 const label=(s:string)=>s==='missing'?w('Енгізілмеген','Не введена'):s==='voided'?w('Күші жойылды','Аннулирована'):
  s==='incomplete'?w('Дерек толық емес','Данные неполные'):w('Салыстырылды','Сопоставлено');
 function selectArchive(value:string){
  const change=()=>{setArchive(value);setHistory(false);setNotice('');setEdit(null)};
  if(c.requestTransition)c.requestTransition(change);else change();
 }
 return <section className="cash-record drawer-day" data-testid="cash-drawer-day">
  <h3>{w('Күн соңындағы қолма-қол ақшаны салыстыру','Сверка наличности на конец дня')}</h3>
  <p>{w('Филиалдағы барлық касса жәшігі бірге саналады. Кеңсе сейфіндегі ақшаны және жәшіктер арасындағы аударымдарды қоспаңыз. Карта және QR төлемдері күндік касса есебінде қалады.','Сверьте вместе все денежные ящики филиала. Офисный сейф и перекладывание денег между ящиками сюда не входят. Платежи картой и QR остаются в общей кассовой сводке.')}</p>
  <p>{w('Күтілетін қалдық = бастапқы ақша + қолма-қол сатылым − қайтарым + енгізілген сома − берілген сома − инкассация.','Ожидаемый остаток = начало дня + продажи за наличные − возвраты + внесения − выдачи − инкассация.')}</p>
  {validHead&&head.archived_sources.length>0&&<label>{w('Дерек көзінің нұсқасы','Источник сверки')}<select value={selected} onChange={e=>selectArchive(e.target.value)}>
   {!archiveOnly&&<option value="">{w('Қазіргі дерек көзі','Текущий источник')} · {sourceName(head)}</option>}
   {head.archived_sources.map((s:Row)=><option key={s.archive_id} value={s.archive_id}>{w('Мұрағат','Архив')} · {sourceName(s)} · {s.last_recorded_at}</option>)}
  </select></label>}
  {loading?<p role="status">{c.t('loading')}</p>:noArchive?<p>{w('Бұл күнге қолжетімді мұрағат жоқ.','За выбранную дату нет доступного архива.')}</p>:!doc?<p role="alert">{w('Таңдалған күн мен дерек көзі бойынша тексеру жазбасын растау мүмкін болмады.','Не удалось подтвердить сверку для выбранного дня и источника.')} <button type="button" className="text-button" onClick={refresh}>{c.t('retry')}</button></p>:<>
   <p>{date(day)} · {label(doc.status)}{doc.version>0&&<> · {w('Нұсқа','Версия')} {doc.version}</>}{selected&&<> · {w('Мұрағат, тек оқу','Архив, только просмотр')}</>}</p>
   {doc.report?<DrawerValues report={doc.report} lang={c.lang}/>:<p>{w('Қайта санау сомасы мен айырма белгісіз.','Сумма пересчёта и расхождение неизвестны.')}</p>}
   {doc.reason&&<p>{w('Өзгерту себебі','Причина изменения')} · {doc.reason}</p>}
   {editable&&!edit&&<div className="cash-actions"><button type="button" className="button secondary" onClick={()=>{setNotice('');setEdit({base:doc,voiding:false})}}>
    {doc.status==='missing'?w('Тексеру нәтижесін енгізу','Внести сверку'):doc.status==='voided'?w('Тексеру нәтижесін қалпына келтіру','Восстановить сверку'):w('Тексеру нәтижесін түзету','Исправить сверку')}</button>
    {doc.report&&<button type="button" className="text-button" onClick={()=>{setNotice('');setEdit({base:doc,voiding:true})}}>{w('Тексеру жазбасының күшін жою','Аннулировать сверку')}</button>}
   </div>}
   {doc.version>0&&!edit&&<button type="button" className="text-button" aria-expanded={history} onClick={()=>setHistory(!history)}>{w('Тексеру жазбасының тарихы','История сверки')}</button>}
   {history&&(Array.isArray(doc.history)&&doc.history.length===doc.version&&doc.history.every((x:Row,i:number)=>validDrawerRevision(x)&&x.version===doc.version-i)?
    <ol className="cash-history">{doc.history.map((x:Row)=><li key={x.version}><details><summary>{w('Нұсқа','Версия')} {x.version} · {label(x.status)}</summary><p>{x.recorded_at} {x.reason}</p>{x.report&&<DrawerValues report={x.report} lang={c.lang}/>}</details></li>)}</ol>:
    <p role="alert">{w('Нұсқалар тарихы расталмады.','История версий не подтверждена.')}</p>)}
  </>}
  {edit&&<CashDrawerForm c={c} day={day} base={edit.base} current={validHead?head:null} voiding={edit.voiding}
   close={()=>setEdit(null)} refresh={refresh} saved={()=>{setEdit(null);setNotice(w('Тексеру жазбасының нұсқасы сақталды.','Версия сверки сохранена.'));refresh()}}/>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
