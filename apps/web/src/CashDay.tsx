import {useEffect,useRef,useState} from 'react';
import {ReceiptText} from 'lucide-react';
import {ApiError} from '../../../packages/api-client';
import {api,type Context,type Row,date,shiftDate} from './shared';
import type {NavigationPhase} from './navigationGuard';
import {useWorkdayData} from './workdayData';
import {cashText,CashDayValues,sourceLabel,validTotals} from './CashDayValues';
import CashDayPeriod from './CashDayPeriod';
import CashDrawerDay from './CashDrawerDay';
import './cash-day.css';

type Mode='create'|'correct'|'void';
type Draft={source:string;reference:string;count:string;sales:string;refunds:string;all:boolean;reason:string};
type Command={path:string;body:Row;key:string;version:number;mode:Mode};
const blank=():Draft=>({source:'',reference:'',count:'',sales:'',refunds:'',all:false,reason:''});
const sources=['z_report','pos_daily_summary'];
const price=/^\d{1,12}(?:[.,]\d{1,2})?$/;
const validReport=(v:Row|null)=>v&&validTotals(v)&&v.currency==='KZT'&&v.all_registers_included===true&&sources.includes(v.source_kind)&&typeof v.source_reference==='string'&&v.source_reference.trim().length>0;
const goodRevision=(row:Row)=>row&&Number.isSafeInteger(row.version)&&row.version>=0&&
 (row.status==='reported'?row.version>0&&validReport(row.report):row.status==='missing'?row.version===0&&row.report===null:row.status==='voided'&&row.version>0&&row.report===null);
function minorUnits(text:string){
 const [whole,part='']=text.split('.');
 return BigInt(whole)*100n+BigInt(part.padEnd(2,'0'));
}
function matchesCommand(res:Row,command:Command){
 if(!goodRevision(res)||res.version!==command.version)return false;
 if(command.mode==='void')return res.status==='voided'&&res.correction_reason===command.body.reason;
 const sent=command.body,received=res.report;
 return res.status==='reported'&&received.source_kind===sent.source_kind&&received.source_reference===sent.source_reference&&
  received.sale_receipt_count===sent.sale_receipt_count&&minorUnits(received.sales_amount_kzt)===minorUnits(sent.sales_amount_kzt)&&
  minorUnits(received.refund_amount_kzt)===minorUnits(sent.refund_amount_kzt)&&
  (res.correction_reason??null)===(sent.correction_reason??null);
}

