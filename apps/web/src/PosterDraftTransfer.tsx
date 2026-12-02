import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,type Row} from './shared';
import type {TransferControl,TransferProps} from './DayCloseTransfer';

type Props=TransferProps & {active:boolean;available:boolean;choose:(active:boolean)=>void};
const whole=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const digest=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const changed=(e:unknown)=>e instanceof ApiError&&['STALE_VERSION','DAY_CLOSED'].includes(e.code);
const unknown=(e:unknown)=>!(e instanceof ApiError)||e.status===0||e.status>=500||e.code==='CONCURRENT_CLOSE';

function validatePreview(r:Row,scope:Row,mode:unknown){
 const p=r?.poster;
 const mapped=r?.preview;
 return r?.kind==='poster_sales_transfer' && r.branch_id===scope.branch_id && r.business_date===scope.business_date &&
  r.expected_version===scope.expected_version && r.data_origin==='REAL' && r.usage_mode===mode &&
  r.draft_only===true && r.operational_writes===false && typeof r.valid==='boolean' && typeof r.can_apply==='boolean' &&
  Array.isArray(mapped) && mapped.every((item:Row)=>typeof item?.meal_id==='string' && typeof item.meal_name==='string' &&
   whole(item.units_sold) && item.price_kzt===null && Array.isArray(item.filled_fields) && item.filled_fields.every((f:unknown)=>f==='units_sold')) &&
  Array.isArray(r.conflicts) && r.conflicts.every((x:Row)=>typeof x?.meal_id==='string'&&typeof x.field==='string') &&
  Array.isArray(r.errors) && r.errors.every((x:Row)=>typeof x?.code==='string') &&
  p && typeof p.spot_id==='string' && [p.vendor_rows,p.mapped_rows,p.ignored_rows,r.counts?.filled_fields].every(whole) &&
  [p.unmapped,p.unsupported].every(a=>Array.isArray(a)&&a.every((x:Row)=>typeof x?.product_id==='string'&&typeof x.modification_id==='string')) &&
  (!r.can_apply || r.valid && r.scan_complete===true && digest(r.proposal_sha256) && r.counts.filled_fields>0 && !r.errors.length &&
   !r.conflicts.length && !p.unmapped.length && !p.unsupported.length);
}

