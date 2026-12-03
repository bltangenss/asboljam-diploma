import {useState,type FormEvent} from 'react';
import {date,name,shiftDate,type Context,type Row} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import './weekly-baseline.css';

const reasons:Record<string,[string,string]>={
 no_forecast:['Сақталған болжам жоқ','Нет сохранённого прогноза'],
 forecast_not_prior:['Болжам мақсатты күн басталғанға дейін берілмеген','Прогноз выпущен после начала целевого дня'],
 forecast_context_unverified:['Болжамның дерек көзі расталмаған','Источник прогноза не подтверждён'],
 snapshot_unverified:['Болжамның бастапқы деректері расталмаған','Исходные данные прогноза не подтверждены'],
 target_not_confirmed:['Мақсатты күннің сатылымы расталмаған','Продажи за целевой день не подтверждены'],
 target_incomplete:['Мақсатты күннің дерегі толық емес','Неполные данные целевого дня'],
 comparison_limit:['Салыстыру көлемінің шегіне жетті','Достигнут предел объёма сравнения'],
 no_eligible_meals:['Салыстыруға жарамды тағамдар қалмады','Нет сопоставимых блюд'],
 model_point_unverified:['Болжамдағы порция саны расталмаған','Число порций в прогнозе не подтверждено'],
 target_not_offered:['Мақсатты күні тағам ұсынылмады','В целевой день блюдо не предлагалось'],
 target_stockout:['Мақсатты күні тағам таусылды','В целевой день блюдо закончилось'],
 target_unverified:['Тағамның нақты сатылымы расталмаған','Фактические продажи блюда не подтверждены'],
 baseline_unverified:['Бір апта бұрынғы сатылым расталмаған','Продажи блюда неделю назад не подтверждены'],
 baseline_not_offered:['Бір апта бұрын тағам ұсынылмады','Неделю назад блюдо не предлагалось'],
 baseline_stockout:['Бір апта бұрын тағам таусылды','Неделю назад блюдо закончилось'],
};
const integer=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const quantity=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const near=(x:unknown,y:number)=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x-y)<=1e-9*Math.max(1,Math.abs(y));
function localDay(instant:unknown,timezone:string){
 if(typeof instant!=='string'||!/(?:Z|[+-]\d\d:\d\d)$/.test(instant)||!Number.isFinite(Date.parse(instant)))return null;
 try{
  const parts=new Intl.DateTimeFormat('en',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(instant));
  const get=(kind:string)=>parts.find(p=>p.type===kind)?.value;
  return [get('year'),get('month'),get('day')].join('-');
 }catch{return null}
}
function verified(data:Row,c:Context,end:string,length:number){
 const first=shiftDate(end,1-length),s=data.summary;
 if(data.method!=='issued_vs_week_ago_v1'||data.branch_id!==c.branch||data.date_from!==first||data.date_to!==end||
    !matchesWorkspaceSource(data,c)||data.timezone!==(c.dataContext?.timezone||'UTC')||
    data.mode!==(data.data_origin==='SYNTHETIC'?'synthetic_replay':'prospective')||!s||!Array.isArray(data.days)||data.days.length!==length||
    !Array.isArray(data.exclusions)||!data.exclusions.every((e:Row)=>e&&typeof e.reason==='string'&&integer(e.days)&&integer(e.meal_days)))return false;
 let pairs=0,nDays=0,modelError=0,baseError=0,modelWins=0,ruleWins=0,integerTies=0;
 const excludedCounts=new Map<string,{days:number;meal_days:number}>();
 function countExclusion(reason:string,level:'days'|'meal_days'){
  const entry=excludedCounts.get(reason)||{days:0,meal_days:0};entry[level]++;excludedCounts.set(reason,entry);
 }
 const meals=new Set<string>();
 for(const [i,d] of data.days.entries()){
  if(!d||d.date!==shiftDate(first,i)||d.baseline_date!==shiftDate(d.date,-7)||!Array.isArray(d.rows)||!Array.isArray(d.exclusions)||
     !d.exclusions.every((e:Row)=>e&&typeof e.meal_id==='string'&&typeof e.reason==='string'))return false;
  d.exclusions.forEach((e:Row)=>countExclusion(e.reason,'meal_days'));
  if(d.status==='excluded'){if(d.rows.length||typeof d.reason!=='string')return false;countExclusion(d.reason,'days');continue}
  if(d.status!=='compared'||d.reason!==null||!d.rows.length||typeof d.forecast_id!=='string'||!d.forecast_id)return false;
  if(data.mode==='prospective'){
   const local=localDay(d.issued_at,data.timezone);
   if(!local||local>=d.date)return false;
  }
  nDays++;const daily=new Set<string>();
  let modelOnDay=0,ruleOnDay=0,integral=true;
  for(const row of d.rows){
   if(!row||typeof row.meal_id!=='string'||!row.meal_id||daily.has(row.meal_id)||
      !integer(row.actual_units)||!quantity(row.model_point)||!integer(row.baseline_units)||
      !near(row.model_absolute_error,Math.abs(row.actual_units-row.model_point))||
      !near(row.baseline_absolute_error,Math.abs(row.actual_units-row.baseline_units)))return false;
   pairs++;daily.add(row.meal_id);meals.add(row.meal_id);modelOnDay+=row.model_absolute_error;ruleOnDay+=row.baseline_absolute_error;
   integral=integral&&Number.isSafeInteger(row.model_absolute_error);
  }
  if(d.exclusions.some((e:Row)=>daily.has(e.meal_id)))return false;
  modelError+=modelOnDay;baseError+=ruleOnDay;
  // JSON floats can lose a final decimal digit. Leave near-ties to the server's Decimal sum.
  const tolerance=(modelOnDay+ruleOnDay)*Number.EPSILON*(d.rows.length+1)*2;
  if(modelOnDay<ruleOnDay-tolerance)modelWins++;
  else if(modelOnDay>ruleOnDay+tolerance)ruleWins++;
  else if(integral&&Number.isSafeInteger(modelOnDay)&&modelOnDay===ruleOnDay)integerTies++;
 }
 if(data.exclusions.length!==excludedCounts.size||new Set(data.exclusions.map((e:Row)=>e.reason)).size!==excludedCounts.size||
    !data.exclusions.every((e:Row)=>excludedCounts.get(e.reason)?.days===e.days&&excludedCounts.get(e.reason)?.meal_days===e.meal_days))return false;
 if(s.pairs!==pairs||s.day_count!==nDays||s.meal_count!==meals.size||
    ![s.model_better_days,s.baseline_better_days,s.tied_days].every(integer)||s.model_better_days<modelWins||s.baseline_better_days<ruleWins||
    s.tied_days<integerTies||s.model_better_days+s.baseline_better_days+s.tied_days!==nDays)return false;
 return pairs?data.status==='available'&&near(s.model_mae,modelError/pairs)&&near(s.baseline_mae,baseError/pairs)&&near(s.mae_difference,(modelError-baseError)/pairs):
  data.status==='no_pairs'&&s.model_mae===null&&s.baseline_mae===null&&s.mae_difference===null;
}

