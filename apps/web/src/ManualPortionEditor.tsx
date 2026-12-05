import {useState} from 'react';
import {name,type Context} from './shared';
import type {useSalesMealCatalog} from './SalesMealFilter';
import './manual-recipe-requirements.css';

export type PortionEntry={id:string;portions:string};
export const portionCount=(value:string,allowZero=false)=>
 /^\d{1,10}$/.test(value)&&Number(value)>=(allowZero?0:1)&&Number(value)<=1_000_000_000?Number(value):null;

export default function ManualPortionEditor({c,catalog,entries,edit,allowZero=false,max=200}:{
 c:Context;catalog:ReturnType<typeof useSalesMealCatalog>;entries:PortionEntry[];edit:(rows:PortionEntry[])=>void;
 allowZero?:boolean;max?:number;
}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [search,setSearch]=useState(''),[pick,setPick]=useState('');
 const selected=new Set(entries.map(row=>row.id)),available=catalog.meals.filter(row=>!selected.has(row.meal_id));
 const needle=search.trim().toLocaleLowerCase(c.lang);
 const matches=needle?available.filter(row=>[row.meal_id,row.meal_name,name(row.meal_name)].some(x=>x.toLocaleLowerCase(c.lang).includes(needle))):available;
 const options=matches.slice(0,100),known=new Map(catalog.meals.map(row=>[row.meal_id,row.meal_name]));
 const catalogMessage=catalog.status==='loading'?w('Мәзір жүктелуде…','Загружаем меню…'):catalog.status==='limit'?
  w('Мәзірде 10 000-нан астам тағам бар. Толық мәзір қолжетімсіз.','В меню больше 10 000 блюд. Полное меню недоступно.'):
  w('Филиалдың толық мәзірі расталмады.','Полное меню филиала не подтверждено.');
 return <>
  {catalog.status!=='ready'?<p role="status">{catalogMessage} {['failed','timeout','invalid'].includes(catalog.status)&&
   <button type="button" className="text-button" onClick={catalog.retry}>{w('Мәзірді қайта жүктеу','Загрузить меню заново')}</button>}</p>:
   catalog.meals.length===0?<p role="status">{w('Мәзір бос. Алдымен тағамдарды енгізіңіз.','Меню пусто. Сначала внесите блюда.')}</p>:
   <div className="manual-recipe-controls">
    <label>{w('Тағам атауы немесе коды','Название или код блюда')}<input type="search" value={search} maxLength={160}
      onChange={e=>{setSearch(e.target.value);setPick('')}}/></label>
    <label>{w('Мәзірден тағам','Блюдо из меню')}<select aria-label={w('Мәзірден тағам','Блюдо из меню')} value={pick} onChange={e=>setPick(e.target.value)}>
     <option value="">{w('Тағамды таңдаңыз','Выберите блюдо')}</option>
     {options.map(row=><option key={row.meal_id} value={row.meal_id}>{name(row.meal_name)} · {row.meal_id}</option>)}</select></label>
    <button type="button" className="button secondary" disabled={!pick||entries.length>=max||!available.some(row=>row.meal_id===pick)}
      onClick={()=>{edit([...entries,{id:pick,portions:''}]);setPick('');setSearch('')}}>{w('Тағам қосу','Добавить блюдо')}</button>
    {matches.length>options.length&&<small>{w('Көрсетілгені 100. Іздеуді нақтылаңыз.','Показаны первые 100 блюд. Уточните поиск.')}</small>}
    {entries.length>=max&&<small>{w('Бір есептегі тағам шегі','Лимит блюд для расчёта')+' · '+max}</small>}
   </div>}
  {entries.length>0&&<ul className="manual-recipe-entries">{entries.map(row=>{
   const title=known.has(row.id)?name(known.get(row.id)!):row.id;
   return <li key={row.id}><label><span>{title} · {row.id}</span>{w('Порция саны','Порции')}
    <input inputMode="numeric" autoComplete="off" maxLength={10} value={row.portions} aria-invalid={!!row.portions&&portionCount(row.portions,allowZero)===null}
     aria-label={w('Порция саны','Порции')+' · '+title+' · '+row.id}
     onChange={e=>edit(entries.map(r=>r.id===row.id?{...r,portions:e.target.value}:r))}/></label>
    <button type="button" className="text-button" aria-label={w('Алып тастау','Убрать')+' · '+title+' · '+row.id}
      onClick={()=>edit(entries.filter(r=>r.id!==row.id))}>{w('Алып тастау','Убрать')}</button></li>})}</ul>}
  {entries.some(row=>row.portions&&portionCount(row.portions,allowZero)===null)&&<small role="status">{w('Порция саны бүтін болуы керек. Ең аз мәні','Введите целое число порций. Минимум')+' '+(allowZero?0:1)+', '+w('ең көбі','максимум')+' 1 000 000 000.'}</small>}
 </>;
}
