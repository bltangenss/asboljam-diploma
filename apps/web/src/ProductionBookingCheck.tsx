import {useState} from 'react';
import {type Context,type Row,fmt,name} from './shared';
import {useWorkdayData} from './workdayData';

export default function ProductionBookingCheck({context:c,plan}:{context:Context;plan:Row}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [revision,retry]=useState(0);
 const path=plan.id&&plan.branch_id===c.branch?
  '/production-plans/'+encodeURIComponent(plan.id)+'/reservation-check':null;
 const state=useWorkdayData(c,path,revision);
 if(!path)return null;
 if(state.loading)return <p className="production-help">{w('Расталған тапсырыстар тексерілуде…','Сверяем план с подтверждёнными заказами…')}</p>;
 const report=state.data;
 if(state.error||report?.production_plan_id!==plan.id||report?.branch_id!==c.branch||report?.target_date!==plan.target_date||!Array.isArray(report?.shortages)){
  return <p className="production-help">{w('Тапсырыстармен салыстыру қолжетімсіз.','Сверка с заказами недоступна.')} <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>{c.t('retry')}</button></p>;
 }
 if(!report.confirmed_total)return null;
 if(!report.shortages.length)return <p className="production-help">{w('Расталған тапсырыстар жоспарға сыяды','План покрывает подтверждённые заказы')} · {fmt(report.confirmed_total)} {w('порция','порц.')}</p>;
 return <div className="alert warning" role="status"><div><strong>{w('Жоспар кейбір тапсырыстарды толық қамтымайды','В плане не хватает порций для подтверждённых заказов')}</strong>
  <ul>{report.shortages.map((row:Row)=><li key={row.meal_id}>{name(row.meal_name||row.meal_id)} · {w('тапсырыс','заказано')} {fmt(row.confirmed)}, {w('жоспар','в плане')} {fmt(row.planned)}, {w('жетпейді','не хватает')} {fmt(row.shortfall)}</li>)}</ul>
  <button className="text-button" type="button" onClick={()=>c.go('/meal-reservations?date='+encodeURIComponent(plan.target_date))}>{w('Тапсырыстарды ашу','Открыть заказы')}</button>
 </div></div>;
}
