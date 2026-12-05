import {useState} from 'react';
import {date,fmt,type Context} from './shared';
import {useWorkdayData} from './workdayData';

type AgendaDay={service_date:string;confirmed_orders:number;confirmed_portions:number};

function calendarDays(start:string){
 const day=new Date(start+'T00:00:00Z');
 const dates:string[]=[];
 while(dates.length<7&&day.getUTCFullYear()<=9999){
  dates.push(day.toISOString().slice(0,10));
  day.setUTCDate(day.getUTCDate()+1);
 }
 return dates;
}

export default function ReservationAgenda({context:c,start,selected,revision,locked,onSelect}:{
 context:Context;start:string;selected:string;revision:number;locked:boolean;onSelect:(day:string)=>void;
}){
 const [open,setOpen]=useState(false),[retry,setRetry]=useState(0);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const path=open?'/meal-reservations/agenda?'+new URLSearchParams({branch_id:c.branch,start_date:start}):null;
 const result=useWorkdayData(c,path,revision+retry);
 const report=result.data;
 const dates=calendarDays(start),lastDay=dates[dates.length-1];
 const valid=dates[0]===start&&report?.branch_id===c.branch&&report.start_date===start&&report.end_date===lastDay
  &&report.data_origin===c.dataContext?.data_origin&&report.usage_mode===c.dataContext?.usage_mode
  &&Array.isArray(report.days)&&report.days.length<=7&&report.days.every((row:AgendaDay,index:number,rows:AgendaDay[])=>
   row&&dates.includes(row.service_date)&&(!index||row.service_date>rows[index-1].service_date)
   &&Number.isSafeInteger(row.confirmed_orders)&&row.confirmed_orders>0&&Number.isSafeInteger(row.confirmed_portions)
   &&row.confirmed_portions>=row.confirmed_orders);
 return <details className="panel reservation-card" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{w('Алдағы 7 күннің тапсырыстары','Заказы на 7 дней')}</summary>
  {open&&<><p>{date(start)} – {date(lastDay)}</p>
   {result.loading?<p role="status">{c.t('loading')}</p>:result.error||!valid?
    <p className="alert warning" role="alert">{w('Тапсырыстар күнтізбесі жүктелмеді.','Не удалось загрузить календарь заказов.')} <button className="text-button" type="button" onClick={()=>setRetry(n=>n+1)}>{c.t('retry')}</button></p>:
    report!.days.length?<ul className="reservation-documents">{report!.days.map((row:AgendaDay)=><li key={row.service_date} className="reservation-title">
     <span><strong>{date(row.service_date)}</strong> · {w('Тапсырыс саны','Заказов')} {fmt(row.confirmed_orders)} · {w('Порция саны','Порций')} {fmt(row.confirmed_portions)}</span>
     {selected===row.service_date?<span>{w('Таңдалған күн','Выбранный день')}</span>:
      <button type="button" className="text-button" disabled={locked} aria-label={w('Күнді ашу','Открыть день')+' '+date(row.service_date)} onClick={()=>onSelect(row.service_date)}>{w('Күнді ашу','Открыть день')}</button>}
    </li>)}</ul>:<p>{w('Осы кезеңде расталған тапсырыстар жоқ.','В этом периоде нет подтверждённых заказов.')}</p>}
  </>}
 </details>;
}
