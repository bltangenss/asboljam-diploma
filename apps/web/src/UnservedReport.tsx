import {useState} from 'react';
import {date,fmt,name,type Context,type Row} from './shared';
import {useWorkdayData} from './workdayData';
import {checkedUnservedReport} from './unservedReportGuard';

const limit=25;
export default function UnservedReport({context:c,from,to}:{context:Context;from:string;to:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [open,setOpen]=useState(false),[cursor,setCursor]=useState(0),[attempt,retry]=useState(0);
 const params=new URLSearchParams({branch_id:c.branch,date_from:from,date_to:to,cursor:String(cursor),limit:String(limit)});
 const state=useWorkdayData(c,open?'/kitchen-losses/unserved?'+params:null,attempt);
 const r=checkedUnservedReport(state.data,c,from,to,cursor,limit)?state.data:null;
 return <details className="kitchen-loss-section" data-testid="unserved-period" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{w('Қай тағамдар бітіп қалды?','Какие блюда заканчивались')}</summary>
  {open&&<div>
   <p>{w('Бір жағдай — бір тағамның бір қызмет көрсету күнінде бітіп қалуы. Сомаға ауысым соңында берілмей қалғаны нақты саналған порциялар ғана кіреді.',
         'Один случай — одно блюдо, закончившееся в день обслуживания. В сумму входят только порции, которые сотрудники посчитали и которые гости так и не получили к концу смены.')}</p>
   {state.loading?<p role="status">{w('Жабылған ауысымдар тексерілуде…','Проверяем закрытые смены…')}</p>
    :state.error||!r?<div role="alert" className="alert warning"><div><p>{w('Осы кезеңнің деректерін растау мүмкін болмады.','Не удалось подтвердить сведения за этот период.')}</p>
      <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>{c.t('retry')}</button></div></div>
    :<>
     <p>{w('Қызмет көрсетіліп, жабылған ауысымдар','Закрытые смены с обслуживанием')} · <strong>{fmt(r.coverage.closed_service_days)} / {fmt(r.coverage.calendar_days)}</strong> · {date(from)} — {date(to)}</p>
     <p>{w('Мекеме жұмыс істемеді','Заведение не работало')} · {r.coverage.closed_without_service_days}. {w('Жоба','Черновики')} · {r.coverage.draft_days}. {w('Жабу жазбасы жоқ','Без записи о закрытии')} · {r.coverage.missing_days}.</p>
     {r.coverage.excluded_closed_days>0&&<p role="note" className="alert warning">{w('Құрамы немесе дерек көзі расталмағандықтан, есептен шығарылған жабық күндер','Исключены закрытые дни, для которых не подтверждены состав смены или источник данных')} · {r.coverage.excluded_closed_days}.</p>}
     {r.totals.cases===0?<p>{r.coverage.closed_service_days?w('Қамтылған ауысымдарда тағамның біткені белгіленбеген.','В охваченных сменах не отмечено ни одного закончившегося блюда.')
       :w('Осы кезеңге қызмет көрсетілген расталған жабық ауысымдар жоқ.','В этом периоде нет подтверждённых закрытых смен с обслуживанием.')}</p>:<>
      <p data-testid="unserved-period-total">{w('Тағам біткен күндер','Дни, когда заканчивались блюда')} · <strong>{fmt(r.coverage.distinct_stockout_days)}</strong>. {w('Тағам бойынша жағдайлар','Случаи по блюдам')} · {fmt(r.totals.cases)}.</p>
      <p>{w('Қызметкерлер тіркеген порциялар','Не выдано по подсчитанным случаям')} · <strong>{r.totals.unserved_from_counted===null?w('саналмаған','не считали'):fmt(r.totals.unserved_from_counted)+' '+w('порция','порц.')}</strong>.
       {' '}{w('Саналған жағдайлар','Считали в случаях')} · {r.totals.counted_cases} / {r.totals.cases}.
       {' '}{w('Соның ішінде нөл порция тіркелді','Из них записали ноль порций')} · {r.totals.zero_cases}. {w('Саналмаған жағдайлар','Не считали в случаях')} · {r.totals.unknown_cases}.</p>
      <p>{w('Ауысым мұрағатын ашу үшін тағамды, содан кейін күнді таңдаңыз. Атаулар ағымдағы мәзірден алынған.',
            'Чтобы открыть архив смены, выберите блюдо, затем дату. Названия блюд взяты из текущего меню.')}</p>
      <ul className="unserved-meal-report">{r.meals.map((row:Row)=><li key={row.meal_id}><details>
       <summary><strong>{row.meal_name?name(row.meal_name):row.meal_id}</strong> · {w('біткен күндер','дней с отметкой')} {row.stockout_days}
        <span>{w('Саналды','Считали')} · {row.counted_cases}. {w('Саналмады','Не считали')} · {row.unknown_cases}.
         {' '}{w('Нөл порция тіркелді','Записали ноль порций')} · {row.zero_cases}.
         {' '}{w('Саналған жағдайлардағы порциялар','Порций по подсчитанным случаям')} · <strong>{row.unserved_from_counted===null?w('белгісіз','неизвестно'):fmt(row.unserved_from_counted)}</strong>.</span>
       </summary>
       <ul>{row.observations.map((obs:Row)=><li key={obs.business_date}>
        <a href={'/day-close?date='+obs.business_date} onClick={e=>{if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey){e.preventDefault();c.go('/day-close?date='+obs.business_date)}}}>{date(obs.business_date)}</a>
        {' · '}{obs.unserved_portions===null?w('саналмаған','не считали'):fmt(obs.unserved_portions)+' '+w('порция','порц.')}
       </li>)}</ul>
      </details></li>)}</ul>
      {r.total_meals>limit&&<div className="kitchen-actions">
       <button type="button" className="button secondary" disabled={!cursor} onClick={()=>setCursor(Math.max(0,cursor-limit))}>{w('Алдыңғы тағамдар','Предыдущие блюда')}</button>
       <span>{cursor+1}–{cursor+r.meals.length} / {r.total_meals}</span>
       <button type="button" className="button secondary" disabled={r.next_cursor===null} onClick={()=>setCursor(r.next_cursor)}>{w('Келесі тағамдар','Следующие блюда')}</button>
      </div>}
     </>}
    </>}
  </div>}
 </details>;
}
