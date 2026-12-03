import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type {Lang,Row} from './shared';
import './day-close-menu.css';

type Props={lang:Lang;meals:Row[];names:Record<string,string>;incomplete:Set<string>;initialMeal?:string|null;
 rowClass:(id:string)=>string;children:(meal:Row)=>ReactNode};

const searchable=(value:string)=>value.trim().toLocaleLowerCase().replace(/\s+/g,' ');

export default function DayCloseMenu({lang,meals,names,incomplete,initialMeal=null,rowClass,children}:Props){
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const [search,setSearch]=useState(''),[onlyIncomplete,setOnlyIncomplete]=useState(false);
 const [pinned,setPinned]=useState<string|null>(initialMeal),[destination,setDestination]=useState<string|null>(initialMeal);
 const rows=useRef(new Map<string,HTMLLIElement>()),filter=useRef<HTMLButtonElement>(null);
 const term=searchable(search);
 const matches=(id:string)=>!term||searchable(names[id]||'').includes(term)||searchable(id).includes(term);
 const shown=meals.filter(({meal_id:id})=>matches(id)&&(!onlyIncomplete||incomplete.has(id)||pinned===id));
 const hasNext=incomplete.size>(pinned!==null&&incomplete.has(pinned)?1:0);
 // Keep the active row while it changes from incomplete to complete. The cook explicitly
 // advances, chooses another row, or changes the filter before it leaves the list. Do
 // not remove its height on pointerdown/focus: the next button must receive the click.
 function advance(){
  const current=meals.findIndex(m=>m.meal_id===pinned);
  for(let step=1;step<=meals.length;step++){
   const id=meals[(current+step)%meals.length].meal_id;
   if(id===pinned||!incomplete.has(id))continue;
   if(!matches(id))setSearch('');
   setPinned(id);setDestination(id);return;
  }
 }
 useLayoutEffect(()=>{
  if(destination===null)return;
  const row=rows.current.get(destination);
  row?.focus({preventScroll:true});row?.scrollIntoView({block:'start'});
  setDestination(null);
 },[destination]);
 const nextLabel=w('Келесі толтырылмаған тағам','Следующее незаполненное блюдо');
 return <>
  <section className="day-close-card day-menu-controls" aria-label={w('Мәзірдегі тағамдарды іздеу','Поиск блюд в меню')}>
   <label>{w('Тағам атауы немесе коды','Название или код блюда')}
    <input type="search" value={search} maxLength={160} onChange={e=>{setSearch(e.target.value);setPinned(null)}}/></label>
   <div className="day-menu-actions">
    <button type="button" ref={filter} className="button secondary" aria-pressed={onlyIncomplete}
     onClick={()=>{setOnlyIncomplete(!onlyIncomplete);setPinned(null)}}>{w('Толтыруды қажет етеді','Требуют заполнения')} · {incomplete.size}</button>
    <button type="button" className="text-button" disabled={!hasNext} onClick={advance}>{nextLabel}</button>
    {search&&<button type="button" className="text-button" onClick={()=>{setSearch('');setPinned(null)}}>{w('Іздеуді тазарту','Очистить поиск')}</button>}
   </div>
   <p className="day-close-note" aria-live="polite">{w('Көрсетілген тағамдар','Показано блюд')} · {shown.length} / {meals.length}</p>
  </section>
  {shown.length===0?<p role="status" className="day-close-card">
   {onlyIncomplete&&incomplete.size===0?w('Барлық тағам толтырылды. Күнді жабу алдында деректерді тексеріңіз.','Все блюда заполнены. Проверьте данные перед закрытием дня.'):
    search?w('Сүзгі мен сұрауға сәйкес тағам жоқ. Атауын немесе кодын өзгертіңіз.','По этим условиям блюд нет. Измените название, код или фильтр.'):
    w('Мәзірде тағам жоқ.','В меню нет блюд.')}
  </p>:<ul className="day-close-meals">{shown.map(meal=>{
   const id:string=meal.meal_id,keep=onlyIncomplete&&pinned===id;
   return <li key={id} ref={element=>{if(element)rows.current.set(id,element);else rows.current.delete(id)}}
    data-menu-meal={id} tabIndex={-1} className={'day-close-meal '+rowClass(id)} aria-label={names[id]+' · '+id}
    onClickCapture={()=>setPinned(id)} onChangeCapture={()=>setPinned(id)}>
    {children(meal)}
    {keep&&<div className="day-menu-row-actions">
     {!incomplete.has(id)&&<span>{w('Тағам толтырылды','Блюдо заполнено')}</span>}
     {hasNext?<button type="button" className="text-button" onClick={advance}>{nextLabel}</button>:
      !incomplete.has(id)&&<button type="button" className="text-button" onClick={()=>{setPinned(null);filter.current?.focus()}}>
       {w('Сүзгіге оралу','Вернуться к фильтру')}</button>}
    </div>}
   </li>;
  })}</ul>}
 </>;
}
