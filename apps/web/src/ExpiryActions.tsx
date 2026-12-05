import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ArrowRight,CalendarClock,PackageSearch,RefreshCw,TriangleAlert} from 'lucide-react';
import {type Context,type Row,Badge,DataState,Heading,date,name,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import './expiry-actions.css';

const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&shiftDate(value,0)===value;

function matchingLots(lots:Row[],search:string){
 const normalize=(text:string)=>text.normalize('NFKC').toLowerCase();
 const words=normalize(search.trim()).split(/\s+/).filter(Boolean);
 if(!words.length)return lots;
 return lots.filter(lot=>{
  const keys=[lot.lot_id,lot.ingredient_id,name(lot.ingredient_name)];
  for(const dish of lot.recipes)keys.push(dish.meal_id,name(dish.meal_name));
  const searchable=normalize(keys.join(' '));
  return words.every(word=>searchable.includes(word));
 });
}

export default function ExpiryActions(c:Context){
 const params=new URLSearchParams(c.route.split('?')[1]);
 const day=params.get('snapshot_date');
 if(day!==null){
  const otherBranch=params.get('branch_id')!==c.branch;
  const future=c.dataContext?.data_origin==='REAL'&&(!c.dataContext.business_date||day>c.dataContext.business_date);
  if(otherBranch||!validDay(day)||future){
   const kk=c.lang==='kk';
   return <div className="alert warning" role="alert">
    <span>{otherBranch?(kk?'Бұл сілтеме таңдалған бөлімшеге тиесілі емес.':'Ссылка на пересчёт относится к другому филиалу.'):
     (kk?'Сілтемедегі санақ күнін тексеріңіз.':'Проверьте дату пересчёта в ссылке.')}</span>
    <button className="text-button" onClick={()=>c.go('/expiry-actions')}>{kk?'Осы бөлімшенің партияларын ашу':'Открыть партии выбранного филиала'}</button>
   </div>;
  }
 }
 return <ExpiryWorkspace key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,day])} context={c} linkedDate={day}/>;
}
function ExpiryWorkspace({context:c,linkedDate}:{context:Context;linkedDate:string|null}){
 const kk=c.lang==='kk',w=(k:string,r:string)=>kk?k:r;
 const initialDate=linkedDate||c.inventoryDate||'';
 const [snapshotDate,setSnapshotDate]=useState(initialDate),[draftDate,setDraftDate]=useState(initialDate);
 const [windowDays,setWindowDays]=useState(2),[draftWindow,setDraftWindow]=useState(2),[revision,reload]=useState(0),[invalid,setInvalid]=useState(false);
 const [search,setSearch]=useState('');
 const searchField=useRef<HTMLInputElement>(null);
 useEffect(()=>{if(!snapshotDate&&c.inventoryDate){setSnapshotDate(c.inventoryDate);setDraftDate(c.inventoryDate)}},[snapshotDate,c.inventoryDate]);
 const enabled=!!c.branch&&c.dataContext?.operations_enabled===true&&['admin','manager','warehouse','analyst'].includes(c.user.role);
 const query=enabled&&validDay(snapshotDate)?'/expiry-actions?branch_id='+encodeURIComponent(c.branch)+'&snapshot_date='+snapshotDate+'&window_days='+windowDays:null;
 const state=useWorkdayData(c,query,revision);
 const message=(key:string)=>{const value=c.t(key);return key.startsWith('error_')&&value===key&&![403,409].includes(state.error?.status)?w('Саналған қалдықты жүктеу мүмкін болмады. Күнді, деректерді және қолжетімділікті тексеріңіз.','Не удалось загрузить посчитанные остатки. Проверьте дату, данные и доступ.'):value};
 const report=state.data?.branch_id===c.branch&&state.data?.snapshot_date===snapshotDate&&state.data?.window_days===windowDays?state.data:null;
 const lots=matchingLots(report?.near_expiry||[],search);
 const stockWriter=['admin','manager','warehouse'].includes(c.user.role),planner=['admin','manager','analyst'].includes(c.user.role);
 const maxDay=c.dataContext?.data_origin==='REAL'?c.dataContext.business_date||undefined:undefined;
 const apply=(event:FormEvent)=>{event.preventDefault();const okay=validDay(draftDate)&&(!maxDay||draftDate<=maxDay)&&Number.isInteger(draftWindow)&&draftWindow>=0&&draftWindow<=14;setInvalid(!okay);if(okay){if(draftDate!==snapshotDate||draftWindow!==windowDays)setSearch('');setSnapshotDate(draftDate);setWindowDays(draftWindow);reload(value=>value+1)}};
 const inventory=(task='balance')=>{if(c.dataContext?.inventory_dates.includes(snapshotDate))c.setInventoryDate(snapshotDate);c.go('/inventory?task='+task)};
 const journalNames:Record<string,[string,string]>={not_opened:['Журнал ашылмаған; тек саналған қалдық','Журнал не открыт; только посчитанный остаток'],matched:['Журналмен сәйкес','Совпадает с журналом'],unresolved:['Журналмен айырмашылық бар — тексеру қажет','Есть расхождения с журналом — нужна сверка'],before_baseline:['Бұл күн журнал басталғанға дейін','Эта дата раньше начала журнала']};
 const freshness:Record<string,[string,string]>={unchanged:['өзгермеген','не изменился'],changed:['өзгерген','изменился'],unknown:['белгісіз','неизвестен']};
 return <div className="expiry-actions" data-testid="expiry-actions">
  <Heading title={w('Алдымен нені пайдалану керек','Что использовать первым')}
   sub={w('Саналған күнгі қалдық, жарамдылық мерзімі және ингредиент қолданылатын тағамдар.','Остатки на дату пересчёта, сроки годности и блюда, в которых используется ингредиент.')}/>
  <form className="expiry-period" onSubmit={apply}>
   <label>{w('Қалдық саналған күн','Дата пересчёта')}<input type="date" required value={draftDate} max={maxDay} aria-invalid={invalid} onChange={event=>{setDraftDate(event.target.value);setInvalid(false)}}/></label>
   <label>{w('Қанша күн алға қарау','Период вперёд')}<select value={draftWindow} onChange={event=>setDraftWindow(Number(event.target.value))}>{[0,1,2,3,7,14].map(days=><option key={days} value={days}>{days===0?w('Тек осы күн','Только этот день'):days+' '+w('күн','дн.')}</option>)}</select></label>
   <button className="button secondary" type="submit" disabled={!enabled}><RefreshCw size={16}/>{w('Көрсету','Показать')}</button>
  </form>
  {invalid&&<p className="alert warning" role="alert">{w('Қалдық саналған күн мен 0–14 күн аралығын тексеріңіз.','Проверьте дату пересчёта и период от 0 до 14 дней.')}</p>}
  {!query?<section className="expiry-empty"><PackageSearch size={24}/><h2>{w('Алдымен саналған күнді таңдаңыз','Сначала выберите дату пересчёта')}</h2><p>{w('Қалдық жоқ болса, оны нөл деп есептемейміз.','Отсутствующий остаток не считается нулевым.')}</p><button className="button secondary" onClick={()=>inventory()}>{w('Қойманы ашу','Открыть склад')}</button></section>:<DataState state={state} t={message} retry={()=>reload(value=>value+1)}>{report&&<>
   <section className="expiry-basis" aria-label={w('Қалдықтың негізі','Основание остатка')}>
    <div className="expiry-basis-title"><CalendarClock size={18}/><strong>{w('Саналған күнге','На дату пересчёта')}: {date(report.snapshot_date)}</strong><span>{c.branchName||c.branch}</span></div>
    <Badge tone={report.data_origin==='SYNTHETIC'||report.usage_mode==='TEST'?'amber':'neutral'}>{report.data_origin==='SYNTHETIC'?w('Жасанды деректер · 01.01.2026 сценарийі','Синтетические данные · сценарий 01.01.2026'):report.usage_mode==='TEST'?w('Жасанды REAL/TEST тексеруі','Искусственная проверка REAL/TEST'):w('Нақты деректер','Реальные данные')}</Badge>
    <p>{w('Қалдық көрсетілген ингредиенттер','Ингредиентов с указанным остатком')}: <strong>{report.snapshot.known_ingredient_count} / {report.snapshot.catalog_ingredient_count}</strong>. {w('Қалдық соңғы рет саналған күн','Последний доступный пересчёт')}: {report.snapshot.latest_available_date?date(report.snapshot.latest_available_date):'—'}.</p>
    <p>{journalNames[report.journal.status]?.[kk?0:1]||w('Журналдың күйі белгісіз','Состояние журнала неизвестно')}.</p>
    {report.journal.ledger_id&&<p>{w('Журнал негізінің өзектілігі','Актуальность основы журнала')}: {freshness[report.journal.effective_freshness]?.[kk?0:1]||'—'}; {w('дерек көзі','источник')}: {freshness[report.journal.context_freshness]?.[kk?0:1]||'—'}.</p>}
   </section>
   {!report.actions_ready&&<div className="alert warning expiry-warning" role="alert"><TriangleAlert size={20}/><div>
    <strong>{w('Дайындаудан бұрын қалдықты тексеріңіз','Перед приготовлением проверьте остатки')}</strong>
    {report.snapshot.status==='missing'&&<p>{w('Бұл күнге саналған қалдық жоқ. Басқа күннің саны көшірілмейді.','На эту дату нет посчитанного остатка. Количество с другой даты не переносится.')}</p>}
    {report.snapshot.temporal_status==='historical_snapshot'&&<p>{w('Бұл — өткен күннің кесіндісі. Соңғы қолжетімді кесінді болса да, бүгінгі қорды растамайды.','Это срез за прошлую дату. Даже последний доступный срез не подтверждает сегодняшний запас.')} {w('Анықтамалық күн','Текущая дата заведения')}: {date(report.business_today)}.</p>}
    {report.snapshot.temporal_status==='future_scenario'&&<p>{w('Бұл оқу сценарийінің негізгі күнінен кейінгі кесінді. Тек анықтама ретінде көрсетілген.','Это срез после основной даты учебного сценария. Он показан для просмотра.')}</p>}
    {['unresolved','before_baseline'].includes(report.journal.status)&&<p>{w('Саналған қалдық пен журнал сәйкес емес немесе осы күнге салыстыру мүмкін емес. Алдымен айырмашылықты тексеріңіз.','Посчитанный остаток и журнал расходятся либо их нельзя сопоставить на эту дату. Сначала разберите расхождения.')}</p>}
    <button className="button secondary" onClick={()=>inventory(report.journal.ledger_id?'reconciliation':'balance')}>{w('Қоймада тексеру','Проверить на складе')}<ArrowRight size={15}/></button>
   </div></div>}
   {report.snapshot.missing_ingredient_ids.length>0&&<p className="expiry-note">{w('Кейбір ингредиенттердің қалдығы белгісіз. Мұнда тек енгізілген партиялар көрсетілген; рецепттегі барлық өнім бар деген қорытынды жасалмайды.','Остатки части ингредиентов неизвестны. Здесь показаны введённые партии; наличие всех продуктов для рецепта не подтверждено.')}</p>}
   {report.snapshot.status==='available'&&<>
    <dl className="expiry-summary"><div><dt>{w('Мерзімі жақын партиялар','Партий с близким сроком')}</dt><dd>{report.summary.near_expiry_lots}</dd></div><div><dt>{w('Мерзімі өткен партиялар','Просроченных партий')}</dt><dd>{report.summary.expired_lots}</dd></div><div><dt>{w('Мерзімі кейін аяқталады','Истекают позднее')}</dt><dd>{report.summary.later_expiry_lots}</dd></div></dl>
    <p className="expiry-note">{w('Кезең','Период')}: {date(report.snapshot_date)} — {date(report.window_end)}. {w('Нөлдік қалдығы бар партиялар','Партий с подтверждённым нулём')}: {report.summary.zero_quantity_lots}.</p>
    <div className="expiry-unit-totals">{report.unit_totals.map((row:Row)=><p key={row.unit}><strong>{row.unit}</strong>: {w('мерзімі жақын','близкий срок')} {row.near_expiry_qty}; {w('мерзімі өткен','просрочено')} {row.expired_qty}</p>)}</div>
    <section className="expiry-section" aria-label={w('Мерзімі жақын партиялар','Партии с близким сроком')}><h2>{report.actions_ready?w('Жақын арада дайындауға тексеріңіз','Проверьте для ближайшего приготовления'):w('Осы күндегі мерзімі жақын партиялар','Партии с близким сроком на выбранную дату')}</h2>
     <p className="muted">{w('Мерзімі осы күні аяқталатын партия есепте жарамды деп саналады. Дайындаудан бұрын нақты күйін және басқа ингредиенттерді тексеріңіз.','В расчёте партия со сроком до выбранной даты включительно ещё учитывается. Перед приготовлением проверьте фактическое состояние и остальные ингредиенты.')}</p>
     {report.near_expiry.length>0&&<div className="expiry-search">
      <label>{w('Ингредиент, партия немесе тағам бойынша іздеу','Поиск по ингредиенту, партии или блюду')}
       <input type="search" ref={searchField} value={search} onChange={event=>setSearch(event.target.value)}/></label>
      {search&&<button type="button" className="text-button" onClick={()=>{setSearch('');searchField.current?.focus()}}>{w('Іздеуді тазарту','Очистить поиск')}</button>}
      {!!search.trim()&&<p role="status">{w('Мерзімі жақын партиялар көрсетілді','Показано партий с близким сроком')} · {lots.length} / {report.near_expiry.length}</p>}
     </div>}
     {lots.length?<div className="expiry-lots">{lots.map((lot:Row)=><article className="expiry-lot" key={lot.ingredient_id+'|'+lot.lot_id}>
      <div className="expiry-lot-head"><h3>{name(lot.ingredient_name||lot.ingredient_id)}</h3><strong>{lot.on_hand_qty} <small>{lot.unit}</small></strong></div>
      <p>{w('Партия','Партия')}: {lot.lot_id} · {w('Мерзімі','Срок')}: <strong>{date(lot.expiry_date)}</strong> <Badge tone="amber">{lot.days_until_expiry===0?w('Осы күні','В этот день'):lot.days_until_expiry+' '+w('күннен кейін','дн. после пересчёта')}</Badge></p>
      <div className="expiry-recipes"><strong>{w('Осы ингредиент қолданылатын тағамдар','Блюда с этим ингредиентом')}</strong>{lot.recipes.length?<ul>{lot.recipes.map((meal:Row)=><li key={meal.meal_id}><span>{name(meal.meal_name||meal.meal_id)}</span><small>{w('рецепт','рецепт')} {meal.recipe_version} · {meal.recipe_source==='dated_activations'?w('осы күнге бекітілген','действует на эту дату'):w('жүктелген анықтамалық','загруженный справочник')}</small></li>)}</ul>:<p>{w('Бірмәнді, жарамды рецепт табылмады. Рецепттерді тексеріңіз.','Однозначный подходящий рецепт не найден. Проверьте рецептуры.')}</p>}</div>
     </article>)}</div>:<p className="expiry-empty">{report.near_expiry.length
      ?w('Сұрауға сәйкес партия табылмады. Тағамның, ингредиенттің атауын немесе партия кодын тексеріңіз.','По запросу не найдено партий. Проверьте название блюда, ингредиент или код партии.')
      :w('Енгізілген партиялардың ішінде осы кезеңде мерзімі аяқталатын оң қалдық жоқ.','Среди введённых партий нет положительного остатка с истечением срока в этом периоде.')}</p>}
     <p className="expiry-note">{w('Бір ингредиент бірнеше тағамға ортақ болуы мүмкін. Бұл тізім порция санын немесе барлық тағамды бірге дайындау мүмкіндігін есептемейді.','Один ингредиент может быть общим для нескольких блюд. Этот список не рассчитывает порции и возможность приготовить все блюда одновременно.')}</p>
    </section>
    {report.expired.length>0&&<section className="expiry-section expiry-expired"><h2>{w('Мерзімі өткен — дайындауға ұсынбаймыз','Просрочено — не предлагается для приготовления')}</h2><div className="expiry-lots">{report.expired.map((lot:Row)=><article className="expiry-lot" key={lot.ingredient_id+'|'+lot.lot_id}><div className="expiry-lot-head"><h3>{name(lot.ingredient_name||lot.ingredient_id)}</h3><strong>{lot.on_hand_qty} <small>{lot.unit}</small></strong></div><p>{w('Партия','Партия')}: {lot.lot_id} · {w('Мерзімі аяқталды','Срок истёк')}: {date(lot.expiry_date)}</p></article>)}</div><button className="button secondary" onClick={()=>inventory(stockWriter?'consumption':'balance')}>{w('Партияларды қоймада тексеру','Разобрать партии на складе')}<ArrowRight size={16}/></button></section>}
   </>}
   {report.recipe_coverage.unavailable_meals>0&&<p className="expiry-note">{w('Толық әрі бірмәнді рецепттері бар тағамдар','Блюд с однозначной полной рецептурой')}: {report.recipe_coverage.linked_meals} / {report.recipe_coverage.total_meals}. {w('Қалғандары үшін тағамға сілтеме жасалмаған.','Для остальных связь с блюдом не построена.')}</p>}
   <div className="expiry-next"><button className="button secondary" onClick={()=>inventory('recipes')}>{w('Рецепттерді тексеру','Проверить рецептуры')}<ArrowRight size={16}/></button>{planner&&report.actions_ready&&report.near_expiry.length>0&&<button className="button primary" onClick={()=>c.go('/forecasts')}>{w('Дайындауды жоспарлауға өту','Открыть планирование кухни')}<ArrowRight size={16}/></button>}</div>
   <p className="muted">{w('Бұл бет қоймадан есептен шығармайды, тапсырыс жібермейді және бағаны өзгертпейді.','Эта страница не списывает склад, не отправляет заказ и не меняет цены.')}</p>
  </>}</DataState>}
 </div>;
}
