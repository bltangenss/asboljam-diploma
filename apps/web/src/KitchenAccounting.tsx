import {useState} from 'react';
import {type Lang,fmt} from './shared';
import './kitchen.css';

export const kitchenFields=['opening_portions','prepared_portions','leftover_portions','waste_portions','staff_portions','other_out_portions'] as const;
export type KitchenField=typeof kitchenFields[number];
export type KitchenEntry=Record<KitchenField,number|null>&{waste_reason:string|null;waste_note:string|null;other_out_reason:string|null};
export const kitchenLabels:Record<string,[string,string]>={
 opening_portions:['Күн басындағы қалдық','Остаток на начало'],prepared_portions:['Бүгін дайындалды','Приготовлено за день'],
 leftover_portions:['Күн соңындағы қалдық','Остаток на конец'],waste_portions:['Есептен шығарылды','Списано'],
 staff_portions:['Қызметкерлер тамағы','Питание персонала'],other_out_portions:['Басқа шығыс','Прочий расход'],
 waste_reason:['Есептен шығару себебі','Причина списания'],waste_note:['Себепке түсініктеме','Пояснение причины'],other_out_reason:['Басқа шығыс себебі','Причина прочего расхода'],
};
export const wasteReasons:Record<string,[string,string]>={overproduction:['Артық дайындалды','Приготовили слишком много'],expired:['Жарамдылық мерзімі өтті','Истёк срок годности'],quality:['Сапасы сәйкес емес','Не устроило качество'],preparation_error:['Дайындау қатесі','Ошибка приготовления'],other:['Басқа себеп','Другая причина']};
export const blankKitchen=():KitchenEntry=>({opening_portions:null,prepared_portions:null,leftover_portions:null,waste_portions:null,staff_portions:null,other_out_portions:null,waste_reason:null,waste_note:null,other_out_reason:null});
export function kitchenCheck(value:KitchenEntry|null|undefined,sold:number|null){
 if(!value)return {missing:[] as string[],invalid:[] as string[],balanced:true,difference:null as number|null,valid:true};
 const missing:string[]=kitchenFields.filter(field=>value[field]==null);
 if((value.waste_portions??0)>0&&!value.waste_reason)missing.push('waste_reason');
 if((value.waste_portions??0)>0&&value.waste_reason==='other'&&(value.waste_note||'').trim().length<3)missing.push('waste_note');
 if((value.other_out_portions??0)>0&&(value.other_out_reason||'').trim().length<3)missing.push('other_out_reason');
 const invalid:string[]=[];
 if(value.waste_portions===0&&(value.waste_reason||value.waste_note))invalid.push('waste_reason');
 if(value.other_out_portions===0&&value.other_out_reason)invalid.push('other_out_reason');
 const difference=kitchenFields.every(field=>value[field]!=null)&&sold!=null?value.opening_portions!+value.prepared_portions!-sold-value.leftover_portions!-value.waste_portions!-value.staff_portions!-value.other_out_portions!:null;
 return {missing,invalid,balanced:difference===null||difference===0,difference,valid:missing.length===0&&invalid.length===0&&difference===0};
}