export default function WeeklyBaselineComparison({c,end}:{c:Context;end:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,why=(reason:string)=>reasons[reason]?.[c.lang==='kk'?0:1]??reason;
 const formatter=new Intl.NumberFormat(c.lang==='kk'?'kk-KZ':'ru-RU',{maximumFractionDigits:2});
 const number=(v:number)=>formatter.format(v).replace('-','−');
 const [days,setDays]=useState(7),[until,setUntil]=useState(end),[open,setOpen]=useState(false);
 const [request,submit]=useState<{end:string;days:number;attempt:number}|null>(null),[badDate,setBadDate]=useState(false);
 const [picked,setPicked]=useState('');
 const submitted=request?.days===days&&request.end===until;
 const path='/forecast-review/weekly-baseline?'+new URLSearchParams({branch_id:c.branch,days:String(days),end_date:until});
 const read=useWorkdayData(c,open&&submitted?path:null,request?.attempt??0);
 const doc=read.data&&verified(read.data,c,until,days)?read.data:null;
 const selected=doc?.days.find((d:Row)=>d.date===picked)||doc?.days.find((d:Row)=>d.status==='compared')||doc?.days[doc.days.length-1];
 function calculate(e:FormEvent){e.preventDefault();const okay=!!until&&shiftDate(until,0)===until&&until<=end;setBadDate(!okay);if(okay){setPicked('');submit({end:until,days,attempt:(request?.attempt??0)+1})}}
 const time=(value:string,zone:string)=>new Date(value).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone,timeZoneName:'short'});
 const label=doc?.data_origin==='REAL'&&doc.usage_mode==='PILOT'?w('REAL / PILOT · алдын ала берілген болжамдар','REAL / PILOT · заблаговременно выпущенные прогнозы'):
  doc?.data_origin==='REAL'?w('REAL / TEST · жасанды сынақ деректері','REAL / TEST · искусственные тестовые данные'):
  w('SYNTHETIC / DEMO · жасанды деректердегі тарихи салыстыру','SYNTHETIC / DEMO · ретроспективное сравнение на искусственных данных');
 return <details className="review-details weekly-baseline" data-testid="weekly-baseline" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{w('Болжамды «бір апта бұрынғыдай» ережесімен салыстыру','Сравнить прогноз с правилом «как неделю назад»')}</summary>
  {open&&<><p>{w('Екі есеп бір тағам мен бір күндегі расталған сатылыммен салыстырылады. Қарапайым ереже сол тағамның дәл 7 күн бұрын сатылған порция санын алады.',
   'Оба подхода сравниваются с подтверждёнными продажами одного блюда в один день. Простое правило берёт число проданных порций того же блюда ровно 7 дней назад.')}</p>
   <form className="weekly-baseline-controls" onSubmit={calculate}><label>{w('Кезеңнің соңы','Конец периода')}<input type="date" max={end} value={until} onChange={e=>{setUntil(e.target.value);submit(null);setBadDate(false)}}/></label>
    <label>{w('Кезең ұзақтығы','Длина периода')}<select value={days} onChange={e=>{setDays(Number(e.target.value));submit(null)}}>{[1,7,14,28].map(n=><option key={n} value={n}>{n} {w('күн',n===1?'день':'дней')}</option>)}</select></label>
    <button type="submit" className="button secondary">{w('Екі тәсілді салыстыру','Сравнить два подхода')}</button></form>
   {badDate&&<p role="alert">{w('Сверка кезеңі аяқталған күннен кеш емес күнді таңдаңыз.','Выберите дату не позднее конца периода сверки.')}</p>}
   {submitted&&(read.loading?<p role="status">{c.t('loading')}</p>:!doc?<p role="alert">{w('Осы дерек көзі мен кезең бойынша салыстыру расталмады.','Не удалось подтвердить сравнение для этого источника и периода.')}</p>:<div data-testid="weekly-baseline-result">
    <p><strong>{label}</strong> · {date(doc.date_from)} — {date(doc.date_to)}</p>
    {doc.status==='no_pairs'?<p>{w('Расталған «тағам–күн» жұбы жоқ. Екі тәсілдің орташа қатесі белгісіз.','Нет подтверждённых пар «блюдо и день». Средняя ошибка обоих подходов неизвестна.')}</p>:<>
     <dl className="weekly-baseline-metrics"><div><dt>{w('Болжамның орташа абсолют қатесі','Средняя абсолютная ошибка прогноза')}</dt><dd>{number(doc.summary.model_mae)} {w('порция','порц.')}</dd></div>
      <div><dt>{w('«Бір апта бұрынғыдай» ережесінің қатесі','Средняя абсолютная ошибка правила')}</dt><dd>{number(doc.summary.baseline_mae)} {w('порция','порц.')}</dd></div></dl>
     <p>{w('Орташа қатенің айырмасы · болжам минус ереже','Разница средних ошибок · прогноз минус правило')} · {doc.summary.mae_difference>0?'+':''}{number(doc.summary.mae_difference)} {w('порция','порц.')}</p>
     <p>{w('Салыстырылған «тағам–күн» жұбы','Сопоставимых пар «блюдо и день»')} · {doc.summary.pairs}. {w('Тағам саны','Блюд')} · {doc.summary.meal_count}. {w('Күн саны','Дней')} · {doc.summary.day_count}.</p>
     <p>{w('Күн бойынша орташа қате аз болды','У кого меньше средняя ошибка за день')} · {w('болжам','прогноз')} {doc.summary.model_better_days}, {w('бір апта бұрынғы ереже','правило недели')} {doc.summary.baseline_better_days}, {w('тең','ничья')} {doc.summary.tied_days}.</p>
     <p>{w('Әр расталған жұптың салмағы тең. Күн нәтижесі қатені дөңгелектемей анықталады.','Каждая подтверждённая пара имеет одинаковый вес. Дни сравниваются до округления ошибок.')}</p>
    </>}
    {doc.exclusions.length>0&&<details><summary>{w('Нелер салыстыруға кірмеді','Что исключено из сравнения')}</summary><ul>{doc.exclusions.map((e:Row)=><li key={e.reason}>{why(e.reason)} · {w('күн','дней')} {e.days}, {w('тағам–күн','блюдо-дней')} {e.meal_days}</li>)}</ul></details>}
    {selected&&<details><summary>{w('Күн мен тағам бойынша тексеру','Проверить по дням и блюдам')}</summary>
     <label>{w('Салыстырылатын күн','Проверяемый день')}<select value={selected.date} onChange={e=>setPicked(e.target.value)}>{doc.days.map((d:Row)=><option key={d.date} value={d.date}>{date(d.date)} · {d.status==='compared'?w('салыстырылды','сравнено'):w('кірмеді','исключён')}</option>)}</select></label>
     <p>{w('Ереже үшін алынған күн','Дата продаж для правила')} · {date(selected.baseline_date)}.</p>
     {selected.status==='excluded'?<p>{why(selected.reason)}</p>:<>
      {selected.issued_at&&<p>{w('Болжам шыққан уақыт','Время выпуска прогноза')} · {time(selected.issued_at,doc.timezone)}</p>}
      <div className="cash-table"><table><thead><tr>{[w('Тағам','Блюдо'),w('Нақты сатылым','Факт'),w('Болжам','Прогноз'),w('7 күн бұрын','7 дней назад'),w('Болжам қатесі','Ошибка прогноза'),w('Ереже қатесі','Ошибка правила')].map(v=><th key={v}>{v}</th>)}</tr></thead>
       <tbody>{selected.rows.map((r:Row)=><tr key={r.meal_id}><th>{name(r.meal_name||r.meal_id)}</th>{[r.actual_units,r.model_point,r.baseline_units,r.model_absolute_error,r.baseline_absolute_error].map((v,i)=><td key={i}>{number(v)}</td>)}</tr>)}</tbody></table></div>
     </>}
     {selected.exclusions.length>0&&<ul>{selected.exclusions.map((e:Row)=><li key={e.meal_id+'-'+e.reason}>{e.meal_id} · {why(e.reason)}</li>)}</ul>}
    </details>}
   </div>)}
  </>}
 </details>;
}
