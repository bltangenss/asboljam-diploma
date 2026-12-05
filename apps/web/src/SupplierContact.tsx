import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,type Context,type Row} from './shared';
import {catalogId,catalogSourceKnown} from './manualImport';
import {matchesWorkspaceSource} from './workspaceSource';
import {useWorkdayData} from './workdayData';
import './supplier-contact.css';

const fields=['person','phone','email','note'] as const;
type Field=typeof fields[number];
type Values=Record<Field,string>;
const blank=():Values=>({person:'',phone:'',email:'',note:''});
const limits={person:100,phone:40,email:254,note:400};
type Phase='view'|'edit'|'clear'|'sending'|'uncertain'|'conflict'|'refresh';
type Props={c:Context;supplier:string;displayName:string;expectedName?:string;disabled?:boolean;onLock?:(locked:boolean)=>void};
type Attempt={key:string;changed:Field[];body:{action:'save'|'clear';expected_version:number;expected_basis:string}&Partial<Values>};
function validView(data:Row|null,c:Context,supplier:string,expectedName?:string){
 if(!data||data.organization_id!==c.user.organization_id||data.branch_id!==c.branch||data.supplier_id!==supplier||
  typeof data.supplier_name!=='string'||!data.supplier_name.trim()||expectedName&&data.supplier_name!==expectedName||
  !matchesWorkspaceSource(data,c)||typeof data.basis!=='string'||!/^[a-f0-9]{64}$/.test(data.basis)||
  !Number.isSafeInteger(data.version)||data.version<0)return false;
 if(data.state==='absent'||data.state==='binding_changed')return (data.state==='absent'?data.version===0:data.version>0)&&
  data.contact===null&&data.updated_by===null&&data.updated_at===null;
 if(!data.version||typeof data.updated_by!=='string'||!data.updated_by||typeof data.updated_at!=='string'||!Number.isFinite(Date.parse(data.updated_at)))return false;
 if(data.state==='cleared')return data.contact===null;
 const v=data.contact;
 return data.state==='saved'&&v&&typeof v==='object'&&fields.every(k=>v[k]===null||
  typeof v[k]==='string'&&!!v[k].trim()&&Array.from(v[k]).length<=limits[k])&&Boolean(v.phone||v.email);
}

export default function SupplierContact(props:Props){
 const {c,supplier}=props;
 if(!['admin','manager'].includes(c.user?.role)||typeof supplier!=='string'||!catalogId.test(supplier)||
  typeof props.expectedName!=='string'||!props.expectedName.trim()||!catalogSourceKnown(c))return null;
 return <Contact key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.source,c.dataContext?.usage_mode,supplier,props.expectedName])} {...props}/>;
}

