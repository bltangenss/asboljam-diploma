import {useEffect,useRef,useState} from 'react';
import {name,type Lang,type Row} from './shared';
import './day-close-not-offered.css';

export type EmptyMeal={id:string;label:string};
export function hasDayEntryFacts(line:Row){
 return Object.entries(line).some(([field,value])=>field!=='meal_id'&&value!=null);
}
function untouched(entry:unknown,id:string){
 if(entry==null)return true;
 if(typeof entry!=='object'||Array.isArray(entry))return false;
 const line=entry as Row;
 return line.meal_id===id&&!hasDayEntryFacts(line);
}

export function emptyDayMeals(meals:Row[],lines:Record<string,unknown>,transferred:ReadonlySet<string>):EmptyMeal[]{
 const ids=new Set<string>(),duplicates=new Set<string>();
 for(const meal of meals){
  if(ids.has(meal.meal_id))duplicates.add(meal.meal_id);
  ids.add(meal.meal_id);
 }
 return meals.filter(meal=>typeof meal.meal_id==='string'&&meal.meal_id.trim()&&!duplicates.has(meal.meal_id)&&
  !transferred.has(meal.meal_id)&&meal.recorded==null&&untouched(meal.entry,meal.meal_id)&&
  (!Object.hasOwn(lines,meal.meal_id)||untouched(lines[meal.meal_id],meal.meal_id)))
  .map(meal=>({id:meal.meal_id,label:name(meal.meal_name||meal.meal_id)}));
}
export function stillEmpty(selected:EmptyMeal[],available:EmptyMeal[]){
 const current=new Map(available.map(meal=>[meal.id,meal.label]));
 return selected.length>0&&new Set(selected.map(meal=>meal.id)).size===selected.length&&selected.every(meal=>current.get(meal.id)===meal.label);
}
type Props={lang:Lang;available:EmptyMeal[];disabled:boolean;apply:(checked:EmptyMeal[])=>boolean};
const normalized=(value:string)=>value.trim().toLocaleLowerCase().replace(/\s+/g,' ');

export default function DayCloseNotOffered(props:Props){
 const [open,setOpen]=useState(false),w=(kk:string,ru:string)=>props.lang==='kk'?kk:ru;
 return <details className="day-close-card day-absence" data-testid="day-close-not-offered" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{w('Ұсынылмаған тағамдарды таңдау','Выбрать блюда, которые не предлагались')}</summary>
  {open&&<Selection {...props}/>}
 </details>;
}

