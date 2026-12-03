import {useState} from 'react';
import {date,fmt,name,shiftDate,type Context,type Row} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';

const limit=25;
const whole=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0;

function checked(report:Row|null,c:Context,from:string,to:string,cursor:number){
 if(!report||report.branch_id!==c.branch||report.date_from!==from||report.date_to!==to||!matchesWorkspaceSource(report,c)
    ||report.cursor!==cursor||report.limit!==limit||!whole(report.total_meals)||!Array.isArray(report.meals)
    ||report.meals.length!==Math.max(0,Math.min(limit,report.total_meals-cursor))
    ||report.next_cursor!==(cursor+limit<report.total_meals?cursor+limit:null))return false;
 const cv=report.coverage,t=report.totals;
 const span=(Date.parse(to)-Date.parse(from))/86400000+1;
 if(!cv||!t||span<1||span>93||cv.calendar_days!==span
    ||!['closed_service_days','closed_without_service_days','draft_days','missing_days','excluded_closed_days','distinct_stockout_days'].every(k=>whole(cv[k]))
    ||cv.closed_service_days+cv.closed_without_service_days+cv.draft_days+cv.missing_days+cv.excluded_closed_days!==span
    ||cv.distinct_stockout_days>cv.closed_service_days||!whole(t.cases)||!whole(t.counted_cases)||!whole(t.unknown_cases)
    ||!whole(t.zero_cases)||t.zero_cases>t.counted_cases
    ||t.cases!==t.counted_cases+t.unknown_cases||cv.distinct_stockout_days>t.cases||report.total_meals>t.cases
    ||(t.counted_cases===0?t.unserved_from_counted!==null:!whole(t.unserved_from_counted)
      ||t.unserved_from_counted<t.counted_cases-t.zero_cases
      ||t.unserved_from_counted>(t.counted_cases-t.zero_cases)*1_000_000_000))return false;
 let listed=0,known=0,zeros=0,subtotal=0;
 const mealIds=new Set<string>(),days=new Set<string>();
 for(const row of report.meals){
  if(!row||typeof row.meal_id!=='string'||!row.meal_id||mealIds.has(row.meal_id)||!Array.isArray(row.observations)
     ||!row.observations.length||row.stockout_days!==row.observations.length||row.stockout_days>cv.distinct_stockout_days)return false;
  mealIds.add(row.meal_id);
  const dates=new Set<string>();
  let counted=0,zeroCases=0,sum=0;
  for(const obs of row.observations){
   const d=obs?.business_date,q=obs?.unserved_portions;
   if(typeof d!=='string'||shiftDate(d,0)!==d||d<from||d>to||dates.has(d)||!whole(obs.closure_version)||obs.closure_version<1
      ||(q!==null&&(!whole(q)||q>1_000_000_000)))return false;
   dates.add(d);days.add(d);
   if(q!==null){counted++;sum+=q;if(q===0)zeroCases++}
  }
  if(counted!==row.counted_cases||row.zero_cases!==zeroCases||row.unknown_cases!==dates.size-counted||row.unserved_from_counted!==(counted?sum:null))return false;
  listed+=dates.size;known+=counted;zeros+=zeroCases;subtotal+=sum;
 }
 if(!cursor&&report.meals.length===report.total_meals){
  return t.cases===listed&&t.counted_cases===known&&t.zero_cases===zeros&&days.size===cv.distinct_stockout_days&&t.unserved_from_counted===(known?subtotal:null);
 }
 return listed<=t.cases&&known<=t.counted_cases&&zeros<=t.zero_cases&&known-zeros<=t.counted_cases-t.zero_cases
    &&listed-known<=t.unknown_cases&&subtotal<=(t.unserved_from_counted??0)&&days.size<=cv.distinct_stockout_days;
}

export default function UnservedReport({context:c,from,to}:{context:Context;from:string;to:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [open,setOpen]=useState(false),[cursor,setCursor]=useState(0),[attempt,retry]=useState(0);
 const params=new URLSearchParams({branch_id:c.branch,date_from:from,date_to:to,cursor:String(cursor),limit:String(limit)});
 const state=useWorkdayData(c,open?'/kitchen-losses/unserved?'+params:null,attempt);
 const r=checked(state.data,c,from,to,cursor)?state.data:null;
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
