import {useEffect,useRef,useState} from 'react';
import {CalendarDays,Plus,Trash2} from 'lucide-react';
import {ApiError} from '../../../packages/api-client';
import {api,date,name,type Context,type Row} from './shared';
import type {NavigationPhase} from './navigationGuard';
import {useWorkdayData} from './workdayData';
import ReservationAgenda from './ReservationAgenda';
import './meal-reservations.css';

type PortionLine={meal_id:string;portions:number};
type Document={id:string;reference:string;branch_id:string;service_date:string;status:'confirmed'|'cancelled';version:number;lines:PortionLine[];cancellation_reason?:string};
type DraftLine={id:string;meal_id:string;quantity:string};
type Command={path:string;key:string;body:Row;kind:'create'|'cancel';reference:string;documentId?:string;lines:PortionLine[]};
const emptyLine=():DraftLine=>({id:crypto.randomUUID(),meal_id:'',quantity:''});
const supported=(value:number)=>Number.isSafeInteger(value)&&value>0&&value<=1_000_000_000;
function initialDate(c:Context){
 const fallback=(c.dataContext?.data_origin==='SYNTHETIC'?c.dataContext?.target_date:c.dataContext?.business_date)||'';
 const raw=new URLSearchParams(c.route.split('?')[1]||'').get('date')||'';
 if(!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(raw)||raw.startsWith('0000')||c.dataContext?.data_origin==='SYNTHETIC')return fallback;
 const parsed=new Date(raw+'T00:00:00Z');
 return Number.isNaN(parsed.valueOf())||parsed.toISOString().slice(0,10)!==raw?fallback:raw;
}
function validDocument(value:any,branch:string,day:string):value is Document{
 return !!value&&typeof value.id==='string'&&value.id.length>0&&typeof value.reference==='string'&&value.branch_id===branch&&value.service_date===day
  &&['confirmed','cancelled'].includes(value.status)&&Number.isSafeInteger(value.version)&&value.version>=1
  &&Array.isArray(value.lines)&&value.lines.length>0&&value.lines.every((line:any)=>typeof line?.meal_id==='string'&&supported(line.portions))
  &&new Set(value.lines.map((line:PortionLine)=>line.meal_id)).size===value.lines.length;
}
function matchesReceipt(doc:Document,command:Command){
 const expectedStatus=command.kind==='create'?'confirmed':'cancelled';
 return doc.reference===command.reference&&doc.status===expectedStatus&&doc.version===(command.kind==='create'?1:command.body.expected_version+1)
  &&(command.kind==='create'||doc.id===command.documentId&&doc.cancellation_reason===command.body.reason)
  &&doc.lines.length===command.lines.length&&doc.lines.every(line=>command.lines.some(other=>other.meal_id===line.meal_id&&other.portions===line.portions));
}

