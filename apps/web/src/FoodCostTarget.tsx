import {useState,type FormEvent} from 'react';
import {type Context,type Row,name} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {useWorkdayData} from './workdayData';

type PriceBasis='current_supplier_offers'|'last_receipt';
type Status='above'|'within'|'exact'|'unknown';
type TargetRow={meal_id:string;meal_name:string;ingredient_cost_share_pct:string|null;
 ingredient_cost_target:{status:Status;allowed_ingredient_cost_kzt:string|null;remaining_ingredient_budget_kzt:string|null;minimum_menu_price_kzt:string|null}};
const statusNames:Record<Status,[string,string]>={
 above:['Межеден жоғары','Выше цели'],within:['Межеден төмен','Ниже цели'],exact:['Межеге тең','Ровно по цели'],unknown:['Дерек жеткіліксіз','Недостаточно данных'],
};
const order:Record<Status,number>={above:0,unknown:1,exact:2,within:3};
const isAmount=(v:unknown)=>typeof v==='string'&&/^-?\d+(?:\.\d{1,2})?$/.test(v);
function validRow(row:Row):row is TargetRow {
 const t=row?.ingredient_cost_target;
 return typeof row?.meal_id==='string'&&Boolean(row.meal_id)&&t&&Object.hasOwn(statusNames,t.status)&&
  [row.ingredient_cost_share_pct,t.allowed_ingredient_cost_kzt,t.remaining_ingredient_budget_kzt,t.minimum_menu_price_kzt].every(n=>n===null||isAmount(n))&&
  (t.status==='unknown'?t.remaining_ingredient_budget_kzt===null:[row.ingredient_cost_share_pct,t.allowed_ingredient_cost_kzt,t.remaining_ingredient_budget_kzt,t.minimum_menu_price_kzt].every(isAmount));
}
function normalizeTarget(raw:string){
 const text=raw.trim().replace(',','.');
 if(!/^\d{1,3}(?:\.\d{1,2})?$/.test(text))return null;
 const [whole,fraction='']=text.split('.');
 const hundredths=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 return hundredths>0&&hundredths<=10000?String(Number(whole))+'.'+fraction.padEnd(2,'0'):null;
}
function display(value:string|null){
 if(value===null)return '—';
 return value.replace(/\.00$/,'').replace(/(\.\d)0$/,'$1').replace('.',',');
}
type Props={context:Context;recipeDate:string;basis:PriceBasis;draft:string;setDraft:(value:string)=>void};
function TargetForm({context:c,recipeDate,basis,draft,setDraft}:Props){
 const kk=c.lang==='kk',w=(a:string,b:string)=>kk?a:b;
 const [applied,setApplied]=useState<string|null>(null),[invalid,setInvalid]=useState(false);
 const [revision,bump]=useState(0),[filter,setFilter]=useState('all'),[page,setPage]=useState(0);
 const params=applied&&new URLSearchParams({branch_id:c.branch,recipe_date:recipeDate,price_basis:basis,ingredient_cost_target_pct:applied});
 const state=useWorkdayData(c,params?'/cost-insights?'+params:null,revision);
 function compare(event:FormEvent){
  event.preventDefault();
  const target=normalizeTarget(draft);setInvalid(!target);setApplied(target);setFilter('all');setPage(0);
  if(target)bump(value=>value+1);
 }
 const data=state.data;
 const verified=!!data&&data.branch_id===c.branch&&data.recipe_date===recipeDate&&data.price_basis===basis&&data.currency==='KZT'&&
  data.ingredient_cost_target_pct===applied&&matchesWorkspaceSource(data,c)&&Array.isArray(data.meals)&&data.meals.every(validRow)&&
  new Set(data.meals.map((row:TargetRow)=>row.meal_id)).size===data.meals.length;
 const rows:TargetRow[]=verified?[...data.meals]:[];
 const filtered=rows.filter(row=>filter==='all'||row.ingredient_cost_target.status===filter)
  .sort((a,b)=>order[a.ingredient_cost_target.status]-order[b.ingredient_cost_target.status]||String(a.meal_name||a.meal_id).localeCompare(String(b.meal_name||b.meal_id),kk?'kk':'ru'));
 const size=20,shown=filtered.slice(page*size,(page+1)*size);
 return <>
  <p>{w('Мәзір бағасының қанша пайызын бір порцияның ингредиенттеріне жұмсауға болатынын енгізіңіз.','Укажите, какую долю цены блюда вы готовы отвести на сырьё одной порции.')}</p>
  <form onSubmit={compare} className="cost-target-form">
   <label>{w('Шикізаттың мақсатты үлесі, %','Целевая доля сырья, %')}
    <input value={draft} inputMode="decimal" maxLength={12} aria-invalid={invalid} onChange={e=>{setDraft(e.target.value);setApplied(null);setInvalid(false)}}/>
   </label>
   <button type="submit" className="button secondary">{w('Мәзірді тексеру','Проверить меню')}</button>
  </form>
  {invalid&&<p className="alert warning" role="alert">{w('0,01 мен 100 аралығындағы пайызды енгізіңіз. Үтірден кейін екі таңбаға дейін қолдануға болады.','Введите от 0,01 до 100 процентов, до двух знаков после запятой.')}</p>}
  {applied&&(state.loading?<p role="status">{c.t('loading')}</p>:!verified?<p role="alert" className="alert warning">{w('Осы филиал мен күн бойынша есепті растау мүмкін болмады. Мәзірді қайта тексеріңіз.','Не удалось подтвердить расчёт для выбранного филиала и даты. Нажмите «Проверить меню» ещё раз.')}</p>:
   <section aria-label={w('Мәзірді межемен салыстыру','Сравнение меню с целью')}>
    <p className="cost-target-count" role="status"><strong>{w('Мақсатты үлес','Целевая доля')} {display(applied)}%</strong>
     <span>{w('Межеден жоғары','Выше цели')} · {rows.filter(row=>row.ingredient_cost_target.status==='above').length}</span>
     <span>{w('Дерек жеткіліксіз','Недостаточно данных')} · {rows.filter(row=>row.ingredient_cost_target.status==='unknown').length}</span></p>
    <label className="cost-target-filter">{w('Көрсетілетін тағамдар','Какие блюда показать')}
     <select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}>
      <option value="all">{w('Барлық тағамдар','Все блюда')}</option>
      {(['above','unknown','within','exact'] as const).map(value=><option key={value} value={value}>{statusNames[value][kk?0:1]}</option>)}
     </select></label>
    {shown.length>0?<div className="cost-target-table" role="region" aria-label={w('Тағамдар кестесі','Таблица блюд')} tabIndex={0}><table>
     <thead><tr>{[w('Тағам','Блюдо'),w('Шикізат үлесі','Доля сырья'),w('Нәтиже','Результат'),w('Шикізат шегі, ₸','Лимит сырья, ₸'),w('Шекке дейін, ₸','Запас до лимита, ₸'),w('Межеге сай ең төмен баға, ₸','Мин. цена для цели, ₸')].map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
     <tbody>{shown.map(row=>{const t=row.ingredient_cost_target;return <tr key={row.meal_id}>
      <th scope="row">{name(row.meal_name||row.meal_id)}</th><td>{row.ingredient_cost_share_pct===null?'—':display(row.ingredient_cost_share_pct)+'%'}</td>
      <td data-status={t.status}>{statusNames[t.status][kk?0:1]}</td><td>{display(t.allowed_ingredient_cost_kzt)}</td>
      <td>{display(t.remaining_ingredient_budget_kzt)}</td><td>{display(t.minimum_menu_price_kzt)}</td>
     </tr>})}</tbody></table></div>:<p role="status">{w('Осы сүзгіге сәйкес тағамдар жоқ.','Под этот фильтр блюда не попали.')}</p>}
    {filtered.length>size&&<div className="cost-target-pager"><button type="button" className="text-button" disabled={!page} onClick={()=>setPage(page-1)}>{w('Алдыңғы бет','Предыдущая страница')}</button>
     <span>{page+1} / {Math.ceil(filtered.length/size)}</span><button type="button" className="text-button" disabled={(page+1)*size>=filtered.length} onClick={()=>setPage(page+1)}>{w('Келесі бет','Следующая страница')}</button></div>}
    <p className="cost-target-note">{w('Теріс қалдық шикізат құнының белгіленген шектен асқанын көрсетеді. Сомалар тиынға дейін дөңгелектеледі. Межемен салыстыру дәл мәндермен жасалады.','Отрицательный запас показывает превышение лимита. Суммы округлены до тиына, а статус рассчитан до округления.')}</p>
   </section>)}
 </>;
}
export default function FoodCostTarget({open,setOpen,...props}:Props&{open:boolean;setOpen:(value:boolean)=>void}){
 return <details className="cost-target" open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{props.context.lang==='kk'?'Шикізат құнының мақсатты үлесін тексеру':'Проверить целевой фудкост'}</summary>
  {open&&<TargetForm {...props}/>}
 </details>;
}
