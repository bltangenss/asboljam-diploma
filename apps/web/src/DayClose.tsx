import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,CheckCircle2,ClipboardCheck,Lock,RotateCcw,Save,Store} from 'lucide-react';
import {type Context,type Row,api,date,fmt,name,Badge,DataState,useData} from './shared';
import {ApiError} from '../../../packages/api-client';
import KitchenAccounting,{type KitchenEntry,kitchenCheck,kitchenLabels} from './KitchenAccounting';
import DayCloseTransfer,{type TransferControl} from './DayCloseTransfer';
import DayCloseMenu from './DayCloseMenu';
import DayCloseNotOffered,{emptyDayMeals,hasDayEntryFacts,stillEmpty,type EmptyMeal} from './DayCloseNotOffered';
import {catalogSourceKnown} from './manualImport';
import DayCloseCooking,{WorkingPlanHint} from './DayCloseCooking';
import DayCloseHandoff from './DayCloseHandoff';
import CurrentShiftTime from './CurrentShiftTime';
import './service-day.css';

// Closing the day on a phone: every dish is explicitly sold or not offered, an empty field stays
// unknown, and the server records the day's sales once, in one transaction, on confirmation.
type Entry={meal_id:string;state:'sold'|'not_offered'|null;units_sold:number|null;available_portions:number|null;stockout_flag:0|1|null;
 stockout_time:string|null;replenished_time:string|null;unserved_portions?:number|null;promo:0|1|null;price_kzt:string|null;kitchen?:KitchenEntry|null};
const FIELDS=['units_sold','available_portions','stockout_flag','promo','price_kzt'] as const;
const ENTRY_FIELDS=['state',...FIELDS,'stockout_time','replenished_time','unserved_portions','kitchen'] as const;
function draftLine(entry:Entry){
 const line:Row={meal_id:entry.meal_id};
 for(const field of ENTRY_FIELDS)if(Object.hasOwn(entry,field))line[field]=entry[field];
 return line;
}
const blank=(meal_id:string):Entry=>({meal_id,state:null,units_sold:null,available_portions:null,stockout_flag:null,stockout_time:null,replenished_time:null,promo:null,price_kzt:null});
const count=(value:string)=>/^\d{0,10}$/.test(value)&&Number(value)<=1_000_000_000?(value===''?null:Number(value)):undefined;
const soldAboveAvailable=(entry:Entry)=>entry.units_sold!==null&&entry.available_portions!==null&&entry.units_sold>entry.available_portions;

function validDayPrice(text:string){
 if(text.length>32)return false;
 const parts=/^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
 if(!parts||!(parts[2]||parts[3]))return false;
 const fraction=parts[3]||'',coefficient=(parts[2]+fraction).replace(/^0+/,'');
 if(!coefficient)return true;
 const significant=coefficient.replace(/0+$/,'');
 const scale=fraction.length-Number(parts[4]||0)-(coefficient.length-significant.length);
 const integralDigits=significant.length-scale;
 return parts[1]!=='-'&&scale<=9&&(integralDigits<13||(integralDigits===13&&significant==='1'));
}

function Choice<T extends string|number>({label,value,options,onChange,disabled}:{label:string;value:T|null;options:[T,string][];onChange:(value:T)=>void;disabled?:boolean}){
 return <div className="day-choice" role="group" aria-label={label}>{options.map(([option,text])=><button key={String(option)} type="button" aria-pressed={value===option} disabled={disabled} onClick={()=>onChange(option)}>{text}</button>)}</div>;
}

function StockoutCounts({meals,lang}:{meals:{id:string;name:string;count?:number|null}[];lang:Context['lang']}){
 return <div><dt>{lang==='kk'?'Біткен тағамдар: сұралғанымен берілмеген порциялар':'Закончившиеся блюда и запрошенные, но не выданные порции'}
  {meals.length>0&&<small className="day-unserved-caption">{lang==='kk'?'Ауысым қызметкерлерінің есебі':'По наблюдениям сотрудников смены'}</small>}</dt>
  <dd>{meals.length?<ul className="day-unserved-list">{meals.map(meal=><li key={meal.id}>
   <strong>{meal.name}</strong> · {meal.count==null?(lang==='kk'?'саналмаған':'не считали'):fmt(meal.count)+' '+(lang==='kk'?'порция':'порц.')}
  </li>)}</ul>:'—'}</dd></div>;
}

