import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,type Context,type Row,Button,ErrorBox,Table,date,fmt,name,useData,items} from './shared';
import WorkloadResult,{validSheet} from './WorkloadResult';

type DraftNorm={batch:string;minutes:string;setup:string};
const blank:DraftNorm={batch:'',minutes:'',setup:''};
const decimal=(s:string)=>/^(0|[1-9]\d{0,4})([.,]\d{1,2})?$/.test(s);
const integer=(s:string,low:number,high:number)=>/^\d+$/.test(s)&&Number(s)>=low&&Number(s)<=high;
const canonical=(s:string)=>s.replace(',','.');
const normValid=(n:DraftNorm)=>integer(n.batch,1,1e9)&&decimal(n.minutes)&&(!n.setup||decimal(n.setup));

export default function WorkloadEditor({plan,context:c}:{plan:Row;context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [common,setCommon]=useState(''),[windowMinutes,setWindow]=useState(''),[cooks,setCooks]=useState('');
 const [norms,setNorms]=useState<Record<string,DraftNorm>>({}),[reason,setReason]=useState('');
 const [sourcesPage,setSourcesPage]=useState(0),[candidate,setCandidate]=useState(''),[source,setSource]=useState('');
 const [preview,setPreview]=useState<Row|null>(null),[error,setError]=useState<any>(null),[notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const rows:Row[]=plan.portions;
 const endpoint='/production-plans/'+encodeURIComponent(plan.id)+'/workload';
 const sources=useData('/workload-sheets?branch_id='+encodeURIComponent(c.branch)+'&limit=25&cursor='+sourcesPage,c.revision);
 const allowed=plan.input_freshness==='unchanged'&&c.dataContext?.operations_enabled===true&&['admin','manager'].includes(c.user?.role);
 const matches=(r:Row)=>r.branch_id===c.branch&&r.data_origin===plan.data_origin&&r.usage_mode===plan.usage_mode&&r.target_date<=plan.target_date;
 const candidates=sources.data?.branch_id===c.branch?items(sources.data).filter(matches):[];
 const current=useRef(true),working=useRef(false),dirty=useRef(false),locked=useRef(false);
 const command=useRef<{key:string;body:Row}|null>(null);
 useEffect(()=>{current.current=true;return()=>{current.current=false}},[]);
 useLayoutEffect(()=>c.registerNavigationBlocker?.({
  read:()=>working.current?'pending':locked.current?'uncertain':dirty.current?'dirty':'clean',
  discard:()=>{if(working.current||locked.current)return false;dirty.current=false;return true;},
 }),[c.registerNavigationBlocker]);
 function edit(action:()=>void,reset=true){
  if(working.current||locked.current)return;
  dirty.current=true;setError(null);setNotice('');if(reset)setPreview(null);action();
 }
 function changeNorm(meal:string,key:keyof DraftNorm,value:string){
  edit(()=>setNorms(old=>({...old,[meal]:{...blank,...old[meal],[key]:value}})));
 }
 const supplied=Object.entries(norms).filter(([,n])=>!!(n.batch||n.minutes||n.setup));
 const ready=decimal(common)&&integer(windowMinutes,1,1440)&&integer(cooks,0,10000)&&supplied.every(([,n])=>normValid(n));
 function body(){return {branch_id:c.branch,common_minutes:canonical(common),available_minutes_per_cook:Number(windowMinutes),planned_cooks:Number(cooks),
  norms:supplied.map(([meal_id,n])=>({meal_id,batch_size:Number(n.batch),minutes_per_batch:canonical(n.minutes),setup_minutes:canonical(n.setup||'0')})),
  ...(source?{norms_source_sheet_id:source}:{})};}
 function begin(){
  if(working.current||!c.online)return false;
  working.current=true;setBusy(true);setError(null);setNotice('');return true;
 }
 function end(){working.current=false;if(current.current)setBusy(false);}
 async function copy(){
  if(!allowed||locked.current||!candidates.some(r=>r.id===candidate)||!begin())return;
  try{
   const doc=await api.request('/workload-sheets/'+encodeURIComponent(candidate)+'?branch_id='+encodeURIComponent(c.branch));
   if(!current.current)return;
   if(doc?.id!==candidate||!matches(doc)||!validSheet(doc,c.branch))throw new Error(w('Бастапқы парақ расталмады.','Исходный лист не подтверждён.'));
   // Preserve manual entries and copy only missing dish norms from the chosen sheet.
   const next={...norms};let count=0;
   for(const r of rows){
    const existing=next[r.meal_id];if(existing&&(existing.batch||existing.minutes||existing.setup))continue;
    const from=doc.rows.find((x:Row)=>x.meal_id===r.meal_id)?.norm;
    if(from){next[r.meal_id]={batch:String(from.batch_size),minutes:from.minutes_per_batch,setup:from.setup_minutes};count++;}
   }
   if(count){dirty.current=true;setSource(candidate);setNorms(next);setPreview(null);}
   setNotice(w('Толтырылған нормалар','Заполнено норм')+' · '+count);
  }catch(e){if(current.current)setError(e)}finally{end()}
 }
 function reflects(doc:Row){
  const minor=(s:string)=>BigInt(s.split('.')[0])*100n+BigInt((s.split('.')[1]||'').padEnd(2,'0'));
  const input=body();
  if(!validSheet(doc,c.branch,plan)||doc.settings.planned_cooks!==input.planned_cooks||
    doc.settings.available_minutes_per_cook!==input.available_minutes_per_cook||minor(doc.settings.common_minutes)!==minor(input.common_minutes)||
    (doc.norms_source?.sheet_id??'')!==source)return false;
  return doc.rows.every((row:Row)=>{
   const norm=input.norms.find(n=>n.meal_id===row.meal_id);
   return norm?row.norm&&row.norm.batch_size===norm.batch_size&&minor(row.norm.minutes_per_batch)===minor(norm.minutes_per_batch)&&minor(row.norm.setup_minutes)===minor(norm.setup_minutes):row.norm===null;
  });
 }
 async function check(){
  if(!allowed||!ready||locked.current||!begin())return;
  setPreview(null);
  try{const doc=await api.post(endpoint+'/preview',body());if(!current.current)return;
   if(!doc||!reflects(doc))throw new Error(w('Есеп осы жоспар үшін расталмады.','Расчёт для выбранного плана не подтверждён.'));
   setPreview(doc);
  }catch(e){if(current.current)setError(e)}finally{end()}
 }
 async function save(){
  if(!command.current&&(!allowed||!preview||reason.trim().length<3||reason.trim().length>500))return;
  if(!begin())return;
  if(!command.current)command.current={key:crypto.randomUUID(),body:{...body(),expected_fingerprint:preview!.preview_fingerprint,reason:reason.trim()}};
  const attempt=command.current;
  try{
   const doc=await api.post(endpoint,attempt.body,{'Idempotency-Key':attempt.key});
   if(!current.current)return;
   if(!doc?.id||!reflects(doc)||doc.preview_fingerprint!==attempt.body.expected_fingerprint||doc.reason!==attempt.body.reason)throw new Error(w('Сақтау жауабы расталмады.','Квитанция о сохранении не подтверждена.'));
   dirty.current=false;working.current=false;locked.current=false;command.current=null;setUncertain(false);
   c.go('/workload?sheet='+encodeURIComponent(doc.id));
  }catch(e){
   if(!current.current)return;
   if(e instanceof ApiError&&e.status>=400&&e.status<500&&e.status!==408&&e.status!==429){
    command.current=null;locked.current=false;setUncertain(false);setPreview(null);
   }else{locked.current=true;setUncertain(true);}
   setError(e);
  }finally{end()}
 }
 const frozen=busy||uncertain||!allowed;
 const fields:[keyof DraftNorm,string][]=[['batch',w('Партиядағы порция','Порций в партии')],['minutes',w('Партияға адам-мин','Чел.-мин на партию')],['setup',w('Тағамды дайындау, адам-мин','Подготовка блюда, чел.-мин')]];
 return <div className="workload-editor">
   <h2>{w('Ауысымның жұмыс уақыты','Время работы смены')}</h2>
   <p>{w('Бір аспаздың осы мәзірге бөлінетін таза жұмыс уақытын енгізіңіз.','Укажите время, которое один повар может потратить на это меню после перерывов и других задач.')}</p>
   <div className="workload-inputs">{([
    [w('Ортақ дайындық пен жинау, адам-мин','Общая подготовка и уборка, чел.-мин'),common,setCommon],
    [w('Бір аспаздың жұмыс минуты','Рабочих минут на повара'),windowMinutes,setWindow],
    [w('Жоспарланған аспаздар','Запланировано поваров'),cooks,setCooks],
   ] as const).map(([label,value,update],i)=><label key={i}>{label}<input inputMode={i?'numeric':'decimal'} disabled={frozen} value={value} onChange={e=>edit(()=>update(e.target.value))}/></label>)}</div>
   <h2>{w('Тағамдардың уақыт нормасы','Нормы по блюдам')}</h2>
   <p>{w('Нормасы белгісіз тағамды бос қалдырыңыз. Толық емес партия да бір партия ретінде есептеледі.','Оставьте блюдо без нормы, если время неизвестно. Неполная партия требует времени целой партии.')}</p>
   {sources.error&&<ErrorBox error={sources.error} t={c.t} retry={c.refresh}/>}
   {(candidates.length>0||sourcesPage>0||sources.data?.next_cursor!=null)&&<div className="workload-copy">
     <label>{w('Норма алынатын парақ','Лист с нормами')}<select disabled={frozen} value={candidate} onChange={e=>setCandidate(e.target.value)}><option value="">—</option>{candidates.map(r=><option key={r.id} value={r.id}>{r.plan_name} · {date(r.target_date)} · {r.reason}</option>)}</select></label>
     <Button secondary disabled={frozen||!candidate||!c.online} onClick={copy}>{w('Парақтың нормаларын алу','Взять нормы из листа')}</Button>
     {(sourcesPage>0||sources.data?.next_cursor!=null)&&<div><button type="button" disabled={sourcesPage===0||busy} onClick={()=>{setCandidate('');setSourcesPage(Math.max(0,sourcesPage-25))}}>{c.t('previous')}</button><button type="button" disabled={sources.data?.next_cursor==null||busy} onClick={()=>{setCandidate('');setSourcesPage(sources.data.next_cursor)}}>{c.t('next')}</button></div>}
     <small>{w('Тек бос тағам нормалары толтырылады.','Копируются только пустые нормы для совпадающих блюд.')}</small></div>}
   <Table t={c.t} rows={rows} columns={[{key:'meal_id',label:c.t('meal'),render:r=>name(r.meal_name||r.meal_id)},
    {key:'portions',label:w('Порция','Порции'),numeric:true},...fields.map(([key,label])=>({key,label,numeric:true,render:(r:Row)=><input aria-label={label+' · '+name(r.meal_name||r.meal_id)} inputMode={key==='batch'?'numeric':'decimal'} disabled={frozen} value={norms[r.meal_id]?.[key]||''} onChange={e=>changeNorm(r.meal_id,key,e.target.value)} placeholder={key==='setup'?'0':'—'}/> }))]}/>
   {notice&&<p role="status">{notice}</p>}{error&&<ErrorBox error={error} t={c.t}/>}
   {supplied.some(([,n])=>!normValid(n))&&<p role="status">{w('Басталған жол үшін партия мөлшері мен адам-минутты енгізіңіз немесе белгісіз норманы бос қалдырыңыз.','Для начатой строки укажите размер партии и время на партию. Чтобы оставить норму неизвестной, очистите эту строку.')}</p>}
   <Button disabled={frozen||!ready||!c.online} onClick={check}>{w('Жүктемені тексеру','Проверить загрузку')}</Button>
   {preview&&<WorkloadResult doc={preview} context={c}/>}
   <label>{w('Сақтау себебі','Причина сохранения')}<textarea disabled={!preview||frozen} value={reason} maxLength={500} onChange={e=>edit(()=>setReason(e.target.value),false)}/></label>
   {uncertain&&<p role="alert">{w('Сақтау нәтижесі белгісіз. Сол сұрауды қайталап тексеріңіз.','Результат сохранения неизвестен. Повторите тот же запрос для проверки.')}</p>}
   <Button disabled={busy||!c.online||(!uncertain&&(!allowed||!preview||reason.trim().length<3))} onClick={save}>{uncertain?w('Сақтауды қайта тексеру','Повторить сохранение'):w('Ауысым парағын сақтау','Сохранить лист смены')}</Button>
  </div>;
}
