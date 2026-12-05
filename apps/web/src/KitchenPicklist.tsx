import {useEffect,useMemo,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import {type Context,type Row,date,name,TableScroll} from './shared';
import {useWorkdayData} from './workdayData';
import './kitchen-picklist.css';
import KitchenScreenAwake from './KitchenScreenAwake';
import {PicklistMealUses,picklistUses} from './PicklistMealUses';
import PicklistPrint from './PicklistPrint';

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
const identifier=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const digest=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
function validDay(value:unknown){
 if(typeof value!=='string'||!daypattern.test(value))return false;
 const time=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
function quantity(value:unknown){
 if(typeof value!=='string'||value.length>50||!/^\d+(?:\.\d{1,9})?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return BigInt(whole+fraction.padEnd(9,'0'));
}

function validRow(row:Row,day:string){
 if(!row||!identifier(row.ingredient_id)||!['kg','L'].includes(row.unit)||!Array.isArray(row.lots))return false;
 const required=quantity(row.gross_required),available=quantity(row.available_qty),picked=quantity(row.pick_qty),short=quantity(row.short_qty);
 if(required===null||available===null||picked===null||short===null||required<=0n||
    picked+short!==required||picked!==(available<required?available:required))return false;
 let sum=0n,stock=0n,lastOrder='';
 const seen=new Set<string>();
 for(const lot of row.lots){
  if(!lot||!identifier(lot.lot_id)||seen.has(lot.lot_id)||!validDay(lot.expiry_date)||lot.expiry_date<day||
     ('unit' in lot&&lot.unit!==row.unit)||('ingredient_id' in lot&&lot.ingredient_id!==row.ingredient_id))return false;
  const amount=quantity(lot.pick_qty),balance=quantity(lot.on_hand_qty),order=lot.expiry_date+'|'+lot.lot_id;
  if(amount===null||balance===null||amount<=0n||amount>balance||order<=lastOrder)return false;
  sum+=amount; stock+=balance;
  // FEFO exhausts each earlier lot before picking the next one.
  if(sum<picked&&amount!==balance)return false;
  seen.add(lot.lot_id);lastOrder=order;
 }
 return sum===picked&&stock<=available;
}
function validReport(r:Row,day:string,businessDay:string|undefined|null){
 if(!Array.isArray(r.rows)||!Array.isArray(r.meals)||!validDay(r.business_today)||
    typeof r.checked_at!=='string'||!Number.isFinite(Date.parse(r.checked_at)))return false;
 if(r.status==='unavailable'){
  return r.rows.length===0&&r.source===null&&typeof r.reason==='string'&&Object.hasOwn(reasons,r.reason)&&
   (r.reason==='outside_business_day'?r.business_today!==day:r.business_today===day)&&
   [ ['missing_ingredients','ingredient_id'],['missing_meals','meal_id'] ].every(([field,id])=>
     r[field]===undefined||Array.isArray(r[field])&&r[field].every((entry:Row)=>identifier(entry?.[id])));
 }
 if(r.business_today!==day||r.business_today!==businessDay||r.reason!==null)return false;
 if(r.status==='empty')return r.source===null&&!r.rows.length&&!r.meals.length;
 if(!['ready','shortage'].includes(r.status)||!r.meals.length||!r.rows.length)return false;
 const source=r.source;
 if(!source||!['fingerprint','plan_sha256','recipes_sha256','counted_sha256','position_sha256'].every(key=>digest(source[key]))||
    !identifier(source.ledger_id)||(source.anchor_id!==null&&!identifier(source.anchor_id))||
    !Number.isSafeInteger(source.journal_version)||!Number.isSafeInteger(source.through_sequence)||
    source.through_sequence<0||source.journal_version<=source.through_sequence)return false;
 if(!r.meals.every((m:Row)=>identifier(m?.meal_id)&&Number.isSafeInteger(m.portions)&&m.portions>0&&
   m.portions<=1e9&&typeof m.recipe_version==='string'&&m.recipe_version.trim())||
   new Set(r.meals.map((m:Row)=>m.meal_id)).size!==r.meals.length)return false;
 if(!r.rows.every((row:Row)=>validRow(row,day))||new Set(r.rows.map((row:Row)=>row.ingredient_id)).size!==r.rows.length)return false;
 return (r.status==='shortage')===r.rows.some((row:Row)=>quantity(row.short_qty)!==0n);
}

type PickRound={scope:string;lots:Set<string>};
type Checklist={round:PickRound|null;setRound:Dispatch<SetStateAction<PickRound|null>>};

function PicklistRead({c,id,day,revision,workingVersion,checklist}:{c:Context;id:string;day:string;revision:number;workingVersion?:number;checklist:Checklist}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const params=new URLSearchParams({branch_id:c.branch});
 if(workingVersion)params.set('working_version',String(workingVersion));
 const read=useWorkdayData(c,'/production-plans/'+encodeURIComponent(id)+'/picklist?'+params,revision),r=read.data;
 const verified=!!r&&!read.error&&r.plan_id===id&&r.target_date===day&&r.branch_id===c.branch&&
    r.data_origin===c.dataContext?.data_origin&&r.usage_mode===c.dataContext?.usage_mode&&
    validReport(r,day,c.dataContext?.data_origin==='SYNTHETIC'?'2026-01-01':c.dataContext?.business_date);
 const valid=verified&&(r.status==='ready'||r.status==='shortage');
 const scope=valid?JSON.stringify([id,workingVersion??null,r.source.fingerprint]):null;
 const {setRound}=checklist;
 useEffect(()=>{
  if(!read.loading)setRound(previous=>previous?.scope===scope?previous:null);
 },[read.loading,scope,setRound]);
 if(read.loading)return <p role="status">{c.t('loading')}</p>;
 if(!verified)
  return <p className="alert warning" role="status">{w('Расталған қойма деректері жүктелмеді.','Не удалось подтвердить данные склада.')}</p>;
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
   <PicklistTable key={scope} c={c} rows={r.rows} meals={r.meals} proof={r.recipe_evidence} scope={scope!} checklist={checklist}/>
   <PicklistPrint key={scope} report={r} context={c} workingVersion={workingVersion}/>
   <p>{w('Тексерілген уақыт','Проверено')} <time dateTime={r.checked_at}>{new Date(r.checked_at).toLocaleTimeString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC'})}</time>{' · '}
    {w('Қойма журналының нұсқасы','Версия складского журнала')} {r.source.journal_version} · {r.source.through_sequence>0?
    <>{w('ескерілген соңғы қозғалыс','последнее учтённое движение')} №{r.source.through_sequence}</>:w('қозғалыс әлі тіркелмеген','движений ещё не было')}.{' '}
    {w('Әр жаңа құжаттан кейін қалдықты жаңартыңыз. Бұл парақ қорды резервтемейді және есептен шығармайды.','После нового документа обновите остатки. Лист ничего не резервирует и не списывает.')}</p>
   <details><summary>{w('Порциялар мен рецепттер','Порции и рецепты')}</summary><ul>{r.meals.map((m:Row)=><li key={m.meal_id}>{name(m.meal_name||m.meal_id)} · {m.portions} {w('порция','порц.')} · {m.recipe_version}</li>)}</ul>
    <small>{w('Дерек кесіндісі','Отпечаток среза')} <code>{r.source.fingerprint}</code></small></details>
  </>}
 </div>;
}

const lotKey=(row:Row,lot:Row)=>JSON.stringify([row.ingredient_id,lot.lot_id]);
function remainingQuantity(nanos:bigint){
 const value=nanos.toString().padStart(10,'0');
 const fraction=value.slice(-9).replace(/0+$/,'');
 return value.slice(0,-9)+(fraction?','+fraction:'');
}

function PicklistTable({c,rows,meals,proof,scope,checklist}:{c:Context;rows:Row[];meals:Row[];proof?:Row;scope:string;checklist:Checklist}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [onlyRemaining,setOnlyRemaining]=useState(false),[query,setQuery]=useState('');
 const search=useRef<HTMLInputElement>(null);
 const filter=useRef<HTMLInputElement>(null);
 const uses=useMemo(()=>picklistUses(rows,meals,proof),[rows,meals,proof]);
 const checked=checklist.round?.scope===scope?checklist.round.lots:new Set<string>();
 const editable=c.user.role!=='analyst';
 let total=0;
 const remaining:Record<string,bigint>={kg:0n,L:0n};
 const words=query.normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
 const visible=rows.map(row=>{
  const pending=row.lots.filter((lot:Row)=>{
   total++;
   if(checked.has(lotKey(row,lot)))return false;
   remaining[row.unit]+=quantity(lot.pick_qty)!;
   return true;
  });
  return {row,lots:onlyRemaining?pending:row.lots};
 }).filter(({row,lots})=>{
  if(!lots.length&&quantity(row.short_qty)===0n)return false;
  const text=[row.ingredient_id,name(row.ingredient_name),...row.lots.map((lot:Row)=>lot.lot_id),
   ...(uses?.get(row.ingredient_id)?.items.flatMap(({meal})=>[meal.meal_id,name(meal.meal_name)])??[])]
   .join(' ').normalize('NFKC').toLocaleLowerCase();
  return words.every(word=>text.includes(word));
 });
 const shownIds=new Set(visible.map(({row})=>row.ingredient_id));
 const hiddenShortages=rows.filter(row=>quantity(row.short_qty)!==0n&&!shownIds.has(row.ingredient_id)).length;
 const amounts=Object.entries(remaining).filter(([,value])=>value>0n)
  .map(([unit,value])=>remainingQuantity(value)+' '+(unit==='kg'?'кг':'л'));
 function mark(key:string,input:HTMLInputElement){
  const done=input.checked;
  if(done&&onlyRemaining){
   const pending=Array.from(input.closest('table')?.querySelectorAll<HTMLInputElement>('input[type=checkbox]')??[]);
   const index=pending.indexOf(input);
   (pending[index+1]??pending[index-1]??filter.current)?.focus();
  }
  checklist.setRound(previous=>{
   const lots=new Set(previous?.scope===scope?previous.lots:[]);
   if(done)lots.add(key);else lots.delete(key);
   return {scope,lots};
  });
 }
 return <>
  <div className="picklist-search">
   <label>{uses?w('Өнім, тағам немесе партия іздеу','Найти ингредиент, блюдо или партию'):w('Өнім немесе партия іздеу','Найти ингредиент или партию')}
    <input ref={search} type="search" maxLength={120} value={query} autoComplete="off" onChange={event=>setQuery(event.target.value)}/></label>
   {query&&<button type="button" className="text-button" onClick={()=>{setQuery('');search.current?.focus()}}>{w('Іздеуді тазарту','Сбросить поиск')}</button>}
  </div>
  {(words.length>0||onlyRemaining)&&<p role="status">{w('Көрсетілген өнімдер','Показано ингредиентов')} · {visible.length} / {rows.length}.{' '}
   {hiddenShortages>0&&<strong>{w('Іздеуден тыс тапшылық бар','За фильтром есть дефицит')} · {hiddenShortages}.</strong>}</p>}
  {editable&&total>0&&<>
   <p role="status">{w('Жиналған партиялар','Отмечено партий')} · {checked.size} / {total}
    {amounts.length>0&&<> · {w('Әлі жинау керек','Осталось взять')} {amounts.join(' · ')}</>}</p>
   <label><input ref={filter} type="checkbox" checked={onlyRemaining} onChange={e=>setOnlyRemaining(e.target.checked)}/> {w('Тек жиналмаған партиялар мен жетіспейтін шикізатты көрсету','Только оставшиеся партии и дефицит')}</label>
   <p className="production-help">{w('Белгі осы ашық бетте сақталады. Қойма деректері немесе жоспар өзгерсе, партияларды қайта тексеріңіз.','Отметки действуют на этой открытой странице. При изменении плана или остатков партии нужно проверить заново.')}</p>
  </>}
  {visible.length===0?<p>{words.length?w('Іздеу бойынша өнім табылмады. Іздеуді өзгертіңіз немесе тазалаңыз.','По запросу ингредиенты не найдены. Измените или сбросьте поиск.'):w('Барлық қолжетімді партия жиналды.','Все доступные партии отмечены.')}</p>:
  <div className="picklist-table"><TableScroll t={c.t} ariaLabel={w('Шикізатты іріктеу','Отбор сырья')}><table><thead><tr>{[w('Шикізат','Ингредиент'),w('Қажет','Нужно'),w('Жарамды қор','Пригодный остаток'),w('Таңдалды','К отбору'),w('Жетіспейді','Не хватает'),w('Партия және жарамдылық мерзімі','Партия и срок годности')].map(h=><th key={h} scope="col">{h}</th>)}</tr></thead><tbody>
  {visible.map(({row,lots})=><tr key={row.ingredient_id}><th scope="row" aria-label={name(row.ingredient_name||row.ingredient_id)}>{name(row.ingredient_name||row.ingredient_id)}
   {proof!==undefined&&<PicklistMealUses row={row} items={uses?.get(row.ingredient_id)?.items} lang={c.lang}/>}</th>
   {[row.gross_required,row.available_qty,row.pick_qty,row.short_qty].map((n:string,i:number)=><td key={i}>{qty(n)} {row.unit==='kg'?'кг':'л'}</td>)}
   <td>{lots.length?<ul>{lots.map((lot:Row)=>{
    const key=lotKey(row,lot);
    return <li key={key}>{editable?<label><input type="checkbox" checked={checked.has(key)} onChange={e=>mark(key,e.currentTarget)}
     aria-label={w('Партия жиналды','Партия собрана')+' · '+name(row.ingredient_name||row.ingredient_id)+' · '+lot.lot_id}/> <strong>{lot.lot_id}</strong></label>:<strong>{lot.lot_id}</strong>} · {date(lot.expiry_date)}<br/>
     {w('Таңдау','Взять')} {qty(lot.pick_qty)} {row.unit==='kg'?'кг':'л'} · {w('қалдық','остаток')} {qty(lot.on_hand_qty)} {row.unit==='kg'?'кг':'л'}</li>;
   })}</ul>:row.lots.length?w('Барлық қолжетімді партия жиналды.','Все доступные партии отмечены.'):w('Жарамды партия жоқ','Пригодных партий нет')}</td>
  </tr>)}</tbody></table></TableScroll></div>}
 </>;
}

export function KitchenPicklist({context:c,plan}:{context:Context;plan?:Row}){
 // A closed disclosure performs no reads. Remount when source, day, or selected variant changes.
 if(!c.branch||!c.dataContext?.operations_enabled||c.dataContext.branch_id!==c.branch||
    !['admin','manager','warehouse','analyst'].includes(c.user.role)||plan&&plan.branch_id!==c.branch)return null;
 const day=plan?.target_date??(c.dataContext.data_origin==='SYNTHETIC'?'2026-01-01':c.dataContext.business_date);
 if(!day||!validDay(day))return null;
 const key=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext.source,c.dataContext.data_origin,c.dataContext.usage_mode,day,plan?.id]);
 return <Disclosure key={key} c={c} plan={plan} day={day}/>;
}
function Disclosure({c,plan,day}:{c:Context;plan?:Row;day:string}){
 const [open,setOpen]=useState(false),[revision,setRevision]=useState(0);
 const [round,setRound]=useState<PickRound|null>(null);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 useEffect(()=>{
  if(!open)return;
  const onReturn=()=>{if(document.visibilityState==='visible')setRevision(n=>n+1)};
  document.addEventListener('visibilitychange',onReturn);
  return()=>document.removeEventListener('visibilitychange',onReturn);
 },[open]);
 return <details className="kitchen-picklist" data-testid={plan?'kitchen-picklist':'warehouse-picklist'} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{plan?w('Қоймадан партия таңдау','Подобрать партии со склада'):w('Жұмыс жоспарына арналған іріктеу парағы','Лист отбора рабочего плана')}</summary>
  {open&&<><KitchenScreenAwake lang={c.lang}/><button type="button" className="text-button" disabled={!c.online} onClick={()=>setRevision(n=>n+1)}>{w('Қалдықты жаңарту','Обновить остатки')}</button>
   {!c.online?<p role="status">{w('Желі жоқ. Байланыс қалпына келгенде қойма қалдығы қайта тексеріледі.','Нет связи. Когда сеть вернётся, остатки будут проверены заново.')}</p>:
    plan?<PicklistRead c={c} id={plan.id} day={day} revision={revision} checklist={{round,setRound}}/>:
    <WorkingPicklist c={c} day={day} revision={revision} checklist={{round,setRound}}/>}</>}
 </details>;
}

function WorkingPicklist({c,day,revision,checklist}:{c:Context;day:string;revision:number;checklist:Checklist}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const read=useWorkdayData(c,'/working-plan?'+new URLSearchParams({branch_id:c.branch,target_date:day}),revision);
 if(read.loading)return <p role="status">{c.t('loading')}</p>;
 const doc=read.data,selected=doc?.selection;
 const unverified=<p role="status">{w('Жұмыс жоспары расталмады.','Рабочий план не удалось подтвердить.')}</p>;
 if(read.error||!doc||!Number.isSafeInteger(doc.version)||doc.version<0||!Array.isArray(doc.history))return unverified;
 if(doc.version===0)return selected===null&&doc.history.length===0?
  <p>{w('Осы күнге асүй жоспарын басқарушы әлі таңдамаған.','Управляющий ещё не выбрал рабочий план кухни на эту дату.')}</p>:unverified;
 const latest=doc.history[0];
 if(!selected||!latest||!identifier(selected.id)||!identifier(selected.production_plan_id)||!identifier(selected.forecast_id)||
    selected.version!==doc.version||selected.target_date!==day||selected.data_origin!==c.dataContext?.data_origin||
    selected.usage_mode!==c.dataContext?.usage_mode||!['id','production_plan_id','forecast_id','version','target_date','data_origin','usage_mode']
    .every(key=>latest[key]===selected[key])||!['unchanged','changed','unknown'].includes(doc.selection_freshness))return unverified;
 if(doc.selection_freshness!=='unchanged')return <p role="status">{w('Таңдалған жоспардың бастапқы деректері расталмады. Басқарушы жоспарды қайта тексеруі керек.','Основание рабочего плана потеряло актуальность или не проверено. Управляющему нужно сверить план.')}</p>;
 return <PicklistRead c={c} id={selected.production_plan_id} day={day} revision={revision} workingVersion={selected.version} checklist={checklist}/>;
}
