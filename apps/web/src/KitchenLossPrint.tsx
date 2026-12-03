import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Printer} from 'lucide-react';
import {BRAND} from './Logo';
import {type Context,type Lang,type Row,date,name} from './shared';
import {wasteReasons} from './KitchenAccounting';
import './kitchen-loss-print.css';

type Snapshot={report:Row;branchName:string;lang:Lang};
let printOwner:string|null=null;
const quantities=[
 ['opening_portions','Басында','На начало'],['prepared_portions','Дайындалды','Приготовлено'],
 ['sold_portions','Сатылды','Продано'],['leftover_portions','Соңында','На конец'],
 ['waste_portions','Есептен шығарылды','Списано'],['staff_portions','Қызметкерлер тамағы','Питание персонала'],
 ['other_out_portions','Басқа шығыс','Прочий расход'],
] as const;
const eligibleReport=(report:Row|null,branch:string)=>Boolean(report&&String(report.branch_id)===branch&&
 typeof report.date_from==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(report.date_from)&&
 typeof report.date_to==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(report.date_to)&&
 report.coverage&&Array.isArray(report.meals)&&Array.isArray(report.reasons)&&Array.isArray(report.issues));

/** A frozen copy of the visible read report. Printing makes no API request. */
export default function KitchenLossPrint({report,context:c,loading=false}:{report:Row|null;context:Context;loading?:boolean}){
 const id=useId(),mounted=useRef(false),pending=useRef(false),close=useRef<()=>void>(()=>{});
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[failed,setFailed]=useState(false);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const eligible=!loading&&['admin','manager','analyst'].includes(c.user.role)&&eligibleReport(report,c.branch);
 useEffect(()=>{mounted.current=true;return()=>{
  mounted.current=false;pending.current=false;
  if(printOwner===id){printOwner=null;document.body.classList.remove('kitchen-loss-print-active')}
 }},[id]);
 useEffect(()=>{
  if(!snapshot)return;
  let finished=false,firstFrame=0,secondFrame=0;
  document.body.classList.add('kitchen-loss-print-active');
  const finish=()=>{
   if(finished)return;finished=true;pending.current=false;
   if(printOwner===id){printOwner=null;document.body.classList.remove('kitchen-loss-print-active')}
   if(mounted.current)setSnapshot(null);
  };
  close.current=finish;window.addEventListener('afterprint',finish);
  firstFrame=requestAnimationFrame(()=>{secondFrame=requestAnimationFrame(()=>{
   if(finished||!mounted.current)return;
   // Retain the committed portal until afterprint, including asynchronous print dialogs.
   try{window.print()}catch{if(mounted.current)setFailed(true);finish()}
  })});
  return()=>{cancelAnimationFrame(firstFrame);cancelAnimationFrame(secondFrame);window.removeEventListener('afterprint',finish);if(close.current===finish)close.current=()=>{};finish()};
 },[snapshot,id]);
 function print(){
  if(!eligible||pending.current||printOwner!==null)return;
  pending.current=true;printOwner=id;setFailed(false);
  try{setSnapshot({report:JSON.parse(JSON.stringify(report)),branchName:c.branchName||c.branch,lang:c.lang})}
  catch{pending.current=false;if(printOwner===id)printOwner=null;setFailed(true)}
 }
 return <div className="kitchen-loss-print-action">
  <button type="button" className="button secondary" disabled={!eligible||!!snapshot} onClick={print}><Printer size={17} aria-hidden="true"/>{w('Асүй есебін басып шығару','Распечатать отчёт кухни')}</button>
  {snapshot&&<div className="kitchen-loss-print-prepared"><p role="status">{w('Баспа көшірмесі дайын. Ол таңдалған кезеңді, деректерді және тілді сақтайды.','Печатная копия подготовлена. В ней сохранены выбранный период, данные и язык.')}</p><button type="button" className="text-button" onClick={()=>close.current()}>{w('Баспа көшірмесін жабу','Закрыть печатную копию')}</button></div>}
  {failed&&<p className="alert warning" role="alert">{w('Басып шығару терезесін ашу мүмкін болмады. Қайта көріңіз.','Не удалось открыть окно печати. Попробуйте ещё раз.')}</p>}
  {snapshot&&createPortal(<KitchenLossSheet snapshot={snapshot}/>,document.body)}
 </div>;
}