export default function DayClose(c:Context){
 return <DayCloseWorkspace key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.route.split('?')[1]||''])} context={c}/>;
}
function DayCloseWorkspace({context:c}:{context:Context}){
 const kk=c.lang==='kk',copy=(kz:string,ru:string)=>kk?kz:ru;
 const [day,setDay]=useState(()=>new URLSearchParams(c.route.split('?')[1]||'').get('date')||'');
 const state=useData(c.branch?`/day-close?branch_id=${encodeURIComponent(c.branch)}${day?'&business_date='+day:''}`:null,c.revision);
 const data=state.data as Row|null;
 // A default route becomes an explicit reviewed date; midnight must not switch a receipt to tomorrow's draft.
 useEffect(()=>{if(!day&&data?.business_date)setDay(data.business_date)},[day,data?.business_date]);
 const [isOpen,setIsOpen]=useState<0|1|null>(null),[lines,setStoredLines]=useState<Record<string,Entry>>({}),[dirty,setDirty]=useState(false);
 const latestLines=useRef(lines);
 // A second action in the same event batch must see the edits already made to the draft.
 function setLines(update:Record<string,Entry>|((current:Record<string,Entry>)=>Record<string,Entry>)){
  const next=typeof update==='function'?update(latestLines.current):update;
  latestLines.current=next;setStoredLines(next);
 }
 const [busy,setBusy]=useState(''),[error,setError]=useState<any>(null),[notice,setNotice]=useState('');
 const [transferSummary,setTransferSummary]=useState<Row[]>([]);
 const [uncertain,setUncertain]=useState(''),uncertainRef=useRef('');
 const [confirmClosed,setConfirmClosed]=useState(false);
 const [serviceAcknowledged,setServiceAcknowledged]=useState(false),[serviceReason,setServiceReason]=useState(''),serviceDirty=useRef(false);
 const [clearMeal,setClearMeal]=useState<string|null>(null);
 const [clearStockout,setClearStockout]=useState<string|null>(null);
 const [review,setReview]=useState(false),[conflict,setConflict]=useState<Row[]|null>(null),[reason,setReason]=useState(''),[reopening,setReopening]=useState(false);
 const [reviewTarget,setReviewTarget]=useState<{meal:string}|{service:true}|null>(null);
 const serviceHeading=useRef<HTMLHeadingElement>(null);
 useLayoutEffect(()=>{
  if(review||!reviewTarget)return;
  if('service' in reviewTarget){serviceHeading.current?.focus({preventScroll:true});serviceHeading.current?.scrollIntoView({block:'center'})}
  setReviewTarget(null);
 },[review,reviewTarget]);
 const keys=useRef<Record<string,{body:string;key:string}>>({}),dirtyRef=useRef(false),pending=useRef(false);
 const transfer=useRef<TransferControl>({phase:'clean',discard:()=>true}),[transferPhase,setTransferPhase]=useState<TransferControl['phase']>('clean');
 const transferReloadVersion=useRef<number|null>(null),[transferReloading,setTransferReloading]=useState(false);
 const transferControl=useCallback((value:TransferControl)=>{transfer.current=value;setTransferPhase(value.phase)},[]);
 const receipt=useRef<Row|null>(null);
 const formVersion=useRef(0);
 const meals:Row[]=data?.meals||[],closed=data?.status==='closed';
 const canWrite=['admin','manager'].includes(c.user.role)&&c.dataContext?.operations_enabled===true;
 const canEdit=canWrite&&!busy&&!uncertain&&transferPhase==='clean'&&!transferReloading;
 // Server state fills the form only while nothing local is unsaved.
 useEffect(()=>{
  if(!data||dirtyRef.current)return;
  if(transferReloadVersion.current!==null){
   if(data.version<transferReloadVersion.current)return;
   if(data.version>transferReloadVersion.current){setTransferSummary([]);setNotice(copy('Сақталған жоба өзгерді. Ағымдағы фактілер жүктелді; оларды тексеріңіз.','Сохранённый черновик изменился. Загружены текущие факты; проверьте их.'))}
   transferReloadVersion.current=null;setTransferReloading(false);
  }
  formVersion.current=data.version||0;setIsOpen(data.is_open??null);setLines(Object.fromEntries(meals.map(meal=>[meal.meal_id,{...blank(meal.meal_id),...(meal.entry||{})}])));
 },[data]);
 useLayoutEffect(()=>c.registerNavigationBlocker?.({read:()=>pending.current||transfer.current.phase==='pending'?'pending':uncertainRef.current||transfer.current.phase==='uncertain'?'uncertain':dirtyRef.current||serviceDirty.current||transfer.current.phase==='dirty'?'dirty':'clean',
  discard:()=>{if(pending.current||uncertainRef.current||!transfer.current.discard())return false;dirtyRef.current=false;serviceDirty.current=false;setDirty(false);setServiceAcknowledged(false);setServiceReason('');return true}}),[c.registerNavigationBlocker]);
 useEffect(()=>{if(!uncertainRef.current){setServiceAcknowledged(false);setServiceReason('');serviceDirty.current=false}},[data?.business_date]);
 useEffect(()=>setTransferSummary([]),[day]);
 useEffect(()=>setClearStockout(null),[data?.business_date]);
 const touch=()=>{dirtyRef.current=true;setDirty(true);setNotice('');setConflict(null);setTransferSummary([])};
 const setLine=(id:string,patch:Partial<Entry>)=>{setLines(all=>({...all,[id]:{...(all[id]||blank(id)),...patch}}));touch()};
 const bulk=(apply:(entry:Entry,meal:Row)=>Partial<Entry>|null)=>{setLines(all=>Object.fromEntries(meals.map(meal=>{const entry=all[meal.meal_id]||blank(meal.meal_id),patch=apply(entry,meal);return [meal.meal_id,patch?{...entry,...patch}:entry]})));touch()};
 const groupScope=canWrite&&catalogSourceKnown(c)&&data?.branch_id===c.branch&&data.data_origin===c.dataContext?.data_origin&&
  data.business_date===day&&Number.isSafeInteger(data.version)&&data.version>=0&&['none','draft'].includes(data.status);
 const groupLocked=!canEdit||confirmClosed||formVersion.current!==data?.version||['STALE_VERSION','DAY_CLOSED'].includes(error?.code);
 function transferredIds(){
  const saved=receipt.current;
  return new Set<string>(saved?.transfer&&saved.branch_id===c.branch&&saved.business_date===day&&saved.version===data?.version?
   transferSummary.map(row=>row.meal_id):[]);
 }
 function markNotOffered(selected:EmptyMeal[]){
  if(!groupScope||groupLocked||isOpen!==1||pending.current||uncertainRef.current||
    transfer.current.phase!=='clean'||transferReloadVersion.current!==null||formVersion.current!==data?.version)return false;
  const current=latestLines.current;
  if(!stillEmpty(selected,emptyDayMeals(meals,current,transferredIds())))return false;
  const next:Record<string,Entry>=Object.assign(Object.create(null),current);
  for(const {id} of selected)next[id]={...(next[id]||blank(id)),state:'not_offered'};
  setLines(next);touch();return true;
 }
 // Mirrors the server rule for live progress; the server decides when the day is closed.
 const progress=useMemo(()=>{
  const missing:{meal:Row;fields:string[]}[]=[],invalid:Row[]=[],invalidPrice:Row[]=[],unmarked:Row[]=[],kitchenInvalid:Row[]=[];let sold=0,off=0,portions=0,measured=0,waste=0,leftover=0;const ran:Row[]=[];
  if(isOpen===1)meals.forEach(meal=>{const entry=lines[meal.meal_id]||blank(meal.meal_id);
   if(entry.state==='not_offered')off++;
   else if(entry.state==='sold'){sold++;const kitchen=kitchenCheck(entry.kitchen,entry.units_sold),fields:string[]=[...FIELDS.filter(field=>entry[field]===null),...kitchen.missing.map(field=>'kitchen.'+field)];if(fields.length)missing.push({meal,fields});
    if(soldAboveAvailable(entry))invalid.push(meal);
    if(entry.price_kzt!==null&&!validDayPrice(String(entry.price_kzt)))invalidPrice.push(meal);
    if(!kitchen.balanced||kitchen.invalid.length)kitchenInvalid.push(meal);
    if(entry.kitchen&&kitchen.valid){measured++;waste+=entry.kitchen.waste_portions!;leftover+=entry.kitchen.leftover_portions!}
    portions+=entry.units_sold??0;if(entry.stockout_flag===1)ran.push(meal)}
   else unmarked.push(meal)});
  const incomplete=new Set<string>([...unmarked,...missing.map(item=>item.meal),...invalid,...invalidPrice,...kitchenInvalid].map(meal=>meal.meal_id));
  return {missing,invalid,invalidPrice,kitchenInvalid,unmarked,incomplete,sold,off,portions,ran,measured,waste,leftover,complete:isOpen===0||(isOpen===1&&incomplete.size===0)};
 },[lines,isOpen,meals]);
 const label:Record<string,[string,string]>={units_sold:['сатылғаны','продано'],available_portions:['дайыны','готово'],stockout_flag:['бітті ме','закончилось ли'],promo:['акция','акция'],price_kzt:['бағасы','цена']};
 const fieldLabel=(field:string)=>field.startsWith('kitchen.')?kitchenLabels[field.slice(8)]?.[kk?0:1]||field:label[field]?.[kk?0:1]||field;
 function returnToForm(target:typeof reviewTarget=null){
  setReviewTarget(target);serviceDirty.current=false;setServiceAcknowledged(false);setServiceReason('');
  setReview(false);setConflict(null);setError(null);
 }
 // A newer background GET cannot upgrade the CAS of local fields that were not rebased.
 const currentVersion=()=>formVersion.current;
 const messages:Record<string,[string,string]>={DAY_INCOMPLETE:['Күнді жабу үшін деректер толық емес.','Для закрытия дня данных недостаточно.'],
  DAY_CONFLICT:['Бұл күнге басқа мәндер сақталған. Түзету себебін көрсетіңіз.','На этот день сохранены другие значения. Укажите причину исправления.'],
  DAY_CLOSED:['Күн жабылған. Өзгерту үшін алдымен қайта ашыңыз.','День закрыт. Чтобы изменить, сначала откройте его снова.'],
  STALE_VERSION:['Жобаны басқа адам өзгерткен. Бетті жаңартып, қайта тексеріңіз.','Черновик изменил другой пользователь. Обновите страницу и проверьте снова.'],
  BUSINESS_DATE_NOT_CLOSED:['Бұл күн әлі аяқталмады: жоба ретінде сақтаңыз, жабу — күн аяқталғаннан кейін.','День ещё не закончился: сохраните черновик, закрыть можно после окончания дня.'],
  BUSINESS_DATE_IN_FUTURE:['Бұл күн әлі келген жоқ.','Этот день ещё не наступил.'],DAY_LINES_INVALID:['Кейбір тағам жолдары жарамсыз.','Некоторые строки блюд заполнены неверно.'],
  RECORDED_SALES_NOT_LISTED:['Сатылымы сақталған тағам «ұсынылмады» деп белгіленген.','Блюдо с сохранёнными продажами отмечено как «не предлагалось».'],
  CONCURRENT_CLOSE:['Күнді бір уақытта басқа адам жапты. Бетті жаңартыңыз.','День одновременно закрыл другой пользователь. Обновите страницу.'],
  SERVICE_END_REQUIRED:['Бүгінгі қызмет көрсетудің аяқталғанын растап, себебін жазыңыз.','Подтвердите окончание обслуживания сегодня и укажите основание.'],
  SERVICE_END_INVALID:['Қызмет көрсетудің аяқталуын растау мен себебін тексеріңіз.','Проверьте подтверждение и основание завершения обслуживания.']};
 const message=(problem:any)=>messages[problem?.code]?.[kk?0:1]||(c.t('error_'+problem?.code)!=='error_'+problem?.code?c.t('error_'+problem?.code):problem?.message);
 async function call(kind:string,method:string,path:string,payload:object){
  const previous=keys.current[kind],body=uncertainRef.current===kind&&previous?previous.body:JSON.stringify(payload);
  // A retry of the same request after a lost answer reuses its key, so it is applied once.
  const key=previous&&previous.body===body?previous.key:crypto.randomUUID();keys.current[kind]={body,key};
  pending.current=true;setBusy(kind);setError(null);
  try{const result=await api.request<Row>(path,{method,body,headers:{'Idempotency-Key':key}}),sent=JSON.parse(body);
   if(result?.branch_id!==sent.branch_id||result.business_date!==sent.business_date||result.version!==sent.expected_version+1||result.status!==(kind==='close'?'closed':'draft'))throw new Error('Unconfirmed day-close receipt');
   receipt.current=result;formVersion.current=result.version;delete keys.current[kind];uncertainRef.current='';setUncertain('');return result}
  catch(problem){const unknown=!(problem instanceof ApiError)||problem.status===0||problem.status>=500||problem.code==='CONCURRENT_CLOSE';
   uncertainRef.current=unknown?kind:'';setUncertain(unknown?kind:'');if(!unknown)delete keys.current[kind];throw problem}
  finally{pending.current=false;setBusy('')}
 }
 const entries=()=>meals.map(meal=>latestLines.current[meal.meal_id]).filter(Boolean).map(draftLine).filter(hasDayEntryFacts);
 const save=()=>saveDraft(!serviceDirty.current);
 async function saveDraft(refresh:boolean){
  if(pending.current)return null;
  try{const saved=await call('save','PUT','/day-close',{branch_id:c.branch,business_date:data!.business_date,expected_version:currentVersion(),is_open:isOpen,lines:entries()});
   dirtyRef.current=false;setDirty(false);setNotice(copy('Жоба сақталды','Черновик сохранён'));if(refresh)c.refresh();return saved}
  catch(problem){setError(problem);return null}
 }
 async function closeDay(){
  if(pending.current)return;
  if(uncertainRef.current!=='close'&&data?.service_end_required&&(!serviceAcknowledged||serviceReason.trim().length<3))return;
  let version=currentVersion();
  if(dirtyRef.current||!version){const saved=await saveDraft(false);if(!saved)return;version=saved.version}
  try{await call('close','POST','/day-close/close',{branch_id:c.branch,business_date:data!.business_date,expected_version:version,...(conflict?{correction_reason:reason.trim()}:{}),...(data?.service_end_required?{service_end:{acknowledge_service_finished:true,reason:serviceReason.trim()}}:{})});
   serviceDirty.current=false;setServiceAcknowledged(false);setServiceReason('');setReview(false);setConflict(null);setReason('');setNotice(copy('Күн жабылды. Сатылым сақталды.','День закрыт. Продажи сохранены.'));if(data?.supports_finalization)await c.refreshWorkspace();else c.refresh()}
  catch(problem:any){if(problem?.code==='DAY_CONFLICT')setConflict((problem.details?.details as Row[])||[]);setError(problem)}
 }
 async function reopen(){
  if(pending.current)return;
  try{await call('reopen','POST','/day-close/reopen',{branch_id:c.branch,business_date:data!.business_date,expected_version:currentVersion(),reason:reason.trim()});
   serviceDirty.current=false;setServiceAcknowledged(false);setServiceReason('');setReopening(false);setReason('');setNotice(copy('Күн түзету үшін ашылды.','День открыт для исправления.'));if(data?.supports_finalization)await c.refreshWorkspace();else c.refresh()}
  catch(problem){setError(problem)}
 }
 const names=Object.fromEntries(meals.map(meal=>[meal.meal_id,name(meal.meal_name||meal.meal_id)]));
 const reviewIssues=new Map<string,string[]>();
 if(review&&!progress.complete){
  const addIssue=(meal:Row,message:string)=>reviewIssues.set(meal.meal_id,[...(reviewIssues.get(meal.meal_id)??[]),message]);
  for(const meal of progress.unmarked)addIssue(meal,copy('сатылды ма, ұсынылмады ма — белгіленбеген','не отмечено, продавалось ли'));
  for(const {meal,fields} of progress.missing)addIssue(meal,fields.map(fieldLabel).join(', '));
  for(const meal of progress.invalid)addIssue(meal,copy('сатылғаны дайынынан көп','продано больше, чем было готово'));
  for(const meal of progress.invalidPrice)addIssue(meal,copy('баға жарамсыз','некорректная цена'));
  for(const meal of progress.kitchenInvalid){
   const entry=lines[meal.meal_id],issue=kitchenCheck(entry.kitchen,entry.units_sold);
   if(!issue.balanced)addIssue(meal,copy('асүй порцияларының балансы сәйкес емес','не сходится баланс порций кухни'));
   if(issue.invalid.length)addIssue(meal,copy('асүй есебінің өрістерін тексеріңіз','проверьте поля учёта кухни')+' — '+issue.invalid.map(field=>fieldLabel('kitchen.'+field)).join(', '));
  }
 }
 const closedStockouts=closed&&data?.is_open===1 ? meals.filter(meal=>meal.entry?.state==='sold'&&meal.entry.stockout_flag===1) : [];
 const transferEvidence=receipt.current?.transfer;
 const transferTitle=transferEvidence?.provider==='poster'?copy('Poster сатылымы жобада','Продажи Poster в черновике'):
  transferEvidence?.received_text_sha256&&!transferEvidence.received_file_sha256?copy('Кестедегі деректер жобада','Строки таблицы в черновике'):copy('Файл деректері жобада','Данные файла в черновике');
 return <div className="day-close-page">
  <button className="text-button day-close-back" onClick={()=>c.go('/dashboard')}><ArrowLeft size={15}/>{copy('Бүгін','Сегодня')}</button>
  <DataState state={state} t={c.t} retry={c.refresh}>{data&&<>
   <header className="day-close-head">
    <h1>{copy('Күнді жабу','Закрыть день')}</h1>
    <p className="day-close-context"><Store size={15} aria-hidden="true"/><span>{c.branchName||c.branch}</span><strong>{date(data.business_date)}</strong>
     <Badge tone={closed?'green':dirty||data.status==='draft'?'amber':'neutral'}>{closed?copy('Жабылды','Закрыт'):dirty?copy('Сақталмаған','Не сохранено'):data.status==='draft'?copy('Жоба сақталған','Черновик сохранён'):copy('Басталмаған','Не начат')}</Badge></p>
    {data.data_origin==='REAL'?<label className="day-close-date">{copy('Күн','Дата')}<input type="date" disabled={dirty||serviceDirty.current||Boolean(busy)||Boolean(uncertain)||transferPhase!=='clean'||transferReloading} value={day||data.business_date} max={c.dataContext?.business_date||(data.default_date>data.business_date?data.default_date:data.business_date)}
      onChange={event=>{if(!dirtyRef.current&&event.target.value)setDay(event.target.value)}}/></label>
     :<p className="day-close-note">{copy('Сынақ сценарийі: күн 01.01.2026 болып қалады, компьютер күніне ауыспайды.','Учебный сценарий: дата остаётся 01.01.2026 и не переносится на дату компьютера.')}</p>}
   </header>
   {['admin','manager','analyst'].includes(c.user.role)&&<button type="button" className="text-button" onClick={()=>c.go('/sales?cash_day='+encodeURIComponent(data.business_date))}>{copy('Осы күннің касса есебі','Кассовая сводка за этот день')}</button>}
   {notice&&<p className="alert success" role="status"><CheckCircle2 size={17}/>{notice}</p>}
   {transferSummary.length>0&&<section className="day-close-card day-close-transfer-summary" aria-label={transferTitle}>
    <h2>{transferTitle}</h2><ul>{transferSummary.map(row=><li key={row.meal_id}><strong>{name(row.meal_name)} · {row.meal_id}</strong>: {copy('сатылғаны','продано')} {row.units_sold} · {copy('бағасы','цена')} {row.price_kzt??copy('көрсетілмеген','не указана')}{row.price_kzt!==null?' ₸':''}</li>)}</ul>
    <p>{copy('Төменде мекеме жұмыс істеді ме, әр тағам ұсынылды ма — белгілеңіз. Осыдан кейін сатылым мәндері өңдеу өрістерінде көрінеді. Қалған фактілерді тексеріп толтырыңыз.','Ниже отметьте, работало ли заведение и предлагалось ли каждое блюдо. После этого значения продаж появятся в полях редактирования. Проверьте и заполните остальные факты.')}</p>
   </section>}
   {uncertain&&<div className="alert warning day-close-uncertain" role="alert"><div><p>{copy('Сақтау нәтижесі белгісіз. Деректерді өзгертпей, сол сұрауды қайта тексеріңіз.','Результат сохранения неизвестен. Проверьте тот же запрос, прежде чем менять данные.')}</p><button className="button secondary" disabled={Boolean(busy)||!c.online} onClick={()=>uncertain==='save'?void save():uncertain==='close'?void closeDay():void reopen()}>{copy('Сол сақтауды қайта тексеру','Повторить и проверить сохранение')}</button></div></div>}
   {error&&!review&&<p className="alert danger" role="alert">{message(error)}</p>}
   {error?.code==='STALE_VERSION'&&!uncertain&&<button className="button secondary" disabled={Boolean(busy)} onClick={()=>{dirtyRef.current=false;setDirty(false);receipt.current=null;setReview(false);setError(null);c.refresh()}}>{copy('Жергілікті өзгерістерді тастап, сақталғанын жүктеу','Отменить локальные правки и загрузить сохранённое')}</button>}
   {!data.closable&&!closed&&<p className="alert info">{copy('Бұл күн әлі аяқталмады: деректерді жоба ретінде сақтай аласыз, жабу — күн аяқталғаннан кейін.','День ещё не закончился: факты можно сохранить черновиком, закрыть — после окончания дня.')}</p>}
   {canWrite&&!review&&<DayCloseTransfer key={JSON.stringify([c.branch,data.business_date,c.dataContext?.data_origin,c.dataContext?.source])} c={c} data={data}
    disabledReason={closed?copy('Сатылымды қосу үшін алдымен күнді түзетуге қайта ашыңыз.','Чтобы перенести продажи, сначала откройте день для исправления.'):uncertain?copy('Алдымен алдыңғы сақтаудың нәтижесін тексеріңіз.','Сначала проверьте результат предыдущего сохранения.'):transferReloading?copy('Қосу расталды. Сақталған жобаның ағымдағы нұсқасын жүктеп жатырмыз.','Перенос подтверждён. Загружаем текущую версию сохранённого черновика.'):dirty||serviceDirty.current?copy('Сатылымды қосудан бұрын формадағы өзгерістерді сақтаңыз.','Сохраните изменения в форме перед переносом продаж.'):busy?copy('Сақтау аяқталғанын күтіңіз.','Дождитесь завершения сохранения.'):''}
    onControl={transferControl} onApplied={async(saved,rows)=>{
     // Adopt the confirmed facts before asynchronous workspace reads can enable a quick manual edit.
     receipt.current=saved;formVersion.current=saved.version;transferReloadVersion.current=saved.version;setTransferReloading(true);setIsOpen(saved.is_open??null);setLines(Object.fromEntries(saved.meals.map((meal:Row)=>[meal.meal_id,{...blank(meal.meal_id),...(meal.entry||{})}])));
     setTransferSummary(rows);setError(null);setNotice(copy('Кассадағы сатылым жобаға қосылды. Мекеме жұмысын, тағамдар мен қалған фактілерді тексеріңіз.','Продажи кассы добавлены в черновик. Проверьте работу заведения, блюда и остальные факты.'));await c.refreshWorkspace();
    }}
    onReload={async()=>{receipt.current=null;transferReloadVersion.current=data.version;setTransferReloading(true);setError(null);setNotice(copy('Жоба өзгерді. Сақталған нұсқасын жүктеп жатырмыз. Сатылымды қайта тексеріңіз.','Черновик изменился. Загружаем сохранённую версию. Проверьте продажи заново.'));await c.refreshWorkspace()}}/>}
   <WorkingPlanHint reference={data.plan_reference} lang={c.lang}/>
   <DayCloseCooking key={JSON.stringify([c.branch,data.business_date,c.dataContext?.source,c.dataContext?.data_origin,c.dataContext?.usage_mode])}
    context={c} day={data.business_date} reference={data.plan_reference} closed={closed} dirty={dirty}
    facts={meals.map(meal=>({meal_id:meal.meal_id,meal_name:meal.meal_name,state:lines[meal.meal_id]?.state??null,
     prepared:lines[meal.meal_id]?.kitchen?.prepared_portions??null}))}/>
   {closed?<section className="day-close-card is-closed" aria-labelledby="day-closed-title">
     <Lock size={20} aria-hidden="true"/><h2 id="day-closed-title">{copy('Күн жабылды','День закрыт')}</h2>
     <p>{data.closed_at?new Date(data.closed_at).toLocaleString(kk?'kk-KZ':'ru-RU'):'—'} · {data.closed_by||'—'}</p>
     {data.menu_basis==='unavailable'&&<p className="alert warning" role="note">{copy(
      'Мұрағатта сол күнгі мәзір құрамы сақталмаған. Тағам саны белгісіз.',
      'В архиве отсутствуют сведения о составе меню на эту дату. Количество блюд неизвестно.')}</p>}
     <dl className="day-close-totals"><div><dt>{copy('Сатылды','Продано')}</dt><dd>{data.is_open===0?copy('Мекеме жабық','Заведение закрыто'):data.menu_basis==='unavailable'?'—':fmt(progress.portions)+' '+copy('порция','порций')}</dd></div>
      <div><dt>{copy('Ұсынылмады','Не предлагалось')}</dt><dd>{data.menu_basis==='unavailable'?'—':fmt(progress.off)}</dd></div>
      <StockoutCounts lang={c.lang} meals={closedStockouts.map(meal=>({id:meal.meal_id,name:names[meal.meal_id],count:meal.entry.unserved_portions}))}/></dl>
     {data.reason&&<p className="day-close-note">{copy('Себебі','Причина')}: {data.reason}</p>}
     {data.finalization&&<div className="day-close-note"><strong>{data.finalization.active?copy('Күннің аяқталғаны расталды','Завершение дня подтверждено'):copy('Растау қайтарып алынды','Подтверждение отозвано')}</strong><p>{data.finalization.mode==='service_end_declared'?copy('Қызмет көрсету осы күн аяқталмай тұрып аяқталды деп белгіленді.','Окончание обслуживания заявлено до окончания календарного дня.'):copy('Өткен күннің деректері расталды.','Подтверждены факты прошедшего календарного дня.')} {copy('Нұсқа','Версия')}: {data.finalization.closure_version} · {data.finalization.declared_by} · {new Date(data.finalization.declared_at_utc).toLocaleString(kk?'kk-KZ':'ru-RU')}.</p>{data.finalization.reason&&<p>{data.finalization.reason}</p>}{data.finalization.revoked_reason&&<p>{data.finalization.revoked_reason}</p>}</div>}
     {data.finalization?.active&&c.dataContext?.current_finalization?.id===data.finalization.id&&c.dataContext?.target_date&&<div className="day-close-actions"><button className="button primary" onClick={()=>c.go('/forecasts')}>{copy('Болжамға өту: ','Перейти к прогнозу на ')}{date(c.dataContext.target_date)}</button></div>}
     {data.is_open===1&&data.menu_basis!=='unavailable'&&<div className="kitchen-closed-summary"><strong>{copy('Асүй есебі','Учёт кухни')}: {progress.measured} / {progress.sold} {copy('тағам','блюд')}</strong><p>{progress.measured?copy(`Есепке алынған тағамдар: ${fmt(progress.waste)} порция шығарылды, күн соңында ${fmt(progress.leftover)} порция қалды.`,`По учтённым блюдам: списано ${fmt(progress.waste)} порций, остаток на конец — ${fmt(progress.leftover)} порций.`):copy('Дайындау мен шығыс өлшенбеген. Бұл нөлдік шығын дегенді білдірмейді.','Приготовление и расход не измерены. Это не означает нулевые потери.')}</p><button className="text-button" onClick={()=>c.go('/kitchen-losses?date_from='+data.business_date+'&date_to='+data.business_date)}>{copy('Шығын есебін ашу','Открыть отчёт о потерях')}</button></div>}
     <DayCloseHandoff context={c} data={data} day={day||data.business_date}/>
     {canWrite&&!reopening&&<button className="button secondary" onClick={()=>{setReopening(true);setReason('')}}><RotateCcw size={16}/>{copy('Түзету үшін ашу','Открыть для исправления')}</button>}
     {reopening&&<div className="day-close-reopen"><label>{copy('Неге қайта ашасыз?','Почему открываете снова?')}<textarea value={reason} disabled={!canEdit} maxLength={1000} onChange={event=>setReason(event.target.value)}/></label>
      {data.finalization?.active&&<p className="day-close-note">{copy('Қайта ашу осы растауға сүйенген болжам мен дайындау жоспарын ескіртеді. Жаңа есеп үшін күнді қайта жабыңыз.','Повторное открытие сделает прогнозы и планы приготовления на этом подтверждении устаревшими. Для нового расчёта закройте день снова.')}</p>}
      <div className="day-close-actions"><button className="button secondary" disabled={!canEdit} onClick={()=>setReopening(false)}>{copy('Бас тарту','Отмена')}</button>
       <button className="button primary" disabled={reason.trim().length<3||!canEdit||!c.online} onClick={reopen}>{copy('Қайта ашу','Открыть снова')}</button></div></div>}
    </section>
   :review?<section className="day-close-card day-close-review" aria-labelledby="day-review-title">
     <ClipboardCheck size={20} aria-hidden="true"/><h2 id="day-review-title">{copy('Жабар алдында тексеріңіз','Проверьте перед закрытием')}</h2>
     <dl className="day-close-totals">{isOpen===0?<div><dt>{copy('Күн','День')}</dt><dd>{copy('Мекеме жабық болды — барлық тағамға нөлдік сатылым','Заведение было закрыто — нулевые продажи по всем блюдам')}</dd></div>:<>
      <div><dt>{copy('Сатылды','Продано')}</dt><dd>{copy(`${fmt(progress.portions)} порция · ${progress.sold} тағам`,`Продано порций: ${fmt(progress.portions)} · Блюд: ${progress.sold}`)}</dd></div>
      <div><dt>{copy('Ұсынылмады','Не предлагалось')}</dt><dd>{progress.off}</dd></div>
      <StockoutCounts lang={c.lang} meals={progress.ran.map(meal=>({id:meal.meal_id,name:names[meal.meal_id],count:lines[meal.meal_id].unserved_portions}))}/></>}</dl>
     {isOpen===1&&<p className="kitchen-coverage">{copy(`Асүй есебі толық: ${progress.measured} / ${progress.sold} тағам`,`Полный учёт кухни: ${progress.measured} из ${progress.sold}`)}. {copy('Өлшенбеген мәндер шығын есебіне кірмейді. Дайын тағам порциялары қоймадағы шикізатты автоматты түрде есептен шығармайды.','Неизмеренные значения не входят в отчёт о потерях. Учёт готовых порций не списывает сырьё со склада автоматически.')}</p>}
     {!progress.complete&&<div className="alert warning" role="status"><div><strong>{copy('Жабу үшін жетіспейді','Для закрытия не хватает')}</strong><ul>
      {isOpen===null&&<li><button className="day-review-jump" disabled={!canEdit} onClick={()=>returnToForm({service:true})}>
       {copy('Мекеме жұмыс істеді ме — белгіленбеген','Не отмечено, работало ли заведение')}</button></li>}
      {[...reviewIssues].map(([id,reasons])=><li key={id}><button className="day-review-jump" disabled={!canEdit} onClick={()=>returnToForm({meal:id})}
       aria-label={copy('Тағамды түзету','Исправить блюдо')+' '+names[id]+' ('+id+') — '+reasons.join(' · ')}>
       <strong>{names[id]}</strong>: {reasons.join(' · ')} {names[id]!==id&&<small>({id})</small>}</button></li>)}</ul></div></div>}
     {conflict&&<div className="alert warning"><div><strong>{copy('Бұл күнге басқа мәндер сақталған','На этот день уже сохранены другие значения')}</strong>
      <ul>{conflict.map(row=><li key={row.meal_id}>{names[row.meal_id]||row.meal_id}: {copy('сақталған','сохранено')} {fmt(row.recorded?.units_sold)} → {copy('енгізілген','введено')} {fmt(row.entered?.units_sold)}</li>)}</ul>
      <label>{copy('Түзету себебі','Причина исправления')}<textarea value={reason} disabled={!canEdit} maxLength={1000} onChange={event=>setReason(event.target.value)}/></label></div></div>}
     {error&&<p className="alert danger" role="alert">{message(error)}</p>}
     {data.service_end_required&&<fieldset className="day-close-service"><legend>{copy('Бүгін қызмет көрсету аяқталды ма?','Обслуживание сегодня завершено?')}</legend><p>{copy('Барлық тағамның сатылымын, ұсынылмағанын және асүй есебін тексеріңіз. Бұл — басқарушының мәлімдемесі; касса толықтығы автоматты түрде расталмайды.','Проверьте продажи всех блюд, отметки «не предлагалось» и учёт кухни. Это заявление управляющего; полнота кассы автоматически не подтверждается.')}</p><label><input type="checkbox" disabled={!canEdit} checked={serviceAcknowledged} onChange={event=>{setServiceAcknowledged(event.target.checked);serviceDirty.current=true}}/>{copy('Осы күннің қызмет көрсетуі аяқталды, сатылымдар тексерілді, осы күнге жаңа сатылым күтілмейді.','Обслуживание этой даты завершено, продажи проверены, новых продаж за эту дату не ожидается.')}</label><label>{copy('Қызмет көрсетудің аяқталу себебі','Основание завершения обслуживания')}<textarea rows={2} minLength={3} maxLength={1000} disabled={!canEdit} value={serviceReason} onChange={event=>{setServiceReason(event.target.value);serviceDirty.current=true}}/></label><p className="day-close-note">{copy('Түн ортасынан өтетін ауысым үшін бұл әрекетті қолданбаңыз. Ертеңгі сатып алуға дәл ертеңгі күннің саналған қор кесіндісі қажет.','Для смены через полночь этот режим не подходит. Для закупки на завтра нужен пересчитанный срез остатков точно на завтрашнюю дату.')}</p></fieldset>}
     <div className="day-close-actions"><button className="button secondary" disabled={!canEdit} onClick={()=>returnToForm()}>{copy('Артқа','Назад')}</button>
      <button className="button primary" disabled={!progress.complete||!data.closable||Boolean(busy)||Boolean(uncertain)||!c.online||Boolean(conflict&&reason.trim().length<3)||Boolean(data.service_end_required&&(!serviceAcknowledged||serviceReason.trim().length<3))} onClick={closeDay}>
       {busy==='close'||busy==='save'?<span className="spinner"/>:<Lock size={16}/>}{data.service_end_required?copy('Қызмет көрсетуді аяқтап, күнді жабу','Завершить обслуживание и закрыть день'):conflict?copy('Түзетіп жабу','Исправить и закрыть'):copy('Күнді жабу','Закрыть день')}</button></div>
    </section>
   :<>
    <section className="day-close-card"><h2 ref={serviceHeading} tabIndex={-1}>{copy('Мекеме бүгін жұмыс істеді ме?','Заведение в этот день работало?')}</h2>
     <Choice label={copy('Мекеме жұмыс істеді ме?','Заведение работало?')} value={isOpen} disabled={!canEdit} options={[[1,copy('Иә, жұмыс істеді','Да, работало')],[0,copy('Жоқ, жабық болды','Нет, было закрыто')]]} onChange={value=>{if(value===0&&Object.values(lines).some(entry=>entry.kitchen||FIELDS.some(field=>entry[field]!=null))){setConfirmClosed(true);return}setIsOpen(value);touch()}}/>
     {confirmClosed&&<div className="alert warning"><div><p>{copy('Жабық күнді растағанда енгізілген сатылым мен асүй есебі алынып тасталады.','Подтверждение закрытого дня уберёт введённые продажи и учёт кухни.')}</p><div className="kitchen-actions"><button className="button secondary" disabled={!canEdit} onClick={()=>{setLines({});setIsOpen(0);setConfirmClosed(false);touch()}}>{copy('Жабық күнді растау','Подтвердить закрытый день')}</button><button className="text-button" onClick={()=>setConfirmClosed(false)}>{copy('Өзгертпеу','Оставить как есть')}</button></div></div></div>}
     {isOpen===0&&<p className="day-close-note">{copy('Барлық тағамға нөлдік сатылым жазылады — бұл «дерек жоқ» емес, расталған жабық күн.','Для всех блюд запишутся нулевые продажи — это не «нет данных», а подтверждённый закрытый день.')}</p>}
    </section>
    {isOpen===1&&<>
     {canEdit&&<div className="day-close-quick" aria-label={copy('Жылдам белгілеу','Быстрая отметка')}>
      <button className="button secondary" onClick={()=>bulk(entry=>entry.state?null:{state:'sold'})}>{copy('Барлығы ұсынылды','Все блюда были в меню')}</button>
      <button className="button secondary" onClick={()=>bulk(entry=>entry.state==='sold'&&entry.stockout_flag===null?{stockout_flag:0}:null)}>{copy('Ешбірі бітпеді','Ничего не закончилось')}</button>
      <button className="button secondary" onClick={()=>bulk(entry=>entry.state==='sold'&&entry.promo===null?{promo:0}:null)}>{copy('Акция болмады','Акций не было')}</button>
      <button className="button secondary" onClick={()=>bulk((entry,meal)=>entry.state==='sold'&&entry.price_kzt===null?{price_kzt:String(meal.base_price_kzt)}:null)}>{copy('Бағалар мәзір бойынша','Цены по меню')}</button>
     </div>}
     {groupScope&&<DayCloseNotOffered key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,day,data.version,data.data_origin,c.dataContext?.usage_mode,c.dataContext?.source])}
      lang={c.lang} available={emptyDayMeals(meals,lines,transferredIds())} disabled={groupLocked} apply={markNotOffered}/>}
     <DayCloseMenu key={JSON.stringify([data.business_date,c.dataContext?.source,c.dataContext?.data_origin,c.dataContext?.usage_mode])}
      lang={c.lang} meals={meals} names={names} incomplete={progress.incomplete} initialMeal={reviewTarget&&'meal' in reviewTarget?reviewTarget.meal:null}
      rowClass={id=>lines[id]?.state==='not_offered'?'is-off':!lines[id]?.state?'is-unmarked':''}>
      {meal=>{const id=meal.meal_id,entry=lines[id]||blank(id),ref=meal.reference||{};
      const missing=entry.state==='sold'?FIELDS.filter(field=>entry[field]===null):[];
      return <>
       <div className="day-close-meal-head"><div><strong>{names[id]}</strong>{names[id]!==id&&<small className="day-menu-code">{id}</small>}</div><small>{[ref.previous_day_units_sold!=null?copy('Кеше','Вчера')+': '+fmt(ref.previous_day_units_sold):'',ref.planned_portions!=null?copy('Жоспар','План')+': '+fmt(ref.planned_portions):''].filter(Boolean).join(' · ')||copy('Анықтама жоқ','Справки нет')}</small></div>
       <Choice label={names[id]} value={entry.state} disabled={!canEdit} options={[['sold',copy('Сатылды','Продавалось')],['not_offered',copy('Ұсынылмады','Не предлагалось')]]}
        onChange={value=>{if(value==='not_offered'&&(entry.kitchen||FIELDS.some(field=>entry[field]!=null))){setClearMeal(id);return}setLine(id,value==='not_offered'?{...blank(id),state:'not_offered'}:{state:value})}}/>
       {clearMeal===id&&<div className="alert warning"><div><p>{copy('«Ұсынылмады» деп белгілеу осы тағамның енгізілген фактілерін алып тастайды.','Отметка «Не предлагалось» уберёт введённые факты по этому блюду.')}</p><div className="kitchen-actions"><button className="button secondary" disabled={!canEdit} onClick={()=>{setLine(id,{...blank(id),state:'not_offered',...(entry.kitchen?{kitchen:null}:{}),...(entry.unserved_portions!=null?{unserved_portions:null}:{})});setClearMeal(null);setClearStockout(null)}}>{copy('Ұсынылмағанын растау','Подтвердить, что не предлагалось')}</button><button className="text-button" onClick={()=>setClearMeal(null)}>{copy('Қалдыру','Оставить')}</button></div></div></div>}
       {entry.state==='sold'&&<div className="day-close-fields">
        <label>{copy('Сатылды, порция','Продано, порций')}<input inputMode="numeric" aria-invalid={soldAboveAvailable(entry)} value={entry.units_sold??''} disabled={!canEdit} onChange={event=>{const value=count(event.target.value);if(value!==undefined)setLine(id,{units_sold:value})}}/></label>
        <label>{copy('Дайын болды, порция','Было готово, порций')}<input inputMode="numeric" aria-invalid={soldAboveAvailable(entry)} value={entry.available_portions??''} disabled={!canEdit} onChange={event=>{const value=count(event.target.value);if(value!==undefined)setLine(id,{available_portions:value})}}/></label>
        <div className="day-close-flag"><span>{copy('Бітіп қалды ма?','Закончилось?')}</span><Choice label={copy('Бітіп қалды ма?','Закончилось?')} value={entry.stockout_flag} disabled={!canEdit} options={[[1,copy('Иә','Да')],[0,copy('Жоқ','Нет')]]}
         onChange={value=>{if(value===0&&entry.unserved_portions!=null){setClearStockout(id);return}
          setClearStockout(null);setLine(id,value===0?{stockout_flag:0,stockout_time:null,replenished_time:null}:{stockout_flag:1})}}/></div>
        {clearStockout===id&&<div className="alert warning"><div>
         <p>{copy('Тағам біткен жоқ деп белгілесеңіз, берілмеген порция саны мен уақыт белгілері өшіріледі.',
          'Если отметить, что блюдо не закончилось, запись о невыданных порциях и отметки времени будут очищены.')}</p>
         <button type="button" className="button secondary" disabled={!canEdit} onClick={()=>{setLine(id,{stockout_flag:0,stockout_time:null,replenished_time:null,unserved_portions:null});setClearStockout(null)}}>{copy('Белгіні өшіру','Снять отметку')}</button>
         <button type="button" className="text-button" onClick={()=>setClearStockout(null)}>{copy('Жазбаны қалдыру','Оставить запись')}</button>
        </div></div>}
        {entry.stockout_flag===1&&<div className="day-close-times">
         <div><label>{copy('Қашан бітті','Когда закончилось')}<input type="time" value={entry.stockout_time??''} disabled={!canEdit} onChange={event=>setLine(id,{stockout_time:event.target.value||null})}/></label>
          <CurrentShiftTime context={c} day={data.business_date} kind="stockout" value={entry.stockout_time} before={entry.replenished_time}
           disabled={!canEdit} onChoose={value=>setLine(id,{stockout_time:value})}/></div>
         <div><label>{copy('Қайта толтырылды','Пополнили')}<input type="time" value={entry.replenished_time??''} disabled={!canEdit} onChange={event=>setLine(id,{replenished_time:event.target.value||null})}/></label>
          <CurrentShiftTime context={c} day={data.business_date} kind="replenished" value={entry.replenished_time} after={entry.stockout_time}
           disabled={!canEdit} onChoose={value=>setLine(id,{replenished_time:value})}/></div>
         <div className="day-unserved-observation"><label>{copy('Сұралғанымен берілмеген порциялар','Запрошено, но не выдано, порций')}
          <input inputMode="numeric" value={entry.unserved_portions??''} disabled={!canEdit} aria-describedby={'unserved-hint-'+encodeURIComponent(id)}
           onChange={event=>{const value=count(event.target.value);if(value!==undefined)setLine(id,{unserved_portions:value})}}/></label>
         <p className="day-close-note" id={'unserved-hint-'+encodeURIComponent(id)}>{copy('Ауысым соңына дейін берілмей қалған нақты сұраныстарды ғана санаңыз. Кейін берілген порцияларды қоспаңыз. Санамаған болсаңыз, бос қалдырыңыз. Санағанда бірде-біреуі қалмаса, 0 енгізіңіз.',
          'Считайте порции, о которых гости попросили и которые так и не получили к концу смены. Исключите выданные после пополнения. Если не считали, оставьте пустым. Если считали и таких порций не было, введите 0.')}</p></div></div>}
        <div className="day-close-flag"><span>{copy('Акция болды ма?','Была акция?')}</span><Choice label={copy('Акция болды ма?','Была акция?')} value={entry.promo} disabled={!canEdit} options={[[1,copy('Иә','Да')],[0,copy('Жоқ','Нет')]]} onChange={value=>setLine(id,{promo:value})}/></div>
        <label>{copy('Бағасы, ₸','Цена, ₸')}<input inputMode="decimal" value={entry.price_kzt??''} placeholder={copy('мәзірде','в меню')+' '+fmt(meal.base_price_kzt)} disabled={!canEdit}
         onChange={event=>{const text=event.target.value.replace(',','.').replace(/[^\d.]/g,'');setLine(id,{price_kzt:text===''?null:text})}}/></label>
       </div>}
       {entry.state==='sold'&&<KitchenAccounting value={entry.kitchen} sold={entry.units_sold} lang={c.lang} disabled={!canEdit} onChange={kitchen=>setLine(id,{kitchen})}/>}
       {missing.length>0&&<p className="day-close-missing">{copy('Толтырылмаған','Не заполнено')}: {missing.map(field=>label[field][kk?0:1]).join(', ')}</p>}
       {entry.state==='sold'&&soldAboveAvailable(entry)&&<p className="day-close-missing">{copy('Сатылған порция дайын порциядан көп. Екі мәнді тексеріңіз.','Продано больше, чем было готово. Проверьте оба значения.')}</p>}
       {entry.state==='sold'&&entry.price_kzt!==null&&!validDayPrice(String(entry.price_kzt))&&<p className="day-close-missing">{copy('Бағаны тексеріңіз: 0–1 000 000 000 000 ₸, бөлшек бөлігінде 9 таңбаға дейін.','Проверьте цену: от 0 до 1 000 000 000 000 ₸, до 9 знаков после запятой.')}</p>}
      </>}}
     </DayCloseMenu>
    </>}
    {canWrite&&transferPhase==='clean'&&!transferReloading&&<div className="day-close-bar">
     <span>{isOpen===null?copy('Мекеме жұмыс істеді ме — белгіленбеген','Не отмечено, работало ли заведение'):isOpen===0?copy('Жабық күн','Закрытый день')
      :copy(`${meals.length-progress.incomplete.size} / ${meals.length} тағам дайын`,`Готово ${meals.length-progress.incomplete.size} из ${meals.length} блюд`)}</span>
     <button className="button secondary" disabled={!dirty||!canEdit||!c.online} onClick={save}>{busy==='save'?<span className="spinner"/>:<Save size={16}/>}{copy('Сақтау','Сохранить')}</button>
     <button className="button primary" disabled={!canEdit} onClick={()=>{setReview(true);setError(null)}}><ClipboardCheck size={16}/>{copy('Тексеру','Проверить')}</button>
    </div>}
   </>}
  </>}</DataState>
 </div>;
}