export default function KitchenAccounting({value,sold,lang,disabled,onChange}:{value:KitchenEntry|null|undefined;sold:number|null;lang:Lang;disabled:boolean;onChange:(value:KitchenEntry|null)=>void}){
 const kk=lang==='kk',w=(k:string,r:string)=>kk?k:r,[confirmClear,setConfirmClear]=useState(false),index=kk?0:1;
 const check=kitchenCheck(value,sold),change=(patch:Partial<KitchenEntry>)=>onChange({...blankKitchen(),...value,...patch});
 return <section className="kitchen-entry" aria-label={w('Дайындау және қалдық','Приготовление и остатки')}>
  <label className="kitchen-toggle"><input type="checkbox" checked={!!value} disabled={disabled} onChange={event=>{
   if(event.target.checked){setConfirmClear(false);onChange(blankKitchen())}
   else if(value&&Object.values(value).some(item=>item!==null))setConfirmClear(true);
   else onChange(null);
  }}/><span>{w('Дайындау мен қалдықты есепке алу','Учитывать приготовление и остатки')}</span></label>
  <p className="muted">{w('Дайын тағам порцияларымен толтырыңыз. Қалдық пен есептен шығару бөлек көрсетіледі.','Заполняйте в порциях готового блюда. Остаток и списание учитываются отдельно.')}</p>
  {confirmClear&&<div className="alert warning" role="alert"><div><p>{w('Осы тағамның асүй есебін алып тастау керек пе? Ол өлшенбеген болып көрсетіледі.','Убрать введённый учёт кухни для этого блюда? Он будет отмечен как неизмеренный.')}</p><div className="kitchen-actions"><button type="button" className="button secondary" disabled={disabled} onClick={()=>{onChange(null);setConfirmClear(false)}}>{w('Есепті алып тастау','Убрать учёт кухни')}</button><button type="button" className="text-button" onClick={()=>setConfirmClear(false)}>{w('Қалдыру','Оставить')}</button></div></div></div>}
  {value&&<>
   <div className="kitchen-quantities">{kitchenFields.map(field=><label key={field}>{kitchenLabels[field][index]}<input inputMode="numeric" value={value[field]??''} disabled={disabled} placeholder={w('Белгісіз','Неизвестно')} onChange={event=>{
    const raw=event.target.value;if(!/^\d{0,10}$/.test(raw)||Number(raw)>1_000_000_000)return;
    const qty=raw===''?null:Number(raw),patch:Partial<KitchenEntry>={[field]:qty};
    if(field==='waste_portions'&&qty===0){patch.waste_reason=null;patch.waste_note=null}
    if(field==='other_out_portions'&&qty===0)patch.other_out_reason=null;
    change(patch);
   }}/></label>)}</div>
   <button type="button" className="text-button kitchen-zero" disabled={disabled} onClick={()=>change({opening_portions:value.opening_portions??0,staff_portions:value.staff_portions??0,other_out_portions:value.other_out_portions??0,...(value.other_out_portions==null?{other_out_reason:null}:{})})}>{w('Бос өрістерге растау: бастапқы қалдық, қызметкерлер тамағы және басқа шығыс болған жоқ','Подтвердить для пустых полей: начального остатка, питания персонала и прочего расхода не было')}</button>
   {((value.waste_portions??0)>0||value.waste_reason||value.waste_note)&&<label className="kitchen-reason">{kitchenLabels.waste_reason[index]}<select value={value.waste_reason??''} disabled={disabled} onChange={event=>change({waste_reason:event.target.value||null,waste_note:null})}><option value="">{w('Себепті таңдаңыз','Выберите причину')}</option>{Object.entries(wasteReasons).map(([key,label])=><option key={key} value={key}>{label[index]}</option>)}</select></label>}
   {(value.waste_portions??0)>0&&value.waste_reason==='other'&&<label className="kitchen-reason">{kitchenLabels.waste_note[index]}<textarea value={value.waste_note??''} disabled={disabled} maxLength={500} rows={2} onChange={event=>change({waste_note:event.target.value||null})}/></label>}
   {((value.other_out_portions??0)>0||value.other_out_reason)&&<label className="kitchen-reason">{kitchenLabels.other_out_reason[index]}<textarea value={value.other_out_reason??''} disabled={disabled} maxLength={500} rows={2} onChange={event=>change({other_out_reason:event.target.value||null})}/></label>}
   <div className={'kitchen-balance '+(check.difference===0?'balanced':check.difference!==null?'unbalanced':'')} role="status">
    <strong>{check.difference===null?w('Баланс әлі толық емес','Баланс ещё не заполнен'):check.balanced?w('Порциялар балансы сәйкес','Баланс порций сходится'):w('Порциялар балансы сәйкес емес','Баланс порций не сходится')}</strong>
    <span>{w('Бастапқы қалдық + дайындалғаны = сатылғаны + соңғы қалдық + барлық шығыс','Начальный остаток + приготовлено = продано + конечный остаток + все расходы')}</span>
    {check.difference!==null&&check.difference!==0&&<span>{w('Айырма','Разница')}: {fmt(check.difference)} {w('порция. Мәндерді қайта тексеріңіз.','порций. Перепроверьте значения.')}</span>}
   </div>
   {check.missing.length>0&&<p className="day-close-missing">{w('Толтырылмаған','Не заполнено')}: {check.missing.map(field=>kitchenLabels[field][index]).join(', ')}</p>}
   {check.invalid.length>0&&<p className="day-close-missing">{w('Шығыс нөл болса, себебін алып тастаңыз','При нулевом расходе уберите причину')}: {check.invalid.map(field=>kitchenLabels[field][index]).join(', ')}</p>}
  </>}
 </section>;
}
