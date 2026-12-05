import {useRef,useState} from 'react';
import {Copy} from 'lucide-react';
import {dayCloseHandoffText} from './dayCloseHandoffText';
import type {Context,Lang,Row} from './shared';
import './production-print.css';

export default function DayCloseHandoff({data,context,day}:{data:Row;context:Context;day:string}){
 const message=dayCloseHandoffText(data,context,day);
 return message?<Summary key={message} message={message} lang={context.lang}/>:null;
}

function Summary({message,lang}:{message:string;lang:Lang}){
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const [status,setStatus]=useState<'idle'|'copied'|'manual'>('idle');
 const area=useRef<HTMLTextAreaElement>(null),attempt=useRef(0);
 async function copy(){
  const id=++attempt.current;
  try{
   await navigator.clipboard.writeText(message);
   if(area.current&&attempt.current===id)setStatus('copied');
  }catch{
   if(!area.current||attempt.current!==id)return;
   area.current.focus();area.current.select();setStatus('manual');
  }
 }
 return <details data-testid="day-close-handoff" className="kitchen-plan-message" onToggle={event=>{
  if(!event.currentTarget.open){attempt.current++;setStatus('idle')}
 }}>
  <summary>{w('Ауысымды тапсыру','Передать смену')}</summary>
  <label>{w('Жабылған ауысымның қорытындысы','Сводка закрытой смены')}<textarea readOnly rows={11} dir="auto" ref={area} value={message}/></label>
  <button type="button" className="button secondary" onClick={()=>void copy()}><Copy size={16} aria-hidden="true"/>{w('Қорытындыны көшіру','Скопировать сводку')}</button>
  {status!=='idle'&&<p role="status">{status==='copied'?w('Қорытынды көшірілді.','Сводка скопирована.'):
   w('Мәтін таңдалды. Құрылғыңыздағы «Көшіру» пәрменін қолданыңыз.','Текст выделен. Используйте команду «Копировать» на устройстве.')}</p>}
 </details>;
}
