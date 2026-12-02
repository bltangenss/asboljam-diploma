import {useState} from 'react';
import {type Context,type Row,Table,fmt,name} from './shared';
import {useWorkdayData} from './workdayData';
import ProductionCostComparison from './ProductionCostComparison';

type Priority='balanced'|'avoid_shortage'|'avoid_surplus'|'receipt_cost';
export type SuggestionBasis={capacity:number;priority:Priority};
export type AppliedSuggestion=SuggestionBasis&{reservations_fingerprint?:string;cost_fingerprint?:string;confirmed_total:number;minimumByMeal:Record<string,number>;needsRecheck?:boolean};
const priorities:Record<Priority,[string,string]>={
 balanced:['Тең басымдық','Равный приоритет'],
 avoid_shortage:['Тағам жетпей қалмауы','Избежать нехватки'],
 avoid_surplus:['Артық порцияны азайту','Избежать излишка'],
 receipt_cost:['Шикізат құны бойынша','С учётом стоимости сырья'],
};
export function priorityLabel(priority:Priority,lang:Context['lang']){return priorities[priority]?.[lang==='kk'?0:1]??'—'}

type Props={context:Context; forecastId:string;target:string;predictions:Row[];meals:Row[];disabled:boolean;hasPortions:boolean;
 costDayBlocked:boolean;onDecisionError:(code:string)=>void;
 onApply:(values:Record<string,string>,basis:AppliedSuggestion)=>void};

function validResponse(report:Row|null,c:Context,forecastId:string,target:string,basis:SuggestionBasis,predictions:Row[]){
 if(!report||report.method!=='interval_minimax_v1'||report.branch_id!==c.branch||report.forecast_id!==forecastId||report.target_date!==target||report.capacity!==basis.capacity||report.priority!==basis.priority||!Array.isArray(report.rows))return false;
 const expected=new Set(predictions.map(row=>String(row.meal_id)));
 let proposed=0,unconstrained=0,confirmed=0;
 for(const row of report.rows){
  if(typeof row?.meal_id!=='string'||!expected.delete(row.meal_id)||!Number.isSafeInteger(row.confirmed_minimum)||row.confirmed_minimum<0||!Number.isSafeInteger(row.portions)||row.portions<row.confirmed_minimum||!Number.isSafeInteger(row.unconstrained_portions)||row.unconstrained_portions<row.portions)return false;
  proposed+=row.portions;unconstrained+=row.unconstrained_portions;confirmed+=row.confirmed_minimum;
 }
 return !expected.size&&proposed===report.total_portions&&unconstrained===report.unconstrained_total&&proposed<=basis.capacity&&confirmed===report.confirmed_total&&
  (confirmed>0?typeof report.reservations_fingerprint==='string'&&/^[a-f0-9]{64}$/.test(report.reservations_fingerprint):report.reservations_fingerprint===null);
}

