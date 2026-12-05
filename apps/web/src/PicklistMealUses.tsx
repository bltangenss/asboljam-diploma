import {name,type Lang,type Row} from './shared';
import {receiptAmount,receiptUnits} from './receiptDecimals';

type Use={meal:Row;net:bigint;yieldFactor:bigint;roundedGross:bigint;approximate:boolean};
type IngredientUses={items:Use[];grossNumerator:bigint;grossDenominator:bigint;meals:Set<string>};
const scale=1_000_000_000n;
function gcd(a:bigint,b:bigint):bigint{
 while(b!==0n){const remainder=a%b;a=b;b=remainder}
 return a;
}

// Quantities in the stock report are rounded upward only after summing all
// dishes. A shared ingredient may have different yields in different recipes.
export function picklistUses(rows:Row[],meals:Row[],proof:Row|undefined){
 if(proof?.version!=='recipe-stock-v1'||proof.rounding!=='ceil_9_decimal_places_after_ingredient_aggregation'||
    !Array.isArray(proof.rows)||!proof.rows.length)return null;
 const byMeal=new Map(meals.map(meal=>[meal.meal_id,meal]));
 const byIngredient=new Map(rows.map(row=>[row.ingredient_id,row]));
 const result=new Map<string,IngredientUses>(),seenMeals=new Set<string>();
 for(const line of proof.rows){
  const meal=byMeal.get(line?.meal_id),ingredient=byIngredient.get(line?.ingredient_id);
  if(!meal||!ingredient||line.portions!==meal.portions||line.recipe_version!==meal.recipe_version||line.unit!==ingredient.unit)return null;
  const net=receiptUnits(line.net_qty_per_portion),yieldFactor=receiptUnits(line.yield_factor);
  if(net===null||yieldFactor===null||net<=0n||yieldFactor<=0n||yieldFactor>scale)return null;
  const group:IngredientUses=result.get(line.ingredient_id)??{items:[],meals:new Set<string>(),grossNumerator:0n,grossDenominator:1n};
  if(group.meals.has(meal.meal_id))return null;
  group.meals.add(meal.meal_id);seenMeals.add(meal.meal_id);
  const numerator=net*BigInt(line.portions)*scale;
  const common=gcd(group.grossDenominator,yieldFactor);
  group.grossNumerator=group.grossNumerator*(yieldFactor/common)+numerator*(group.grossDenominator/common);
  group.grossDenominator*=yieldFactor/common;
  group.items.push({meal,net,yieldFactor,roundedGross:(2n*numerator+yieldFactor)/(2n*yieldFactor),approximate:numerator%yieldFactor!==0n});
  result.set(line.ingredient_id,group);
 }
 if(seenMeals.size!==byMeal.size||result.size!==byIngredient.size)return null;
 for(const [id,group] of result){
  const total=(group.grossNumerator+group.grossDenominator-1n)/group.grossDenominator;
  if(total!==receiptUnits(byIngredient.get(id)?.gross_required))return null;
 }
 return result;
}

export function PicklistMealUses({row,items,lang}:{row:Row;items:Use[]|undefined;lang:Lang}){
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const local=(value:bigint)=>receiptAmount(value).replace('.',',');
 const unit=row.unit==='kg'?'кг':'л';
 const title=w('Қай тағамдарға қажет?','Для каких блюд?');
 return <details><summary aria-label={title+' · '+name(row.ingredient_name||row.ingredient_id)}>{title}</summary>
  {!items?<p>{w('Тағамдар бойынша шығын расталмады.','Расход по блюдам не подтверждён.')}</p>:<>
   <ul>{items.map(({meal,net,yieldFactor,roundedGross,approximate})=><li key={meal.meal_id}>
    <strong>{name(meal.meal_name||meal.meal_id)}</strong> · {meal.meal_id} · {meal.portions} {w('порция','порц.')}
    <br/>{w('Осы тағамға шикізат','Сырьё на блюдо')} · {approximate?'≈ ':''}{local(roundedGross)} {unit}
    <br/><small>{w('Бір порцияға таза мөлшер','Нетто на порцию')} {local(net)} {unit} · {w('шығым','выход')} {local(yieldFactor*100n)}% · {w('рецепт','рецепт')} {meal.recipe_version}</small>
   </li>)}</ul>
   {items.some(item=>item.approximate)&&<p><small>{w('≈ — экранда дөңгелектелген мөлшер. Барлық тағамға қажет жалпы шикізат бір рет жоғары қарай дөңгелектеледі.',
    'Знак ≈ обозначает округление для показа. Общая потребность округляется вверх один раз после сложения всех блюд.')}</small></p>}
   {items.length>1&&receiptUnits(row.short_qty)!==0n&&<p className="stock-help">{w('Барлық көрсетілген тағамдарға ортақ тапшылық','Общий дефицит на перечисленные блюда')} · {row.short_qty.replace('.',',')} {unit}.{' '}
    {w('Қай тағамды бірінші дайындауды асүй шешеді.','Кухня решает, какое блюдо готовить первым.')}</p>}
  </>}
 </details>;
}
