import {receiptNumber} from './ReceiptBasis';
import {useState} from 'react';
import {type Context,type Row,date,name} from './shared';
import {useWorkdayData} from './workdayData';

const amount=(value:string|null,sign=false)=>value==null?'—':(sign&&Number(value)>0?'+':'')+value+' ₸';

export function ReceiptImpact({context:c,movementId,revision}:{context:Context;movementId:string;revision:number}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [attempt,retry]=useState(0);
 const params=new URLSearchParams({branch_id:c.branch,movement_id:movementId});
 const state=useWorkdayData(c,'/stock/receipt-impact?'+params,revision+attempt);
 const data=state.data;
 if(state.loading)return <p role="status">{c.t('loading')}</p>;
 if(state.error||data?.movement_id!==movementId||data?.branch_id!==c.branch||!Array.isArray(data?.items))return <p role="alert">{w('Құжат бойынша есеп жүктелмеді.','Расчёт по накладной не загрузился.')} <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>{c.t('retry')}</button></p>;
 const reasons:Record<string,string>={
  missing_receipt_price:w('Салыстыру үшін баға жетіспейді','Для сравнения не хватает закупочной цены'),
  ambiguous_receipt_price:w('Бір ингредиенттің партия бағалары әртүрлі','У партий одного ингредиента разные цены'),
  incomplete_recipe_cost:w('Рецепттің барлық бағасы белгілі емес','Известны цены лишь для части рецепта'),
  ambiguous_recipe:w('Рецепт нұсқасын нақтылаңыз','Уточните версию рецепта'),
 };
 return <section aria-label={w('Бір порция құнының өзгеруі','Изменение стоимости порции')} className="stock-receipt-impact">
  <h3>{w('Бір порция құнының өзгеруі','Изменение стоимости порции')} · {receiptNumber(data)}</h3>
  <p>{data.recipe_mode==='canonical_csv'?w('Есеп жүктелген рецепт бойынша жасалды.','Расход на порцию взят из загруженного справочника рецептов.'):w('Рецепт қабылдау күніне таңдалды.','Расход на порцию взят из рецепта на дату приёмки.')} {w('Құжатқа дейінгі және құжаттағы бағалар салыстырылды.','Сравниваются цены до и после проведения этой накладной.')}</p>
  {data.reversal&&<p role="status" className="alert warning">{w('Бұл құжат кейін кері қайтарылды','Документ впоследствии сторнирован')} · {data.reversal.source_reference} · {date(data.reversal.business_date)}</p>}
  {data.items.map((meal:Row)=><details key={meal.meal_id}>
   <summary><strong>{name(meal.meal_name||meal.meal_id)}</strong> · {meal.delta_cost_kzt==null?(reasons[meal.reason]||w('Дерек жеткіліксіз','Недостаточно данных')):amount(meal.delta_cost_kzt,true)}</summary>
   <p>{w('Порцияға жұмсалатын шикізат','Сырьё на порцию')} · {amount(meal.before_cost_kzt)} → {amount(meal.after_cost_kzt)}</p>
   {meal.delta_cost_kzt==null&&meal.known_affected_delta_kzt!=null&&<p>{w('Бағалары салыстырылған ингредиенттер ғана','Изменение только по сопоставимым ингредиентам')} · {amount(meal.known_affected_delta_kzt,true)}</p>}
   <ul>{meal.component_changes?.map((line:Row)=><li key={line.ingredient_id}>{name(line.ingredient_name||line.ingredient_id)} · {line.before_unit_cost_kzt??'—'} → {line.after_unit_cost_kzt??'—'} ₸/{line.unit} · {amount(line.delta_per_portion_kzt,true)} {w('порцияға','на порцию')}{line.reason&&reasons[line.reason]?' · '+reasons[line.reason]:''}</li>)}</ul>
  </details>)}
  {data.items.length===0&&<p>{w('Қолжетімді рецепттерде осы құжаттың ингредиенттері табылмады.','Ингредиенты накладной не найдены в доступных рецептах.')}</p>}
  {data.unavailable_recipe_meals>0&&<p>{w('Рецепті жоқ тағамдар','Блюд без доступного рецепта')} · {data.unavailable_recipe_meals}</p>}
 </section>;
}
