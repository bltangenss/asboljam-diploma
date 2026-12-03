import {receiptNumber} from './ReceiptBasis';
import {Fragment,useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,type Context} from './shared';
import {stockText} from './stockCopy';

type Checkpoint={id:string;kind:'baseline'|'count';date:string;ledger_version:number;through_sequence:number};
type Movement={id:string;sequence:number;kind:string;business_date:string;source_reference:string;supplier_invoice_number?:string|null;supplier_name?:string|null;delta_qty:string};
type Status='matched'|'shortage'|'surplus'|'unknown';
type Lot={ingredient_id:string;ingredient_name:string;lot_id:string;unit:string;expiry_date:string;expired_at_close:boolean;
 opening_qty:string|null;opening_basis:string;expected_qty:string|null;counted_qty:string|null;unexplained_qty:string|null;
 received_qty:string;recipe_usage_qty:string;waste_qty:string;adjustment_qty:string;reversal_qty:string;
 intermediate_count_delta_qty:string|null;closing_variance_qty:string|null;status:Status;movements:Movement[]};
type Report={branch_id:string;data_origin:string;usage_mode:string;status:'no_ledger'|'need_two_counts'|'ready';
 checkpoints:Checkpoint[];start:Checkpoint|null;end:Checkpoint|null;start_source_freshness:string|null;end_source_freshness:string|null;
 movement_count:number;intermediate_count_count:number;items:Lot[]};
const statusLabels:Record<Status,[string,string]>={
 matched:['Сәйкес','Совпадает'],shortage:['Кем шықты','Недостача'],surplus:['Артық шықты','Излишек'],unknown:['Дерек жеткіліксіз','Недостаточно данных']};