export default function CashDay(c:Context){
 const ctx=c.dataContext;
 if(!ctx?.operations_enabled||ctx.branch_id!==c.branch||!['admin','manager','analyst'].includes(c.user.role)||ctx.source&&ctx.source.branch_id!==c.branch)return null;
 const today=ctx.data_origin==='SYNTHETIC'?'2026-01-01':ctx.business_date;
 if(!today)return null;
 return <CashWorkspace key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,today,ctx.source,c.route])} c={c} today={today}/>;
}
function CashWorkspace({c,today}:{c:Context;today:string}){
 const w=cashText(c.lang),synthetic=c.dataContext?.data_origin==='SYNTHETIC';
 const search=new URLSearchParams(c.route.split('?')[1]||'');
 const drawer=search.get('cash_view')==='drawer',requested=search.get('cash_day');
 const requestedArchive=search.get('cash_archive_day');
 const archiveDay=drawer&&synthetic&&requestedArchive&&requestedArchive!==today&&shiftDate(requestedArchive,0)===requestedArchive?requestedArchive:null;
 const [archiveInput,setArchiveInput]=useState('');
 const target=requested&&shiftDate(requested,0)===requested&&requested<=today&&(!synthetic||requested===today)?requested:null;
 const [day,setDay]=useState(target||today),[opened,setOpened]=useState(Boolean(target)||drawer),[visited,setVisited]=useState(Boolean(target)||drawer);
 const [revision,refresh]=useState(0);
 function selectDay(value:string){if(!value||shiftDate(value,0)!==value||value>today||synthetic||value===day)return;if(drawer){c.go('/sales?cash_day='+encodeURIComponent(value)+'&cash_view=drawer');return}const change=()=>setDay(value);if(c.requestTransition)c.requestTransition(change);else change()}
 return <details className="cash-workspace panel" open={opened} data-testid="cash-day" onToggle={e=>{setOpened(e.currentTarget.open);if(e.currentTarget.open)setVisited(true)}}>
  <summary><ReceiptText aria-hidden="true" size={21}/><span><strong>{w('Кассаның күндік есебі','Кассовая сводка')}</strong><small>{w('Барлық кассалар бойынша сату, қайтарым және орташа чек','Продажи, возвраты и средний чек по всем кассам')}</small></span></summary>
  {visited&&<div className="cash-body"><p className="cash-context">{c.branchName||c.branch} · {c.dataContext?.data_origin} / {c.dataContext?.usage_mode}{synthetic||c.dataContext?.usage_mode==='TEST'?w(' · Жасанды деректер',' · Искусственные данные'):null}</p>
   <label className="cash-date">{w('Касса күні','Дата кассовой сводки')}<input type="date" value={day} max={today} readOnly={synthetic} onChange={e=>selectDay(e.target.value)}/></label>
   <div className="cash-actions"><button type="button" className="text-button" onClick={()=>c.go('/sales?cash_day='+encodeURIComponent(day)+(drawer?'':'&cash_view=drawer'))}>
    {drawer?w('Барлық төлемдердің жиынтық есебіне оралу','Вернуться к сводке по всем оплатам'):w('Күн соңындағы қолма-қол ақшаны салыстыру','Сверить наличность на конец дня')}</button></div>
   {drawer&&archiveDay&&<div className="cash-actions"><p>{w('Мұрағаттағы күн','Архив за дату')} · {date(archiveDay)}</p><button type="button" className="text-button" onClick={()=>c.go('/sales?cash_day='+day+'&cash_view=drawer')}>{w('Ағымдағы касса күніне оралу','Вернуться к сверке за текущий кассовый день')}</button></div>}
   {drawer?<CashDrawerDay key={archiveDay||day} c={c} day={archiveDay||day} archiveOnly={!!archiveDay}/>:<><CashRecord key={day} c={c} day={day} revision={revision} refresh={()=>refresh(i=>i+1)}/>
    <CashDayPeriod key={'period-'+day} c={c} day={day} today={today} revision={revision}/></>}
   {drawer&&synthetic&&!archiveDay&&<details className="cash-period"><summary>{w('Басқа күндегі бұрынғы дерек көзінің мұрағаты','Архив прежнего источника за другую дату')}</summary>
    <p>{w('Бұрын енгізілген тексеру нәтижесін оқуға болады. Демо касса күні өзгермейді.','Здесь можно прочитать прежние сверки. Рабочая дата демонстрационной кассы сохраняется.')}</p>
    <label>{w('Мұрағаттағы касса күні','Архивная дата кассы')}<input type="date" value={archiveInput} onChange={e=>setArchiveInput(e.target.value)}/></label>
    <button type="button" className="text-button" disabled={!archiveInput||archiveInput===today||shiftDate(archiveInput,0)!==archiveInput} onClick={()=>c.go('/sales?cash_day='+day+'&cash_view=drawer&cash_archive_day='+encodeURIComponent(archiveInput))}>{w('Тек оқуға ашу','Открыть для просмотра')}</button>
   </details>}
  </div>}
 </details>;
}

