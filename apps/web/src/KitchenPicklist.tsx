import {useEffect,useState} from 'react';
import {type Context,type Row,date,name} from './shared';
import {useWorkdayData} from './workdayData';
import './kitchen-picklist.css';

const reasons:Record<string,[string,string]>={
 outside_business_day:['Партияларды тек бөлімшенің ағымдағы жұмыс күнінде таңдауға болады.','Подбор доступен в рабочую дату плана. В другой день остатки могут отличаться.'],
 day_closed:['Ауысым жабылған.','Смена закрыта.'],
 plan_changed:['Жоспардың бастапқы деректері өзгерген. Жаңартып, жаңа нұсқаны сақтаңыз.','Основание плана изменилось. Обновите прогноз и сохраните новый вариант.'],
 working_plan_changed:['Жұмыс нұсқасы өзгерген. Қалдықтарды жаңартыңыз.','Рабочий вариант изменился. Обновите остатки.'],
 recipes_unverified:['Әр тағам үшін осы күнге жарамды толық рецептті тексеріп, белсендіріңіз.','Проверьте и активируйте на эту дату полный рецепт каждого запланированного блюда.'],
 quantity_unsupported:['Таңдалған порцияларға шикізат мөлшері қойма есебінің шегінен асады. Порция мен рецепт мөлшерін тексеріңіз.','Количество сырья выходит за пределы складского учёта. Проверьте порции и расход на порцию.'],
 journal_missing:['Алдымен саналған қалдық бойынша қойма журналын ашыңыз.','Откройте складской журнал по пересчитанным остаткам.'],
 journal_outside_cutoff:['Қойма журналындағы соңғы күн жоспар күніне сәйкес келмейді.','Даты журнала выходят за границы проверяемой смены. Проверьте дату начала и последние операции.'],
 opening_changed:['Қойма журналының бастапқы деректері өзгерген. Қалдықты қайта салыстырыңыз.','Основание складского журнала изменилось. Сверьте остатки с пересчётом.'],
 count_missing:['Жоспар күнінің басына саналған қалдық жоқ.','Нет пересчёта на начало дня плана.'],
 count_mismatch:['Күн басында саналған партиялар қойма журналымен сәйкес келмейді.','Пересчёт и журнал на начало дня расходятся. Откройте сверку на складе.'],
 ingredients_uncounted:['Кей өнімдердің бастапқы қалдығы белгісіз. Олардың қалдығын санаңыз.','У некоторых ингредиентов неизвестен начальный остаток. Пересчитайте их, включая нулевые остатки.'],
 usage_already_posted:['Жоспардағы тағамдарға шығыс тіркелген. Оның қай порцияларға қатысты екенін қойма журналынан тексеріңіз.','Расход по блюдам плана уже проведён. В журнале проверьте, какие порции приготовили. Повторный отбор не рассчитан.'],
};
const qty=(v:string)=>v.replace('.',',');
const daypattern=/^\d{4}-\d{2}-\d{2}$/;
const amount=(v:unknown)=>typeof v==='string'&&/^\d+(?:\.\d{1,9})?$/.test(v);

function validRows(report:Row){
 return Array.isArray(report.rows)&&report.rows.length>0&&Array.isArray(report.meals)&&report.source&&
  /^[0-9a-f]{64}$/.test(report.source.fingerprint)&&Number.isInteger(report.source.journal_version)&&Number.isInteger(report.source.through_sequence)&&
  report.rows.every((r:Row)=>r&&r.ingredient_id&&['kg','L'].includes(r.unit)&&[r.gross_required,r.pick_qty,r.short_qty,r.available_qty].every(amount)&&
   Array.isArray(r.lots)&&r.lots.every((l:Row)=>l?.lot_id&&daypattern.test(l.expiry_date)&&l.expiry_date>=report.target_date&&[l.pick_qty,l.on_hand_qty].every(amount)));
}

