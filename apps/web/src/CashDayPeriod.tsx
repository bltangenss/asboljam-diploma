import {useState} from 'react';
import {type Context,type Row,date,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import {cashText,CashDayValues,validTotals} from './CashDayValues';
import CashDayComparison from './CashDayComparison';

export default function CashDayPeriod({c,day,today,revision}:{c:Context;day:string;today:string;revision:number}){
 const [open,setOpen]=useState(false),[from,setFrom]=useState(shiftDate(day,-6)),[to,setTo]=useState(day),[retry,setRetry]=useState(0);
 const [compare,setCompare]=useState(false);
 const valid=Boolean(from&&to&&shiftDate(from,0)===from&&shiftDate(to,0)===to&&from<=to&&to<=today&&to<=shiftDate(from,30));
 const q=new URLSearchParams({branch_id:c.branch,date_from:from,date_to:to});
 if(compare)q.set('compare_weekdays','true');
 const state=useWorkdayData(c,open&&valid?'/cash-days?'+q:null,revision+retry);
 const w=cashText(c.lang),report=state.data;
 const count=valid?Math.round((Date.parse(to)-Date.parse(from))/86400000)+1:0;
 const good=report&&report.branch_id===c.branch&&report.date_from===from&&report.date_to===to&&report.data_origin===c.dataContext?.data_origin&&
  report.usage_mode===c.dataContext?.usage_mode&&report.currency==='KZT'&&report.total_days===count&&Number.isInteger(report.reported_days)&&
  report.reported_days>=0&&report.reported_days<=count&&Array.isArray(report.uncovered_dates)&&report.uncovered_dates.length===count-report.reported_days&&
  Array.isArray(report.days)&&report.days.length===count&&(report.reported_days===0?report.observed_totals===null:validTotals(report.observed_totals));
 return <details className="cash-period" onToggle={e=>setOpen(e.currentTarget.open)}><summary>{w('Кезең бойынша касса','Касса за период')}</summary>
  {open&&<><div className="cash-fields"><label>{w('Кезеңнің басы','Начало периода')}<input type="date" value={from} max={today} onChange={e=>setFrom(e.target.value)}/></label><label>{w('Кезеңнің соңы','Конец периода')}<input type="date" value={to} max={today} onChange={e=>setTo(e.target.value)}/></label></div>
   <label className="cash-check"><input type="checkbox" checked={compare} onChange={e=>setCompare(e.target.checked)}/>{w('Аптаның сәйкес күндерін салыстыру','Сравнить с предыдущими такими же днями недели')}</label>
   {!valid?<p role="status">{w('Өткен немесе бүгінгі күнмен аяқталатын 1–31 күнді таңдаңыз.','Выберите от 1 до 31 дня включительно, по сегодняшний день.')}</p>:state.loading?<p role="status">{c.t('loading')}</p>:state.error||!good?<p role="alert">{w('Кезеңнің касса есебі жүктелмеді.','Не удалось загрузить кассу за период.')} <button className="text-button" onClick={()=>setRetry(v=>v+1)}>{c.t('retry')}</button></p>:<>
    <p>{w('Есеп берілген күндер','Дней со сводкой')} · <strong>{report.reported_days} / {report.total_days}</strong></p>
    {compare&&<h3>{w('Таңдалған кезеңнің барлық қолжетімді касса есептері','Все доступные сводки выбранного периода')}</h3>}
    {report.observed_totals?<><CashDayValues value={report.observed_totals} lang={c.lang}/><p>{w('Кезеңнің орташа чегі — есеп берілген күндердегі төленген сатылым сомасының сол күндердегі барлық сату чектеріне қатынасы.','Средний чек за период равен сумме оплаченных продаж за дни со сводкой, делённой на общее количество чеков за эти дни.')}</p></>:<p>{w('Бұл кезеңге касса есебі жоқ. Айналым мен орташа чек белгісіз.','За эти дни нет кассовых сводок. Оборот и средний чек неизвестны.')}</p>}
    {report.uncovered_dates.length>0&&<p className="cash-gaps">{w('Есеп жоқ күндер','Дни без действующей сводки')} · {report.uncovered_dates.map((d:string)=>date(d)).join(', ')}</p>}
    <details><summary>{w('Күндер бойынша қарау','Посмотреть по дням')}</summary><div className="cash-table"><table><thead><tr><th>{c.t('date')}</th><th>{w('Чектер','Чеки')}</th><th>{w('Төленгені','Оплачено')}</th><th>{w('Қайтарым','Возвраты')}</th><th>{w('Таза айналым','Оборот нетто')}</th></tr></thead>
     <tbody>{report.days.map((row:Row)=><tr key={row.business_date}><th scope="row">{date(row.business_date)}</th>{row.status==='reported'&&validTotals(row.report)?<><td>{row.report.sale_receipt_count}</td><td>{row.report.sales_amount_kzt} ₸</td><td>{row.report.refund_amount_kzt} ₸</td><td>{row.report.net_turnover_kzt} ₸</td></>:<td colSpan={4}>{row.status==='voided'?w('Күші жойылды','Аннулирована'):w('Есеп жоқ','Нет сводки')}</td>}</tr>)}</tbody></table></div></details>
    {compare&&<CashDayComparison report={report} lang={c.lang}/>}
   </>}
  </>}
 </details>;
}
