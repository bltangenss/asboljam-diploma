import {useState} from 'react';
import {ArrowRight,TrendingUp} from 'lucide-react';
import {type Context,type Row,date,name} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import RecipePriceImpact from './RecipePriceImpact';
import './today-purchase-prices.css';

const decimal=(value:unknown)=>typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value);

export default function TodayPurchasePrices(c:Context){
 const [retry,setRetry]=useState(0);
 const [selection,setSelection]=useState<string|null>(null);
 const ctx=c.dataContext,day=ctx?.data_origin==='SYNTHETIC'?'2026-01-01':ctx?.business_date;
 const enabled=Boolean(c.branch&&day&&ctx?.operations_enabled&&ctx.branch_id===c.branch&&
   ['admin','manager','analyst'].includes(c.user.role)&&(!ctx.source||ctx.source.branch_id===c.branch));
 const response=useWorkdayData(c,enabled?'/workday/purchase-price-rises?branch_id='+encodeURIComponent(c.branch):null,retry);
 if(!enabled||response.loading)return null;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const report=response.data;
 const valid=report&&report.branch_id===c.branch&&report.business_date===day&&matchesWorkspaceSource(report,c)&&
  report.currency==='KZT'&&Array.isArray(report.items)&&Number.isInteger(report.total)&&
  report.total>=report.items.length&&report.items.every((r:Row)=>r&&r.business_date===day&&r.previous_business_date<=day!&&
   r.supplier_name&&r.ingredient_id&&['kg','L'].includes(r.unit)&&[r.unit_cost_kzt,r.previous_unit_cost_kzt,r.delta_kzt,r.quantity,r.additional_cost_kzt].every(decimal)&&
   (r.change_pct===null||decimal(r.change_pct)));
 if(response.error||!valid)return <p className="today-price-unavailable" role="status">{w('Бүгінгі сатып алу бағаларын салыстыру мүмкін болмады.','Не удалось сравнить сегодняшние закупочные цены.')} <button className="text-button" onClick={()=>setRetry(i=>i+1)}>{c.t('retry')}</button></p>;
 if(!report.items.length)return null;
 const params=new URLSearchParams({task:'prices',price_branch:c.branch,price_date:day!});
 return <section className="today-price-rises" data-testid="today-price-rises" aria-label={w('Сатып алу бағасының өсуі','Рост закупочных цен')}>
  <header><TrendingUp size={20} aria-hidden="true"/><h2>{w('Бүгін қандай өнім қымбаттады','Что сегодня подорожало')}</h2></header>
  <p>{c.branchName||c.branch} · {date(day)} · {report.data_origin} / {report.usage_mode}</p>
  <ul>{report.items.map((row:Row,index:number)=>{
   const key=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,report.source,day,row]);
   const open=selection===key;
   return <li key={key}>
   <strong>{name(row.ingredient_name||row.ingredient_id)}</strong><span>{row.supplier_name}</span>
   <div><b>+{row.delta_kzt} ₸/{row.unit}</b> {row.change_pct===null?<small>{w('Алдыңғы баға нөл болды, пайыз есептелмейді.','Предыдущая цена была нулевой, процент не определён.')}</small>:<small>+{row.change_pct}%</small>}</div>
   <p>{date(row.previous_business_date)} · {row.previous_unit_cost_kzt} ₸/{row.unit} → {date(row.business_date)} · {row.unit_cost_kzt} ₸/{row.unit}</p>
   <p>{w('Осы бағамен алынған көлем','Объём по указанной цене')} · {row.quantity} {row.unit}. {w('Бұрынғы бағамен салыстырғанда','Разница к прежней цене')} +{row.additional_cost_kzt} ₸.</p>
   <button className="text-button" aria-expanded={open} aria-controls={open?'price-impact-'+index:undefined}
    onClick={()=>setSelection(open?null:key)}>{open?w('Тағамдар есебін жабу','Скрыть расчёт по блюдам'):w('Қай тағамның құны өсті?','Какие блюда подорожали?')}</button>
   {open&&<div id={'price-impact-'+index}><RecipePriceImpact context={c} row={row} day={day!} refresh={()=>{setSelection(null);setRetry(i=>i+1)}}/></div>}
  </li>})}</ul>
  {report.total>report.items.length&&<p>{w('Бір сатып алудағы баға айырмасы ең үлкен позициялар','Позиции с наибольшей разницей в стоимости покупки')} · {report.items.length} / {report.total}.</p>}
  <button className="text-button" onClick={()=>c.go('/inventory?'+params)}>{w('Бөлімшенің баға тарихы','История цен филиала')}<ArrowRight aria-hidden="true" size={15}/></button>
 </section>;
}