function PicklistRead({c,id,day,revision,workingVersion}:{c:Context;id:string;day:string;revision:number;workingVersion?:number}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const params=new URLSearchParams({branch_id:c.branch});
 if(workingVersion)params.set('working_version',String(workingVersion));
 const read=useWorkdayData(c,'/production-plans/'+encodeURIComponent(id)+'/picklist?'+params,revision),r=read.data;
 if(read.loading)return <p role="status">{c.t('loading')}</p>;
 if(read.error||!r||r.plan_id!==id||r.target_date!==day||r.branch_id!==c.branch||
    r.data_origin!==c.dataContext?.data_origin||r.usage_mode!==c.dataContext?.usage_mode||
    !['ready','shortage','empty','unavailable'].includes(r.status)||(['ready','shortage'].includes(r.status)&&!validRows(r)))
  return <p className="alert warning" role="status">{w('Расталған қойма деректері жүктелмеді.','Не удалось подтвердить данные склада.')}</p>;
 const valid=r.status==='ready'||r.status==='shortage';
 const stockTask:Record<string,string>={recipes_unverified:'recipes',journal_missing:'balance',opening_changed:'reconciliation',
  ingredients_uncounted:'reconciliation',count_missing:'reconciliation',count_mismatch:'reconciliation',usage_already_posted:'history',journal_outside_cutoff:'history'};
 return <div className="picklist-result" data-status={r.status}>
  <p><strong>{r.name}</strong> · {date(day)} · {r.data_origin} / {r.usage_mode}</p>
  {r.status==='empty'&&<p role="status">{w('Таңдалған порция саны нөл. Шикізат қажет емес.','В плане ноль порций. Сырьё не требуется.')}</p>}
  {r.status==='unavailable'&&<div className="alert warning" role="status"><div><strong>{w('Партияны таңдау мүмкін емес','Подбор партий недоступен')}</strong><p>{w(...(reasons[r.reason]??['Деректерді тексеріңіз.','Проверьте исходные данные.']))}</p>
   {Array.isArray(r.missing_ingredients)&&<ul>{r.missing_ingredients.map((i:Row)=><li key={i.ingredient_id}>{name(i.ingredient_name||i.ingredient_id)}</li>)}</ul>}
   {Array.isArray(r.missing_meals)&&<ul>{r.missing_meals.map((m:Row)=><li key={m.meal_id}>{name(m.meal_name||m.meal_id)}</li>)}</ul>}
   {stockTask[r.reason]&&<button type="button" className="text-button" onClick={()=>c.go('/inventory?task='+stockTask[r.reason])}>{w('Қоймадан тексеру','Проверить на складе')}</button>}</div></div>}
  {valid&&<>
   <p className={r.status==='shortage'?'alert warning':'production-help'} role="status">{r.status==='shortage'?w('Жарамды қор толық жетпейді. Кестеде жетіспейтін мөлшер көрсетілген.','Сырья не хватает. В таблице указан непокрытый остаток потребности.'):w('Тіркелген қалдық жоспардағы порцияларға жеткілікті.','По учтённым остаткам сырья хватает на выбранные порции.')}</p>
   <p>{w('Барлық тағамға ортақ өнім бірге есептелді. Алдымен жарамдылық мерзімі ерте бітетін партияны алыңыз.','Общее сырьё для всех блюд посчитано один раз. Первыми указаны партии с ближайшим сроком годности.')}</p>
   <div className="picklist-table"><table><thead><tr>{[w('Шикізат','Ингредиент'),w('Қажет','Нужно'),w('Жарамды қор','Пригодный остаток'),w('Таңдалды','К отбору'),w('Жетіспейді','Не хватает'),w('Партия және жарамдылық мерзімі','Партия и срок годности')].map(h=><th key={h} scope="col">{h}</th>)}</tr></thead><tbody>
   {r.rows.map((row:Row)=><tr key={row.ingredient_id}><th scope="row">{name(row.ingredient_name||row.ingredient_id)}</th>
    {[row.gross_required,row.available_qty,row.pick_qty,row.short_qty].map((n:string,i:number)=><td key={i}>{qty(n)} {row.unit==='kg'?'кг':'л'}</td>)}
    <td>{row.lots.length?<ul>{row.lots.map((l:Row)=><li key={l.lot_id}><strong>{l.lot_id}</strong> · {date(l.expiry_date)}<br/>
     {w('Таңдау','Взять')} {qty(l.pick_qty)} {row.unit==='kg'?'кг':'л'} · {w('қалдық','остаток')} {qty(l.on_hand_qty)} {row.unit==='kg'?'кг':'л'}</li>)}</ul>:w('Жарамды партия жоқ','Пригодных партий нет')}</td></tr>)}</tbody></table></div>
   <p>{w('Тексерілген уақыт','Проверено')} <time dateTime={r.checked_at}>{new Date(r.checked_at).toLocaleTimeString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC'})}</time>{' · '}
    {w('Қойма журналының нұсқасы','Версия складского журнала')} {r.source.journal_version} · {r.source.through_sequence>0?
    <>{w('ескерілген соңғы қозғалыс','последнее учтённое движение')} №{r.source.through_sequence}</>:w('қозғалыс әлі тіркелмеген','движений ещё не было')}.{' '}
    {w('Әр жаңа құжаттан кейін қалдықты жаңартыңыз. Бұл парақ қорды резервтемейді және есептен шығармайды.','После нового документа обновите остатки. Лист ничего не резервирует и не списывает.')}</p>
   <details><summary>{w('Порциялар мен рецепттер','Порции и рецепты')}</summary><ul>{r.meals.map((m:Row)=><li key={m.meal_id}>{name(m.meal_name||m.meal_id)} · {m.portions} {w('порция','порц.')} · {m.recipe_version}</li>)}</ul>
    <small>{w('Дерек кесіндісі','Отпечаток среза')} <code>{r.source.fingerprint}</code></small></details>
  </>}
 </div>;
}

export function KitchenPicklist({context:c,plan}:{context:Context;plan?:Row}){
 // A closed disclosure performs no reads. Remount when source, day, or selected variant changes.
 if(!c.branch||!c.dataContext?.operations_enabled||c.dataContext.branch_id!==c.branch||
    !['admin','manager','warehouse','analyst'].includes(c.user.role)||plan&&plan.branch_id!==c.branch)return null;
 const day=plan?.target_date??(c.dataContext.data_origin==='SYNTHETIC'?'2026-01-01':c.dataContext.business_date);
 if(!day||!daypattern.test(day))return null;
 const key=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext.source,c.dataContext.data_origin,day,plan?.id]);
 return <Disclosure key={key} c={c} plan={plan} day={day}/>;
}
function Disclosure({c,plan,day}:{c:Context;plan?:Row;day:string}){
 const [open,setOpen]=useState(false),[revision,setRevision]=useState(0);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 useEffect(()=>{
  if(!open)return;
  const onReturn=()=>{if(document.visibilityState==='visible')setRevision(n=>n+1)};
  document.addEventListener('visibilitychange',onReturn);
  return()=>document.removeEventListener('visibilitychange',onReturn);
 },[open]);
 const working=useWorkdayData(c,open&&!plan?'/working-plan?'+new URLSearchParams({branch_id:c.branch,target_date:day}):null,revision);
 const selected=working.data?.selection;
 const validSelection=selected&&selected.target_date===day&&typeof selected.production_plan_id==='string'&&
  Number.isInteger(working.data?.version)&&working.data?.version===selected.version;
 return <details className="kitchen-picklist" data-testid={plan?'kitchen-picklist':'warehouse-picklist'} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{plan?w('Қоймадан партия таңдау','Подобрать партии со склада'):w('Жұмыс жоспарына арналған іріктеу парағы','Лист отбора рабочего плана')}</summary>
  {open&&<><button type="button" className="text-button" onClick={()=>setRevision(n=>n+1)}>{w('Қалдықты жаңарту','Обновить остатки')}</button>
  {plan?<PicklistRead c={c} id={plan.id} day={day} revision={revision}/>:working.loading?<p role="status">{c.t('loading')}</p>:
   working.error||!working.data||selected&&!validSelection?<p role="status">{w('Жұмыс жоспары расталмады.','Рабочий план не удалось подтвердить.')}</p>:
   !selected?<p>{w('Осы күнге асүй жоспарын басқарушы әлі таңдамаған.','Управляющий ещё не выбрал рабочий план кухни на эту дату.')}</p>:
   <PicklistRead c={c} id={selected.production_plan_id} day={day} revision={revision} workingVersion={selected.version}/>}</>}
 </details>;
}