export default function StockCountBridge({context:c,disabled}:{context:Context;disabled:boolean}){
 const [report,setReport]=useState<Report|null>(null),[start,setStart]=useState(''),[end,setEnd]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[query,setQuery]=useState(''),[onlyIssues,setOnlyIssues]=useState(false);
 const [expanded,setExpanded]=useState(''),generation=useRef(0);
 useEffect(()=>()=>{++generation.current},[]);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,s=stockText(c.lang);
 const points=report?.checkpoints||[],startIndex=points.findIndex(p=>p.id===start);
 const viewed=report?.status==='ready'&&report.start?.id===start&&report.end?.id===end&&!error?report:null;
 const unavailable=disabled||!c.online;
 function label(p:Checkpoint){return [date(p.date),p.kind==='baseline'?w('Бастапқы қалдық','Начальный остаток'):w('Қайта санау','Пересчёт'),
  w('журнал нұсқасы','версия журнала')+' '+p.ledger_version].join(' · ')}
 async function load(){
  if(busy||unavailable)return;
  const sequence=++generation.current,csrf=api.csrf;
  const current=()=>sequence===generation.current&&api.csrf===csrf;
  const params=new URLSearchParams({branch_id:c.branch});
  if(start&&end){params.set('start_id',start);params.set('end_id',end)}
  setBusy(true);setError('');setExpanded('');
  try{
   const data:Report=await api.request('/stock/count-bridge?'+params);
   if(!current())return;
   if(data.branch_id!==c.branch||data.data_origin!==c.dataContext?.data_origin||data.usage_mode!==c.dataContext?.usage_mode)
    throw Error('scope');
   setReport(data);setStart(data.start?.id||'');setEnd(data.end?.id||'');setOnlyIssues(false);setQuery('');
  }catch(e){if(current())setError(e instanceof ApiError&&e.status===403?s('forbidden'):
    w('Салыстыруды жүктеу мүмкін болмады. Қайта көріңіз.','Не удалось загрузить сверку. Попробуйте ещё раз.'))}
  finally{if(current())setBusy(false)}
 }
 function changeStart(value:string){
  setStart(value);setError('');setExpanded('');
  const index=points.findIndex(p=>p.id===value);
  if(points.findIndex(p=>p.id===end)<=index)setEnd(points[index+1]?.id||'');
 }
 const shown=(viewed?.items||[]).filter(row=>(!onlyIssues||row.status!=='matched')&&
  [row.ingredient_name,row.ingredient_id,row.lot_id].some(value=>value.toLowerCase().includes(query.trim().toLowerCase())));
 function qty(value:string|null,unit:string){return value===null?w('Белгісіз','Неизвестно'):value+' '+unit}
 return <section className="panel stock-body" id="stock-count-bridge" aria-label={w('Қайта санауларды салыстыру','Сверка пересчётов')}>
  <h3>{w('Қайта санауларды салыстыру','Сверка пересчётов')}</h3>
  <p className="stock-help">{w('Екі санақ арасындағы құжаттарды қарап, әр партияның есептік және нақты қалдығын салыстырыңыз.',
   'Сравните остатки двух принятых пересчётов. Для каждой партии видны документы, расчётный остаток и фактически посчитанное количество.')}</p>
  {points.length>1&&<div className="stock-fields">
   <label>{w('Бастапқы санақ','Начальный пересчёт')}<select value={start} disabled={busy||unavailable} onChange={e=>changeStart(e.target.value)}>
    {points.slice(0,-1).map(p=><option key={p.id} value={p.id}>{label(p)}</option>)}</select></label>
   <label>{w('Соңғы санақ','Конечный пересчёт')}<select value={end} disabled={busy||unavailable} onChange={e=>{setEnd(e.target.value);setExpanded('');setError('')}}>
    {points.slice(startIndex+1).map(p=><option key={p.id} value={p.id}>{label(p)}</option>)}</select></label>
  </div>}
  <button className="button secondary" disabled={busy||unavailable} onClick={()=>void load()}>{busy?s('loading'):w('Қалдықтарды салыстыру','Сравнить остатки')}</button>
  {error&&<p role="alert" className="alert warning">{error}</p>}
  {!busy&&!error&&report?.status==='no_ledger'&&<p role="status">{w('Алдымен саналған бастапқы қалдықпен қойма журналын ашыңыз.','Для сверки откройте складской журнал с посчитанным начальным остатком.')}</p>}
  {!busy&&!error&&report?.status==='need_two_counts'&&<p role="status">{w('Бастапқы қалдық бар. Салыстыру үшін келесі қайта санауды қабылдаңыз.','Начальный остаток есть. Для сравнения нужен ещё один принятый пересчёт.')}</p>}
  {viewed&&!busy&&<>
   <p className="stock-meta">{label(viewed.start!)} → {label(viewed.end!)} · {w('Құжат саны','Документов')}: {viewed.movement_count}</p>
   {(viewed.start_source_freshness!=='unchanged'||viewed.end_source_freshness!=='unchanged')&&<p role="alert" className="alert warning">
    {w('Дереккөздің бастапқы күйі расталмады. Мұнда санақ кезінде бекітілген қалдықтар көрсетілген.','Исходные данные изменились или их актуальность неизвестна. Показаны остатки, зафиксированные при принятии пересчёта.')}</p>}
   <div className="stock-fields">
    <label>{w('Ингредиент немесе партия','Ингредиент или партия')}<input type="search" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <label className="checkbox-label"><input type="checkbox" checked={onlyIssues} onChange={e=>setOnlyIssues(e.target.checked)}/>{w('Айырмасы не белгісіз қалдығы бар партиялар','Только расхождения и неполные данные')}</label>
   </div>
   {shown.length===0?<p className="stock-empty">{w('Мұндай партиялар табылмады.','По этим условиям партий нет.')}</p>:<div className="stock-table" role="region" tabIndex={0} aria-label={w('Партиялар бойынша салыстыру','Сверка по партиям')}>
    <table><thead><tr>{[w('Ингредиент және партия','Ингредиент и партия'),w('Бастапқы қалдық','На начало'),w('Құжаттар бойынша','По документам'),
     w('Саналғаны','Посчитано'),w('Айырмасы','Расхождение'),w('Нәтиже','Результат')].map(text=><th key={text} scope="col">{text}</th>)}</tr></thead>
     <tbody>{shown.map(row=>{
      const key=JSON.stringify([row.ingredient_id,row.lot_id]),open=expanded===key,unit=row.unit;
      return <Fragment key={key}><tr>
       <th scope="row"><button className="text-button" aria-expanded={open} onClick={()=>setExpanded(open?'':key)}>{row.ingredient_name} · {row.lot_id}</button>
        {row.expired_at_close&&<small className="stock-price-lot">{w('Мерзімі өткен','Истёк срок годности')} · {date(row.expiry_date)}</small>}</th>
       <td>{qty(row.opening_qty,unit)}{row.opening_basis==='introduced_by_receipt'&&<small className="stock-price-lot">{w('Партия кіріспен ашылды','Партия впервые появилась при приходе')}</small>}</td>
       <td>{qty(row.expected_qty,unit)}</td><td>{qty(row.counted_qty,unit)}</td><td>{qty(row.unexplained_qty,unit)}</td>
       <td>{w(...statusLabels[row.status])}</td></tr>
       {open&&<tr><td colSpan={6}><h4>{w('Партия құжаттары','Документы партии')} · {row.lot_id}</h4>
        <p>{[['receipt',row.received_qty],['recipe_usage',row.recipe_usage_qty],['waste',row.waste_qty],['adjustment',row.adjustment_qty],['reversal',row.reversal_qty]]
         .map(([kind,q])=>s(kind)+' '+qty(q,unit)).join(' · ')}</p>
        {viewed.intermediate_count_count>0&&<p>{w('Аралық қайта санаулар','Промежуточных пересчётов')} {viewed.intermediate_count_count} · {w('Олардағы айырма','Расхождение на них')} {qty(row.intermediate_count_delta_qty,unit)} · {w('Соңғы санауда','На конечном пересчёте')} {qty(row.closing_variance_qty,unit)}</p>}
        {row.movements.length?<ol>{row.movements.map(move=><li key={move.id}>
         {date(move.business_date)} · №{move.sequence} · {s(move.kind)} · <strong>{receiptNumber(move)}</strong>
         {move.kind==='receipt'&&<> · {move.supplier_name||w('Жеткізуші көрсетілмеген','Поставщик не указан')}</>} · {qty(move.delta_qty,unit)}
        </li>)}</ol>
         :<p>{w('Бұл партия бойынша кезеңде құжат жоқ.','В выбранном интервале для этой партии нет документов.')}</p>}
       </td></tr>}
      </Fragment>})}</tbody></table></div>}
   <p className="stock-help">{w('Айырма — саналған қалдық пен құжаттар бойынша күтілген қалдықтың айырмасы. Оның себебін қоймада тексеру қажет.',
    'Расхождение равно посчитанному остатку за вычетом ожидаемого по документам. Причину нужно проверить на складе.')}</p>
  </>}
 </section>;
}
