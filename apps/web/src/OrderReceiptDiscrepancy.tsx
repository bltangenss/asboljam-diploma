import {useId,useMemo,useRef,useState} from 'react';
import type {Context,Row} from './shared';
import {receiptDiscrepancyText} from './receiptDiscrepancyText';
import './supplier-order-message.css';

export default function OrderReceiptDiscrepancy({report,context:c}:{report:Row;context:Context}){
 const [open,setOpen]=useState(false),panel=useId(),kk=c.lang==='kk';
 const message=useMemo(()=>open?receiptDiscrepancyText(report,c):null,[open,report,c]);
 return <div className="supplier-order-message" data-testid="receipt-discrepancy">
  <button type="button" className="text-button" aria-expanded={open} aria-controls={panel} onClick={()=>setOpen(!open)}>
   {kk?'Өтінім бойынша айырмалар':'Лист расхождений по заявке'}</button>
  <div id={panel} hidden={!open}>{open&&(message
   ?<CopySheet key={message} message={message} kk={kk}/>
   :<p role="alert">{kk?'Айырмалар парағын тексеру мүмкін болмады. Қойма деректерін жаңартыңыз.':'Не удалось подтвердить данные листа расхождений. Обновите складскую сверку.'}</p>)}</div>
 </div>;
}

function CopySheet({message,kk}:{message:string;kk:boolean}){
 const field=useRef<HTMLTextAreaElement>(null);
 const [status,setStatus]=useState<'idle'|'copied'|'manual'>('idle');
 async function copy(){
  const element=field.current;
  try{
   await navigator.clipboard.writeText(message);
   if(element?.isConnected)setStatus('copied');
  }catch{
   if(!element?.isConnected)return;
   element.focus();element.select();setStatus('manual');
  }
 }
 return <>
  <label>{kk?'Салыстыру мәтіні':'Текст сверки'}<textarea ref={field} value={message} readOnly rows={9} dir="auto"/></label>
  <button type="button" className="button secondary" onClick={copy}>{kk?'Парақты көшіру':'Скопировать лист'}</button>
  {status!=='idle'&&<p role="status">{status==='copied'?(kk?'Парақ көшірілді.':'Лист скопирован.'):
   (kk?'Мәтін таңдалды. Құрылғыдағы «Көшіру» пәрменін қолданыңыз.':'Текст выделен. Используйте команду «Копировать» на устройстве.')}</p>}
 </>;
}