function Selection({lang,available,disabled,apply}:Props){
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const [query,setQuery]=useState(''),[selected,setSelected]=useState<EmptyMeal[]>([]),[review,setReview]=useState(false);
 const [changed,setChanged]=useState(false),[note,setNote]=useState('');
 const heading=useRef<HTMLHeadingElement>(null),warning=useRef<HTMLParagraphElement>(null),search=useRef<HTMLInputElement>(null),back=useRef(false);
 const stale=selected.length>0&&(changed||!stillEmpty(selected,available));
 useEffect(()=>{if(stale){setChanged(true);warning.current?.focus()}},[stale]);
 useEffect(()=>{
  if(review&&heading.current){heading.current.focus({preventScroll:true});heading.current.scrollIntoView({block:'start'})}
  else if(back.current){back.current=false;search.current?.focus()}
 },[review]);
 const matches=(meal:EmptyMeal,term:string)=>normalized(meal.id).includes(term)||normalized(meal.label).includes(term);
 const shown=available.filter(meal=>matches(meal,normalized(query))),ids=new Set(selected.map(meal=>meal.id));
 function filter(value:string){
  const retained=selected.filter(meal=>matches(meal,normalized(value)));
  setQuery(value);setSelected(retained);
  setNote(retained.length===selected.length?'':w('Іздеу нәтижесінен тыс таңдау алынды','Снят выбор вне нового фильтра')+' · '+(selected.length-retained.length));
 }
 function restart(){
  setSelected([]);setQuery('');setChanged(false);setNote('');back.current=review;setReview(false);
 }
 function confirm(){
  if(disabled||stale||!review)return;
  if(!stillEmpty(selected,available)||!apply(selected)){setChanged(true);return}
  const n=selected.length;restart();
  setNote(w('Жобада «Ұсынылмады» деп белгіленді','В черновике отмечено «Не предлагалось»')+' · '+n+'. '+
   w('Өзгерістерді «Сақтау» түймесімен жазыңыз.','Для сохранения изменений нажмите «Сохранить».'));
 }
 return <div className="day-absence-body">
  {stale?<div className="alert warning" role="status"><div><p ref={warning} tabIndex={-1}>{w('Таңдалған тағамның атауы немесе деректері өзгерді. Таңдауды қайта тексеріңіз.',
   'Название или данные выбранного блюда изменились. Пересмотрите выбор перед отметкой.')}</p>
   <button type="button" className="button secondary" disabled={disabled} onClick={restart}>{w('Таңдауды қайта қарау','Пересмотреть выбор')}</button></div></div>:
   review?<section aria-label={w('Таңдауды тексеру','Проверка выбранных блюд')}>
    <h3 ref={heading} tabIndex={-1}>{w('Жобада ұсынылмаған деп белгілеу','Отметить в черновике как «Не предлагалось»')} · {selected.length}</h3>
    <p>{w('Тізімдегі тағамдардың бұл ауысымда ұсынылмағанын тексеріңіз. Басқа тағамдардың күйі сақталады.',
     'Проверьте, что эти блюда не предлагались в эту смену. Отметка затронет только перечисленные позиции.')}</p>
    <ul className="day-absence-list" tabIndex={0} aria-label={w('Расталатын тағамдар','Блюда для подтверждения')}>
     {selected.map(meal=><li key={meal.id}>{meal.label} · {meal.id}</li>)}</ul>
    <div className="import-actions">
     <button type="button" className="button secondary" disabled={disabled} onClick={()=>{back.current=true;setReview(false)}}>{w('Таңдауды өзгерту','Изменить выбор')}</button>
     <button type="button" className="button primary" disabled={disabled} onClick={confirm}>{w('Осы тағамдарды белгілеу','Подтвердить отметку блюд')} · {selected.length}</button>
    </div>
   </section>:<>
    <p>{w('Тек ауысымда ұсынылмаған тағамдарды таңдаңыз. Сатылымы немесе басқа дерегі енгізілген жолдар тізімге кірмейді.',
     'Выберите блюда, которые не предлагались в эту смену. В списке только пустые строки без сохранённых продаж и других фактов.')}</p>
    {available.length>0?<fieldset disabled={disabled} aria-label={w('Тағамдарды таңдау','Выбор блюд')}>
     <label>{w('Белгілеу үшін атауы немесе коды','Название или код для групповой отметки')}
      <input ref={search} type="search" value={query} maxLength={160} onChange={e=>filter(e.target.value)}/></label>
     <div className="import-actions">
      <button type="button" className="button secondary" disabled={!shown.length||selected.length===shown.length}
       onClick={()=>{setNote('');setSelected(shown)}}>{w('Көрсетілгеннің бәрін таңдау','Выбрать все показанные')} · {shown.length}</button>
      {selected.length>0&&<button type="button" className="text-button" onClick={()=>{setNote('');setSelected([])}}>{w('Таңдауды алып тастау','Снять выбор')}</button>}
     </div>
     {!shown.length?<p role="status">{w('Іздеу бойынша бос тағам жоқ.','Пустых блюд по этому запросу нет.')}</p>:
      <ul className="day-absence-list" aria-label={w('Таңдауға болатын бос тағамдар','Пустые блюда для выбора')}>{shown.map(meal=><li key={meal.id}>
       <label><input type="checkbox" checked={ids.has(meal.id)} onChange={e=>{
        setNote('');setSelected(e.target.checked?[...selected,meal]:selected.filter(item=>item.id!==meal.id));
       }}/><span>{meal.label} · {meal.id}</span></label></li>)}</ul>}
     <button type="button" className="button primary" disabled={!selected.length} onClick={()=>{setNote('');setReview(true)}}>
      {w('Таңдалған тағамдарды тексеру','Проверить выбранные блюда')} · {selected.length}</button>
    </fieldset>:<p role="status">{w('Топтық белгілеуге бос жол қалған жоқ.','Пустых строк для групповой отметки не осталось.')}</p>}
   </>}
  {note&&<p role="status" className="day-close-note">{note}</p>}
 </div>;
}
