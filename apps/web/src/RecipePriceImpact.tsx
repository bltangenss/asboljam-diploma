import {type Context,type Row,date,name} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {useWorkdayData} from './workdayData';

// Recipe quantities and yield have at most nine decimal places. Keeping the
// same integer scale makes net / yield exact, even at a half-tiyin boundary.
function scaled(value:unknown,places:number):bigint|null{
 if(typeof value!=='string'||value.length>48||!/^\d+(?:\.\d+)?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return fraction.length>places?null:BigInt(whole+fraction.padEnd(places,'0'));
}

function consistentImpact(row:Row,day:string){
 const doc=row.recipe_impact,delta=scaled(row.delta_kzt,2),previous=scaled(row.previous_unit_cost_kzt,2),current=scaled(row.unit_cost_kzt,2);
 if(!doc||delta===null||delta<=0n||previous===null||current===null||current-previous!==delta||
    doc.recipe_date!==day||!['dated_activations','canonical_csv'].includes(doc.recipe_mode)||!Array.isArray(doc.meals))return false;
 const counts=[doc.menu_meals,doc.assessed_meals,doc.unassessed_meals,doc.affected_total];
 if(!counts.every(n=>Number.isSafeInteger(n)&&n>=0)||doc.assessed_meals+doc.unassessed_meals!==doc.menu_meals||
    doc.affected_total>doc.assessed_meals||doc.meals.length!==Math.min(10,doc.affected_total))return false;
 const ids=new Set<string>();
 let prior:{net:bigint;yield:bigint}|null=null;
 for(const meal of doc.meals){
  if(!meal||typeof meal.meal_id!=='string'||!meal.meal_id||ids.has(meal.meal_id)||
     typeof meal.recipe_version!=='string'||!meal.recipe_version.trim())return false;
  const net=scaled(meal.net_qty_per_portion,9),yieldFactor=scaled(meal.yield_factor,9),effect=scaled(meal.delta_per_portion_kzt,2);
  if(net===null||net<=0n||yieldFactor===null||yieldFactor<=0n||yieldFactor>1000000000n||effect===null||
     (2n*delta*net+yieldFactor)/(2n*yieldFactor)!==effect||
     (prior&&net*prior.yield>prior.net*yieldFactor))return false;
  ids.add(meal.meal_id);prior={net,yield:yieldFactor};
 }
 return true;
}

const observationFields=['ingredient_id','supplier_name','unit','business_date','previous_business_date','source_reference',
 'previous_source_reference','unit_cost_kzt','previous_unit_cost_kzt','delta_kzt','quantity','additional_cost_kzt'];

export default function RecipePriceImpact({context:c,row,day,refresh}:{context:Context;row:Row;day:string;refresh:()=>void}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const query=new URLSearchParams({branch_id:c.branch,include_recipe_impact:'true'});
 const result=useWorkdayData(c,'/workday/purchase-price-rises?'+query);
 if(result.loading)return <p role="status">{w('Техкарталар тексеріліп жатыр…','Проверяем техкарты…')}</p>;
 const report=result.data;
 const matches=report&&report.branch_id===c.branch&&report.business_date===day&&report.currency==='KZT'&&
   matchesWorkspaceSource(report,c)&&Array.isArray(report.items)?report.items.filter((item:Row)=>item&&observationFields.every(key=>item[key]===row[key])):[];
 if(result.error||matches.length!==1||!consistentImpact(matches[0],day))return <p role="status">
  {w('Қабылдаулар мен техкарталардың қазіргі нұсқасын растау мүмкін болмады.','Не удалось подтвердить текущую версию приёмок и техкарт.')}
  {' '}<button className="text-button" onClick={refresh}>{w('Бағаларды жаңарту','Обновить цены')}</button></p>;
 const doc=matches[0].recipe_impact;
 return <div className="recipe-price-impact">
  <p>{w('Есеп бір порцияға арналған. Басқа ингредиенттердің бағасы өзгеріссіз алынды.','Расчёт на одну порцию при неизменных ценах остальных ингредиентов.')}</p>
  <p>{w('Тексерілген тағамдар','Блюд проверено')} · {doc.assessed_meals} / {doc.menu_meals} · {date(day)}</p>
  {doc.unassessed_meals>0&&<p role="status">{w('Техкартасы расталмаған тағамдар','Блюд без подтверждённой техкарты')} · {doc.unassessed_meals}.</p>}
  {doc.meals.length>0?<table><caption>{w('Ингредиент құнының бір порцияға өсуі','Рост стоимости ингредиента на порцию')}</caption>
   <thead><tr><th scope="col">{c.t('meal')}</th><th scope="col">{w('Бір порцияға','На порцию')}</th></tr></thead>
   <tbody>{doc.meals.map((meal:Row)=><tr key={meal.meal_id}><th scope="row">{name(meal.meal_name||meal.meal_id)}
    <small>{w('Техкарта','Техкарта')} · {meal.recipe_version}</small></th><td>{scaled(meal.delta_per_portion_kzt,2)===0n?
     w('0,01 ₸-ден аз','меньше 0,01 ₸'):'+'+meal.delta_per_portion_kzt.replace('.',',')+' ₸'}</td></tr>)}</tbody></table>:
   doc.assessed_meals>0&&<p>{w('Тексерілген тағамдарда бұл ингредиент қолданылмайды.','В проверенных блюдах этот ингредиент не используется.')}</p>}
  {doc.affected_total>doc.meals.length&&<p>{w('Ең көп өзгерген тағамдар көрсетілді','Показаны блюда с наибольшим изменением')} · {doc.meals.length} / {doc.affected_total}.</p>}
 </div>;
}