export default function ProductionSuggestion({context:c,forecastId,target,predictions,meals,disabled,hasPortions,onApply,costDayBlocked,onDecisionError}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [capacity,setCapacity]=useState(''),[priority,setPriority]=useState<Priority>('balanced');
 const [basis,setBasis]=useState<SuggestionBasis|null>(null),[retry,setRetry]=useState(0);
 const hasRange=predictions.length>0&&predictions.every(row=>[row.p10,row.p50,row.p90].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e9)&&row.p10<=row.p50&&row.p50<=row.p90);
 const validCapacity=/^\d+$/.test(capacity)&&Number.isSafeInteger(Number(capacity))&&Number(capacity)<=1e9;
 const enabled=hasRange&&!disabled&&c.online;
 const query=basis&&enabled?new URLSearchParams({branch_id:c.branch,forecast_id:forecastId,capacity:String(basis.capacity),priority:basis.priority}):null;
 const state=useWorkdayData(c,query?'/production-suggestion?'+query:null,retry);
 const report=state.data;
 const valid=basis&&enabled&&validResponse(report,c,forecastId,target,basis,predictions);
 function calculate(){if(enabled&&validCapacity){setBasis({capacity:Number(capacity),priority});setRetry(i=>i+1)}}
 function apply(){
  if(!valid||!report||!basis)return;
  onApply(Object.fromEntries(report.rows.map((row:Row)=>[row.meal_id,String(row.portions)])),{
   ...basis,confirmed_total:report.confirmed_total,minimumByMeal:Object.fromEntries(report.rows.map((row:Row)=>[row.meal_id,row.confirmed_minimum])),
   ...(report.confirmed_total?{reservations_fingerprint:report.reservations_fingerprint}:{})});setBasis(null);
 }
 function failureMessage(){
  if(state.error?.code==='PRODUCTION_BOOKED_MEAL_MISSING')return w('Расталған тапсырыста болжамға кірмеген тағам бар. Тапсырыс пен болжам мәзірін тексеріңіз.','В подтверждённом заказе есть блюдо вне прогноза. Проверьте состав заказа и меню прогноза.');
  if(state.error?.code==='PRODUCTION_BOOKINGS_OVER_CAPACITY'){
   const required=state.error.details?.required_portions,cap=state.error.details?.capacity;
   return Number.isSafeInteger(required)&&Number.isSafeInteger(cap)?w(`Расталған тапсырыстарға ${fmt(required)} порция қажет, шек — ${fmt(cap)}. Шекті ұлғайтыңыз немесе тапсырыстарды тексеріңіз.`,`Заказано порций — ${fmt(required)}, лимит кухни — ${fmt(cap)}. Увеличьте лимит или проверьте заказы.`):w('Расталған тапсырыстар асүй шегінен асады.','Подтверждённые заказы превышают лимит кухни.');
  }
  return w('Ұсынысты растау мүмкін болмады. Болжамды тексеріп, есептеуді қайталаңыз.','Не удалось подтвердить предложение. Проверьте прогноз и повторите расчёт.');
 }
 return <details className="production-suggestion" data-testid="production-suggestion"><summary>{w('Асүй мүмкіндігіне қарай жоспарлау','Подобрать под мощность кухни')}</summary>
  {!hasRange?<p className="production-help">{w('Осы есеп үшін p10–p90 аралығы бар болжам қажет.','Для этого расчёта нужен прогноз с диапазоном p10–p90.')}</p>:<>
   <p className="production-help">{w('Әр порция асүй қуатының бір бірлігін алады. Тағамдардың дайындалу уақыты бірдей деп есептеледі.','Одна порция занимает одно место в лимите. Расчёт предполагает одинаковую трудоёмкость блюд.')}</p>
   <div className="production-form"><label>{w('Асүй шегі, порция','Лимит кухни, порций')}<input type="text" inputMode="numeric" maxLength={10} value={capacity} disabled={!enabled} onChange={event=>{setBasis(null);setCapacity(event.target.value)}}/></label>
    <label>{w('Басымдық','Приоритет')}<select aria-label={w('Басымдық','Приоритет')} value={priority} disabled={!enabled} onChange={event=>{setBasis(null);setPriority(event.target.value as Priority)}}>{(Object.keys(priorities) as Priority[]).map(key=><option key={key} value={key}>{priorityLabel(key,c.lang)}</option>)}</select></label></div>
   {capacity&&!validCapacity&&<p className="alert warning">{w('0–1 000 000 000 аралығындағы бүтін санды енгізіңіз.','Введите целое число от 0 до 1 000 000 000.')}</p>}
   {priority==='receipt_cost'?<ProductionCostComparison key={capacity} context={c} forecastId={forecastId} target={target} capacity={validCapacity?Number(capacity):null} enabled={enabled&&!costDayBlocked} predictions={predictions} hasPortions={hasPortions} onDecisionError={onDecisionError} onApply={onApply}/>:<button type="button" className="button secondary" disabled={!enabled||!validCapacity||Boolean(basis&&state.loading)} onClick={calculate}>{w('Порцияларды есептеу','Рассчитать порции')}</button>}
   {basis&&enabled&&(state.loading?<p role="status">{c.t('loading')}</p>:!valid||!report?<p role="alert" className="alert warning">{failureMessage()}</p>:<div className="production-suggestion-preview" data-testid="production-suggestion-preview">
    <p><strong>{w('Жалпы порция саны','Предложено порций')}: {fmt(report.total_portions)}</strong> · {w('Оның ішінде тапсырыспен','Из них по заказам')}: {fmt(report.confirmed_total)} · {w('Шектеусіз','Без лимита')}: {fmt(report.unconstrained_total)}</p>
    <Table t={c.t} rows={report.rows} columns={[{key:'meal_id',label:c.t('meal'),render:row=>name(predictions.find(item=>String(item.meal_id)===row.meal_id)?.meal_name||meals.find(item=>String(item.meal_id)===row.meal_id)?.meal_name||row.meal_id)},{key:'confirmed_minimum',label:w('Тапсырыс бойынша минимум','Минимум по заказам'),numeric:true},{key:'unconstrained_portions',label:w('Шектеусіз','Без лимита'),numeric:true},{key:'portions',label:w('Шекпен','С лимитом'),numeric:true}]}/>
    {hasPortions&&<p className="alert warning">{w('Қолдансаңыз, бұрын енгізілген порциялар ауыстырылады.','Применение заменит введённые порции.')}</p>}
    <button type="button" className="button secondary" onClick={apply}>{w('Жобаға қолдану','Применить в черновике')}</button>
   </div>)}
  </>}
 </details>;
}
