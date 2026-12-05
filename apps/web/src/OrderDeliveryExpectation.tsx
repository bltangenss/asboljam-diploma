import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,type Context,type Row,date,shiftDate} from './shared';
import {receiptLineBalance} from './receiptDecimals';

type Decision='stopped'|'resumed';
type Expectation={state:'unmarked'|Decision;version:number;actor_id:string|null;recorded_at:string|null;business_date:string|null;reason:string|null};
const nonEmpty=(v:unknown)=>typeof v==='string'&&!!v.trim();
const validDay=(v:unknown):v is string=>typeof v==='string'&&v.length===10&&shiftDate(v,0)===v;
const validReason=(v:unknown)=>typeof v==='string'&&[...v.trim()].length>=3&&[...v].length<=1000;

export function readExpectation(value:unknown,asOf:string):Expectation|null{
 if(!value||typeof value!=='object')return null;
 const e=value as Expectation;
 if(e.state==='unmarked')return e.version===0&&[e.actor_id,e.reason,e.recorded_at,e.business_date].every(v=>v===null)?e:null;
 if((e.state!=='stopped'&&e.state!=='resumed')||!Number.isSafeInteger(e.version)||e.version<1||!nonEmpty(e.actor_id)||
    !validDay(e.business_date)||e.business_date>asOf||!validReason(e.reason)||
    typeof e.recorded_at!=='string'||!Number.isFinite(Date.parse(e.recorded_at)))return null;
 return e;
}

type Props={context:Context;report:Row;disabled:boolean;onRefresh:()=>void;onLock:(value:boolean)=>void};
type Attempt={key:string;body:{branch_id:string;as_of:string;plan_id:string;plan_version:number;supplier_id:string;
 expected_version:number;expected_basis:string;state:Decision;reason:string}};
type Phase='view'|'edit'|'sending'|'uncertain'|'conflict';

export default function OrderDeliveryExpectation({context:c,report,...props}:Props){
 if(report.expectation===undefined&&report.expectation_action===undefined)return null;
 const e=readExpectation(report.expectation,report.as_of);
 if(!e||!validDay(report.order.target_date)||report.order.target_date>report.as_of||
    (e.business_date!==null&&e.business_date<report.order.target_date))
  return <p role="status" className="stock-help">{c.lang==='kk'?'Жеткізуді күту күйі расталмады.':'Статус ожидания поставки не подтверждён.'}</p>;
 const scope=JSON.stringify([c.user.organization_id,c.user.id,c.branch,report.as_of,report.order.plan_id,
  report.order.plan_version,report.order.supplier_id,e.version,report.expectation_action?.basis]);
 return <ExpectationDetails key={scope} context={c} report={report} expectation={e} {...props}/>;
}

