import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Printer} from 'lucide-react';
import {BRAND} from './Logo';
import {type Context,type Lang,type Row,date,name} from './shared';
import {acquirePrintSlot,releasePrintSlot} from './printSlot';
import './production-print.css';
import './picklist-print.css';

type Snapshot={report:Row;branchName:string;lang:Lang;zone:string;workingVersion?:number};
const qty=(value:string,unit:string)=>value.replace('.',',')+' '+(unit==='kg'?'кг':'л');

/** Receives only the validated, complete report; screen filters and local checkmarks are not stock facts. */
export default function PicklistPrint({report,context:c,workingVersion}:{report:Row;context:Context;workingVersion?:number}){
 const id=useId(),pending=useRef(false),mounted=useRef(false),close=useRef<()=>void>(()=>{});
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[failed,setFailed]=useState(false),[busy,setBusy]=useState(false);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;pending.current=false;
  if(releasePrintSlot(id))document.body.classList.remove('production-print-active');
 }},[id]);
 useEffect(()=>{
  if(!snapshot)return;
  let done=false,frame=0,nextFrame=0;
  document.body.classList.add('production-print-active');
  const finish=()=>{
   if(done)return;done=true;pending.current=false;
   if(releasePrintSlot(id))document.body.classList.remove('production-print-active');
   if(mounted.current)setSnapshot(null);
  };
  close.current=finish;window.addEventListener('afterprint',finish);
  frame=requestAnimationFrame(()=>{nextFrame=requestAnimationFrame(()=>{
   if(done||!mounted.current)return;
   try{window.print()}catch{if(mounted.current)setFailed(true);finish()}
  })});
  return()=>{cancelAnimationFrame(frame);cancelAnimationFrame(nextFrame);window.removeEventListener('afterprint',finish);
   if(close.current===finish)close.current=()=>{};finish();
  };
 },[snapshot,id]);
 function print(){
  if(pending.current)return;
  if(!acquirePrintSlot(id)){setBusy(true);return}
  pending.current=true;setBusy(false);setFailed(false);
  try{
   const zone=c.dataContext?.timezone||'UTC';
   // An invalid zone cannot silently relabel the server's timestamp.
   new Intl.DateTimeFormat('en',{timeZone:zone}).format(new Date(report.checked_at));
   setSnapshot({report:JSON.parse(JSON.stringify(report)),branchName:c.branchName||c.branch,lang:c.lang,zone,workingVersion});
  }catch{pending.current=false;releasePrintSlot(id);setFailed(true)}
 }
 return <div className="production-print-action picklist-print-action">
  <button type="button" className="button secondary" disabled={!!snapshot} onClick={print}><Printer size={17} aria-hidden="true"/>{w('Іріктеу парағын басып шығару','Распечатать лист отбора')}</button>
  <p className="production-help">{w('Баспаға барлық партия мен тапшылық кіреді. Экрандағы белгілер көшірілмейді.','В печать попадут все партии и дефицит. Экранные отметки не переносятся.')}</p>
  {busy&&<p role="status">{w('Алдымен басқа баспа көшірмесін жабыңыз.','Сначала закройте другую подготовленную печатную копию.')}</p>}
  {snapshot&&<div className="production-print-prepared"><p role="status">{w('Тексерілген қалдықтың баспа көшірмесі дайын.','Печатная копия проверенного среза подготовлена.')}</p><button type="button" className="text-button" onClick={()=>close.current()}>{w('Баспа көшірмесін жабу','Закрыть печатную копию')}</button></div>}
  {failed&&<p role="alert" className="alert warning">{w('Баспа көшірмесін дайындау мүмкін болмады. Қайта көріңіз.','Не удалось подготовить печать. Попробуйте ещё раз.')}</p>}
  {snapshot&&createPortal(<Sheet snapshot={snapshot}/>,document.body)}
 </div>;
}