function KitchenLossSheet({snapshot}:{snapshot:Snapshot}){
 const {report,branchName,lang}=snapshot,kk=lang==='kk',w=(k:string,r:string)=>kk?k:r;
 const number=(value:unknown,digits=0)=>typeof value==='number'&&Number.isFinite(value)&&value>=0
  ?new Intl.NumberFormat(kk?'kk-KZ':'ru-RU',{maximumFractionDigits:digits}).format(value):'—';
 const coverage=report.coverage||{},totals=report.totals,meals:Row[]=report.meals;
 const source=report.data_origin||'—',mode=report.usage_mode||'—';
 const issueName=(code:string)=>code==='KITCHEN_FINALIZATION_INVALID'?w('Күннің аяқталуын растау жарамсыз','Подтверждение завершения дня недействительно'):
  code==='KITCHEN_SALES_CHANGED'?w('Сатылым өзгерген','Продажи изменились'):
  code==='DATA_ORIGIN_MISMATCH'?w('Дерек көзі сәйкес емес','Не совпадает происхождение данных'):
  w('Асүй өлшемдерін тексеру қажет','Нужна проверка измерений кухни');
 return <article className="kitchen-loss-print-root" data-testid="kitchen-loss-print-sheet" aria-label={w('Асүй есебінің баспа нұсқасы','Печатный отчёт кухни')}>
  <header className="kitchen-loss-print-heading"><span>{BRAND}</span><h1>{w('Асүйдегі шығын есебі','Отчёт о потерях на кухне')}</h1><p>{w('Жабылған күндердегі өлшенген дайын тағам порциялары','Измеренные порции готовых блюд из закрытых дней')}</p></header>
  <dl className="kitchen-loss-print-meta"><div><dt>{w('Бөлімше','Филиал')}</dt><dd>{branchName} · {report.branch_id}</dd></div><div><dt>{w('Кезең, қоса алғанда','Период, включительно')}</dt><dd>{date(report.date_from)} — {date(report.date_to)}</dd></div><div><dt>{w('Дерек көзі / режим','Источник / режим')}</dt><dd>{source} / {mode}</dd></div></dl>
  <section className="kitchen-loss-print-notices">
   {source==='SYNTHETIC'&&<p><strong>SYNTHETIC.</strong> {w('Жасанды оқу деректері. Күндер бастапқы сценарийден алынған.','Синтетические учебные данные. Даты сохранены из исходного сценария.')}</p>}
   {mode==='TEST'&&<p><strong>TEST.</strong> {w('Жасанды тексеру; нақты мекеменің нәтижесі емес.','Искусственная проверка; не результат работы реального заведения.')}</p>}
   <p>{w('Тек өлшенген, сәйкес жазбалар қорытындыға кіреді. «—» — белгісіз мән; 0 — өлшенген нөл. Қамтылмаған күндер мен тағамдар нөлдік шығын болып саналмайды.','В итог входят только измеренные согласованные записи. «—» означает неизвестное значение; 0 — измеренный ноль. Неучтённые дни и блюда не считаются днями без потерь.')}</p>
  </section>
  <section className="kitchen-loss-print-coverage"><h2>{w('Есептің толықтығы','Полнота учёта')}</h2>
   <p>{w('Жабылған күндер','Закрыто дней')}: <strong>{number(coverage.closed_days)} / {number(coverage.calendar_days)}</strong> · {w('Жоба','Черновиков')}: {number(coverage.draft_days)} · {w('Жазбасыз күндер','Без записи')}: {number(coverage.missing_days)} · {w('Қызмет көрсетілмеген күндер','Закрытых дней без обслуживания')}: {number(coverage.closed_without_service_days)}.</p>
   <p>{w('Өлшенген тағам-күндер','Измерено сочетаний «блюдо × день»')}: <strong>{number(coverage.measured_meal_days)} / {number(coverage.offered_meal_days)}</strong> · {w('Өлшенбеген','Не измерено')}: {number(coverage.unmeasured_meal_days)} · <strong>{w('Сәйкессіздікке байланысты есепке кірмеген','Исключено из-за расхождений')}: {number(coverage.excluded_meal_days)}</strong>.</p>
  </section>
  <section className="kitchen-loss-print-totals"><h2>{w('Өлшенген порциялар қорытындысы','Итоги измеренных порций')}</h2><dl>{quantities.map(([field,k,r])=><div key={field}><dt>{w(k,r)}</dt><dd>{number(totals?.[field])}</dd></div>)}<div><dt>{w('100 сатылымға есептен шығару','Списано на 100 продаж')}</dt><dd>{number(report.waste_per_100_sold,2)}</dd></div></dl>
   <p>{w('Бастапқы және соңғы қалдықтарды қоса, барлық қорытынды өлшенген «тағам × күн» жолдары бойынша қосылған.','Все итоги, включая начальные и конечные остатки, — суммы по измеренным строкам «блюдо × день».')}</p>
   {!totals&&<p>{w('Бұл кезеңде есепке кіретін толық өлшем жоқ. Шығын мөлшері белгісіз.','В этом периоде нет полных измерений, включённых в отчёт. Размер потерь неизвестен.')}</p>}
  </section>
  <section className="kitchen-loss-print-reasons"><h2>{w('Есептен шығару себептері','Причины списаний')}</h2>
   {report.days?.some((day:Row)=>Array.isArray(day.reasons)&&day.reasons.length>1)&&<p>{w('Бір тағам бір күнде бірнеше себеппен есептен шығарылуы мүмкін. Әр порция тек бір себепке кіреді.','Одно блюдо за день может встречаться в нескольких причинах. Каждая списанная порция учтена один раз.')}</p>}
   {report.reasons.length?<table className="kitchen-loss-print-reason-table"><thead><tr><th scope="col">{w('Себебі','Причина')}</th><th scope="col">{w('Порция','Порций')}</th><th scope="col">{w('Тағам-күн','Сочетаний «блюдо × день»')}</th></tr></thead><tbody>{report.reasons.map((row:Row)=><tr key={row.code}><th scope="row">{wasteReasons[row.code]?.[kk?0:1]||w('Белгісіз себеп','Неизвестная причина')}</th><td>{number(row.portions)}</td><td>{number(row.meal_days)}</td></tr>)}</tbody></table>:<p>{totals?w('Өлшенген жолдарда есептен шығару жоқ.','В измеренных строках списаний нет.'):w('Себептер бойынша өлшенген дерек жоқ.','Измеренных данных по причинам нет.')}</p>}
  </section>
  <section className="kitchen-loss-print-meals"><h2>{w('Барлық тағамдар, порция','Все блюда, порции')}</h2>
   {meals.length?<table className="kitchen-loss-print-meal-table"><thead><tr><th scope="col">{w('Тағам және өлшеу толықтығы','Блюдо и полнота измерений')}</th>{quantities.map(([field,k,r])=><th scope="col" key={field}>{w(k,r)}</th>)}</tr></thead><tbody>{meals.map((row:Row)=><tr key={row.meal_id}><th scope="row"><strong>{name(row.meal_name||row.meal_id)}</strong><span>{w('Код','Код')}: {row.meal_id}</span><small>{w('Күндер: өлшенген','Дни: измерено')} {number(row.measured_days)} · {w('өлшенбеген','не измерено')} {number(row.unmeasured_days)} · {w('есепке кірмеген','исключено')} {number(row.excluded_days)}</small></th>{quantities.map(([field])=><td key={field}>{number(row.totals?.[field])}</td>)}</tr>)}</tbody></table>:<p>{w('Бұл кезеңде тағам жазбалары жоқ.','За этот период нет записей по блюдам.')}</p>}
  </section>
  {Number(report.issue_count)>0&&<section className="kitchen-loss-print-issues"><h2>{w('Есепке кірмеген өлшемдерді тексеру','Проверка исключённых измерений')}</h2><p>{w('Сәйкессіздік саны','Всего расхождений')}: {number(report.issue_count)}. {w('Олар қорытындыға кірмейді; тиісті күнді қайта тексеріп жабыңыз.','Они не включены в итог; перепроверьте и повторно закройте соответствующий день.')}</p><ul>{report.issues.map((issue:Row,index:number)=><li key={index}>{date(issue.business_date)} · {w('Тағам','Блюдо')} {issue.meal_id} · {issueName(issue.code)}</li>)}</ul>{report.issue_count>report.issues.length&&<p>{w('API қайтарған тізім шектеулі. Толық кезеңді қысқа аралықтармен тексеріңіз.','Список, возвращённый API, ограничен. Проверьте период более короткими интервалами.')} {w('Көрсетілді','Показано')}: {report.issues.length} / {number(report.issue_count)}.</p>}</section>}
  <footer className="kitchen-loss-print-footer"><p>{w('Порциялар салмаққа немесе ақшалай шығынға айналдырылмайды. Қызметкерлер тамағы мен басқа шығыс есептен шығаруға қосылмайды.','Порции не переводятся в вес или денежную оценку. Питание персонала и прочий расход не включены в списания.')}</p><p>{w('Бұл — жүктелген есептің көшірмесі; деректер қайта тексерілмейді. Тағам атаулары көшірме дайындалғандағы ағымдағы мәзірден алынған. Басып шығару сатылым мен қойманы өзгертпейді.','Это копия загруженного отчёта; данные повторно не проверяются. Названия блюд взяты из текущего меню на момент подготовки копии. Печать не изменяет продажи и склад.')}</p></footer>
 </article>;
}
