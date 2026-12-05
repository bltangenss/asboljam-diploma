import {useState} from 'react';
import {type Context,date,shiftDate} from './shared';
import {readOrderRegister,validDay} from './orderReceiptRegister';
import {useWorkdayData} from './workdayData';

export default function TodayOutstandingDeliveries(c:Context){
 const ctx=c.dataContext;
 const day=ctx?.data_origin==='SYNTHETIC'?'2026-01-01':ctx?.business_date;
 const enabled=Boolean(validDay(day)&&ctx?.operations_enabled&&c.branch&&ctx.branch_id===c.branch&&
  ['admin','manager','warehouse','analyst'].includes(c.user.role)&&(!ctx.source||ctx.source.branch_id===c.branch));
 const [retry,setRetry]=useState(0);
 const query=enabled?new URLSearchParams({branch_id:c.branch,as_of:day!,days:'7'}):null;
 const state=useWorkdayData(c,query?'/stock/order-receipt-register?'+query:null,retry,30000);
 if(!enabled||!day||!ctx)return null;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 if(state.loading)return <p className="today-price-unavailable" role="status">{w('Аяқталмаған жеткізілімдерді тексеріп жатырмыз…','Проверяем незавершённые поставки…')}</p>;
 const report=readOrderRegister(state.data,c,day,7);
 const scope=[c.branchName||c.branch,date(shiftDate(day,-6))+' — '+date(day),ctx.data_origin+' / '+ctx.usage_mode,ctx.source?.source_id].filter(Boolean).join(' · ');
 if(state.error||!report)return <p className="today-price-unavailable" role="status" data-testid="today-deliveries-unavailable">
  {w('Осы кезеңдегі өтінімдердің қалдығын тексеру мүмкін болмады.','Не удалось проверить остаток по заявкам за период.')} {scope}{' '}
  <button type="button" className="text-button" disabled={!c.online} onClick={()=>setRetry(n=>n+1)}>{c.t('retry')}</button></p>;
 const open=report.items.filter(row=>row.open_line_count>0);
 const stopped=open.filter(row=>row.expectation?.state==='stopped').length;
 const unknown=open.filter(row=>row.expectation===null).length;
 const waiting=open.length-stopped;
 const coverage=report.coverage;
 if(!open.length&&coverage.complete)return null;
 function go(filter:'waiting'|'stopped'|'open'){
  c.go('/inventory?'+new URLSearchParams({task:'orders',branch_id:c.branch,receipt_date:day!,receipt_filter:filter}));
 }
 return <section className="workday-task" data-testid="today-outstanding-deliveries" aria-labelledby="today-deliveries-title">
  <div><h3 id="today-deliveries-title">{waiting>0?w('Аяқталмаған жеткізілімдерді тексеру','Проверить незавершённые поставки'):
   w('Өтінімдер бойынша жеткізілімдер','Поставки по заявкам')}</h3>
   <p>{scope}</p>
   <p>{w('Осы кезеңдегі бекітілген өтінімдерді тіркелген кірістермен салыстырдық.','Сверка утверждённых заявок за период с зарегистрированными приходами.')}</p>
   {unknown>0&&<p>{w('Күту туралы шешімі расталмаған өтінімдер','Заявок с неподтверждённым решением об ожидании')} · {unknown}.</p>}
   {!coverage.complete&&<p className="alert warning" role="status">{w('Деректердің бір бөлігі ғана тексерілді.','Проверена только часть данных.')}
    {coverage.limit_reached&&' '+w('Тексерілетін құжаттар саны шектеулі.','Достигнут предел проверки документов.')}
    {coverage.unverified_plans>0&&' '+w('Тексерілмеген жоспарлар','Непроверенных планов')+' · '+coverage.unverified_plans+'.'}
    {coverage.unverified_orders>0&&' '+w('Тексерілмеген өтінімдер','Непроверенных заявок')+' · '+coverage.unverified_orders+'.'}</p>}
  </div>
  <div className="workday-task-actions">
   {waiting>0&&<button type="button" className="text-button" onClick={()=>go('waiting')}>{w('Тексерілетін өтінімдер','Заявки к проверке')} · {waiting}</button>}
   {stopped>0&&<button type="button" className="text-button" onClick={()=>go('stopped')}>{w('Жеткізуді енді күтпейміз','Больше не ждём поставку')} · {stopped}</button>}
   <button type="button" className="text-button" onClick={()=>go('open')}>{w('Қалдығы бар барлық өтінімдер','Все заявки с остатком')}</button>
  </div>
 </section>;
}
