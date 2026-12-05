import {ArrowRight,CalendarDays,Database} from 'lucide-react';
import {type Context,date} from './shared';
import TodayOutstandingDeliveries from './TodayOutstandingDeliveries';
import {validDay} from './orderReceiptRegister';

export default function WarehouseToday(c:Context){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const ctx=c.dataContext,demo=ctx?.data_origin==='SYNTHETIC';
 const day=demo?'2026-01-01':ctx?.business_date;
 const expiry=validDay(day)?'/expiry-actions?'+new URLSearchParams({branch_id:c.branch,snapshot_date:day}):'/expiry-actions';
 const actions=[
  {url:'/inventory?task=receipt',label:w('Кірісті рәсімдеу','Оформить приход')},
  {url:'/inventory?task=balance',label:w('Қойма қалдығын тексеру','Проверить остатки')},
  {url:expiry,label:w('Жарамдылық мерзімдерін тексеру','Проверить сроки годности')},
  {url:'/cooking',label:w('Дайындау кезегін ашу','Открыть очередь готовки')},
 ];
 return <div className="today-page" data-testid="warehouse-today">
  <header className="day-header"><div><h1>{w('Бүгін','Сегодня')}</h1><p className="day-context">
   <CalendarDays size={15} aria-hidden="true"/><strong>{demo?w('Оқу күні','Учебный день'):w('Ауысым күні','Дата смены')} · {validDay(day)?date(day):w('Күні белгісіз','Дата неизвестна')}</strong>
   <span>{c.branchName||c.branch}</span></p></div></header>
  {demo&&<p className="today-source-note" role="note"><Database size={15} aria-hidden="true"/>{w('Оқу сценарийі синтетикалық деректерге негізделген.','Учебный сценарий на синтетических данных.')}</p>}
  {ctx?.usage_mode==='TEST'&&<p className="today-source-note" role="note"><Database size={15} aria-hidden="true"/>{w('TEST · сынақ деректері.','TEST · тестовые данные.')}</p>}
  <TodayOutstandingDeliveries {...c}/>
  <section className="day-attention" aria-labelledby="today-warehouse-actions"><h2 id="today-warehouse-actions" className="day-section-title">{w('Қоймадағы жұмыс','Работа на складе')}</h2>
   <ul className="workday-task-list">{actions.map(action=><li key={action.url} className="workday-task">
    <button type="button" className="text-button" onClick={()=>c.go(action.url)}>{action.label}<ArrowRight size={15} aria-hidden="true"/></button>
   </li>)}</ul>
  </section>
 </div>;
}
