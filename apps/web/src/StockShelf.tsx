import {useState,type ReactNode} from 'react';
import {LayoutGrid,Table2} from 'lucide-react';
import {type Lang,type Row,Badge,Empty,date,name,Table} from './shared';
import {stockDay} from './stockCountCorrectionBasis';
import {supplierOfferBillionths} from './compareSupplierOffers';
import {receiptAmount} from './receiptDecimals';

type Status='expired'|'soon'|'unknown'|'valid';
const order:Record<Status,number>={expired:0,soon:1,unknown:2,valid:3};
export const lotTones:Record<Status,string>={expired:'red',soon:'amber',unknown:'neutral',valid:'green'};
const filters:Record<Status|'all',[string,string]>={all:['Барлығы','Все'],expired:['Өткен','Истёк срок'],soon:['Жақын','Скоро истекает'],unknown:['Мерзімі белгісіз','Срок неизвестен'],valid:['Қалыпты','В норме']};
const viewKey='asboljam-stock-view';

// Same rule as the table: a lot expiring on the snapshot day is still usable (demo contract).
export function lotStatus(expiry:unknown,day:string):Status{
 if(!stockDay(expiry)||!stockDay(day))return 'unknown';
 const days=(Date.parse(expiry+'T00:00:00Z')-Date.parse(day+'T00:00:00Z'))/86400000;
 return days<0?'expired':days<=2?'soon':'valid';
}

// Quantities are decimal strings; add them exactly instead of through binary floats.
export function decimalSum(values:unknown[]):string|null{
 if(!values.length)return null;
 let total=0n;
 for(const value of values){
  const amount=supplierOfferBillionths(value);
  if(amount===null)return null;
  total+=amount;
 }
 return receiptAmount(total);
}

function readView(){try{return localStorage.getItem(viewKey)==='table'?'table':'shelf'}catch{return 'shelf'}}

// Counted stock as a shelf: one card per ingredient and unit (kg and L never merge), lots as
// chips ordered by expiry. The raw lot table stays one click away.
type Props={rows:Row[];columns:any[];day:string;t:(key:string)=>string;lang:Lang;renderLotAction?:(row:Row)=>ReactNode;
 total:unknown;cursor:string;nextCursor:unknown};