function Contact({c,supplier,displayName,expectedName,disabled=false,onLock}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const labels:Record<Field,string>={person:w('Байланыс тұлғасы','Контактное лицо'),phone:w('Жұмыс телефоны','Рабочий телефон'),
  email:w('Жұмыс поштасы','Рабочая почта'),note:w('Байланыс туралы ескертпе','Заметка о связи')};
 const [open,setOpen]=useState(false),[attempt,setAttempt]=useState(0),[phase,setPhase]=useState<Phase>('view');
 const [draft,setDraft]=useState<Values>(blank),[message,setMessage]=useState(''),[receipt,setReceipt]=useState<{basis:string;version:number;wanted:Values|null}|null>(null);
 const currentPhase=useRef<Phase>('view'),out=useRef<Attempt|null>(null),alive=useRef(true),generation=useRef(0);
 const panelId=useId(),button=useRef<HTMLButtonElement>(null);
 const path='/suppliers/'+encodeURIComponent(supplier)+'/contact?'+new URLSearchParams({branch_id:c.branch});
 const result=useWorkdayData(c,open&&c.online?path:null,attempt,30000);
 const view=validView(result.data,c,supplier,expectedName)?result.data:null;
 const edit=phase==='edit'||phase==='clear',active=edit||phase==='sending'||phase==='uncertain';
 const canEdit=c.user.role==='admin'&&c.dataContext?.operations_enabled===true&&!c.workspaceBlocked;
 const target=useRef<{basis:string;version:number}|null>(null);
 function stage(p:Phase){currentPhase.current=p;setPhase(p)}
 function discard(){
  if(['sending','uncertain'].includes(currentPhase.current))return false;
  target.current=null;out.current=null;setDraft(blank());setMessage('');stage('view');return true;
 }
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;++generation.current}},[]);
 useEffect(()=>{if(!active)return;onLock?.(true);return()=>onLock?.(false)},[active,onLock]);
 useLayoutEffect(()=>{
  if(!active)return;
  return c.registerNavigationBlocker?.({read:()=>currentPhase.current==='sending'?'pending':
   currentPhase.current==='uncertain'?'uncertain':['edit','clear'].includes(currentPhase.current)?'dirty':'clean',discard});
 },[active,c.registerNavigationBlocker]);
 useEffect(()=>{
  if(phase!=='refresh'||!view||!receipt)return;
  if(view.basis!==receipt.basis||view.version<receipt.version||view.version===receipt.version&&
   (receipt.wanted?view.state!=='saved'||fields.some(k=>(view.contact[k]||'')!==receipt.wanted![k]):view.state!=='cleared')){
   setReceipt(null);stage('conflict');setMessage(w('Түбіртек пен карточка сәйкес келмеді.','Не удалось сверить карточку с полученной квитанцией.'));return;
  }
  setReceipt(null);
  stage('view');setMessage(view.version===receipt.version?w('Карточка тексерілді.','Карточка проверена.'):
   w('Сақтаудан кейін карточка қайта өзгертілді. Төменде ағымдағы нұсқа көрсетілген.','После сохранения карточку снова изменили. Ниже показана текущая версия.'));
 },[phase,view,receipt,c.lang]);
 function close(){
  if(active){if(c.requestTransition)c.requestTransition(()=>{if(discard()){setOpen(false);button.current?.focus()}});return}
  ++generation.current;discard();setReceipt(null);setOpen(false);button.current?.focus();
 }
 function begin(next:'edit'|'clear'){
  if(!view||!canEdit||disabled||!c.online)return;
  const start=()=>{
   target.current={version:view.version,basis:view.basis};out.current=null;setReceipt(null);setMessage('');
   setDraft({...blank(),...Object.fromEntries(fields.map(k=>[k,view.contact?.[k]||'']))});stage(next);
  };
  if(c.requestTransition)c.requestTransition(start);else start();
 }
 function refresh(){setReceipt(null);discard();setAttempt(n=>n+1)}
 const normalized=Object.fromEntries(fields.map(k=>[k,draft[k].trim()])) as Values;
 const digits=normalized.phone.replace(/\D/g,'').length;
 const phoneOK=!normalized.phone||/^\+?[0-9 ()-]+$/.test(normalized.phone)&&digits>=7&&digits<=15;
 const emailOK=!normalized.email||/^[^\s@<>,;:"]+@[^\s@<>,;:".]+(?:\.[^\s@<>,;:".]+)+$/.test(normalized.email);
 const validDraft=(normalized.phone||normalized.email)&&phoneOK&&emailOK;
 async function save(){
  if(!canEdit||!c.online||disabled||!target.current||!['edit','clear','uncertain'].includes(currentPhase.current))return;
  const wasUncertain=currentPhase.current==='uncertain';
  if(!out.current){
   if(!view||view.basis!==target.current.basis||view.version!==target.current.version){discard();stage('conflict');return}
   if(phase!=='clear'&&!validDraft)return;
   const changed=fields.filter(k=>(view.contact?.[k]||'')!==(phase==='clear'?'':normalized[k]));
   out.current={key:crypto.randomUUID(),changed,body:{action:phase==='clear'?'clear':'save',expected_basis:target.current.basis,
    expected_version:target.current.version,...(phase==='clear'?{}:normalized)}};
  }
  const sent=out.current,call=++generation.current,session=api.csrf;
  const current=()=>alive.current&&generation.current===call&&session===api.csrf;
  const controller=new AbortController(),timer=window.setTimeout(()=>controller.abort(),30000);
  stage('sending');setMessage('');
  try{
   const response=await api.request<Row>(path,{method:'PUT',headers:{'Content-Type':'application/json','Idempotency-Key':sent.key},
    body:JSON.stringify(sent.body),signal:controller.signal});
   if(!current())return;
   if(response?.organization_id!==c.user.organization_id||response.branch_id!==c.branch||response.supplier_id!==supplier||
    response.basis!==sent.body.expected_basis||!Number.isSafeInteger(response.version)||
    !Array.isArray(response.changed_fields)||response.changed_fields.length!==sent.changed.length||!sent.changed.every(k=>response.changed_fields.includes(k))||
    response.version!==sent.body.expected_version+(response.changed_fields.length?1:0))throw new Error('Unconfirmed contact receipt');
   const wanted=sent.body.action==='clear'?null:Object.fromEntries(fields.map(k=>[k,sent.body[k]||''])) as Values;
   target.current=null;out.current=null;setDraft(blank());setReceipt({version:response.version,basis:response.basis,wanted});stage('refresh');setAttempt(n=>n+1);
  }catch(e){
   if(!current())return;
   const definite=e instanceof ApiError&&e.status>=400&&e.status<500&&![408,425,429].includes(e.status)&&
    !e.code.endsWith('CONCURRENT_RETRY')&&!(wasUncertain&&[401,403].includes(e.status));
   if(!definite){stage('uncertain');return}
   out.current=null;
   if(e.status===409||e.status===403||e.status===404){discard();stage('conflict');return}
   stage(sent.body.action==='clear'?'clear':'edit');setMessage(c.t('error_SUPPLIER_CONTACT_INVALID'));
  }finally{window.clearTimeout(timer)}
 }
 const title=w('Жеткізушінің байланыс деректері','Контакт поставщика');
 return <div className="supplier-contact"><button ref={button} type="button" className="text-button" aria-expanded={open} aria-controls={panelId}
  aria-label={title+' · '+displayName} disabled={disabled||active} onClick={()=>{if(open)close();else{setOpen(true);setMessage('')}}}>{title}</button>
  {open&&<section id={panelId} className="supplier-contact-content" aria-label={title+' · '+displayName}>
   <p><strong>{displayName}</strong> · {supplier} · {c.branchName||c.branch} · {c.dataContext?.data_origin} / {c.dataContext?.usage_mode}</p>
   {phase==='uncertain'?<p className="alert warning" role="alert">{w('Жауап алынбады. Сол сұрауды қайталап тексеріңіз.','Ответ о сохранении не получен. Повторите тот же запрос.')}
    <button type="button" className="text-button" disabled={!c.online||disabled} onClick={()=>void save()}>{w('Сұрауды қайталау','Повторить запрос')}</button></p>:
    phase==='sending'?<p role="status">{c.t('loading')}</p>:
    phase==='conflict'?<div className="alert warning" role="alert">{w('Карточка, рұқсат немесе дерек көзі өзгерген болуы мүмкін.','Карточка, права или источник могли измениться.')}
     <button type="button" className="text-button" disabled={!c.online} onClick={refresh}>{w('Карточканы жаңарту','Обновить карточку')}</button></div>:
    !c.online||result.loading?<p role="status">{c.online?c.t('loading'):c.t('offline')}</p>:
    !view||phase==='refresh'?<div className="alert warning" role="status">{receipt?w('Сақтау расталды. Ағымдағы карточканы қайта жүктеңіз.',
     'Сохранение подтверждено. Загрузите текущую карточку ещё раз.'):w('Осы жеткізуші мен дерек көзі бойынша карточка расталмады.','Не удалось подтвердить карточку этого поставщика и источника.')}
     <button type="button" className="text-button" onClick={()=>setAttempt(n=>n+1)}>{w('Карточканы жаңарту','Обновить карточку')}</button></div>:
    phase==='edit'?<div className="supplier-contact-fields">
     <p>{w('Кемінде бір жұмыс телефонын немесе поштаны көрсетіңіз.','Укажите рабочий телефон или почту.')}</p>
     {fields.map(k=><label key={k}>{labels[k]}{k==='note'?<textarea value={draft[k]} rows={2} maxLength={limits[k]} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>:
      <input autoComplete="off" inputMode={k==='phone'?'tel':k==='email'?'email':'text'} value={draft[k]} maxLength={limits[k]}
       aria-invalid={k==='phone'&&!phoneOK||k==='email'&&!emailOK} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>}</label>)}
     {!phoneOK&&<p role="status">{w('Телефон нөмірінде 7–15 цифр болуы керек.','Укажите телефон с 7–15 цифрами.')}</p>}
     {!emailOK&&<p role="status">{w('Бір жарамды пошта мекенжайын көрсетіңіз.','Укажите один действительный адрес почты.')}</p>}
     <div className="panel-actions"><button type="button" className="button secondary" disabled={!validDraft||disabled||!canEdit} onClick={()=>void save()}>
      {w('Контактіні сақтау','Сохранить контакт')}</button><button type="button" className="text-button" onClick={discard}>{w('Бас тарту','Отмена')}</button></div>
    </div>:phase==='clear'?<div className="alert warning"><p>{w('Осы бөлімшедегі байланыс деректерін тазарту керек пе?','Очистить все контактные данные поставщика для этого филиала?')}</p>
     <button type="button" className="button secondary" disabled={disabled||!canEdit} onClick={()=>void save()}>{w('Тазартуды растау','Подтвердить очистку')}</button>
     <button type="button" className="text-button" onClick={discard}>{w('Бас тарту','Отмена')}</button></div>:<>
     {view.state==='saved'?<div className="supplier-contact-fields">{fields.filter(k=>view.contact[k]).map(k=>k==='phone'||k==='email'?
      <Channel key={k+view.version} label={labels[k]} value={view.contact[k]} c={c}/>:<p key={k}><strong>{labels[k]}</strong><br/>{view.contact[k]}</p>)}</div>:
      <p role="status">{view.state==='binding_changed'?w('Жеткізушінің немесе дерек көзінің байланысы өзгерді. Ағымдағы деректерді қайта енгізіңіз.',
       'Привязка поставщика или источника изменилась. Для текущей привязки нужна новая карточка.'):
       view.state==='cleared'?w('Контакт деректері тазартылды.','Контактные данные очищены.'):w('Бұл бөлімшеге контакт әлі енгізілмеген.','Для этого филиала контакт ещё не указан.')}</p>}
     {view.updated_at&&<p className="muted">{w('Жаңартылды','Обновлено')} · <time dateTime={view.updated_at}>{new Date(view.updated_at).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',
      {timeZone:c.dataContext?.timezone||'UTC'})}</time> · {c.dataContext?.timezone||'UTC'} · v{view.version}</p>}
     {canEdit&&<div className="panel-actions"><button type="button" className="text-button" disabled={disabled} onClick={()=>begin('edit')}>
      {view.state==='saved'?w('Контактіні өзгерту','Изменить контакт'):w('Контактіні қосу','Добавить контакт')}</button>
      {view.state==='saved'&&<button type="button" className="text-button" disabled={disabled} onClick={()=>begin('clear')}>{w('Контактіні тазарту','Очистить контакт')}</button>}</div>}
    </>}
   {message&&<p role="status">{message}</p>}
  </section>}
 </div>;
}

function Channel({label,value,c}:{label:string;value:string;c:Context}){
 const input=useRef<HTMLInputElement>(null),[status,setStatus]=useState<'idle'|'copied'|'manual'>('idle');
 const kk=c.lang==='kk';
 async function copy(){
  try{await navigator.clipboard.writeText(value);setStatus('copied')}
  catch{input.current?.focus();input.current?.select();setStatus('manual')}
 }
 return <div><label>{label}<input ref={input} value={value} readOnly/></label>
  <button type="button" className="text-button" aria-label={(kk?'Көшіру':'Скопировать')+' · '+label} onClick={()=>void copy()}>{kk?'Көшіру':'Скопировать'}</button>
  {status!=='idle'&&<span role="status">{status==='copied'?(kk?'Көшірілді':'Скопировано'):(kk?'Мәтін таңдалды. Құрылғыда көшіріңіз.':'Текст выделен. Скопируйте его на устройстве.')}</span>}</div>;
}