function CashRecord({c,day,revision,refresh}:{c:Context;day:string;revision:number;refresh:()=>void}){
 const w=cashText(c.lang),[history,setHistory]=useState(false),[retry,setRetry]=useState(0);
 const query=new URLSearchParams({branch_id:c.branch,business_date:day});if(history)query.set('include_history','true');
 const state=useWorkdayData(c,'/cash-day?'+query,revision+retry),data=state.data;
 const scope=(r:Row|null)=>r&&r.branch_id===c.branch&&r.business_date===day&&r.data_origin===c.dataContext?.data_origin&&r.usage_mode===c.dataContext?.usage_mode;
 const valid=Boolean(scope(data)&&goodRevision(data!));
 const canWrite=valid&&data!.write_allowed===true&&!c.workspaceBlocked&&['admin','manager'].includes(c.user.role);
 const [mode,setMode]=useState<Mode|null>(null),[draft,setDraft]=useState<Draft>(blank),[base,setBase]=useState(0);
 const [phase,setPhase]=useState<NavigationPhase>('clean'),live=useRef<NavigationPhase>('clean'),cmd=useRef<Command|null>(null);
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[conflict,setConflict]=useState(false),mounted=useRef(true);
 const phaseTo=(p:NavigationPhase)=>{live.current=p;setPhase(p)};
 const frozen=()=>live.current==='pending'||live.current==='uncertain';
 function discard(){if(frozen())return false;setMode(null);setDraft(blank());setConflict(false);setError('');cmd.current=null;phaseTo('clean');return true}
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>mode?c.registerNavigationBlocker?.({read:()=>live.current,discard}):undefined,[mode,c.registerNavigationBlocker]);
 function start(next:Mode){
  if(mode||!canWrite||frozen())return;
  const v=data!.report;setMode(next);setBase(data!.version);setNotice('');setError('');setConflict(false);
  setDraft(next==='correct'&&v?{source:v.source_kind,reference:v.source_reference,count:String(v.sale_receipt_count),sales:v.sales_amount_kzt,refunds:v.refund_amount_kzt,all:false,reason:''}:blank());
 }
 function edit<K extends keyof Draft>(key:K,value:Draft[K]){if(frozen())return;cmd.current=null;setError('');phaseTo('dirty');setDraft(d=>({...d,[key]:value}))}
 const reason=draft.reason.trim(),reasonOk=reason.length>=3&&reason.length<=500;
 const fieldsOk=sources.includes(draft.source)&&draft.reference.trim().length>0&&draft.reference.length<=80&&price.test(draft.sales)&&price.test(draft.refunds)&&
  /^\d{1,10}$/.test(draft.count)&&Number(draft.count)<=1e9&&(Number(draft.count)>0||!/[1-9]/.test(draft.sales))&&draft.all;
 const stale=Boolean(mode&&valid&&data!.version!==base);
 const ready=mode&&canWrite&&!conflict&&!stale&&c.online&&(mode==='void'?reasonOk:fieldsOk&&(base===0||reasonOk));
 async function send(){
  if(live.current==='pending'||!c.online||!canWrite||!mode)return;
  if(!cmd.current){
   if(!ready)return;
   const core={branch_id:c.branch,business_date:day,expected_version:base};
   const body=mode==='void'?{...core,reason}:{...core,source_kind:draft.source,source_reference:draft.reference.trim(),currency:'KZT',all_registers_included:true,
    sale_receipt_count:Number(draft.count),sales_amount_kzt:draft.sales.replace(',','.'),refund_amount_kzt:draft.refunds.replace(',','.'),...(base>0?{correction_reason:reason}:{})};
   cmd.current={path:mode==='void'?'/cash-day/void':'/cash-day',body,key:crypto.randomUUID(),version:base+1,mode};
  }
  const command=cmd.current,csrf=api.csrf;phaseTo('pending');setError('');
  const current=()=>mounted.current&&csrf===api.csrf;
  try{
   const res=await api.post(command.path,command.body,{'Idempotency-Key':command.key});
   if(!current())return;
   if(!scope(res)||!matchesCommand(res,command))throw new Error('Unconfirmed cash summary');
   cmd.current=null;phaseTo('clean');discard();setNotice(command.mode==='void'?w('Касса есебінің күші жойылды.','Кассовая сводка аннулирована.'):w('Касса есебі сақталды.','Кассовая сводка сохранена.'));refresh();
  }catch(e){
   if(!current())return;
   if(!(e instanceof ApiError)||e.status===0||e.status>=500){phaseTo('uncertain');setError(w('Сақталғаны расталмады. Осы әрекетті сол кілтпен қайталаңыз.','Сохранение не подтверждено. Повторите ту же команду, чтобы узнать результат.'));return}
   cmd.current=null;phaseTo('dirty');
   if(e.code==='CASH_VERSION_CONFLICT'){setConflict(true);setError(w('Бұл күннің есебі өзгерді. Жаңа нұсқаны қарап, енгізген мәндеріңізді қайта растаңыз.','Сводка за этот день изменилась. Проверьте новую версию перед повторным сохранением.'));setRetry(i=>i+1)}
   else setError(e.status===403?w('Есепті жазуға рұқсат жоқ.','Нет доступа к записи сводки.'):w('Касса нөмірін, сомалар мен күнді тексеріңіз.','Проверьте источник, суммы, число чеков и дату.')+' ('+e.code+')');
  }
 }
 const locked=phase==='pending'||phase==='uncertain';
 return <div className="cash-record">
  {state.loading?<p role="status">{c.t('loading')}</p>:state.error||!valid?<p className="alert warning" role="alert">{w('Күндік касса есебін жүктеу мүмкін болмады.','Не удалось загрузить сводку дня.')} <button className="text-button" onClick={()=>setRetry(i=>i+1)}>{c.t('retry')}</button></p>:<>
   {data!.status==='reported'?<><p><strong>{sourceLabel(data!.report.source_kind,c.lang)} · {data!.report.source_reference}</strong> · {w('барлық кассалар','все кассы')} · {w('нұсқа','версия')} {data!.version}</p>
    <CashDayValues value={data!.report} lang={c.lang}/></>:<p role="status">{data!.status==='voided'?w('Сводканың күші жойылды. Күннің касса нәтижесі белгісіз.','Сводка аннулирована. Кассовый итог дня неизвестен.'):w('Бұл күнге есеп енгізілмеген. Сатылым мен чектер саны белгісіз.','За этот день сводка не введена. Продажи и число чеков неизвестны.')}</p>}
   {data!.day_closed&&<p>{w('Асүй ауысымы жабылған. Касса есебі бөлек жүргізіледі.','Кухонная смена закрыта. Кассовая сводка ведётся отдельно.')}</p>}
   {!mode&&canWrite&&<div className="cash-actions">{data!.status==='reported'?<><button className="button secondary" onClick={()=>start('correct')}>{w('Есепті түзету','Исправить сводку')}</button><button className="text-button" onClick={()=>start('void')}>{w('Есепті жою','Аннулировать сводку')}</button></>:<button className="button primary" onClick={()=>start('create')}>{w('Касса есебін енгізу','Внести сводку')}</button>}</div>}
  </>}
  {notice&&<p className="alert success" role="status">{notice}</p>}{error&&<p className="alert warning" role="alert">{error}</p>}
  {mode&&<form className="cash-form" onSubmit={e=>{e.preventDefault();void send()}}>
   <fieldset disabled={locked||!canWrite}><legend>{mode==='void'?w('Есептің күшін жою','Аннулирование сводки'):w('Касса есебінен қолмен енгізу','Ручная запись по кассовому отчёту')}</legend>
    {mode!=='void'&&<><div className="cash-fields">
     <label>{w('Дерек көзі','Источник сводки')}<select value={draft.source} onChange={e=>edit('source',e.target.value)}><option value="">{w('Есепті таңдаңыз','Выберите отчёт')}</option>{sources.map(source=><option key={source} value={source}>{sourceLabel(source,c.lang)}</option>)}</select></label>
     <label>{w('Есеп нөмірі','Номер отчёта')}<input value={draft.reference} maxLength={80} onChange={e=>edit('reference',e.target.value)}/></label>
     <label>{w('Сату чектерінің саны','Количество чеков продаж')}<input inputMode="numeric" value={draft.count} maxLength={10} onChange={e=>edit('count',e.target.value)}/></label>
     <label>{w('Жеңілдіктен кейін төленгені, ₸','Оплаченные продажи после скидок, ₸')}<input inputMode="decimal" value={draft.sales} maxLength={15} onChange={e=>edit('sales',e.target.value)}/></label>
     <label>{w('Осы күнгі ақшалай қайтарым, ₸','Денежные возвраты за эту дату, ₸')}<input inputMode="decimal" value={draft.refunds} maxLength={15} onChange={e=>edit('refunds',e.target.value)}/></label>
    </div><p>{w('Сату сомасына қайтарымды шегермей, жеңілдіктен кейін төленген соманы енгізіңіз. Қайтарымды ақша берілген күнге жазыңыз. Чекке сатып алушылар мен төлем деректемелері енгізілмейді.','Перенесите сумму продаж после скидок до вычета возвратов. Возвраты учитывайте на дату выплаты. Для записи нужны только итоговые суммы и номер отчёта.')}</p>
    {draft.count!==''&&/^0+$/.test(draft.count)&&/[1-9]/.test(draft.sales)&&<p role="alert">{w('Сату чегі нөл болса, сатылым сомасы да нөл болуы керек. Ақшалай қайтарымды бөлек енгізіңіз.','При нулевом числе чеков сумма продаж должна быть нулевой. Денежные возвраты указываются отдельно.')}</p>}
    {(draft.refunds&&!price.test(draft.refunds)||draft.sales&&!price.test(draft.sales))&&<p role="alert">{w('Соманы теңгемен, екі ондық таңбаға дейін енгізіңіз.','Введите неотрицательные суммы в тенге с точностью до двух знаков.')}</p>}
    <label className="cash-check"><input type="checkbox" checked={draft.all} onChange={e=>edit('all',e.target.checked)}/>{w('Осы күнге филиалдың барлық кассасы кіргенін тексердім.','Я проверил, что учтены все кассы филиала за эту дату.')}</label></>}
    {(base>0||mode==='void')&&<label>{mode==='void'?w('Жою себебі','Причина аннулирования'):w('Өзгерту себебі','Причина исправления')}<input maxLength={500} value={draft.reason} onChange={e=>edit('reason',e.target.value)}/></label>}
   </fieldset>
   {(conflict||stale)&&valid&&<p role="alert">{w('Қазіргі нұсқа','Актуальная версия')} · {data!.version}. {mode==='void'&&data!.status!=='reported'?w('Белсенді есеп жоқ.','Действующей сводки уже нет.'):<button type="button" className="text-button" onClick={()=>{setBase(data!.version);setConflict(false);setError('');edit('all',false)}}>{w('Осы нұсқа бойынша тексеру','Сверить мои значения с этой версией')}</button>}</p>}
   <div className="cash-actions"><button className="button primary" disabled={phase==='pending'||(phase==='uncertain'?!c.online||!canWrite:!ready)}>{phase==='uncertain'?w('Осы әрекетті қайталау','Повторить ту же команду'):mode==='void'?w('Жоюды растау','Подтвердить аннулирование'):w('Касса есебін сақтау','Сохранить кассовую сводку')}</button><button type="button" className="text-button" disabled={locked} onClick={discard}>{c.t('cancel')}</button></div>
  </form>}
  {valid&&data!.version>0&&<><button className="text-button" aria-expanded={history} disabled={locked} onClick={()=>setHistory(v=>!v)}>{w('Өзгерістер тарихы','История изменений')}</button>{history&&Array.isArray(data!.history)&&<ol className="cash-history">{data!.history.map((h:Row)=><li key={h.version}>
   <strong>{w('Нұсқа','Версия')} {h.version}</strong> · {h.status==='voided'?w('Күші жойылды','Аннулирована'):h.report&&sources.includes(h.report.source_kind)?sourceLabel(h.report.source_kind,c.lang)+' · '+h.report.source_reference:'—'}
   {h.recorded_at&&<small> · <time dateTime={h.recorded_at}>{new Date(h.recorded_at).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC',timeZoneName:'short'})}</time></small>}
   {h.correction_reason&&<p>{h.correction_reason}</p>}{h.status==='reported'&&validReport(h.report)&&<CashDayValues value={h.report} lang={c.lang}/>}</li>)}</ol>}</>}
 </div>;
}
