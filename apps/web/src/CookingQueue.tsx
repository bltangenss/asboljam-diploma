import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,name,type Context} from './shared';
import type {NavigationPhase} from './navigationGuard';
import KitchenScreenAwake from './KitchenScreenAwake';
import './meal-reservations.css';

type Stage='waiting'|'in_progress'|'ready';
type Block='no_working_plan'|'outside_business_day'|'day_closed'|'plan_changed'|'read_only';
type Dish={meal_id:string;meal_name:string;planned_portions:number;state:Stage;revision:number;actor_id:string|null;recorded_at:string|null};
type Previous=Dish & {selection_id:string;selection_version:number;production_plan_id:string};
type Selection={id:string;version:number;production_plan_id:string;plan_name:string};
type Board={branch_id:string;target_date:string;business_today:string;data_origin:string;usage_mode:string;timezone:string;selection:Selection|null;
 write_allowed:boolean;blocked_reason:Block|null;rows:Dish[];previous_rows:Previous[]};
type Body={branch_id:string;target_date:string;selection_id:string;expected_working_version:number;meal_id:string;expected_revision:number;state:Stage;
 reason?:string;acknowledge_previous?:boolean};
type Attempt={key:string;body:Body;from:Stage;planId:string};
type Edit={mealId:string;to:Stage;from:Stage;revision:number;selectionId:string;previous:boolean};
const stages:Record<Stage,[string,string]>={waiting:['Кезекте','Ожидает'],in_progress:['Дайындалып жатыр','В работе'],ready:['Дайын','Готово']};
const blocks:Record<Block,[string,string]>={
 no_working_plan:['Бұл күнге жұмыс жоспары таңдалмаған.','На этот день ещё не выбран рабочий план.'],
 outside_business_day:['Күйді тек ағымдағы жұмыс күнінде өзгертуге болады.','Менять статус можно только в текущий рабочий день.'],
 day_closed:['Ауысым жабылды. Белгілерді көруге болады.','Смена закрыта. Отметки доступны для просмотра.'],
 plan_changed:['Жұмыс жоспарының негізі өзгерді. Дайындау жоспарын қайта тексеріңіз.','Основание рабочего плана изменилось. Проверьте план приготовления.'],
 read_only:['Күйді басқарушы немесе әкімші өзгертеді.','Менять статусы могут управляющий и администратор.'],
};
const text=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0;
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
const timestamp=(value:unknown):value is string=>text(value)&&Number.isFinite(Date.parse(value));
function validDay(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
 const time=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
function validDish(row:Dish){
 return row&&text(row.meal_id)&&text(row.meal_name)&&positive(row.planned_portions)&&row.planned_portions<=1e9&&
  Object.hasOwn(stages,row.state)&&(row.revision===0?row.state==='waiting'&&row.actor_id===null&&row.recorded_at===null:
  positive(row.revision)&&text(row.actor_id)&&timestamp(row.recorded_at));
}
function validBoard(board:Board,c:Context,day:string){
 if(!board||board.branch_id!==c.branch||board.target_date!==day||!validDay(board.business_today)||board.data_origin!==c.dataContext?.data_origin||
    board.usage_mode!==c.dataContext?.usage_mode||board.timezone!==(c.dataContext?.timezone||'UTC')||
    typeof board.write_allowed!=='boolean'||!(board.blocked_reason===null||Object.hasOwn(blocks,board.blocked_reason))||
    board.write_allowed!==(board.blocked_reason===null)||!Array.isArray(board.rows)||!Array.isArray(board.previous_rows))return false;
 const selection=board.selection;
 if(!selection)return selection===null&&!board.write_allowed&&board.rows.length===0&&board.previous_rows.length===0;
 if(!text(selection.id)||!text(selection.production_plan_id)||!text(selection.plan_name)||!positive(selection.version))return false;
 if(board.write_allowed&&(board.business_today!==day||!['admin','manager'].includes(c.user.role)))return false;
 return board.rows.every(validDish)&&new Set(board.rows.map(row=>row.meal_id)).size===board.rows.length&&
  board.previous_rows.every(row=>validDish(row)&&row.state!=='waiting'&&text(row.selection_id)&&row.selection_id!==selection.id&&
    text(row.production_plan_id)&&positive(row.selection_version)&&row.selection_version<selection.version)&&
  new Set(board.previous_rows.map(row=>JSON.stringify([row.selection_id,row.meal_id]))).size===board.previous_rows.length;
}
function receiptMatches(r:any,attempt:Attempt,actorId:string){
 const b=attempt.body;
 return r&&r.branch_id===b.branch_id&&r.target_date===b.target_date&&r.selection_id===b.selection_id&&
  r.selection_version===b.expected_working_version&&r.production_plan_id===attempt.planId&&r.meal_id===b.meal_id&&r.previous_state===attempt.from&&
  r.state===b.state&&r.revision===b.expected_revision+1&&r.reason===(b.reason??null)&&r.acknowledge_previous===(b.acknowledge_previous??false)&&
  r.actor_id===actorId&&timestamp(r.recorded_at);
}

export default function CookingQueue({context:c}:{context:Context}){
 const synthetic=c.dataContext?.data_origin==='SYNTHETIC';
 const [day,setDay]=useState(()=>synthetic?'2026-01-01':c.dataContext?.business_date??'');
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 return <div className="meal-reservations" style={{overflowWrap:'anywhere',minWidth:0}} data-testid="cooking-queue">
  <header className="reservation-header"><div><h1>{w('Дайындау кезегі','Очередь готовки')}</h1>
   <p>{w('Жұмыс жоспарындағы тағамды дайындауды бастағанда немесе аяқтағанда белгілеңіз. Нақты порция саны ауысымды жапқанда енгізіледі.',
    'Отмечайте, когда начали и закончили готовить блюдо рабочего плана. Фактическое число порций указывают при закрытии смены.')}</p></div>
   <label>{w('Жұмыс күні','Рабочая дата')}<input type="date" disabled={synthetic} value={day} onChange={e=>{
    const value=e.target.value;if(!validDay(value))return;
    if(c.requestTransition)c.requestTransition(()=>setDay(value));else setDay(value);
   }}/></label>
  </header>
  {validDay(day)&&<QueueDay key={day} c={c} day={day}/>}
 </div>;
}

function QueueDay({c,day}:{c:Context;day:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [board,setBoard]=useState<Board|null>(null),[refresh,setRefresh]=useState(0),[reading,setReading]=useState(true),[failed,setFailed]=useState(false);
 const [verifiedAt,setVerifiedAt]=useState<string|null>(null);
 const [edit,setEdit]=useState<Edit|null>(null),[reason,setReason]=useState(''),[ack,setAck]=useState(false);
 const [filter,setFilter]=useState<{selection:string;stage:Stage|'all'}|null>(null);
 const [phase,setPhase]=useState<NavigationPhase>('clean'),live=useRef<NavigationPhase>('clean');
 const [message,setMessage]=useState(''),[problem,setProblem]=useState('');
 const outgoing=useRef<Attempt|null>(null),mounted=useRef(true);
 const origin=c.dataContext?.data_origin,usage=c.dataContext?.usage_mode,zone=c.dataContext?.timezone;
 const canManage=['admin','manager'].includes(c.user.role);
 const locked=phase==='pending'||phase==='uncertain';
 function changePhase(value:NavigationPhase){live.current=value;setPhase(value)}
 function reset(){
  if(live.current==='pending'||live.current==='uncertain')return false;
  outgoing.current=null;setEdit(null);setReason('');setAck(false);changePhase('clean');return true;
 }
 function reload(){setReading(true);setRefresh(value=>value+1)}
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>c.registerNavigationBlocker?.({read:()=>live.current,discard:reset}),[c.registerNavigationBlocker]);
 useEffect(()=>{
  if(!c.online){setReading(false);return}
  let active=true;const controller=new AbortController();
  const timeout=window.setTimeout(()=>controller.abort(),30000);
  setReading(true);setFailed(false);
  const path='/cooking-queue?'+new URLSearchParams({branch_id:c.branch,target_date:day});
  void api.request<Board>(path,{signal:controller.signal}).then(value=>{
   if(!active)return;
   if(!validBoard(value,c,day))throw new Error('Cooking queue scope or state mismatch');
   setBoard(value);setVerifiedAt(new Date().toISOString());
  }).catch(()=>{if(active){setFailed(true);setBoard(null)}}).finally(()=>{window.clearTimeout(timeout);if(active)setReading(false)});
  return()=>{active=false;window.clearTimeout(timeout);controller.abort()};
 },[c.branch,c.user.id,c.user.role,origin,usage,zone,day,refresh,c.revision,c.online]);
 useEffect(()=>{
  if(!c.online||reading)return;
  const refreshVisible=()=>{if(document.visibilityState==='visible'&&live.current==='clean')reload()};
  const timer=window.setInterval(refreshVisible,30000);
  document.addEventListener('visibilitychange',refreshVisible);
  return()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',refreshVisible)};
 },[c.online,reading]);
 function begin(row:Dish,to:Stage){
  if(!board?.selection||!board.write_allowed||reading||!c.online||!canManage||live.current!=='clean')return;
  const previous=row.state==='waiting'&&board.previous_rows.some(p=>p.meal_id===row.meal_id);
  const draft={mealId:row.meal_id,to,from:row.state,revision:row.revision,selectionId:board.selection.id,previous};
  setMessage('');setProblem('');
  if(previous||to==='waiting'||row.state==='ready'){setEdit(draft);changePhase('dirty')}
  else void send(draft);
 }
 async function send(draft?:Edit){
  if(live.current==='pending'||!canManage||!c.online)return;
  if(!outgoing.current){
   if(!draft||!board?.write_allowed||reading||!board.selection)return;
   const row=board.rows.find(item=>item.meal_id===draft.mealId);
   if(!row||row.revision!==draft.revision||row.state!==draft.from||draft.selectionId!==board.selection.id){
    reset();setProblem(w('Кезек өзгерді. Тағамды қайта тексеріңіз.','Очередь изменилась. Проверьте блюдо ещё раз.'));reload();return;
   }
   const needsReason=draft.previous||draft.to==='waiting'||draft.from==='ready';
   if(needsReason&&(reason.trim().length<3||reason.trim().length>1000)||draft.previous&&!ack)return;
   outgoing.current={key:crypto.randomUUID(),from:row.state,planId:board.selection.production_plan_id,
    body:{branch_id:c.branch,target_date:day,selection_id:board.selection.id,expected_working_version:board.selection.version,
     meal_id:row.meal_id,expected_revision:row.revision,state:draft.to,...(needsReason?{reason:reason.trim()}:{}),
     ...(draft.previous?{acknowledge_previous:true}:{})}};
  }
  const attempt=outgoing.current,wasUncertain=live.current==='uncertain';
  const current=()=>mounted.current&&outgoing.current===attempt;
  changePhase('pending');setProblem('');setMessage('');
  try{
   const receipt=await api.request('/cooking-queue/transitions',{method:'POST',body:JSON.stringify(attempt.body),
    headers:{'Idempotency-Key':attempt.key},signal:AbortSignal.timeout(30000)});
   if(!current())return;
   if(!receiptMatches(receipt,attempt,c.user.id))throw new Error('Cooking queue receipt mismatch');
   changePhase('clean');reset();reload();setMessage(w('Күй сақталды','Статус сохранён')+' · '+w(...stages[attempt.body.state]));
  }catch(error){
   if(!current())return;
   const definite=error instanceof ApiError&&error.status>=400&&error.status<500&&![408,425,429].includes(error.status)&&
    !error.code.endsWith('CONCURRENT_RETRY')&&!(wasUncertain&&[401,403].includes(error.status));
   if(!definite){changePhase('uncertain');return}
   changePhase('clean');reset();reload();
   setProblem(error.status===409?w('Жоспар немесе тағамның күйі өзгерді. Жаңартылған кезекті тексеріңіз.',
    'План или статус блюда изменился. Проверьте обновлённую очередь.'):w('Күйді сақтау мүмкін болмады. Деректер мен рұқсатты тексеріңіз.',
    'Не удалось сохранить статус. Проверьте данные и права доступа.'));
  }
 }
 const authorship=(row:Dish)=>row.recorded_at&&<div><small>{row.actor_id===c.user.id?w('Сіз','Вы'):w('Басқа қызметкер','Другой сотрудник')} ·{' '}
  <time dateTime={row.recorded_at}>{new Date(row.recorded_at).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:board?.timezone})}</time></small>
  <details><summary>{w('Қызметкер идентификаторы','Идентификатор сотрудника')}</summary><code>{row.actor_id}</code></details></div>;
 const currentDish=board?.rows.find(row=>row.meal_id===edit?.mealId);
 const draftMatches=Boolean(edit&&board?.write_allowed&&board.selection?.id===edit.selectionId&&
  currentDish?.revision===edit.revision&&currentDish.state===edit.from);
 const rows=board?.rows??[];
 const stage=rows.length>1&&filter&&board?.selection?.id===filter.selection?filter.stage:'all';
 const shown=stage==='all'?rows:rows.filter(row=>row.state===stage);
 return <>
  <div className="reservation-actions"><strong>{c.branchName||c.branch} · {date(day)}</strong>
   <button type="button" className="text-button" disabled={!c.online||reading||locked||phase==='dirty'&&draftMatches} onClick={reload}>{w('Кезекті жаңарту','Обновить очередь')}</button>
   <KitchenScreenAwake lang={c.lang}/></div>
  {verifiedAt&&<p><small>{w('Кезек соңғы рет тексерілді','Последняя проверка очереди')} · <time dateTime={verifiedAt}>
   {new Date(verifiedAt).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone||'UTC'})}</time></small></p>}
  {!c.online&&<p className="alert warning" role="status">{w('Желі жоқ. Кезекті жаңарту үшін қайта қосылыңыз.','Нет связи. Для обновления очереди подключитесь к сети.')}</p>}
  {board&&reading&&<p role="status">{w('Кезек жаңартылып жатыр. Төменде алдыңғы тексерудің күйі көрсетілген.',
   'Обновляем очередь. Ниже показаны статусы на момент предыдущей проверки.')}</p>}
  {message&&<p role="status" className="alert success">{message}</p>}
  {problem&&<p role="alert" className="alert warning">{problem}</p>}
  {phase==='uncertain'&&<div className="alert warning" role="alert"><div>{w('Сақтау нәтижесі белгісіз. Сол өтінімнің нәтижесін тексеріңіз.',
    'Результат сохранения неизвестен. Проверьте тот же запрос.')} <button type="button" className="button secondary" disabled={!c.online} onClick={()=>void send()}>{w('Нәтижені тексеру','Проверить сохранение')}</button></div></div>}
  {failed&&<p role="alert" className="alert warning">{w('Кезек деректері расталмады.','Не удалось подтвердить данные очереди.')}</p>}
  {phase==='dirty'&&edit&&!draftMatches&&<div role="status" className="alert warning"><div>
   {w('Түзетудің бастапқы күйі расталмады. Кезекті жаңартыңыз немесе түзетуден бас тартыңыз.',
    'Исходный статус для исправления не подтверждён. Обновите очередь или отмените черновик.')}
   <button type="button" className="text-button" onClick={reset}>{w('Түзетуден бас тарту','Отменить черновик')}</button></div></div>}
  {!board&&reading&&<p role="status">{c.t('loading')}</p>}
  {board&&<>
   {board.selection&&<h2>{name(board.selection.plan_name)} · {w('нұсқа','версия')} {board.selection.version}</h2>}
   {board.blocked_reason&&<p role="status" className="alert info">{w(...blocks[board.blocked_reason])}
    {board.blocked_reason==='no_working_plan'&&canManage&&<button type="button" className="text-button" onClick={()=>c.go('/forecasts')}>{w('Жоспарды таңдау','Выбрать план')}</button>}</p>}
   {board.previous_rows.length>0&&<section className="panel reservation-card"><h2>{w('Алдыңғы жоспар бойынша дайындау','Готовка по предыдущим планам')}</h2>
    <p>{w('Жұмысты қайталамау үшін алдыңғы белгілерді тексеріңіз.','Проверьте прежние отметки, чтобы повторно не приготовить блюдо.')}</p>
    <ul className="reservation-documents">{board.previous_rows.map(row=><li key={row.selection_id+'|'+row.meal_id}>
     <strong>{name(row.meal_name)}</strong> · {w('нұсқа','версия')} {row.selection_version} · {row.planned_portions} {w('жоспарлы порция','порц. по плану')} · {w(...stages[row.state])}
     {authorship(row)}
    </li>)}</ul></section>}
   {board.selection&&<section className="panel reservation-card"><h2>{w('Осы жоспардың тағамдары','Блюда текущего плана')}</h2>
    {rows.length>1&&<label>{w('Тағамның күйі','Статус блюда')}<select value={stage} disabled={phase!=='clean'}
     onChange={e=>setFilter({selection:board.selection!.id,stage:e.target.value as Stage|'all'})}>
     <option value="all">{w('Барлық тағамдар','Все блюда')} · {rows.length}</option>
     {(Object.keys(stages) as Stage[]).map(s=><option key={s} value={s}>{w(...stages[s])} · {rows.filter(row=>row.state===s).length}</option>)}
    </select></label>}
    {!shown.length&&<p>{rows.length?w('Бұл күйде тағам жоқ.','Блюд с таким статусом пока нет.'):w('Жоспарда дайындалатын порция жоқ.','В плане нет порций к приготовлению.')}</p>}
    <ul className="reservation-documents">{shown.map(row=><li key={row.meal_id}>
     <strong>{name(row.meal_name)} · {row.planned_portions} {w('порция','порц.')}</strong> · {w(...stages[row.state])}
     {authorship(row)}
     {board.write_allowed&&canManage&&<div className="reservation-actions">
      {row.state!=='ready'&&<button type="button" className="button secondary" disabled={phase!=='clean'||reading||!c.online}
       onClick={()=>begin(row,row.state==='waiting'?'in_progress':'ready')}>{row.state==='waiting'?w('Дайындауды бастау','Начать готовить'):w('Дайын деп белгілеу','Отметить готовым')}</button>}
      {row.state!=='waiting'&&<button type="button" className="text-button" disabled={phase!=='clean'||reading||!c.online}
       onClick={()=>begin(row,row.state==='in_progress'?'waiting':'in_progress')}>{row.state==='ready'?w('Дайындауға қайтару','Вернуть в работу'):w('Кезекке қайтару','Вернуть в ожидание')}</button>}
     </div>}
     {edit?.mealId===row.meal_id&&currentDish&&draftMatches&&<form onSubmit={e=>{e.preventDefault();void send(edit)}}><fieldset disabled={locked||!c.online}>
      <legend>{name(currentDish.meal_name)} · {w(...stages[edit.to])}</legend>
      {edit.previous&&<label><span><input style={{width:'auto'}} type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>{' '}
       {w('Алдыңғы жоспардың белгілерін тексердім. Қайта бастауды растаймын.','Проверил отметки предыдущего плана и подтверждаю повторный старт.')}</span></label>}
      <label>{w('Себебі','Причина')}<input autoFocus type="text" minLength={3} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <div className="reservation-actions"><button type="submit" className="button primary" disabled={reading||reason.trim().length<3||edit.previous&&!ack}>{w('Өзгерісті растау','Подтвердить изменение')}</button>
       <button type="button" className="text-button" onClick={reset}>{w('Бас тарту','Отмена')}</button></div>
     </fieldset></form>}
    </li>)}</ul></section>}
  </>}
 </>;
}
