import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,fmt,name,type Context,type Row} from './shared';
import {useWorkdayData} from './workdayData';
import type {RegisterNavigationBlocker} from './navigationGuard';

const labels:Record<string,[string,string]>={
 observation:['Байқағаным','Наблюдение'],hypothesis:['Болжамды түсініктеме','Предположение'],
 late_delivery:['Жеткізу кешікті','Задержка поставки'],queue:['Кезек','Очередь'],sold_out:['Тағам таусылды','Блюдо закончилось'],
 service_interruption:['Қызмет көрсету үзілді','Перерыв в обслуживании'],event:['Іс-шара','Мероприятие'],other:['Басқа','Другое'],
};
const categories=['late_delivery','queue','sold_out','service_interruption','event','other'];
const sourceId=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const quantity=(v:unknown)=>typeof v==='number'&&Number.isFinite(v);
const localTime=(value:string,c:Context,zone:string)=>new Date(value).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone});
type Props={context:Context;day:string;meals:Row[];priorOnly?:boolean;onLock?:(locked:boolean)=>void;registerNoteGuard?:RegisterNavigationBlocker};

export default function ForecastDebrief(props:Props){
 const {context:c,day,meals}=props;
 if(!c.branch||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!['admin','manager','analyst'].includes(c.user.role)||!meals.length)return null;
 const key=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.source,c.dataContext?.usage_mode,day]);
 return <DebriefWorkspace key={key} {...props}/>;
}

function DebriefWorkspace({context:c,day,meals,priorOnly=false,onLock,registerNoteGuard}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const options=meals.filter(m=>sourceId(m.meal_id)).slice().sort((a,b)=>(b.absolute_error??-1)-(a.absolute_error??-1));
 const [meal,choose]=useState(''),[open,expand]=useState(false),[locked,lock]=useState(false);
 const selected=options.find(m=>m.meal_id===meal)??options[0];
 useLayoutEffect(()=>{onLock?.(locked);return()=>onLock?.(false)},[locked,onLock]);
 if(!selected)return null;
 return <details className="review-details" data-testid={priorOnly?'planning-debrief':'forecast-debrief'} onToggle={e=>{
  if(!e.currentTarget.open&&locked){e.currentTarget.open=true;return}expand(e.currentTarget.open);
 }}>
  <summary>{priorOnly?w('Бұрынғы осы апта күніндегі жазбалар','Записи прошлых смен в этот день недели'):w('Болжам мен сатылым неге алшақтады?','Почему прогноз разошёлся с продажами?')}</summary>
  {open&&<><label>{c.t('meal')}<select value={selected.meal_id} disabled={locked} onChange={e=>choose(e.target.value)}>
   {options.map(m=><option key={m.meal_id} value={m.meal_id}>{name(m.meal_name||m.meal_id)}</option>)}</select></label>
   <NotePanel key={selected.meal_id} c={c} day={day} meal={selected.meal_id} priorOnly={priorOnly} onLock={lock} registerNoteGuard={registerNoteGuard}/></>}
 </details>;
}

