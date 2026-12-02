import {type Lang,type Row,date,shiftDate} from './shared';
import {cashText,validMoney,validTotals} from './CashDayValues';

const observedStatuses=['reported','missing','voided'];
function usable(report:Row){
 const v=report.comparison,days=report.total_days,shift=7*Math.ceil(days/7);
 if(v?.method!=='paired_weekdays_v1'||v.shift_days!==shift||v.previous_date_from!==shiftDate(report.date_from,-shift)||v.previous_date_to!==shiftDate(report.date_to,-shift)||
    !Number.isInteger(v.matched_days)||v.matched_days<0||v.matched_days>days||!Array.isArray(v.pairs)||v.pairs.length!==days)return false;
 if(!v.pairs.every((p:Row,i:number)=>p.current_date===shiftDate(report.date_from,i)&&p.previous_date===shiftDate(report.date_from,i-shift)&&
    observedStatuses.includes(p.current_status)&&observedStatuses.includes(p.previous_status)&&
    (p.status==='uncovered'?p.current_status!=='reported'||p.previous_status!=='reported':
      ['paired','different_source','different_report_type'].includes(p.status)&&p.previous_status==='reported'&&p.current_status==='reported'))||
    v.matched_days!==v.pairs.filter((p:Row)=>p.status==='paired').length)return false;
 if(!v.matched_days)return v.current_totals===null&&v.previous_totals===null&&v.change===null;
 const c=v.current_totals,p=v.previous_totals,d=v.change;
 return validTotals(c)&&validTotals(p)&&d&&Number.isSafeInteger(d.sale_receipt_count)&&d.sale_receipt_count===c.sale_receipt_count-p.sale_receipt_count&&
  ['net_turnover_kzt','sales_amount_kzt','refund_amount_kzt'].every(k=>validMoney(d[k],true))&&
  (c.sale_receipt_count&&p.sale_receipt_count?validMoney(d.average_sale_receipt_kzt,true):d.average_sale_receipt_kzt===null);
}
export default function CashDayComparison({report,lang}:{report:Row;lang:Lang}){
 const w=cashText(lang),v=report.comparison;
 if(!usable(report))return <p role="alert">{w('Күндер жұбын салыстыруды тексеру мүмкін болмады.','Не удалось подтвердить сравнение по парам дат.')}</p>;
 const status=(s:string)=>s==='voided'?w('Күші жойылған','Аннулирована'):s==='missing'?w('Есеп жоқ','Нет сводки'):w('Есеп бар','Есть сводка');
 const rows=[
  ['net_turnover_kzt',w('Қайтарымнан кейінгі айналым, ₸','Оборот после возвратов, ₸')],
  ['sale_receipt_count',w('Сату чектері, дана','Чеки продаж, шт.')],
  ['average_sale_receipt_kzt',w('Орташа сату чегі, ₸','Средний чек продажи, ₸')],
  ['sales_amount_kzt',w('Қайтарымға дейінгі сатылым, ₸','Продажи до возвратов, ₸')],
  ['refund_amount_kzt',w('Ақшалай қайтарым, ₸','Денежные возвраты, ₸')],
 ];
 const reason=(p:Row)=>p.status==='paired'?w('Есепке алынды','Учтена'):p.status==='different_report_type'?w('Бастапқы есеп түрі басқа','Разные типы первичного отчёта'):p.status==='different_source'?w('Дерек көзі немесе есеп контексті басқа','Разный источник или контекст учёта'):w('Толық жұп жоқ','Нет двух действующих сводок');
 const display=(x:string|number|null,signed=false)=>x===null?w('Анықталмайды','Не определён'):signed&&!String(x).startsWith('-')&&/[1-9]/.test(String(x))?'+'+x:String(x);
 return <section data-testid="cash-day-comparison" className="cash-period">
  <h3>{w('Салыстыруға жарамды күндер','Сопоставимые дни')}</h3>
  <p><strong>{w(`${report.total_days} жұптың ${v.matched_days} жұбы алынды.`,`В сравнение вошли ${v.matched_days} из ${report.total_days} пар дат.`)}</strong> {w(`Әр күн ${v.shift_days} күн бұрынғы сол апта күнімен салыстырылады.`,`Каждый день сравнивается с тем же днём недели ${v.shift_days} дн. назад.`)}</p>
  <p>{w('Жұп үшін екі күнде де осы филиалдың барлық кассасын қамтитын, бір дерек көзінен және бір типті бастапқы есептен алынған KZT сводкасы керек.','В обе даты нужен действующий отчёт в тенге по всем кассам этой точки, с тем же источником и типом первичного документа.')}</p>
  {v.matched_days>0?<><div className="cash-table" tabIndex={0} role="region" aria-label={w('Кассаның жұптық салыстыруы','Показатели по парам дат')}><table data-testid="cash-weekday-values"><thead><tr><th>{w('Көрсеткіш','Показатель')}</th><th>{date(v.previous_date_from)} – {date(v.previous_date_to)}</th><th>{date(report.date_from)} – {date(report.date_to)}</th><th>{w('Өзгеріс','Изменение')}</th></tr></thead><tbody>
   {rows.map(([key,label])=><tr key={key} data-metric={key}><th scope="row">{label}</th><td>{display(v.previous_totals[key])}</td><td>{display(v.current_totals[key])}</td><td>{display(v.change[key],true)}</td></tr>)}
  </tbody></table></div><p>{w('Орташа чек — жұпқа кірген күндердің қайтарымға дейінгі сатылымын сол күндердегі сату чектері санына бөлу нәтижесі. Айырма дөңгелектеуге дейін есептелді.','Средний чек — продажи до возвратов, делённые на число чеков за все учтённые дни. Разница средних рассчитана до округления.')}</p></>:<p>{w('Салыстыруға жарамды жұптар жоқ. Өзгеріс белгісіз.','Нет сопоставимых пар. Изменение за период неизвестно.')}</p>}
  {v.matched_days<report.total_days&&<p>{w('Салыстырудан тыс қалған күндер','Даты выбранного периода вне сравнения')} · {v.pairs.filter((p:Row)=>p.status!=='paired').slice(0,3).map((p:Row)=>date(p.current_date)).join(', ')}{report.total_days-v.matched_days>3&&` +${report.total_days-v.matched_days-3}`}</p>}
  <details><summary>{w('Күн жұптары және есепке алынбау себептері','Пары дат и причины исключения')}</summary><div className="cash-table"><table data-testid="cash-weekday-pairs"><thead><tr><th>{w('Алдыңғы күн','День предыдущего периода')}</th><th>{w('Таңдалған күн','Выбранный день')}</th><th>{w('Нәтиже','Результат')}</th></tr></thead><tbody>
   {v.pairs.map((p:Row)=><tr key={p.current_date}><td>{date(p.previous_date)} · {status(p.previous_status)}</td><td>{date(p.current_date)} · {status(p.current_status)}</td><td>{reason(p)}</td></tr>)}
  </tbody></table></div></details>
 </section>;
}