export default function MealReservations({context:c}:{context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const synthetic=c.dataContext?.data_origin==='SYNTHETIC';
 const [day,setDay]=useState(()=>initialDate(c));
 const [agendaStart,setAgendaStart]=useState(day);
 const [refresh,reload]=useState(0);
 const [mode,setMode]=useState<'create'|'cancel'|null>(null);
 const [reference,setReference]=useState(''),[reason,setReason]=useState('');
 const [lines,setLines]=useState<DraftLine[]>(()=>[emptyLine()]);
 const [cancelling,setCancelling]=useState<Document|null>(null);
 const [phase,setPhase]=useState<NavigationPhase>('clean');
 const [error,setError]=useState(''),[notice,setNotice]=useState<{reference:string;kind:Command['kind']}|null>(null);
 const live=useRef<NavigationPhase>('clean'),mounted=useRef(true),command=useRef<Command|null>(null);
 const phaseTo=(value:NavigationPhase)=>{live.current=value;setPhase(value)};
 const frozen=()=>live.current==='pending'||live.current==='uncertain';
 const locked=phase==='pending'||phase==='uncertain';
 const docs=useWorkdayData(c,day?'/meal-reservations?'+new URLSearchParams({branch_id:c.branch,service_date:day}):null,refresh);
 const catalog=useWorkdayData(c,'/stock/catalog?branch_id='+encodeURIComponent(c.branch),refresh);
 const meals:Row[]=Array.isArray(catalog.data?.meals)?catalog.data!.meals:[];
 const mealLabel=(id:string)=>name(meals.find(row=>row.meal_id===id)?.meal_name||id);
 const report=docs.data;
 const valid=report?.branch_id===c.branch&&report.service_date===day&&report.data_origin===c.dataContext?.data_origin
  &&report.usage_mode===c.dataContext?.usage_mode&&Array.isArray(report.items)
  &&report.items.every((item:unknown)=>validDocument(item,c.branch,day))&&Array.isArray(report.confirmed_portions)
  &&report.confirmed_portions.every((item:any)=>typeof item?.meal_id==='string'&&Number.isSafeInteger(item.portions)&&item.portions>=0);
 const canWrite=valid&&report?.write_allowed===true&&!c.workspaceBlocked&&['admin','manager'].includes(c.user.role)&&c.dataContext?.operations_enabled===true;
 const documents:Document[]=valid?report!.items:[];
 const cancelCurrent=!!cancelling&&documents.some(doc=>doc.id===cancelling.id&&doc.status==='confirmed'&&doc.version===cancelling.version);
 const summary:PortionLine[]=valid?report!.confirmed_portions:[];
 const allocations=new Map<string,{id:string;reference:string;portions:number}[]>();
 for(const doc of documents){
  if(doc.status!=='confirmed')continue;
  for(const line of doc.lines){
   const orders=allocations.get(line.meal_id)??[];
   orders.push({id:doc.id,reference:doc.reference,portions:line.portions});
   allocations.set(line.meal_id,orders);
  }
 }
 const canCreate=reference.trim().length>0&&reference.trim().length<=120&&lines.length>0&&lines.length<=1000
  &&new Set(lines.map(line=>line.meal_id)).size===lines.length
  &&lines.every(line=>meals.some(meal=>meal.meal_id===line.meal_id)&&/^[1-9][0-9]*$/.test(line.quantity)&&supported(Number(line.quantity)));

 function clear(){
  if(frozen())return false;
  setMode(null);setCancelling(null);setReference('');setReason('');setLines([emptyLine()]);command.current=null;setError('');phaseTo('clean');return true;
 }
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>c.registerNavigationBlocker?.({read:()=>live.current,discard:clear}),[c.registerNavigationBlocker]);
 function edit(action:()=>void){
  if(frozen())return;
  command.current=null;phaseTo('dirty');setError('');setNotice(null);action();
 }
 function changeDay(value:string,keepAgenda=false){
  if(day===value)return;
  const apply=()=>{if(clear()){setNotice(null);setDay(value);if(!keepAgenda)setAgendaStart(value)}};
  if(c.requestTransition)c.requestTransition(apply);else if(!frozen())apply();
 }
 function openForm(kind:'create'|'cancel',doc?:Document){
  if(frozen()||mode||!canWrite)return;
  setNotice(null);setError('');setMode(kind);setCancelling(doc||null);
 }
 async function save(){
  if(live.current==='pending'||!c.online)return;
  if(!command.current){
   if(!canWrite||!mode||c.workspaceBlocked)return;
   if(mode==='create'&&canCreate){
    const selected=lines.map(line=>({meal_id:line.meal_id,portions:Number(line.quantity)}));
    const body={branch_id:c.branch,service_date:day,reference:reference.trim(),lines:selected};
    command.current={kind:mode,path:'/meal-reservations',body,key:crypto.randomUUID(),reference:body.reference,lines:selected};
   }else if(mode==='cancel'&&cancelling&&cancelCurrent&&reason.trim().length>=3){
    command.current={kind:mode,path:'/meal-reservations/'+encodeURIComponent(cancelling.id)+'/cancel',key:crypto.randomUUID(),
      documentId:cancelling.id,reference:cancelling.reference,lines:cancelling.lines,
      body:{branch_id:c.branch,expected_version:cancelling.version,reason:reason.trim()}};
   }else return;
  }
  const sent=command.current,csrf=api.csrf,wasUnknown=live.current==='uncertain';
  const current=()=>mounted.current&&command.current===sent&&api.csrf===csrf;
  phaseTo('pending');setError('');
  try{
   const result=await api.post(sent.path,sent.body,{'Idempotency-Key':sent.key});
   if(!current())return;
   if(!validDocument(result,c.branch,day)||!matchesReceipt(result,sent))throw new Error('Unexpected reservation receipt');
   phaseTo('clean');clear();setNotice({reference:result.reference,kind:sent.kind});reload(n=>n+1);
  }catch(caught){
   if(!current())return;
   const definite=caught instanceof ApiError&&caught.status>=400&&caught.status<500&&![408,425,429].includes(caught.status);
   if(!definite||wasUnknown&&caught instanceof ApiError&&[401,403].includes(caught.status)){phaseTo('uncertain');return}
   command.current=null;phaseTo('dirty');reload(n=>n+1);
   const code=caught instanceof ApiError?caught.code:'';
   setError(code.includes('REFERENCE')?w('Осы күнге басқа тапсырыс кодын енгізіңіз.','Для этой даты укажите другой код заказа.'):
    caught instanceof ApiError&&caught.status===409?w('Тапсырыс немесе күн күйі өзгерді. Тізімді тексеріңіз.','Состояние заказа или дня изменилось. Проверьте обновлённый список.'):
    w('Тапсырысты сақтау мүмкін болмады. Күнді, тағамдарды және рұқсатты тексеріңіз.','Не удалось сохранить заказ. Проверьте дату, блюда и права доступа.'));
  }
 }
 const changeLine=(id:string,patch:Partial<DraftLine>)=>edit(()=>setLines(current=>current.map(line=>line.id===id?{...line,...patch}:line)));
 return <div className="meal-reservations">
  <header className="reservation-header"><div><h1>{w('Банкеттер мен тапсырыстар','Банкеты и заказы')}</h1>
   <p>{w('Алдын ала расталған порциялар. Оларды дайындау жоспарына қосу туралы шешімді басқарушы қабылдайды.','Здесь учитываются заранее подтверждённые порции. Управляющий решает, как учесть их при планировании.')}</p></div>
   <label>{w('Қызмет көрсету күні','Дата обслуживания')}<input type="date" value={day} disabled={synthetic||locked} onChange={e=>changeDay(e.target.value)}/></label>
  </header>
  {notice&&<p className="alert success" role="status">{notice.kind==='create'?w('Тапсырыс расталды','Заказ подтверждён'):w('Тапсырыс күшін жойды','Заказ отменён')} · <strong>{notice.reference}</strong></p>}
  {error&&<p className="alert warning" role="alert">{error}</p>}
  {agendaStart&&c.dataContext?.data_origin==='REAL'&&<ReservationAgenda context={c} start={agendaStart} selected={day} revision={refresh}
   locked={locked} onSelect={value=>changeDay(value,true)}/>}
  {!day?<p>{w('Қызмет көрсету күнін таңдаңыз.','Выберите дату обслуживания.')}</p>:docs.loading?<p role="status">{c.t('loading')}</p>:(!valid||docs.error)?<p role="alert" className="alert warning">{w('Күннің тапсырыстарын жүктеу мүмкін болмады.','Не удалось загрузить заказы на этот день.')} <button className="text-button" onClick={()=>reload(n=>n+1)}>{c.t('retry')}</button></p>:<>
   <section className="panel reservation-card"><div className="reservation-title"><div><span className="planning-eyebrow">{date(day)} · {c.branchName||c.branch}</span>
    <h2>{w('Расталған порциялар','Подтверждённые порции')}</h2></div>
    {canWrite&&!mode&&<button className="button primary" disabled={!c.online||!meals.length} onClick={()=>openForm('create')}><Plus size={16}/>{w('Тапсырыс қосу','Добавить заказ')}</button>}</div>
    {summary.length?<ul className="reservation-totals">{summary.map(line=>{
     const orders=allocations.get(line.meal_id)??[];
     return <li key={line.meal_id}><details>
      <summary aria-label={mealLabel(line.meal_id)+' · '+line.portions+' · '+w('Тапсырыстар бойынша','По заказам')}><span>{mealLabel(line.meal_id)}</span><strong>{line.portions}</strong></summary>
      {orders.length>0&&orders.reduce((sum,order)=>sum+order.portions,0)===line.portions?
       <ul>{orders.map(order=><li key={order.id}>{order.reference} · {order.portions} {w('порция','порц.')}</li>)}</ul>:
       <p className="alert warning">{w('Тапсырыстар бойынша бөлініс расталмады.','Распределение по заказам не подтверждено.')}</p>}
     </details></li>;
    })}</ul>:
    <p>{w('Бұл күнге расталған порциялар жоқ.','На эту дату подтверждённых порций пока нет.')}</p>}
    {report?.day_closed&&<p>{w('Күн жабылды. Тапсырыстарды көруге болады.','День закрыт. Заказы доступны для просмотра.')}</p>}
    {catalog.error&&<p className="alert warning" role="alert">{w('Тағамдар анықтамалығы жүктелмеді.','Справочник блюд не загрузился.')} <button className="text-button" onClick={()=>reload(n=>n+1)}>{c.t('retry')}</button></p>}
    {canWrite&&!catalog.loading&&!catalog.error&&!meals.length&&<p>{w('Тапсырыс қабылдау үшін тағамдар анықтамалығын толтырыңыз.','Для приёма заказов заполните справочник блюд.')}</p>}
   </section>
  </>}
  {mode&&<section className="panel reservation-card"><h2>{mode==='create'?w('Жаңа тапсырыс','Новый заказ'):w('Тапсырыстың күшін жою','Отмена заказа')}{cancelling?' · '+cancelling.reference:''}</h2>
   <form onSubmit={event=>{event.preventDefault();void save()}}>
    <fieldset disabled={locked}>
     {mode==='create'?<>
      <label>{w('Тапсырыс коды','Код заказа')}<input value={reference} maxLength={120} placeholder="BNQ-014" onChange={e=>edit(()=>setReference(e.target.value))}/></label>
      <p className="muted">{w('Тек ішкі кодты жазыңыз. Клиенттің аты-жөні мен телефоны қажет емес.','Укажите внутренний код. ФИО и телефон клиента не нужны.')}</p>
      {lines.map((line,i)=><div className="reservation-line" key={line.id}>
       <label>{w('Тағам','Блюдо')} {i+1}<select value={line.meal_id} onChange={e=>changeLine(line.id,{meal_id:e.target.value})}><option value="">{w('Тағам таңдаңыз','Выберите блюдо')}</option>{meals.map(meal=><option key={meal.meal_id} value={meal.meal_id} disabled={lines.some(other=>other.id!==line.id&&other.meal_id===meal.meal_id)}>{name(meal.meal_name||meal.meal_id)}</option>)}</select></label>
       <label>{w('Порция саны','Количество порций')} {i+1}<input inputMode="numeric" pattern="[1-9][0-9]*" maxLength={10} value={line.quantity} onChange={e=>changeLine(line.id,{quantity:e.target.value})}/></label>
       {lines.length>1&&<button className="icon-button" type="button" aria-label={w('Жолды алып тастау','Убрать строку')+' '+(i+1)} onClick={()=>edit(()=>setLines(current=>current.filter(row=>row.id!==line.id)))}><Trash2 size={16}/></button>}
      </div>)}
      {lines.length<Math.min(1000,meals.length)&&<button className="text-button" type="button" onClick={()=>edit(()=>setLines(current=>[...current,emptyLine()]))}><Plus size={15}/>{w('Тағам қосу','Добавить блюдо')}</button>}
     </>:<label>{w('Күшін жою себебі','Причина отмены')}<textarea rows={2} maxLength={1000} value={reason} onChange={e=>edit(()=>setReason(e.target.value))}/></label>}
    </fieldset>
    {phase==='uncertain'&&<p className="alert warning" role="alert">{w('Сервер жауабы расталмады. Нәтижені сол сұраумен тексеріңіз.','Ответ сервера не подтверждён. Проверьте результат повтором того же запроса.')}</p>}
    <div className="reservation-actions"><button className="button primary" type="submit" disabled={!c.online||phase==='pending'||phase!=='uncertain'&&(!canWrite||(mode==='create'?!canCreate:!cancelCurrent||reason.trim().length<3))}>
     {phase==='uncertain'?w('Нәтижені қайта тексеру','Проверить результат повторно'):phase==='pending'?c.t('loading'):mode==='create'?w('Тапсырысты растау','Подтвердить заказ'):w('Күшін жоюды растау','Подтвердить отмену')}</button>
     {!locked&&<button className="text-button" type="button" onClick={()=>{if(c.requestTransition)c.requestTransition(()=>clear());else clear()}}>{w('Жабу','Закрыть')}</button>}</div>
   </form>
  </section>}
  {valid&&documents.length>0&&<section className="panel reservation-card"><h2>{w('Күннің тапсырыстары','Заказы на день')}</h2><ul className="reservation-documents">{documents.map(doc=><li key={doc.id}><div className="reservation-title"><strong><CalendarDays size={16}/>{doc.reference}</strong><span>{doc.status==='confirmed'?w('Расталды','Подтверждён'):w('Күші жойылды','Отменён')}</span></div>
    <ul>{doc.lines.map(line=><li key={line.meal_id}>{mealLabel(line.meal_id)} · {line.portions}</li>)}</ul>
    {doc.status==='cancelled'&&doc.cancellation_reason&&<p>{doc.cancellation_reason}</p>}
    {canWrite&&!mode&&doc.status==='confirmed'&&<button className="text-button" disabled={!c.online} onClick={()=>openForm('cancel',doc)}>{w('Тапсырыстың күшін жою','Отменить заказ')} · {doc.reference}</button>}
  </li>)}</ul></section>}
 </div>
}