export default function StockShelf({rows,columns,day,t,lang,renderLotAction,total,cursor,nextCursor}:Props){
 const kk=lang==='kk';
 const offset=Number(cursor||0);
 const knownTotal=typeof total==='number'&&Number.isSafeInteger(total)&&total>=offset+rows.length?total:null;
 const complete=offset===0&&nextCursor===null&&knownTotal===rows.length;
 const[view,setView]=useState<'shelf'|'table'>(readView);
 const[filter,setFilter]=useState<Status|'all'>('all');
 const choose=(next:'shelf'|'table')=>{setView(next);try{localStorage.setItem(viewKey,next)}catch{}};
 const groups=new Map<string,{row:Row;status:Status}[]>();
 rows.forEach(row=>{
  const key=JSON.stringify([row.ingredient_id,row.unit]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key)!.push({row,status:lotStatus(row.expiry_date,day)});
 });
 const cards=[...groups.entries()].map(([key,lots])=>{
  const sorted=[...lots].sort((a,b)=>Number(a.status==='unknown')-Number(b.status==='unknown')||
   String(a.row.expiry_date??'').localeCompare(String(b.row.expiry_date??'')));
  const statuses=new Set(lots.map(lot=>lot.status)),status=[...statuses].sort((a,b)=>order[a]-order[b])[0];
  const usable=lots.filter(lot=>lot.status==='soon'||lot.status==='valid'),expired=lots.filter(lot=>lot.status==='expired');
  const unknownCount=lots.filter(lot=>lot.status==='unknown').length;
  const sum=(part:typeof lots)=>decimalSum(part.map(lot=>lot.row.on_hand_qty));
  return {key,lots:sorted,status,statuses,total:sum(usable),expired:sum(expired),expiredCount:expired.length,unknownCount,
   unit:lots[0].row.unit,label:name(lots[0].row.ingredient_name||lots[0].row.ingredient_id)};
 }).sort((a,b)=>order[a.status]-order[b.status]||a.label.localeCompare(b.label));
 const counts:Record<string,number>={};
 for(const card of cards)for(const status of card.statuses)counts[status]=(counts[status]||0)+1;
 // A filter whose status disappeared (another day or branch) falls back to all cards.
 const effective=filter==='all'||counts[filter]?filter:'all';
 const visible=effective==='all'?cards:cards.filter(card=>card.statuses.has(effective));
 return <div className="stock-shelf">
  <div className="stock-shelf-bar">
   {view==='shelf'&&<div className="stock-shelf-filters" role="group" aria-label={kk?'Ингредиенттерді партия мерзімі бойынша сүзу':'Ингредиенты по сроку партий'}>
    {(['all','expired','soon','unknown','valid'] as const).filter(key=>key==='all'||counts[key]).map(key=><button type="button" key={key} className={'stock-shelf-filter is-'+key+(effective===key?' active':'')} aria-pressed={effective===key} onClick={()=>setFilter(key)}>{key==='all'&&!complete?(kk?'Осы беттегі барлығы':'Все на странице'):filters[key][kk?0:1]}<span>{key==='all'?cards.length:counts[key]}</span></button>)}
   </div>}
   <span className="stock-shelf-meta">{date(day)} · {kk?'Осы беттегі партиялар':'Партии на странице'}: {rows.length}
    {knownTotal===null?(kk?' · жалпы саны белгісіз':' · всего неизвестно'):(kk?' / ':' из ')+knownTotal}</span>
   <div className="stock-shelf-views" role="group" aria-label={kk?'Көрініс':'Вид'}>
    <button type="button" aria-pressed={view==='shelf'} className={view==='shelf'?'active':''} onClick={()=>choose('shelf')}><LayoutGrid size={15}/>{kk?'Карточкалар':'Карточки'}</button>
    <button type="button" aria-pressed={view==='table'} className={view==='table'?'active':''} onClick={()=>choose('table')}><Table2 size={15}/>{kk?'Кесте':'Таблица'}</button>
   </div>
  </div>
  {view==='shelf'&&!complete&&<p className="stock-help">{kk?'Сомалар мен сүзгілер осы беттегі партияларға ғана қатысты. Бір ингредиенттің партиялары бірнеше бетте болуы мүмкін.':'Суммы и фильтры учитывают партии на этой странице. Партии одного ингредиента могут находиться на разных страницах.'}</p>}
  {view==='table'?<Table t={t} rows={rows} columns={columns}/>:!rows.length?<Empty t={t}/>:<ul className="stock-shelf-grid">
   {visible.map(card=><li key={card.key} className={'stock-shelf-item is-'+card.status}>
    <div className="stock-shelf-head"><strong>{card.label}</strong>{card.status!=='valid'&&<Badge tone={lotTones[card.status]}>{card.status==='unknown'?(kk?'Мерзімі белгісіз':'Срок неизвестен'):t(card.status)}</Badge>}</div>
    <p className="stock-shelf-qty"><span>{card.total??'—'}</span> {card.unit||''} <em>{complete?(kk?'жарамды қалдық':'годный остаток'):(kk?'осы беттегі жарамды қалдық':'годный остаток на этой странице')}</em></p>
    {card.expiredCount>0&&<p className="stock-shelf-expired">{card.expired??'—'} {card.unit||''} · {kk?'мерзімі өтіп кеткен, есепке алынбайды':'просрочено, не учитывается'}</p>}
    {card.unknownCount>0&&<p className="stock-help">{kk?'Мерзімі белгісіз партиялар':'Партий с неизвестным сроком'}: {card.unknownCount}. {kk?'Жарамды қалдыққа қосылмады.':'Их количество исключено из годного остатка.'}</p>}
    <ul className="stock-shelf-lots" aria-label={kk?'Партиялар':'Партии'}>{card.lots.map(({row:lot,status})=><li key={String(lot.lot_id)} className={'is-'+status}>
     <span className="stock-shelf-lot-qty">{lot.on_hand_qty??'—'} {lot.unit||''}</span>
     <span className="stock-shelf-lot-date">{stockDay(lot.expiry_date)?(kk?date(lot.expiry_date)+' дейін':'до '+date(lot.expiry_date)):(kk?'мерзімі белгісіз':'срок неизвестен')}</span>
     <small>{lot.lot_id}</small>{renderLotAction?.(lot)}
    </li>)}</ul>
   </li>)}
  </ul>}
 </div>;
}
