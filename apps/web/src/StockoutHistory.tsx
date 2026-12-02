import {useMemo,useState} from 'react';
import {type Context,type Row,date,name} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';

const dayPattern=/^\d{4}-\d{2}-\d{2}$/;
function calendarDay(value:unknown):value is string{
 if(typeof value!=='string'||!dayPattern.test(value))return false;
 const stamp=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
}
function minutes(value:unknown){
 if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))return null;
 return Number(value.slice(0,2))*60+Number(value.slice(3));
}
type Outage={day:string;start:string|null;end:string|null;duration:number|null;conflict:boolean};
type Meal={id:string;label:string;offered:number;notOffered:number;events:Outage[]};

function collect(report:Row){
 const meals=new Map<string,Meal>(),days=new Set<string>();
 if(!Array.isArray(report.days)||!calendarDay(report.date_from)||!calendarDay(report.date_to)||typeof report.timezone!=='string'||!report.timezone)return null;
 for(const day of report.days){
  if(!day||day.branch_id!==report.branch_id||day.usage_mode!==report.usage_mode||day.data_origin!==report.data_origin||
     day.timezone!==report.timezone||!calendarDay(day.date)||day.date<report.date_from||day.date>report.date_to||days.has(day.date)||!Array.isArray(day.rows))return null;
  days.add(day.date);
  const seen=new Set<string>();
  for(const row of day.rows){
   if(!row||typeof row.meal_id!=='string'||!row.meal_id||row.date!==day.date||seen.has(row.meal_id))return null;
   seen.add(row.meal_id);
   if(day.closure_status!=='closed'||!['offered','not_offered'].includes(row.offering_status)||
      !['closed','not_offered'].includes(row.fact_status)||
      (report.data_origin==='REAL'&&day.fact_finalization?.valid!==true))continue;
   const meal:Meal=meals.get(row.meal_id)??{id:row.meal_id,label:name(row.meal_name||row.meal_id),offered:0,notOffered:0,events:[]};
   meals.set(row.meal_id,meal);
   if(row.offering_status==='not_offered'){meal.notOffered++;continue}
   if(row.fact_status!=='closed'||typeof row.stockout!=='boolean'||(!row.stockout&&(row.stockout_time!=null||row.replenished_time!=null)))continue;
   meal.offered++;
   if(!row.stockout)continue;
   const start=minutes(row.stockout_time),end=minutes(row.replenished_time);
   const conflict=(row.stockout_time!=null&&start===null)||(row.replenished_time!=null&&end===null)||
     (start!==null&&end!==null&&end<start);
   meal.events.push({day:day.date,start:start===null?null:row.stockout_time,end:end===null?null:row.replenished_time,
     conflict,duration:!conflict&&start!==null&&end!==null?end-start:null});
  }
 }
 const count=(Date.parse(report.date_to)-Date.parse(report.date_from))/86400000+1;
 if(!Number.isInteger(count)||count!==days.size||count<1||count>90)return null;
 return {count,meals:[...meals.values()].sort((a,b)=>b.events.length-a.events.length||a.label.localeCompare(b.label)||a.id.localeCompare(b.id))};
}

function StockoutPeriod({context:c,report}:{context:Context;report:Row}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [selected,choose]=useState(''),[cutoff,setCutoff]=useState('13:00');
 const evidence=useMemo(()=>collect(report),[report]);
 if(!evidence||report.branch_id!==c.branch||report.timezone!==c.dataContext?.timezone||!matchesWorkspaceSource(report,c))return <p role="status">{w('Кезеңнің расталған деректері жоқ.','Данные периода и источника не подтверждены.')}</p>;
 const meal=evidence.meals.find(r=>r.id===selected)??evidence.meals[0];
 if(!meal)return <p role="status">{w('Бұл кезеңде тағамның сатылымға қойылғаны расталған ауысым жоқ.','За этот период нет подтверждённых записей о том, какие блюда были в продаже.')}</p>;
 const at=minutes(cutoff),unknown=meal.events.filter(e=>e.conflict||e.start===null).length;
 const early=at===null?0:meal.events.filter(e=>!e.conflict&&e.start!==null&&e.start<=cutoff).length;
 return <><div className="filters"><label>{c.t('meal')}<select value={meal.id} onChange={e=>choose(e.target.value)}>{evidence.meals.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
   <label>{w('Қай уақытқа дейін','К какому времени')}<input type="time" value={cutoff} onChange={e=>setCutoff(e.target.value)}/></label></div>
  {meal.offered>0&&at!==null?<p><strong>{w('Тағамның таусылуы','Блюдо закончилось')} {w('осы уақытқа дейін','к')} {cutoff} · {early}{unknown?'–'+(early+unknown):''} {w('ауысым /','смен из')} {meal.offered}.</strong>
   {unknown>0&&' '+w(`Тағы ${unknown} ауысымда тағам таусылған, бірақ уақыты расталмаған.`,`Ещё в ${unknown} сменах блюдо закончилось, но время осталось неизвестным.`)}</p>:
   <p role="status">{at===null?w('Уақытты таңдаңыз.','Выберите время.'):w('Сатылымда болған ауысым расталмаған.','Нет подтверждённых смен, когда блюдо было в продаже.')}</p>}
  <p className="muted">{date(report.date_from)} — {date(report.date_to)} · {report.timezone}. {w('Тағам ұсынылмаған күн','Дней без блюда в продаже')} {meal.notOffered} · {w('Дерегі жеткіліксіз күн','Дней без подтверждённых данных')} {evidence.count-meal.offered-meal.notOffered}.</p>
  {meal.events.length>0&&<div className="table-scroll"><table><thead><tr>{[w('Күн','Дата'),w('Таусылды','Закончилось'),w('Толықтырылды','Пополнено'),w('Өлшенген үзіліс','Длительность по отметкам')].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
   {[...meal.events].sort((a,b)=>b.day.localeCompare(a.day)).map(event=><tr key={event.day}><th scope="row">{date(event.day)}</th><td>{event.start??'—'}</td><td>{event.end??'—'}</td><td>{event.conflict?w('Уақытты тексеріңіз','Проверьте порядок и время'):event.duration===null?w('Белгісіз','Неизвестно'):event.duration+' '+w('мин','мин')}</td></tr>)}
  </tbody></table></div>}
  <p className="muted">{w('Қайта толықтырылған тағам да таусылған ауысымға кіреді. Үзіліс екі уақыт та бір күнде жазылғанда есептеледі.','Смена учитывается и тогда, когда блюдо позже пополнили. Длительность можно определить по двум отметкам в пределах одного дня.')}</p></>;
}

export default function StockoutHistory({context:c,report}:{context:Context;report:Row}){
 const [open,setOpen]=useState(false);
 return <details className="review-stockout-history" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{c.lang==='kk'?'Тағам қай уақытта таусылды?':'К какому часу заканчивалось блюдо?'}</summary>
  {open&&<StockoutPeriod key={JSON.stringify([c.branch,report.date_from,report.date_to])} context={c} report={report}/>}
 </details>;
}