function Sheet({snapshot}:{snapshot:Snapshot}){
 const {report:r,branchName,lang,zone,workingVersion}=snapshot,w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const checked=new Date(r.checked_at).toLocaleString(lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone});
 return <article className="production-print-root picklist-print-sheet" data-testid="picklist-print-sheet" aria-label={w('Іріктеу парағының баспа нұсқасы','Печатный лист отбора')}>
  <header className="production-print-heading"><span>{BRAND}</span><p>{w('Қоймадан асүйге','Со склада на кухню')}</p><h1>{w('Шикізатты іріктеу парағы','Лист отбора сырья')}</h1></header>
  <dl className="production-print-meta"><div><dt>{w('Бөлімше','Филиал')}</dt><dd>{branchName} · {r.branch_id}</dd></div>
   <div><dt>{w('Жоспар күні','Дата плана')}</dt><dd>{date(r.target_date)}</dd></div>
   <div><dt>{w('Дайындау нұсқасы','Вариант приготовления')}</dt><dd>{r.name||r.plan_id}{workingVersion!==undefined?' · v'+workingVersion:''}</dd></div>
   <div><dt>{w('Тексерілген уақыт','Проверено')}</dt><dd>{checked} · {zone}</dd></div>
   <div><dt>{w('Дерек көзі / режим','Источник / режим')}</dt><dd>{r.data_origin} / {r.usage_mode}</dd></div></dl>
  <div className="production-print-notices">
   {r.data_origin==='SYNTHETIC'&&<p><strong>SYNTHETIC.</strong> {w('Жасанды оқу деректері.','Синтетические учебные данные.')}</p>}
   {r.usage_mode==='TEST'&&<p><strong>TEST.</strong> {w('Сынақ режимі.','Тестовый режим.')}</p>}
   <p><strong>{r.status==='shortage'?w('Шикізат толық жетпейді.','Сырья не хватает.'):w('Тіркелген қор жеткілікті.','Учтённого сырья хватает.')}</strong>{' '}
    {w('Мерзімі ерте аяқталатын партияны бірінші алыңыз. Жаңа қозғалыстан кейін қалдықты қайта тексеріңіз.','Берите партии с ближайшим сроком первыми. После нового движения перепроверьте остатки.')}</p>
   <p>{w('Бұл барлық партиялардың тексерілген көшірмесі. Бос шаршы — қағазға қолмен белгі қою орны.','Это полная копия проверенного подбора. Пустой квадрат предназначен для ручной отметки на бумаге.')}</p>
  </div>
  <table className="production-print-table picklist-print-totals"><thead><tr>{[w('Шикізат / код','Ингредиент / код'),w('Қажет','Нужно'),w('Қор','Остаток'),w('Іріктеу','К отбору'),w('Жетіспейді','Не хватает')].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
   <tbody>{r.rows.map((row:Row)=><tr key={row.ingredient_id}><th scope="row">{name(row.ingredient_name||row.ingredient_id)}<small>{row.ingredient_id}</small></th>
    {[row.gross_required,row.available_qty,row.pick_qty,row.short_qty].map((value:string,i:number)=><td key={i}>{qty(value,row.unit)}</td>)}</tr>)}</tbody></table>
  <h2>{w('Партияларды алу реті','Порядок отбора партий')}</h2>
  <table className="production-print-table picklist-print-lots"><thead><tr>{[w('Белгі','Отметка'),w('Шикізат / код','Ингредиент / код'),w('Партия / мерзім','Партия / срок'),w('Алу','Взять'),w('Партия қалдығы','В партии')].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
   <tbody>{r.rows.flatMap((row:Row)=>row.lots.length?row.lots.map((lot:Row)=><tr key={JSON.stringify([row.ingredient_id,lot.lot_id])}>
    <td><span className="picklist-paper-check" aria-label={w('Белгі қойылмаған','Не отмечено')}/></td><th scope="row">{name(row.ingredient_name||row.ingredient_id)}<small>{row.ingredient_id}</small></th>
    <td>{lot.lot_id}<small>{date(lot.expiry_date)}</small></td><td>{qty(lot.pick_qty,row.unit)}</td><td>{qty(lot.on_hand_qty,row.unit)}</td></tr>):
    [<tr key={row.ingredient_id}><td>—</td><th scope="row">{name(row.ingredient_name||row.ingredient_id)}<small>{row.ingredient_id}</small></th><td colSpan={3}>{w('Жарамды партия жоқ','Пригодных партий нет')}</td></tr>])}</tbody></table>
  <section className="picklist-print-meals"><h2>{w('Жоспардағы тағамдар','Блюда плана')}</h2><ul>{r.meals.map((meal:Row)=><li key={meal.meal_id}>{name(meal.meal_name||meal.meal_id)} [{meal.meal_id}] — {meal.portions} {w('порция','порц.')} · {w('рецепт','рецепт')} {meal.recipe_version}</li>)}</ul></section>
  <footer className="production-print-footer"><p><strong>{w('Басып шығару қорды резервтемейді және есептен шығармайды.','Печать не резервирует и не списывает склад.')}</strong>{' '}{w('Іс жүзіндегі қозғалысты бөлек тіркеңіз.','Фактическое движение зарегистрируйте отдельно.')}</p>
   <p>{w('Жоспар ID','ID плана')}: {r.plan_id}<br/>{w('Қойма журналы','Складской журнал')}: {r.source.ledger_id} · v{r.source.journal_version} · {w('соңғы қозғалыс','последнее движение')} №{r.source.through_sequence}<br/>{w('Дерек кесіндісі','Отпечаток среза')}: {r.source.fingerprint}</p></footer>
 </article>;
}