function ExpectationDetails({context:c,report,expectation:e,disabled,onRefresh,onLock}:Props&{expectation:Expectation}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const next:Decision=e.state==='stopped'?'resumed':'stopped';
 const button=next==='stopped'?w('Жеткізуді енді күтпейміз','Больше не ждём поставку'):w('Жеткізуді қайта күтеміз','Снова ждём поставку');
 const day=c.dataContext?.data_origin==='SYNTHETIC'?'2026-01-01':c.dataContext?.business_date;
 const action=report.expectation_action,order=report.order;
 const [phase,setPhase]=useState<Phase>('view'),[reason,setReason]=useState(''),[error,setError]=useState('');
 const stage=useRef<Phase>('view'),outgoing=useRef<Attempt|null>(null),mounted=useRef(true);
 const balances=report.rows.map((row:Row)=>receiptLineBalance(row)) as ReturnType<typeof receiptLineBalance>[];
 const writable=c.dataContext?.operations_enabled===true&&['admin','manager'].includes(c.user.role)&&
  report.as_of===day&&action?.can_change===true&&typeof action.basis==='string'&&/^[0-9a-f]{64}$/.test(action.basis)&&
  report.public_context.currency==='KZT'&&report.public_context.timezone===c.dataContext?.timezone&&
  balances.every(Boolean)&&balances.some(row=>(row?.remaining??0n)>0n);
 const editing=phase==='edit'||phase==='uncertain'||phase==='sending';
 function change(nextPhase:Phase){stage.current=nextPhase;setPhase(nextPhase)}
 function discard(){
  if(stage.current==='sending'||stage.current==='uncertain')return false;
  outgoing.current=null;setReason('');setError('');change('view');return true;
 }
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>{onLock(editing);return()=>onLock(false)},[editing,onLock]);
 useEffect(()=>{
  if(!editing)return;
  return c.registerNavigationBlocker?.({read:()=>stage.current==='sending'?'pending':stage.current==='uncertain'?'uncertain':stage.current==='edit'?'dirty':'clean',
   discard});
 },[editing,c.registerNavigationBlocker]);
 async function save(){
  if(!writable||disabled||!c.online||!['edit','uncertain'].includes(stage.current))return;
  if(stage.current==='edit'){
   const explanation=reason.trim();
   if(!validReason(explanation))return;
   outgoing.current={key:crypto.randomUUID(),body:{branch_id:c.branch,as_of:report.as_of,plan_id:order.plan_id,
    plan_version:order.plan_version,supplier_id:order.supplier_id,expected_version:e.version,expected_basis:action.basis,
    state:next,reason:explanation}};
  }
  const attempt=outgoing.current;
  if(!attempt)return;
  const wasUncertain=stage.current==='uncertain';
  change('sending');setError('');
  try{
   const receipt=await api.request('/stock/order-expectation',{method:'POST',body:JSON.stringify(attempt.body),
    headers:{'Idempotency-Key':attempt.key},signal:AbortSignal.timeout(30000)});
   if(!mounted.current)return;
   const updated=readExpectation(receipt?.expectation,report.as_of);
   if(receipt?.branch_id!==c.branch||receipt.order?.plan_id!==order.plan_id||receipt.order?.plan_version!==order.plan_version||
      receipt.order?.supplier_id!==order.supplier_id||updated?.version!==e.version+1||updated.state!==attempt.body.state||
      updated.reason!==attempt.body.reason||updated.actor_id!==c.user.id||updated.business_date!==report.as_of)throw new Error('Unverified decision');
   outgoing.current=null;change('view');onRefresh();
  }catch(err){
   if(!mounted.current)return;
   const definite=err instanceof ApiError&&err.status>=400&&err.status<500&&![408,425,429].includes(err.status)&&
    !err.code.endsWith('CONCURRENT_RETRY')&&!(wasUncertain&&[401,403].includes(err.status));
   if(!definite){change('uncertain');return}
   outgoing.current=null;
   if(err.status===409||err.status===403||err.status===401||err.code==='STOCK_EXPECTATION_TRANSITION'){
    change('conflict');setError(w('Өтінім, кірістер немесе рұқсат өзгерген болуы мүмкін. Салыстыруды жаңартыңыз.',
     'Заявка, учтённые приходы или права могли измениться. Обновите сверку.'));return;
   }
   change('edit');setError(w('Шешімді сақтау мүмкін болмады. Себебін тексеріңіз.','Не удалось сохранить решение. Проверьте причину.'));
  }
 }
 const status=e.state==='stopped'?w('Жеткізуді енді күтпейміз','Поставку больше не ждём'):
  e.state==='resumed'?w('Жеткізуді қайта күтеміз','Снова ждём поставку'):w('Күту туралы шешім әлі жазылмаған','Решение об ожидании ещё не записано');
 return <section data-testid="delivery-expectation" aria-label={w('Жеткізуді күту','Ожидание поставки')}>
  <p><strong>{status}</strong>{e.business_date&&' · '+date(e.business_date)+' · v'+e.version}</p>
  {e.reason&&<p>{w('Себебі','Причина')} · {e.reason}</p>}
  {e.recorded_at&&<details><summary>{w('Шешімді кім және қашан жазды','Кто и когда записал решение')}</summary>
   <p>{e.actor_id===c.user.id?w('Сіз','Вы'):e.actor_id} · <time dateTime={e.recorded_at}>{new Date(e.recorded_at).toLocaleString(
    c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC',dateStyle:'short',timeStyle:'short'})}</time> · {c.dataContext?.timezone||'UTC'}</p>
  </details>}
  {(e.state==='stopped'||editing)&&<p className="stock-help">{w('Нақты қабылданбаған мөлшер салыстыруда қалады. Кейін жеткізілген тауарды осы өтінімге тіркеуге болады.',
   'Недополученное количество остаётся в сверке. Если товар придёт позже, приход можно записать по этой же заявке.')}</p>}
  {phase==='view'&&writable&&<button type="button" className="text-button" disabled={disabled||!c.online} onClick={()=>{setReason('');setError('');change('edit')}}>{button}</button>}
  {editing&&<div className="stock-fields">
   <label>{w('Шешімнің себебі','Причина решения')}<textarea value={reason} minLength={3} maxLength={2000} readOnly={phase!=='edit'} onChange={event=>setReason([...event.target.value].slice(0,1000).join(''))}/></label>
   {phase==='edit'&&<div><button type="button" className="button secondary" disabled={disabled||!c.online||!validReason(reason.trim())} onClick={()=>void save()}>
    {w('Шешімді сақтау','Сохранить решение')} · {button}</button>
    <button type="button" className="text-button" onClick={discard}>{w('Бас тарту','Отмена')}</button></div>}
   {phase==='sending'&&<span role="status">{c.t('loading')}</span>}
   {phase==='uncertain'&&<div role="alert">{w('Сақтау нәтижесі белгісіз. Сол шешімді қайта тексеріңіз.','Ответ о сохранении не получен. Повторите тот же запрос.')}
    <button type="button" className="text-button" disabled={disabled||!c.online} onClick={()=>void save()}>{w('Қайталау','Повторить запрос')}</button></div>}
  </div>}
  {error&&<p className="alert warning" role="alert">{error}{phase==='conflict'&&
   <button type="button" className="text-button" disabled={!c.online||disabled} onClick={onRefresh}>{w('Жаңарту','Обновить сверку')}</button>}</p>}
 </section>;
}
