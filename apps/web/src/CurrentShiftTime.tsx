import {useEffect,useState} from 'react';
import type {Context} from './shared';
import {clockMinutes} from './servingTime';

function nowForDay(c:Context,day:string,instant:Date){
 const ctx=c.dataContext;
 if(ctx?.data_origin!=='REAL'||!ctx.operations_enabled||ctx.branch_id!==c.branch||ctx.business_date!==day||!ctx.timezone||
    (ctx.source&&ctx.source.branch_id!==c.branch))return null;
 try{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:ctx.timezone,calendar:'gregory',numberingSystem:'latn',
   year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(instant);
  const read=(type:string)=>parts.find(part=>part.type===type)?.value;
  if([read('year'),read('month'),read('day')].join('-')!==day)return null;
  const clock=read('hour')+':'+read('minute');return clockMinutes(clock)===null?null:clock;
 }catch{return null}
}

type Props={context:Context;day:string;kind:'stockout'|'replenished';value:string|null;disabled:boolean;
 after?:string|null;before?:string|null;onChoose:(value:string)=>void};

export default function CurrentShiftTime({context:c,day,kind,value,disabled,after,before,onChoose}:Props){
 const [instant,setInstant]=useState(()=>new Date());
 useEffect(()=>{
  if(c.dataContext?.data_origin!=='REAL'||value)return;
  const update=()=>{if(document.visibilityState==='visible')setInstant(new Date())};
  const timer=window.setInterval(update,15000);
  document.addEventListener('visibilitychange',update);
  return()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',update)};
 },[c.dataContext?.data_origin,value]);
 const time=nowForDay(c,day,instant);
 const allowed=(clock:string|null)=>clock!==null&&(!after||(clockMinutes(after)!==null&&clock>=after))&&
  (!before||(clockMinutes(before)!==null&&clock<=before));
 if(value||!allowed(time))return null;
 const title=kind==='stockout'?(c.lang==='kk'?'Қазір бітті':'Закончилось сейчас'):(c.lang==='kk'?'Қазір толықтырылды':'Пополнили сейчас');
 return <button type="button" className="text-button" disabled={disabled}
  title={(c.lang==='kk'?'Құрылғы сағаты, филиал белдеуі':'По часам устройства, пояс филиала')+' · '+c.dataContext?.timezone}
  onClick={()=>{
   if(disabled||value)return;
   const moment=new Date(),clock=nowForDay(c,day,moment);setInstant(moment);
   if(allowed(clock))onChoose(clock!);
  }}>{title} · {time}</button>;
}