function StockoutEvidence({evidence, c, historical=false}:{evidence:Row;c:Context;historical?:boolean}){
 if(evidence.stockout!==true)return null;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const legacy=historical&&!('stockout_observation' in evidence);
 const observation=legacy?evidence:evidence.stockout_observation;
 if(!observation){
  return <p>{w('Тағам таусылды. Берілмеген порциялар туралы расталған дерек жоқ.','Блюдо закончилось. Подтверждённых данных о невыданных порциях нет.')}</p>;
 }
 return <p>{w('Тағам таусылды.','Блюдо закончилось.')} {observation.stockout_time&&<>{w('Таусылған уақыт','Начало перерыва')} {observation.stockout_time}. </>}
  {observation.replenished_time&&<>{w('Қайта берілген уақыт','Снова в продаже с')} {observation.replenished_time}. </>}
  {quantity(observation.recorded_interval_minutes)&&<>{w('Тіркелген үзіліс','Записанный перерыв')} {fmt(observation.recorded_interval_minutes)} {w('мин.','мин.')} </>}
  {legacy?w('Бұл нұсқада берілмеген порциялар саны сақталмаған.','Число невыданных порций в этой версии не сохранялось.'):
   quantity(observation.unserved_portions)?<>{w('Саналған, бірақ берілмеген порциялар','Посчитано невыданных порций')} · <strong>{fmt(observation.unserved_portions)}</strong></>:
   w('Берілмеген порциялар саны белгісіз.','Число невыданных порций неизвестно.')}</p>;
}
function NoteView({note:n,c,zone}:{note:Row;c:Context;zone:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,idx=c.lang==='kk'?0:1;
 return <article><strong>{labels[n.classification]?.[idx]} · {labels[n.category]?.[idx]}</strong><p>{n.text}</p>
  <small>{date(n.business_date)} · {w('Енгізген уақыт','Внесено')} {localTime(n.recorded_at,c,zone)} · {w('нұсқа','версия')} {n.version}</small>
  {n.revision_reason&&<p>{w('Түзету себебі','Причина исправления')} · {n.revision_reason}</p>}
  <details><summary>{w('Жазба жасалған кездегі деректер','Данные в момент записи')}</summary>
   <p>{w('Болжам','Прогноз')} {fmt(n.evidence.forecast_point,1)} · {w('Сатылды','Продано')} {fmt(n.evidence.actual_units)} · {w('Жабылу нұсқасы','Версия закрытия')} {fmt(n.evidence.closure_version)}</p>
   <StockoutEvidence evidence={n.evidence} c={c} historical/>
   {n.evidence.forecast_id&&<small>{w('Болжам есебінің нөмірі','Номер расчёта прогноза')} · {n.evidence.forecast_id}</small>}
  </details>
  {n.fact_state!=='unchanged'&&<p className="alert warning">{n.fact_state==='changed'?w('Жазба жасалғаннан кейін ауысым деректері өзгерді.','После записи изменились данные смены.'):w('Бастапқы ауысым деректері қазір расталмаған.','Исходные данные смены сейчас не подтверждены.')}{' '}
   {w('Жазба жасалғандағы сатылым','Продажи в момент записи')} · {fmt(n.evidence.actual_units)}.</p>}
  {n.forecast_changed&&<p>{w('Салыстырылатын болжам өзгерген.','В текущей сверке выбран другой прогноз.')}</p>}
  {n.closure_changed&&<small>{w('Ауысым жабылуының нұсқасы өзгерген.','Версия закрытия смены изменилась.')}</small>}
 </article>;
}
function validNote(n:Row,meal:string){
 return n&&sourceId(n.id)&&n.meal_id===meal&&['observation','hypothesis'].includes(n.classification)&&categories.includes(n.category)&&
  typeof n.text==='string'&&Number.isInteger(n.version)&&n.version>0&&Number.isFinite(Date.parse(n.recorded_at))&&
  n.evidence?.meal_id===meal&&n.evidence.business_date===n.business_date&&['unchanged','changed','unverified'].includes(n.fact_state);
}
function NotePanel({c,day,meal,priorOnly,onLock,registerNoteGuard}:{c:Context;day:string;meal:string;priorOnly:boolean;onLock:(l:boolean)=>void;registerNoteGuard?:RegisterNavigationBlocker}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [revision,refresh]=useState(0),[cursor,setCursor]=useState(0),[locked,lock]=useState(false),[saved,setSaved]=useState(false);
 useLayoutEffect(()=>{onLock(locked);return()=>onLock(false)},[locked,onLock]);
 const path='/forecast-debrief?'+new URLSearchParams({branch_id:c.branch,business_date:day,meal_id:meal,cursor:String(cursor)});
 const state=useWorkdayData(c,path,revision),d=state.data,e=d?.evidence;
 const valid=d&&d.branch_id===c.branch&&d.business_date===day&&d.meal_id===meal&&d.data_origin===c.dataContext?.data_origin&&
  d.usage_mode===c.dataContext?.usage_mode&&d.timezone===(c.dataContext?.timezone??'UTC')&&e?.business_date===day&&e?.meal_id===meal&&
  /^[a-f0-9]{64}$/.test(d.evidence_fingerprint)&&Array.isArray(d.notes)&&d.notes.every((n:Row)=>validNote(n,meal)&&n.business_date===day)&&
  Array.isArray(d.previous)&&d.previous.every((pair:Row)=>validNote(pair?.latest,meal)&&pair.latest.business_date<day&&
   (pair.known_before_target===null||validNote(pair.known_before_target,meal)&&pair.known_before_target.business_date===pair.latest.business_date&&pair.known_before_target.classification===pair.latest.classification))&&
  d.versions&&Object.entries(d.versions).every(([k,v])=>['observation','hypothesis'].includes(k)&&Number.isSafeInteger(v)&&Number(v)>0);
 const [last,setLast]=useState<Row|null>(null);
 useEffect(()=>{if(valid)setLast(d)},[valid,d]);
 const doc=valid?d:locked?last:null;
 if(!doc)return state.loading?<p role="status">{c.t('loading')}</p>:<p role="alert">{w('Жазбалар жүктелмеді.','Журнал не удалось загрузить.')} <button className="text-button" onClick={()=>refresh(n=>n+1)}>{c.t('retry')}</button></p>;
 const evidence=doc.evidence,zone=doc.timezone,eligible=doc.can_record===true&&sourceId(evidence.forecast_id)&&
  evidence.fact_status==='closed'&&quantity(evidence.forecast_point)&&quantity(evidence.actual_units);
 return <div><p>{date(day)} · {doc.data_origin} / {doc.usage_mode} · {zone}</p>
  {!priorOnly&&<>
   <p>{w('Болжам','Прогноз')} <strong>{quantity(evidence.forecast_point)?fmt(evidence.forecast_point,1):'—'}</strong> · {w('Сатылды','Продано')} <strong>{quantity(evidence.actual_units)?fmt(evidence.actual_units):'—'}</strong> ·
    {' '}{w('Болжам минус сатылым','Прогноз минус продажи')} {quantity(evidence.delta)?fmt(evidence.delta,1):'—'} {w('порция','порц.')}</p>
   <StockoutEvidence evidence={evidence} c={c}/>
   <p>{w('Куә болған оқиға мен оның сатылымға ықпалы туралы жорамалды бөлек жазыңыз. Жазбалар үлгіні оқытуға берілмейді.','Запишите отдельно, что видели, и как это могло повлиять на продажи. Эти записи не используются для обучения модели.')}</p>
   {(['admin','manager'].includes(c.user.role)&&eligible||locked)&&<NoteEditor c={c} doc={doc} fresh={Boolean(valid)} onLock={lock} registerNoteGuard={registerNoteGuard}
    reload={confirmed=>{setSaved(confirmed);setCursor(0);refresh(n=>n+1)}}/>}
   {saved&&!locked&&<p role="status">{w('Жазба сақталды.','Запись сохранена.')}</p>}
   {!eligible&&doc.unavailable_reason&&<p>{doc.unavailable_reason==='forecast_source_unverified'?w('Бұл болжамның дерек көзі филиалдың қазіргі деректерімен расталмады.','Источник сохранённого прогноза не подтверждён для текущих данных филиала.'):
    w('Жазу үшін ауысым жабылып, сатылым мен алдын ала жасалған болжам расталуы қажет.','Запись доступна после закрытия смены при подтверждённых продажах и заблаговременном прогнозе. В демо используется учебный прогноз.')}</p>}
   <h4>{w('Осы ауысымның жазбалары','Записи этой смены')}</h4>
   {doc.notes.length?doc.notes.map((n:Row)=><NoteView key={n.id} note={n} c={c} zone={zone}/>):<p>{w('Жазба әлі жоқ.','Записей пока нет.')}</p>}
   {cursor>0&&<button disabled={locked} type="button" className="text-button" onClick={()=>setCursor(0)}>{w('Соңғы нұсқалар','Последние версии')}</button>}
   {Number.isSafeInteger(doc.next_cursor)&&<button disabled={locked} type="button" className="text-button" onClick={()=>setCursor(doc.next_cursor)}>{w('Ертеректегі нұсқалар','Более ранние версии')}</button>}
  </>}
  <h4>{w('Алдыңғы 8 аптадағы осындай күндер','Такой же день недели за предыдущие 8 недель')}</h4>
  {!doc.previous.length?<p>{w('Осы тағам бойынша салыстыруға жазба жоқ.','Для этого блюда на такие дни записей нет.')}</p>:doc.previous.map((pair:Row)=><section key={pair.latest.id}>
   {pair.known_before_target?<><p>{w('Таңдалған күн басталғанға дейін белгілі болған','Было известно до начала выбранного дня')}</p><NoteView c={c} zone={zone} note={pair.known_before_target}/></>:
    <p>{w('Ол күн басталғанда жазба әлі болмаған.','К началу выбранного дня этой записи ещё не было.')}</p>}
   {pair.latest.id!==pair.known_before_target?.id&&<details><summary>{w('Кейін енгізілген нұсқаны қарау','Посмотреть версию, внесённую позже')}</summary><NoteView c={c} zone={zone} note={pair.latest}/></details>}
  </section>)}</div>;
}

function NoteEditor({c,doc,fresh,onLock,reload,registerNoteGuard}:{c:Context;doc:Row;fresh:boolean;onLock:(l:boolean)=>void;reload:(confirmed:boolean)=>void;registerNoteGuard?:RegisterNavigationBlocker}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [kind,setKind]=useState('observation'),[category,setCategory]=useState(''),[text,setText]=useState(''),[correction,setCorrection]=useState('');
 const [phase,setPhase]=useState<'clean'|'dirty'|'saving'|'uncertain'|'conflict'>('clean'),[notice,setNotice]=useState('');
 const pending=useRef(false),live=useRef(true),command=useRef<{body:Row;key:string}|null>(null),base=useRef<Row|null>(null);
 const version=Number(doc.versions[kind]??0),hard=phase==='saving'||phase==='uncertain';
 const [requested,setRequested]=useState(false);
 const clear=()=>{command.current=null;base.current=null;setText('');setCategory('');setCorrection('');setPhase('clean')};
 useEffect(()=>{live.current=true;return()=>{live.current=false}},[]);
 useLayoutEffect(()=>{onLock(phase!=='clean');return()=>onLock(false)},[phase,onLock]);
 useLayoutEffect(()=>registerNoteGuard?.({read:()=>phase==='saving'?'pending':phase==='uncertain'?'uncertain':phase==='clean'?'clean':'dirty',
   discard:()=>{if(hard)return false;clear();return true}}),[registerNoteGuard,phase,hard]);
 function edit(set:(v:string)=>void,v:string){
  if(hard||phase==='conflict')return;
  if(!base.current)base.current={fingerprint:doc.evidence_fingerprint,version};
  set(v);setPhase('dirty');setNotice('');
 }
 const usable=fresh&&doc.can_record===true&&c.online&&!pending.current&&phase!=='conflict'&&category&&text.trim().length>=3&&(!version||correction.trim().length>=3);
 async function save(){
  if(pending.current||!c.online||(!command.current&&!usable))return;
  const attempt=command.current??{key:crypto.randomUUID(),body:{branch_id:c.branch,business_date:doc.business_date,meal_id:doc.meal_id,
    classification:kind,category,text:text.trim(),expected_version:base.current?.version??version,
    expected_evidence_fingerprint:base.current?.fingerprint??doc.evidence_fingerprint,...(version?{revision_reason:correction.trim()}:{})}};
  command.current=attempt;pending.current=true;setPhase('saving');setNotice('');const csrf=api.csrf;
  try{
   const receipt=await api.post('/forecast-debrief',attempt.body,{'Idempotency-Key':attempt.key});
   if(!live.current||csrf!==api.csrf)return;
   if(receipt.branch_id!==c.branch||!validNote(receipt.note,doc.meal_id)||receipt.note.version!==attempt.body.expected_version+1||
      receipt.note.classification!==kind||receipt.note.business_date!==doc.business_date||receipt.note.text!==attempt.body.text)throw new Error('Unconfirmed note');
   clear();setNotice('');reload(true);
  }catch(err){
   if(!live.current||csrf!==api.csrf)return;
   if(err instanceof ApiError&&err.status>=400&&err.status<500){
    command.current=null;setRequested(false);setPhase(err.status===409?'conflict':'dirty');
    setNotice(err.status===409?w('Сверка немесе жазба өзгерді. Сақтау алдында жаңа нұсқаны тексеріңіз.','Сверка или запись изменилась. Перед сохранением проверьте новую версию.'):w('Жазбаны сақтау мүмкін болмады.','Запись не сохранена. Проверьте доступ и поля.'));
   }else{setPhase('uncertain');setNotice(w('Жауап расталмады. Сол сұрауды қайталаңыз.','Ответ не подтверждён. Повторите тот же запрос.'))}
  }finally{pending.current=false}
 }
 return <div><label>{w('Жазба түрі','Вид записи')}<select value={kind} disabled={phase!=='clean'} onChange={e=>setKind(e.target.value)}>
  {['observation','hypothesis'].map(k=><option key={k} value={k}>{labels[k][c.lang==='kk'?0:1]}</option>)}</select></label>
  <fieldset disabled={hard||phase==='conflict'}><label>{w('Тақырып','Тема')}<select value={category} onChange={e=>edit(setCategory,e.target.value)}><option value="">{w('Таңдаңыз','Выберите')}</option>{categories.map(k=><option key={k} value={k}>{labels[k][c.lang==='kk'?0:1]}</option>)}</select></label>
  <label>{kind==='observation'?w('Өзіңіз не байқадыңыз?','Что вы наблюдали?'):w('Қандай түсініктеме болуы мүмкін?','Как это могло повлиять?')}<textarea value={text} maxLength={500} onChange={e=>edit(setText,e.target.value)}/></label>
  {version>0&&<label>{w('Алдыңғы нұсқаны өзгерту себебі','Почему меняете предыдущую версию')}<input value={correction} maxLength={500} onChange={e=>edit(setCorrection,e.target.value)}/></label>}</fieldset>
  <button type="button" className="button secondary" disabled={phase==='saving'||!c.online||phase!=='uncertain'&&!usable} onClick={()=>void save()}>{phase==='uncertain'?w('Сол сұрауды қайталау','Повторить тот же запрос'):w('Жазбаны сақтау','Сохранить запись')}</button>{' '}
  {phase==='conflict'&&<><button type="button" className="text-button" disabled={!c.online} onClick={()=>{setRequested(true);reload(false)}}>{w('Мәтінді сақтап, деректерді жаңарту','Обновить сверку, сохранив текст')}</button>{' '}
   {requested&&fresh&&doc.can_record&&(base.current?.fingerprint!==doc.evidence_fingerprint||base.current?.version!==version)&&<button type="button" className="text-button"
    onClick={()=>{base.current={fingerprint:doc.evidence_fingerprint,version};setPhase('dirty');setNotice('')}}>{w('Көрсетілген деректерді тексердім','Я проверил обновлённые данные')}</button>}</>}
  {!hard&&phase!=='clean'&&<button type="button" className="text-button" onClick={clear}>{w('Болдырмау','Отменить ввод')}</button>}
  {notice&&<p role="status">{notice}</p>}</div>;
}
