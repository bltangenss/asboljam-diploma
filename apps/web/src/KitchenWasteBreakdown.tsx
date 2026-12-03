import {useState} from 'react';
import {type Lang} from './shared';

export type WastePart={reason:string|null;portions:number|null;note:string|null};
export const wasteReasons:Record<string,[string,string]>={
 overproduction:['Артық дайындалды','Приготовили слишком много'],expired:['Жарамдылық мерзімі өтті','Истёк срок годности'],
 quality:['Сапасы сәйкес емес','Не устроило качество'],preparation_error:['Дайындау қатесі','Ошибка приготовления'],other:['Басқа себеп','Другая причина'],
};
export const emptyWastePart=():WastePart=>({reason:null,portions:null,note:null});

type Props={parts:WastePart[];total:number|null;lang:Lang;disabled:boolean;onChange:(next:WastePart[])=>void;
 onSingle:(part:WastePart|null)=>void};
export default function KitchenWasteBreakdown({parts,total,lang,disabled,onChange,onSingle}:Props){
 const [discard,setDiscard]=useState(false);
 const kk=lang==='kk',w=(a:string,b:string)=>kk?a:b;
 const assigned=parts.reduce((sum,part)=>sum+(part.portions??0),0);
 const selected=new Set(parts.map(part=>part.reason));
 const filled=parts.filter(part=>part.reason||part.note||part.portions!==null);
 function update(index:number,patch:Partial<WastePart>){
  setDiscard(false);onChange(parts.map((part,i)=>i===index?{...part,...patch}:part));
 }
 function single(){
  if(filled.length>1||filled.length===1&&filled[0].portions!==null&&filled[0].portions!==total){setDiscard(true);return}
  onSingle(filled[0]??null);
 }
 return <fieldset className="kitchen-waste-breakdown" disabled={disabled}>
  <legend>{w('Есептен шығарылған порциялардың себептері','Распределение списанных порций')}</legend>
  {parts.map((part,i)=><div key={i} className="kitchen-waste-row">
   <label>{w('Себеп','Причина')} {i+1}<select value={part.reason??''} onChange={e=>update(i,{reason:e.target.value||null,note:null})}>
    <option value="">{w('Себепті таңдаңыз','Выберите причину')}</option>
    {Object.entries(wasteReasons).map(([code,labels])=><option key={code} value={code} disabled={part.reason!==code&&selected.has(code)}>{labels[kk?0:1]}</option>)}
   </select></label>
   <label>{w('Порция саны','Порций по причине')} {i+1}<input inputMode="numeric" value={part.portions??''} onChange={e=>{
    const raw=e.target.value;
    if(raw===''||/^[1-9]\d{0,9}$/.test(raw)&&Number(raw)<=1000000000)update(i,{portions:raw===''?null:Number(raw)});
   }}/></label>
   <button type="button" className="text-button" aria-label={w('Себепті алып тастау','Убрать причину')+' '+(i+1)} onClick={()=>{setDiscard(false);onChange(parts.filter((_,n)=>n!==i))}}>{w('Алып тастау','Убрать')}</button>
   {part.reason==='other'&&<label className="kitchen-waste-note">{w('Себепке түсініктеме','Пояснение к причине')} {i+1}
    <input value={part.note??''} maxLength={500} onChange={e=>update(i,{note:e.target.value||null})}/></label>}
  </div>)}
  <p role="status">{w('Себептерге бөлінгені','Распределено по причинам')} · {assigned} / {total??'—'}.
   {total!==null&&assigned<total&&' '+w('Қалғаны','Осталось распределить')+' '+(total-assigned)+'.'}
   {total!==null&&assigned>total&&' '+w('Жалпы есептен шығарудан артық','Сверх общего списания')+' '+(assigned-total)+'.'}</p>
  <div className="kitchen-actions">
   <button type="button" className="button secondary" disabled={disabled||parts.length>=Object.keys(wasteReasons).length} onClick={()=>{setDiscard(false);onChange([...parts,emptyWastePart()])}}>{w('Себеп қосу','Добавить причину')}</button>
   <button type="button" className="text-button" onClick={single}>{w('Бір ортақ себепке оралу','Вернуться к одной причине')}</button>
  </div>
  {discard&&<div role="alert" className="alert warning"><div>
   <p>{w('Порциялар бойынша енгізілген бөлініс өшіріледі. Жалпы есептен шығару мөлшері сақталады.','Введённое распределение по причинам будет удалено. Общее число списанных порций сохранится.')}</p>
   <button type="button" className="text-button" onClick={()=>{setDiscard(false);onSingle(null)}}>{w('Бөліністі өшіру','Убрать распределение')}</button>
   <button type="button" className="text-button" onClick={()=>setDiscard(false)}>{w('Бөліністі сақтау','Оставить распределение')}</button>
  </div></div>}
 </fieldset>;
}
