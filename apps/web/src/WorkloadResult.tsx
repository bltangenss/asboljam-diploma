import {type Context,type Row,Table,fmt,name} from './shared';

const whole=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const minutes=(s:unknown)=>typeof s==='string'&&/^\d+\.\d{2}$/.test(s)?BigInt(s.replace('.','')):null;
const digest=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const cooksFor=(work:bigint,perCook:bigint)=>(work+perCook-1n)/perCook;

export function validSheet(doc:Row|null,branch:string,plan?:Row) {
 if(!doc||doc.branch_id!==branch||!doc.production_plan_id||!digest(doc.preview_fingerprint)||!digest(doc.source_plan_sha256))return false;
 if(plan&&(doc.production_plan_id!==plan.id||doc.target_date!==plan.target_date||doc.data_origin!==plan.data_origin||doc.usage_mode!==plan.usage_mode))return false;
 if(!Array.isArray(doc.rows)||!doc.rows.length||!Array.isArray(doc.missing_meal_ids)||!doc.settings)return false;
 const {available_minutes_per_cook:window,planned_cooks:cooks,common_minutes:common}=doc.settings;
 let known=minutes(common);
 if(known===null||!whole(window)||window<1||window>1440||!whole(cooks)||cooks>10000)return false;
 const ids=new Set<string>(),missing=new Set<string>();
 const portions=new Map<string,number>(plan?.portions?.map((r:Row)=>[r.meal_id,r.portions])||[]);
 for(const row of doc.rows){
  if(!row||typeof row.meal_id!=='string'||ids.has(row.meal_id)||!whole(row.portions)||(plan&&portions.get(row.meal_id)!==row.portions))return false;
  ids.add(row.meal_id);
  if(row.norm===null&&row.portions>0){
   if(row.batches!==null||row.person_minutes!==null||row.norm_source!==null)return false;
   missing.add(row.meal_id);continue;
  }
  let actual=0n,batches=0;
  if(row.norm===null&&row.norm_source!==null)return false;
  if(row.norm!==null){
   const batch=minutes(row.norm?.minutes_per_batch),setup=minutes(row.norm?.setup_minutes);
   if(batch===null||setup===null||!whole(row.norm.batch_size)||row.norm.batch_size<1||!['copied','manual'].includes(row.norm_source))return false;
   batches=Math.ceil(row.portions/row.norm.batch_size);
   if(batches)actual=BigInt(batches)*batch+setup;
  }
  if(batches!==row.batches||actual!==minutes(row.person_minutes))return false;
  known+=actual;
 }
 if(plan&&ids.size!==portions.size)return false;
 if(!doc.missing_meal_ids.every((id:string)=>missing.has(id))||new Set(doc.missing_meal_ids).size!==missing.size||doc.missing_meal_ids.length!==missing.size)return false;
 const perCook=BigInt(window)*100n,capacity=BigInt(cooks)*perCook;
 if(minutes(doc.known_person_minutes)!==known||minutes(doc.available_person_minutes)!==capacity)return false;
 if(missing.size)return doc.status==='incomplete'&&[doc.total_person_minutes,doc.minimum_cooks,doc.shortage_minutes,doc.spare_minutes].every(v=>v===null);
 const minimum=cooksFor(known,perCook);
 return doc.status==='complete'&&minutes(doc.total_person_minutes)===known&&doc.minimum_cooks===Number(minimum)&&
   minutes(doc.shortage_minutes)===(known>capacity?known-capacity:0n)&&
   minutes(doc.spare_minutes)===(capacity>known?capacity-known:0n);
}