export default function PosterDraftTransfer(props:Props){
 const {c,data,disabledReason,active,available}=props;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const live=useRef(props);live.current=props;
 const [preview,setPreview]=useState<Row|null>(null),[error,setError]=useState(''),[ack,setAck]=useState(false);
 const [phase,setPhase]=useState<TransferControl['phase']>('clean'),phaseRef=useRef<TransferControl['phase']>('clean');
 const mounted=useRef(true),generation=useRef(0);
 const command=useRef<{body:string;key:string;preview:Row}|null>(null);
 const scope={branch_id:c.branch,business_date:data.business_date,expected_version:data.version};
 const setControl=(next:TransferControl['phase'])=>{
  phaseRef.current=next;setPhase(next);
  live.current.onControl({phase:next,discard:()=>{if(['uncertain','pending'].includes(phaseRef.current))return false;reset();return true}});
 };
 function reset(){++generation.current;command.current=null;setAck(false);setPreview(null);setError('');live.current.choose(false);setControl('clean')}
 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;++generation.current;if(phaseRef.current!=='clean')live.current.onControl({phase:'clean',discard:()=>true})};
 },[]);
 const busy=phase==='pending',uncertain=phase==='uncertain';
 function failure(e:unknown){
  if(changed(e))return w('Күн немесе сатылым есебі өзгерді. Деректерді қайта алыңыз.','День или отчёт продаж изменился. Получите данные заново.');
  if(e instanceof ApiError&&e.code==='POSTER_REVIEW_REQUIRED')return w('Poster есебі немесе жоба өзгерді. Есепті қайта алып, тексеріңіз.','Отчёт Poster или черновик изменился. Получите отчёт заново и проверьте значения.');
  if(e instanceof ApiError&&['POSTER_UNAVAILABLE','POSTER_BINDING_CHANGED'].includes(e.code))return w('Филиалдың Poster қосылымын тексеріңіз.','Проверьте подключение Poster для этого филиала.');
  if(e instanceof ApiError&&e.code==='POSTER_REPORT_INVALID')return w('Poster есебінің пішімі немесе көлемі қолдау таппайды.','Формат или объём отчёта Poster не поддерживается.');
  if(e instanceof ApiError&&e.status===403)return c.t('forbidden');
  if(e instanceof ApiError&&e.code==='TRANSFER_NO_CHANGES')return w('Жаңадан қосылатын сатылым жоқ.','Новых продаж для переноса нет.');
  return w('Poster есебін тексеру мүмкін болмады. Қосылымды тексеріп, сұрауды қайталаңыз.','Не удалось проверить отчёт Poster. Проверьте подключение и повторите запрос.');
 }
 async function read(){
  if(phaseRef.current==='pending'||phaseRef.current==='uncertain'||(!available&&!active)||disabledReason||!c.online)return;
  const ticket=++generation.current,session=api.csrf,origin=c.dataContext?.usage_mode;
  const same=()=>mounted.current&&ticket===generation.current&&api.csrf===session;
  live.current.choose(true);setControl('pending');setAck(false);setPreview(null);setError('');
  try{
   const response=await api.request<Row>('/day-close/poster/preview',{method:'POST',body:JSON.stringify(scope)});
   if(!same())return;
   if(!validatePreview(response,scope,origin))throw new Error('Unconfirmed Poster preview');
   setPreview(response);setControl('dirty');
  }catch(e){
   if(!same())return;
   if(changed(e)){reset();await live.current.onReload();return}
   setError(failure(e));setControl('dirty');
  }
 }
 async function apply(){
  if(phaseRef.current==='pending'||!c.online||(!command.current&&(disabledReason||!ack||!preview?.can_apply)))return;
  if(!command.current)command.current={body:JSON.stringify({branch_id:preview!.branch_id,business_date:preview!.business_date,
   expected_version:preview!.expected_version,proposal_sha256:preview!.proposal_sha256,
   acknowledge_report_scope:true,acknowledge_draft_only:true}),key:crypto.randomUUID(),preview:preview!};
  const sent=command.current,ticket=generation.current,session=api.csrf,wasUncertain=phaseRef.current==='uncertain';
  const same=()=>mounted.current&&ticket===generation.current&&api.csrf===session;
  setControl('pending');setError('');
  let saved:Row;
  try{
   saved=await api.request<Row>('/day-close/poster/apply',{method:'POST',body:sent.body,headers:{'Idempotency-Key':sent.key}});
   if(!same())return;
   const p=sent.preview;
   if(saved?.branch_id!==p.branch_id||saved.business_date!==p.business_date||saved.version!==p.expected_version+1||
    saved.status!=='draft'||saved.data_origin!=='REAL'||
    saved.transfer?.provider!=='poster'||saved.transfer.spot_id!==p.poster.spot_id||saved.transfer.proposal_sha256!==p.proposal_sha256||saved.transfer.draft_only!==true||
    !Array.isArray(saved.meals)||saved.meals.some((m:Row)=>typeof m?.meal_id!=='string'||m.entry!=null&&m.entry.meal_id!==m.meal_id)||
    !p.preview.every((r:Row)=>saved.meals.some((m:Row)=>m.meal_id===r.meal_id&&m.entry?.units_sold===r.units_sold)))
    throw new Error('Unconfirmed Poster transfer receipt');
  }catch(e){
   if(!same())return;
   if(wasUncertain&&e instanceof ApiError&&(['POSTER_UNAVAILABLE','POSTER_BINDING_CHANGED','IDEMPOTENCY_CONFLICT'].includes(e.code)||[401,403].includes(e.status))){setError(failure(e));setControl('uncertain');return}
   if(unknown(e)&&!(e instanceof ApiError&&['POSTER_PROVIDER_ERROR','POSTER_REPORT_INVALID'].includes(e.code))){setControl('uncertain');return}
   command.current=null;setAck(false);setPreview(null);
   if(changed(e)){reset();await live.current.onReload();return}
   setError(failure(e));setControl('dirty');return;
  }
  reset();
  await live.current.onApplied(saved,sent.preview.preview);
 }
 if(!active)return available?<button className="button primary poster-start" disabled={!!disabledReason||!c.online} onClick={read}>{w('Poster сатылымын алу','Получить продажи из Poster')}</button>:null;
 const info=preview?.poster;
 const reason=(code:string)=>({
  not_piece_unit:w('Порциямен есептелмейді','Единица продажи отличается от штуки'),
  not_whole_count:w('Мөлшері теріс немесе бүтін сан емес','Количество отрицательное или дробное'),
  duplicate_product_modifier:w('Тауар мен өзгерім қайталанған','Товар с этой модификацией повторяется'),
  count_out_of_range:w('Мөлшері рұқсат етілген шамадан асқан','Количество выходит за допустимый предел'),
  missing_mapped_variant:w('Осы тағамға байланысты нұсқалардың бірі есепте жоқ. Жалпы саны белгісіз.','Одного из привязанных вариантов блюда нет в отчёте. Общее количество неизвестно.'),
  MEAL_UNKNOWN:w('Сәйкестендірілген тағам жергілікті мәзірде жоқ.','Привязанного блюда нет в местном меню.'),
  NO_ROWS:w('Порция санын беретін расталған жолдар жоқ.','Нет подтверждённых строк с количеством порций.'),
  TOO_MANY_ROWS:w('Есепте позициялар тым көп.','В отчёте слишком много позиций.'),
 }[code]||code);
 return <div className="day-transfer-result" data-testid="poster-transfer">
  <h3>{w('Poster-дегі сатылым есебі','Отчёт продаж Poster')}</h3>
  <p><strong>{c.branchName||c.branch} · {date(data.business_date)}</strong>{info&&<> · {w('Poster нүктесі','Точка Poster')} {info.spot_id}</>}</p>
  {c.dataContext?.usage_mode==='TEST'&&<p className="day-transfer-incomplete">{w('Жасанды тексеру деректері','Искусственные тестовые данные')}</p>}
  {busy&&<p role="status">{command.current?w('Жоба сақталуда…','Сохраняем черновик…'):w('Poster есебі алынуда…','Получаем отчёт Poster…')}</p>}
  {error&&<p className="alert danger" role="alert">{error}</p>}
  {preview&&info&&<>
   <p>{w('Есептегі жолдар','Строк в отчёте')} {info.vendor_rows} · {w('Сәйкестендірілді','Сопоставлено')} {info.mapped_rows} · {w('Ереже бойынша өткізілді','Исключено по настройке')} {info.ignored_rows}</p>
   {!preview.valid&&<p role="alert" className="alert warning">{w('Есепті толық тексеру қажет. Жобаға қосу бұғатталған.','Отчёт требует проверки. Перенос в черновик заблокирован.')}</p>}
   {([['unmapped',w('Байланыстырылмаған позициялар','Позиции без сопоставления')],['unsupported',w('Тексеруді қажет ететін позициялар','Позиции с неподдерживаемыми данными')]] as const).map(([key,label])=>info[key].length>0&&<div key={key}><strong>{label}</strong><ul>{info[key].map((i:Row,n:number)=><li key={n}>{w('Тауар','Товар')} {i.product_id} · {w('Өзгерім','Модификация')} {i.modification_id}{i.reason?' · '+reason(i.reason):''}</li>)}</ul></div>)}
   {preview.errors.length>0&&<ul>{preview.errors.map((e:Row,i:number)=><li key={i}>{reason(e.code)}</li>)}</ul>}
   {preview.conflicts.length>0&&<div className="alert warning">{w('Жобада басқа мәндер сақталған. Алдымен айырманы тексеріңіз.','В черновике сохранены другие значения. Сначала проверьте расхождения.')}<ul>{preview.conflicts.map((r:Row,i:number)=><li key={i}>{r.meal_id} · {String(r.current??'—')} → {String(r.incoming??'—')}</li>)}</ul></div>}
   {preview.valid&&preview.preview.length>0&&<div className="day-transfer-preview" role="region" aria-label={w('Poster сатылымы','Продажи из отчёта Poster')} tabIndex={0}><table><thead><tr><th>{w('Тағам','Блюдо')}</th><th>{w('Сатылған порциялар','Продано порций')}</th></tr></thead><tbody>{preview.preview.map((r:Row)=><tr key={r.meal_id}><td>{r.meal_name} · {r.meal_id}</td><td>{r.units_sold}</td></tr>)}</tbody></table></div>}
   {preview.valid&&!preview.can_apply&&!preview.conflicts.length&&<p>{w('Жобаға қосылатын жаңа мәндер жоқ.','Новых значений для черновика нет.')}</p>}
   <p className="day-transfer-incomplete">{w('Есепте жоқ тағамдардың сатылымы белгісіз. Бағаны, дайындалған порцияны және таусылу уақытын өзіңіз тексеріңіз.','Продажи блюд, которых нет в отчёте, остаются неизвестными. Цену, приготовленные порции и время окончания проверьте вручную.')}</p>
   {preview.can_apply&&!uncertain&&<><label className="day-transfer-confirm"><input type="checkbox" checked={ack} disabled={busy||!!disabledReason} onChange={e=>setAck(e.target.checked)}/><span>{w('Нүкте мен күн есебін тексердім. Бүгінгі сатылым өзгеруі мүмкін. Тек бос сатылым мәндерін жобаға қосамын.','Я проверил точку и отчёт за выбранный день. Продажи за текущий день ещё могут измениться. Заполняю только пустые значения продаж в черновике.')}</span></label>
    <button className="button primary" disabled={busy||!ack||!!disabledReason||!c.online} onClick={apply}>{w('Poster сатылымын жобаға қосу','Добавить продажи Poster в черновик')}</button></>}
  </>}
  {uncertain&&<div className="alert warning" role="alert"><p>{w('Сақтау нәтижесі белгісіз. Сол сұрауды қайта тексеріңіз.','Результат сохранения неизвестен. Проверьте тот же запрос.')}</p><button className="button secondary" disabled={!c.online} onClick={apply}>{w('Сол сақтауды тексеру','Повторить и проверить перенос Poster')}</button></div>}
  <div className="day-transfer-actions"><button className="text-button" disabled={busy||uncertain||!!disabledReason||!c.online} onClick={read}>{w('Есепті қайта алу','Получить отчёт заново')}</button>
   <button className="text-button" disabled={busy||uncertain} onClick={reset}>{w('Poster қосуды тоқтату','Отменить перенос Poster')}</button></div>
 </div>;
}