export default function WorkloadResult({doc,context:c}:{doc:Row;context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const format=(s:unknown)=>typeof s==='string'?s.replace('.',','):'—';
 const missing=doc.status==='incomplete';
 const perCook=BigInt(doc.settings.available_minutes_per_cook)*100n;
 const known=minutes(doc.known_person_minutes)!;
 const excess=known-minutes(doc.available_person_minutes)!;
 const staff=new Intl.NumberFormat(c.lang==='kk'?'kk-KZ':'ru-RU').format(cooksFor(known,perCook));
 const minimum=missing?(known>0n?w('кемінде ','не менее ')+staff:'—'):staff;
 return <section className="workload-result" aria-label={w('Жүктеме есебі','Расчёт загрузки')}>
   <h2>{w('Асүй жүктемесі','Загрузка кухни')}</h2>
   {missing&&<p className="alert warning" role="status">{w('Кей тағамдардың уақыт нормасы белгісіз.','Для части блюд ещё нет норм.')} {excess>0n
    ?w('Уақыт нормасы көрсетілген жұмыстардың өзіне ауысым уақыты жетпейді.','Уже учтённые работы превышают доступное время смены.')
    :w('Барлық тағам бойынша уақыт есептелмейінше ауысым уақытының жеткілікті екенін растау мүмкін емес.','Пока нельзя подтвердить, что времени смены хватит на все блюда.')}</p>}
   <dl className="workload-metrics">
    <div><dt>{missing?w('Есептелген бөлігі, адам-мин','Известная часть, чел.-мин'):w('Қажетті еңбек, адам-мин','Нужно, чел.-мин')}</dt><dd>{format(doc.known_person_minutes)}</dd></div>
    <div><dt>{w('Қолда бар уақыт, адам-мин','Доступно, чел.-мин')}</dt><dd>{format(doc.available_person_minutes)}</dd></div>
    <div><dt>{w('Аспаз санының төменгі шегі','Минимум поваров')}</dt><dd>{minimum}</dd></div>
    {missing&&excess>0n&&<div><dt>{w('Есептелген жұмыстарға жетпейтін уақыт, адам-мин','Дефицит по известным работам, чел.-мин')}</dt><dd>{w('кемінде ','не менее ')}{(excess/100n).toString()},{(excess%100n).toString().padStart(2,'0')}</dd></div>}
    {!missing&&<div><dt>{minutes(doc.shortage_minutes)!>0n?w('Жетпейтін уақыт, адам-мин','Не хватает, чел.-мин'):w('Бос уақыт, адам-мин','Свободно, чел.-мин')}</dt><dd>{format(minutes(doc.shortage_minutes)!>0n?doc.shortage_minutes:doc.spare_minutes)}</dd></div>}
   </dl>
   <p>{w('Ортақ дайындық пен жинау','Общая подготовка и уборка')} · {format(doc.settings.common_minutes)} {w('адам-мин','чел.-мин')}. {w('Жоспарланған аспаздар','Запланировано поваров')} · {fmt(doc.settings.planned_cooks)} × {fmt(doc.settings.available_minutes_per_cook)} {w('мин','мин')}.</p>
   <Table t={c.t} rows={doc.rows} columns={[
    {key:'meal_id',label:c.t('meal'),render:r=>name(r.meal_name||r.meal_id)},
    {key:'portions',label:w('Порция','Порции'),numeric:true},
    {key:'norm',label:w('Партия нормасы','Норма партии'),render:r=>r.norm?<>{r.norm.batch_size} {w('порция','порц.')} · {format(r.norm.minutes_per_batch)} {w('адам-мин','чел.-мин')}<small>{w('Бір реттік дайындық','Разовая подготовка')} · {format(r.norm.setup_minutes)}{r.norm_source==='copied'?' · '+w('алдыңғы парақтан','из прошлого листа'):''}</small></>:w('Көрсетілмеген','Не указана')},
    {key:'batches',label:w('Партиялар','Партии'),numeric:true},
    {key:'person_minutes',label:w('Адам-мин','Чел.-мин'),numeric:true,render:r=>format(r.person_minutes)}]}/>
   <p className="muted">{w('Бұл төменгі шек жұмысты аспаздар арасында бөлісуге негізделген. Пеш, жұмыс орны мен кезек тәртібін асүйде бөлек тексеріңіз.','Нижняя граница предполагает, что повара делят работу между собой. Мощность печей, рабочие места и очерёдность блюд проверьте отдельно.')}</p>
  </section>;
}
