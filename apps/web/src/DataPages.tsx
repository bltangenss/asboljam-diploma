import {packCost} from './supplierPackCost';
import SupplierOfferComparison from './SupplierOfferComparison';
import SupplierContact from './SupplierContact';
import {manualCatalogAllowed} from './manualImport';
import {countCorrectionAllowed,countedDay,countLot,stockDay as validStockDay} from './stockCountCorrectionBasis';
import UserAdmin from './UserAdmin';
import AccountSecurity from './AccountSecurity';
import StockShelf,{lotStatus,lotTones} from './StockShelf';
import StockCountSheet from './StockCountSheet';
import InventoryCountEmpty,{countEmptyKind,useCountedInventory} from './InventoryCountEmpty';
import MenuLaunch from './MenuLaunch';
import CashDay from './CashDay';
import PlatformSettlements from './PlatformSettlements';
import BranchProfiles from './BranchProfiles';
import {SheetDetails} from './Sheet';
import StockLedger from './StockLedger';
import SalesHistory from './SalesHistory';
import SalesMealFilter,{useSalesMealCatalog} from './SalesMealFilter';
import {stockText} from './stockCopy';
import {matchesWorkspaceSource} from './workspaceSource';
import {useEffect,useMemo,useState} from 'react';
import {ArrowDownToLine,ArrowRight,BookOpen,FlaskConical,History,Package,ShieldCheck} from 'lucide-react';
import {type Context,type Row,useData,items,name,fmt,date,shiftDate,Heading,Badge,DataState,Table,Pagination} from './shared';
import './reference-ui.css';

const roleName=(role:string,kk:boolean)=>(({admin:kk?'Әкімші':'Администратор',manager:kk?'Басқарушы':'Управляющий',warehouse:kk?'Қойма қызметкері':'Сотрудник склада',analyst:kk?'Талдаушы':'Аналитик'} as Record<string,string>)[role]||role);
const modelName=(model:string,kk:boolean)=>(({seasonal_naive_7:kk?'Өткен аптаның сол күні':'Тот же день прошлой недели',rolling_mean_28:kk?'28 күннің орташа сатылымы':'Средние продажи за 28 дней',hist_gradient_boosting:kk?'Оқытылған модель және аралық':'Обученная модель с интервалом',hist_gradient_boosting_factors:kk?'Факторлы модель және аралық':'Модель с факторами и интервалом'} as Record<string,string>)[model]||model||'—');
const canImport=(c:Context,section:string)=>c.dataContext?.operations_enabled===true&&(c.user.role==='admin'||c.user.role==='manager'&&['sales','inventory'].includes(section)||c.user.role==='warehouse'&&section==='inventory');

export function Sales(c:Context){
 const {t,branch,revision,refresh,go,lang}=c,kk=lang==='kk';
 const initialEnd=(c.dataContext?.mode==='synthetic_fixed'?c.dataContext.forecast_origin:c.dataContext?.history_end)||'',initialStart=shiftDate(initialEnd,-27);
 const [from,setFrom]=useState(initialStart),[to,setTo]=useState(initialEnd),[query,setQuery]=useState(''),[cursor,setCursor]=useState('');
 const [mode,setMode]=useState<'day'|'period'>('period'),[period,setPeriod]=useState({from:initialStart,to:initialEnd});
 function changeMode(next:'day'|'period'){
  if(next===mode)return;
  if(next==='day'){setPeriod({from,to});const selected=to||from||initialEnd;setFrom(selected);setTo(selected)}
  else{setFrom(period.from);setTo(period.to)}
  setCursor('');setMode(next);
 }
 const params=`branch_id=${encodeURIComponent(branch)}${from?'&date_from='+from:''}${to?'&date_to='+to:''}&limit=50&cursor=${cursor||'0'}${query?'&meal_id='+encodeURIComponent(query):''}`;
 const state=useData(`/sales?${params}`,revision),catalog=useSalesMealCatalog(c);
 const [resetSearch,setResetSearch]=useState(0);
 const mealNames=useMemo(()=>new Map(catalog.meals.map(m=>[m.meal_id,m.meal_name])),[catalog.meals]);
 useEffect(()=>setCursor(''),[branch,from,to,query]);
 function status(row:Row){
  if(row.is_open==null||row.stockout_flag==null||row.units_sold==null)return <Badge tone="neutral">{kk?'Белгісіз':'Неизвестно'}</Badge>;
  if(!Number(row.is_open))return <Badge tone="neutral">{kk?'Бөлімше жабық':'Точка закрыта'}</Badge>;
  if(Number(row.stockout_flag))return <Badge tone="amber">{kk?'Тағам таусылған':'Блюдо закончилось'}</Badge>;
  return <Badge tone="neutral">{Number(row.units_sold)===0?(kk?'Сатылым жоқ':'Нет продаж'):t('valid')}</Badge>;
 }
 return <div className="reference-workspace"><Heading title={t('sales')} sub={mode==='day'?(kk?'Таңдалған күн: ':'Выбранный день: ')+date(from):t('selectedPeriod')+': '+date(from)+' — '+date(to)} action={<a className="button secondary" href={`/api/v1/exports/daily_sales?${params}`}><ArrowDownToLine size={16}/>{t('export')}</a>}/>
  <CashDay {...c}/>
  {new URLSearchParams(c.route.split('?')[1]||'').get('cash_view')!=='drawer'&&<PlatformSettlements {...c}/>}
  <section className="reference-intro"><span className="reference-kicker">01 / {kk?'Болжамның негізі':'Основа прогноза'}</span><h2>{kk?'Не сатылғанын біліңіз. Не қажет болатынын есептеңіз.':'Что продавалось — основа следующего плана.'}</h2><p>{kk?'Әр жол — бір тағамның бір күнгі сатылымы. Болжамға кемінде 84 үздіксіз күн қажет. Жоқ күн нөлдік сатылым емес.':'Каждая строка — продажи одного блюда за день. Для прогноза нужны минимум 84 дня подряд. Пропущенный день не означает нулевые продажи.'}</p>{canImport(c,'sales')&&<button className="text-button" onClick={()=>go('/imports?kind=daily_sales')}>{kk?'Сатылым CSV файлын жүктеу':'Загрузить CSV продаж'}<ArrowRight size={16}/></button>}</section>
  <section className="panel reference-journal"><div className="sales-period-toolbar"><div className="sales-mode-switch" role="group" aria-label={kk?'Қарау аралығы':'Интервал просмотра'}><button className={mode==='day'?'active':''} aria-pressed={mode==='day'} onClick={()=>changeMode('day')}>{kk?'Бір күн':'Один день'}</button><button className={mode==='period'?'active':''} aria-pressed={mode==='period'} onClick={()=>changeMode('period')}>{kk?'Кезең':'Период'}</button></div><p>{c.dataContext?.history_start&&c.dataContext?.history_end?(kk?'Бөлімшедегі қолжетімді тарих: ':'Доступная история филиала: ')+date(c.dataContext.history_start)+' — '+date(c.dataContext.history_end):kk?'Сүзгілер графикке, кестеге және экспортқа бірге қолданылады.':'Фильтры применяются к графику, таблице и экспорту.'}</p></div><div className="filters">{mode==='day'?<label>{kk?'Күн':'День'}<input type="date" value={from} onChange={e=>{setFrom(e.target.value);setTo(e.target.value)}}/></label>:<><label>{t('from')}<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>{t('to')}<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></>}<SalesMealFilter key={JSON.stringify([branch,c.dataContext?.source,resetSearch])} context={c} catalog={catalog} selected={query} onSelect={id=>{setCursor('');setQuery(id)}}/><button className="text-button" onClick={()=>{setMode('period');setFrom(initialStart);setTo(initialEnd);setQuery('');setCursor('');setResetSearch(v=>v+1)}}>{t('clear')}</button></div>
   <SalesHistory key={JSON.stringify([branch,from,to,query,revision])} context={c} from={from} to={to} meal={query} meals={catalog.meals} mode={mode}/>
   <DataState state={state} t={t} retry={refresh}>{!items(state.data).length?<Table t={t} rows={[]} columns={[]}/>:<details className="sales-rows"><summary>{kk?'Күндер мен тағамдар бойынша жолдар':'Строки по дням и блюдам'}<span>{items(state.data).length}{state.data?.total!=null?' / '+state.data.total:''}</span></summary><Table t={t} rows={items(state.data)} columns={[{key:'date',label:kk?'Сатылған күн':'День продажи',render:r=>date(r.date)},{key:'meal_name',label:t('meal'),render:r=>name(mealNames.get(r.meal_id)||r.meal_name||r.meal_id)},{key:'units_sold',label:t('sold'),numeric:true},{key:'available_portions',label:t('available'),numeric:true},{key:'price_kzt',label:t('price'),numeric:true,render:r=>fmt(r.price_kzt)},{key:'stockout_flag',label:t('status'),render:status}]}/><Pagination data={state.data} cursor={cursor} setCursor={setCursor}/></details>}</DataState>
  </section><p className="reference-footnote">{kk?'Сатылымды импорттау қойма қалдығын автоматты өзгертпейді.':'Импорт продаж не меняет остатки на складе автоматически.'}</p>
 </div>;
}

export function Reports(c:Context){
 const {t,branch,revision,refresh,go,lang}=c,kk=lang==='kk',state=useData(`/reports?branch_id=${encodeURIComponent(branch)}`,revision);
 return <div className="reference-workspace"><Heading title={t('reports')} sub={kk?'Болжамды өткен сатылыммен тексеру':'Проверка прогноза на прошлых продажах'}/>
  <section className="reference-intro"><FlaskConical size={26}/><h2>{kk?'Болжам қаншалықты жақын болды?':'Насколько близок прогноз к факту?'}</h2><p>{kk?'Бір есептеудегі әдістер бірдей өткен кезеңде салыстырылады. Төмен қате сол тестте жақсырақ нәтижені білдіреді, бірақ болашаққа кепілдік бермейді.':'Методы внутри одного расчёта сравниваются на одном прошлом периоде. Меньшая ошибка означает лучший результат этого теста, но не гарантирует результат в будущем.'}</p></section>
  <div className="alert info"><FlaskConical size={19}/>{c.dataContext?.data_origin==='REAL'?t('realReportNotice'):kk?'Нақты үнем өлшенбеген. Зерттеу деректері — SYNTHETIC.':'Реальная экономия не измерялась. Данные исследования — SYNTHETIC.'}</div>
  <DataState state={state} t={t} retry={refresh}>{!items(state.data).length?<section className="panel reference-journal"><Table t={t} rows={[]} columns={[]}/><p className="reference-footnote">{kk?'Алдымен болжам есептеңіз. Тест нәтижелері осы жерде пайда болады.':'Сначала рассчитайте прогноз. Здесь появятся результаты его проверки.'}</p></section>:<>
   <p className="reference-footnote">{kk?'Осы бөлімшенің соңғы 20 есебі. Әр есептеудің тест кезеңі бөлек көрсетілген.':'Последние 20 расчётов филиала. Период проверки указан внутри каждого расчёта.'}</p>
   {items(state.data).map((report:Row)=><details className="panel report-entry" key={report.forecast_id}><summary><span><span className="reference-kicker">{kk?'Болжам күні':'Дата прогноза'}</span><strong>{date(report.target_date)}</strong></span><span>{report.data_origin??'—'} · {report.usage_mode??'—'}</span></summary><div className="report-entry-body">
    <p>{kk?'Тарихтың соңғы күні':'История по'}: {date(report.origin)}. {kk?'MAE — порциядағы орташа абсолют қате. WAPE — жалпы сатылымға қатысты қате. Нөлдік сатылымда WAPE анықталмайды.':'MAE — средняя абсолютная ошибка в порциях. WAPE — ошибка относительно суммарных продаж. При нулевой сумме продаж WAPE не определён.'}</p>
    <Table t={t} rows={report.metrics||[]} columns={[{key:'model',label:t('model'),render:r=><span>{modelName(r.model,kk)}<small className="reference-code">{r.model}</small></span>},{key:'test_start',label:kk?'Тест кезеңі':'Период проверки',render:r=>date(r.test_start)+' — '+date(r.test_end)},{key:'mae',label:'MAE · '+(kk?'порция':'порции'),numeric:true,render:r=>fmt(r.mae,2)},{key:'wape',label:'WAPE',numeric:true,render:r=>r.wape==null?(kk?'Анықталмайды':'Не определён'):fmt(Number(r.wape)*100,1)+'%'},{key:'coverage',label:kk?'Аралыққа түскен бақылаулар':'Наблюдения внутри интервала',numeric:true,render:r=>r.coverage==null?(kk?'Аралық жоқ':'Нет интервала'):fmt(Number(r.coverage)*100,1)+'%'}]}/>
    <p className="reference-footnote">{kk?'p10–p90 аралығының нысаналы қамтуы — 80%. Бұл «90% дәлдік» емес. Әртүрлі күндердің нәтижелерін бір тест ретінде салыстырмаңыз.':'Целевое покрытие интервала p10–p90 — 80%. Это не «90% точности». Результаты разных дат не относятся к одному тесту.'}</p>
    <button className="button secondary" onClick={()=>go('/forecasts/'+report.forecast_id)}>{kk?'Болжам мен әдістемені ашу':'Открыть прогноз и методику'}<ArrowRight size={16}/></button>
    <details className="reference-technical"><summary>{kk?'Қайталанатын есептеу деректері':'Данные воспроизводимости'}</summary><pre>{JSON.stringify(report.metadata||{},null,2)}</pre></details>
   </div></details>)}
  </>}</DataState>
 </div>;
}


function eventName(action:string,kk:boolean){
 const labels:Record<string,[string,string]>={'session.login':['Жүйеге кіру','Вход в систему'],'native.login':['Қолданбаға кіру','Вход в приложение'],'forecast.queued':['Болжам есептеуге жіберілді','Прогноз поставлен на расчёт'],'procurement.queued':['Сатып алу есептеуге жіберілді','Закупка поставлена на расчёт'],'plan.approved':['Жоспар бекітілді','План утверждён'],'plan.rejected':['Жоспар қабылданбады','План отклонён'],'import.committed':['Деректер импортталды','Данные импортированы'],'import.corrected':['Импорт деректері түзетілді','Данные импорта исправлены'],'stock.opened':['Қойма журналы ашылды','Открыт журнал склада'],'stock.movement_posted':['Қойма құжаты өткізілді','Проведён складской документ'],'stock.count_anchored':['Жаңа саналған қалдық қабылданды','Принят новый посчитанный остаток'],'recipe.activated':['Рецепт нұсқасы белсендірілді','Активирована версия рецепта'],'user.created':['Пайдаланушы қосылды','Пользователь добавлен'],'user.access_changed':['Рұқсат өзгерді','Изменён доступ'],'account.password_changed':['Құпиясөз өзгерді','Пароль изменён'],'account.password_reset':['Құпиясөз қайта орнатылды','Пароль сброшен'],'job.cancelled':['Есептеу тоқтатылды','Расчёт отменён'],'tenant.created':['Ұйым құрылды','Организация создана'],'tenant.real_source_configured':['Дерек көзі бапталды','Настроен источник данных'],'tenant.suspended':['Ұйым жұмысы тоқтатылды','Организация приостановлена'],'tenant.resumed':['Ұйым жұмысы жалғастырылды','Работа организации возобновлена']};
 return labels[action]?.[kk?0:1]||(kk?'Жүйе оқиғасы':'Событие системы');
}

export function Reference(c:Context & {section:string}){
 const {t,lang,branch,revision,refresh,section,user,go}=c,kk=lang==='kk',s=stockText(lang);
 const [cursor,setCursor]=useState('');useEffect(()=>setCursor(''),[section,branch,c.inventoryDate]);
 const supported=['inventory','recipes','suppliers','audit','settings'].includes(section);
 const referenceState=useData(section==='inventory'?null:section==='settings'||!supported?'/settings':`/${section}?${branch?'branch_id='+encodeURIComponent(branch)+'&':''}limit=50&cursor=${cursor||'0'}`,revision);
 const inventoryState=useCountedInventory(c,section==='inventory',cursor);
 const state=section==='inventory'?inventoryState:referenceState;
 const catalog=useData(section==='suppliers'?'/ingredients?limit=200':null,revision);
 const rows=items(state.data);let columns:any[]=[];
 const titles:Record<string,[string,string]>={inventory:['Қоймада не бар?','Что есть на складе?'],recipes:['Порциядан ингредиентке','От порции к ингредиентам'],suppliers:['Қаптамалар мен сатып алу шарттары','Упаковки и условия закупки'],audit:['Әр шешімнің ізі сақталады','У каждого решения есть история'],settings:['Жұмыс кеңістігі және рұқсаттар','Рабочее пространство и доступ']};
 const intros:Record<string,[string,string]>={inventory:['Саналған қор, есептелген қозғалыстар және түгендеумен салыстыру — үш бөлек қадам. Сатып алу үшін нақты жоспар күнінің қалдығы қажет.','Посчитанный остаток, движения журнала и сверка — три разных шага. Для закупки нужен остаток на точную дату плана.'],recipes:['Импортталған рецепт әр порцияның нетто құрамын көрсетеді. Шикізат шығыны шығымға бір рет бөлініп есептеледі. Күнге белсенді нұсқалар қойма бөлімінде басқарылады.','Импортированный рецепт задаёт состав одной порции нетто. Потребность в сырье учитывает выход один раз. Версии с датой действия управляются в разделе склада.'],suppliers:['Баға өлшем бірлігіне беріледі. Қаптама мөлшері мен қаптама саны бөлек көрсетілген. Жоспарды бекіту жеткізушіге тапсырыс жібермейді.','Цена задана за единицу сырья. Размер упаковки и число упаковок указаны отдельно. Утверждение плана не отправляет заказ поставщику.'],audit:['Кім, қашан және қандай әрекет жасағанын тексеріңіз. Оқиғалар автоматты сақталады және бұл бетте өзгертілмейді.','Проверьте, кто, когда и что сделал. События сохраняются автоматически и не редактируются на этой странице.'],settings:['Ұйым туралы мәліметтерді қараңыз, тіркелгі қауіпсіздігін басқарыңыз. Пайдаланушы рұқсаттарын тек әкімші өзгертеді.','Посмотрите сведения об организации и настройте безопасность аккаунта. Доступ пользователей меняет администратор.']};
 if(section==='inventory')columns=[{key:'ingredient_name',label:t('ingredient'),render:(r:Row)=>name(r.ingredient_name||r.ingredient_id)},
  {key:'lot_id',label:t('lot')},{key:'on_hand_qty',label:s('quantity'),numeric:true,render:(r:Row)=>r.on_hand_qty??'—'},{key:'unit',label:t('unit')},
  {key:'snapshot_date',label:t('snapshot'),render:(r:Row)=>validStockDay(r.snapshot_date)?date(r.snapshot_date):'—'},
  {key:'expiry_date',label:t('expiry'),render:(r:Row)=>validStockDay(r.expiry_date)?date(r.expiry_date):'—'},
  {key:'status',label:t('status'),render:(r:Row)=>{const status=lotStatus(r.expiry_date,c.inventoryDate);
   return <Badge tone={lotTones[status]}>{status==='unknown'?s('unknown'):t(status)}</Badge>}}];
 if(section==='audit')columns=[{key:'created_at',label:t('date'),render:(r:Row)=>String(r.created_at).slice(0,19).replace('T',' ')},{key:'action',label:kk?'Әрекет':'Действие',render:(r:Row)=><><strong>{eventName(r.action,kk)}</strong><small className="reference-code">{r.action}</small></>},{key:'actor_id',label:kk?'Орындаушы':'Исполнитель',render:(r:Row)=>r.actor_id===user.id?(kk?'Сіз':'Вы'):<span className="reference-id">{r.actor_id||'—'}</span>},{key:'details',label:t('reason'),render:(r:Row)=><>{r.details?.reason||'—'}<details className="reference-technical"><summary>{kk?'Оқиға деректері':'Подробности события'}</summary><p>{kk?'Нысан коды':'Код объекта'}: <span className="reference-id">{r.entity_id||'—'}</span></p><p>{t('branch')}: {r.branch_id||'—'}</p><pre>{JSON.stringify(r.details||{},null,2)}</pre></details></>}];
 const recipeGroups=section==='recipes'?Array.from(new Set(rows.map(r=>String(r.meal_id)))).map(id=>({id,rows:rows.filter(r=>String(r.meal_id)===id)})):[];
 const importKind=({inventory:'inventory_lots',recipes:'recipes',suppliers:'supplier_offers'} as Record<string,string>)[section];
 const stockImportQuery=new URLSearchParams({kind:'inventory_lots',return:'inventory',return_branch:branch});
 const linkedForecast=user.role==='warehouse'?null:new URLSearchParams(c.route.split('?')[1]||'').get('forecast');
 if(linkedForecast&&/^[A-Za-z0-9_-]{1,128}$/.test(linkedForecast)){stockImportQuery.set('forecast',linkedForecast);const productionId=new URLSearchParams(c.route.split('?')[1]||'').get('production_plan_id');if(productionId&&/^[A-Za-z0-9_-]{1,128}$/.test(productionId))stockImportQuery.set('production_plan_id',productionId);}
 const stockCountQuery=new URLSearchParams(stockImportQuery);stockCountQuery.set('entry','count');
 const mayCorrect=section==='inventory'&&countCorrectionAllowed(c)&&countedDay(c,c.inventoryDate)&&
  state.data?.data_origin===c.dataContext?.data_origin&&state.data?.usage_mode===c.dataContext?.usage_mode;
 const lotAction=mayCorrect?(r:Row)=>{
  const lot=countLot(r,branch,c.inventoryDate,c.dataContext?.data_origin);if(!lot)return null;
  const query=new URLSearchParams(stockImportQuery);query.set('entry','count-quantity');query.set('mode','correction');
  query.set('count_branch',branch);query.set('count_date',lot.snapshot_date);query.set('ingredient_id',lot.ingredient_id);query.set('lot_id',lot.lot_id);
  const href='/imports?'+query,label=kk?'Мөлшерін түзету':'Исправить количество';
  return <a className="text-button stock-lot-correct" href={href} aria-label={label+' · '+lot.ingredient_id+' · '+lot.lot_id}
   onClick={e=>{if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey){e.preventDefault();go(href)}}}>{label}</a>;
 }:undefined;
 if(lotAction)columns.push({key:'correct_quantity',label:kk?'Түзету':'Исправление',render:lotAction});
 const stockContext=c.dataContext,stockDay=stockContext?.business_date;
 const priceDay=stockContext?.data_origin==='SYNTHETIC'?stockContext.target_date:stockDay;
 const comparePrices=section==='suppliers'&&!!stockContext?.operations_enabled&&stockContext.branch_id===branch&&
  ['admin','manager','warehouse','analyst'].includes(user.role)&&matchesWorkspaceSource(stockContext,c)&&!!priceDay&&shiftDate(priceDay,0)===priceDay;
 const canEnterCount=section==='inventory'&&countCorrectionAllowed(c)&&!!branch&&!!stockContext&&matchesWorkspaceSource(stockContext,c)&&
  (stockContext.data_origin==='SYNTHETIC'||validStockDay(stockDay));
 const stockEmpty=section==='inventory'&&!state.loading&&!state.error?countEmptyKind(c,state.data,cursor):null;
 const countInside=stockEmpty==='missing'||stockEmpty==='empty';
 const countButton=(selectedDay?:string)=>{
  if(!canEnterCount||c.workspaceBlocked)return null;
  const query=new URLSearchParams(stockCountQuery);
  if(selectedDay&&countedDay(c,selectedDay)&&selectedDay!==stockDay&&stockContext?.data_origin==='REAL')query.set('count_day',selectedDay);
  return <button type="button" className="button secondary" onClick={()=>go('/imports?'+query)}>{kk?'Күн басындағы қалдықты енгізу':'Внести остатки на начало дня'}<ArrowRight size={16}/></button>;
 };
 const addOffer=section==='suppliers'&&manualCatalogAllowed(c);
 return <div className={'reference-workspace reference-'+section}><Heading title={section==='inventory'?(kk?'Қойма':'Склад'):t(section)} sub={section==='inventory'?(c.inventoryDate?date(c.inventoryDate)+' · '+t('snapshot'):t('snapshotMissing')):c.organization?.name||'—'} action={importKind&&canImport(c,section)?<button className="button secondary" onClick={()=>go(addOffer?'/imports?kind=supplier_offers&entry=supplier-offers':section==='inventory'?'/imports?'+stockImportQuery:'/imports?kind='+importKind)}>{addOffer?(kk?'Ұсыныс қосу':'Добавить предложение'):(kk?'CSV арқылы жаңарту':'Обновить через CSV')}<ArrowRight size={16}/></button>:undefined}/>
  {section!=='inventory'&&<section className="reference-intro"><span className="reference-kicker">{section==='settings'?<ShieldCheck size={22}/>:section==='audit'?<History size={22}/>:section==='recipes'?<BookOpen size={22}/>:<Package size={22}/>}</span><h2>{titles[section]?.[kk?0:1]||t(section)}</h2><p>{intros[section]?.[kk?0:1]}</p></section>}
  {section==='recipes'&&<MenuLaunch {...c}/>}
  {section==='suppliers'&&<SupplierOfferComparison context={c}/>}
  {comparePrices&&<div><button type="button" className="button secondary" onClick={()=>go('/inventory?'+new URLSearchParams({
   task:'prices',compare:'suppliers',price_branch:branch,price_date:priceDay!
  }))}>{kk?'Нақты сатып алу бағаларын салыстыру':'Сравнить цены фактических закупок'}<ArrowRight size={16} aria-hidden="true"/></button></div>}
  {section==='suppliers'&&catalog.error&&<p className="alert warning" role="status">{kk?'Ингредиент атаулары мен өлшемдерін жүктеу мүмкін болмады. Төменде ұсыныс кодтары көрсетілген. Бетті қайта жүктеңіз.':'Не удалось загрузить названия и единицы ингредиентов. Ниже показаны коды предложений. Обновите страницу.'}</p>}
  {section!=='inventory'&&<DataState state={state} t={t} retry={refresh}>{section==='settings'?<div className="reference-settings"><section className="panel settings-panel"><h2>{kk?'Ұйым туралы':'Об организации'}</h2>{[[kk?'Ұйым':'Организация',state.data?.organization?.name??'—'],[kk?'Уақыт белдеуі':'Часовой пояс',state.data?.organization?.timezone??state.data?.timezone??'—'],[kk?'Валюта':'Валюта',state.data?.organization?.currency??state.data?.currency??'—'],[t('dataPolicy'),state.data?.organization?.data_policy?t(state.data.organization.data_policy==='synthetic_only'?'syntheticOnly':state.data.organization.data_policy==='real_only'?'realOnly':'dataSetupPending'):'—'],[t('organizationStatus'),state.data?.organization?.status?t('organization_'+state.data.organization.status):'—']].map(([k,v])=><div className="settings-row" key={k}><h3>{k}</h3><span>{v}</span></div>)}<p className="reference-footnote">{kk?'Бұл мәліметтер тек оқылады. Өзгерту үшін ұйым әкімшісіне хабарласыңыз.':'Эти сведения доступны только для чтения. Для изменения обратитесь к администратору организации.'}</p></section><section className="panel settings-panel"><h2>{kk?'Сіздің рұқсатыңыз':'Ваш доступ'}</h2>{[[t('email'),user?.email],[kk?'Рөл':'Роль',roleName(user?.role,kk)],[t('branch'),user?.branch_ids.join(', ')||'—']].map(([k,v])=><div className="settings-row" key={k}><h3>{k}</h3><span>{v}</span></div>)}<p className="reference-footnote">{kk?'Рұқсаттар ұйым мен бөлімше шегінде қолданылады.':'Доступ действует в пределах организации и выбранных филиалов.'}</p></section></div>
   :section==='recipes'&&recipeGroups.length?<section className="panel reference-journal recipe-journal"><div className="reference-journal-heading"><h2>{kk?'Импортталған рецептура':'Импортированная рецептура'}</h2><button className="text-button" onClick={()=>go('/inventory?task=recipes')}>{kk?'Күнге белсенді нұсқалар':'Версии с датой действия'}<ArrowRight size={15}/></button></div><p className="reference-footnote">{kk?'Бұл бетте CSV жолдары көрсетілген. Бет бөлінгенде тағам құрамы келесі бетте жалғасуы мүмкін; толықтықты сатып алу есептеуі тексереді.':'Здесь показаны строки CSV. При пагинации состав блюда может продолжаться на следующей странице; полноту проверяет расчёт закупки.'}</p><ul className="recipe-board">{recipeGroups.map(group=>{const versions=Array.from(new Set(group.rows.map(r=>String(r.recipe_version??'—'))));return <li className="reference-recipe recipe-card" key={group.id}>
    <h3>{name(group.rows[0].meal_name||group.id)}</h3>
    <p className="recipe-meta">{group.rows.length} {kk?'ингредиент осы бетте':'ингредиентов на этой странице'} · {t('version')} {versions.join(', ')}</p>
    <ul className="recipe-ingredients">{group.rows.map(r=><li key={String(r.ingredient_id)}><span>{name(r.ingredient_name||r.ingredient_id)}</span><strong>{r.net_qty_per_portion??'—'} {r.unit||''}</strong></li>)}</ul>
    <SheetDetails className="supplier-offers" lang={lang} summary={<>{kk?'Шығым және толық құрам':'Выход и полный состав'}<ArrowRight size={14}/></>}><h2>{name(group.rows[0].meal_name||group.id)}</h2><p className="reference-footnote">{kk?'Бір порцияның нетто құрамы. Шығым коэффициенті шикізат шығынында бір рет ескеріледі.':'Нетто-состав одной порции. Коэффициент выхода учитывается в потребности сырья один раз.'}</p><Table t={t} rows={group.rows} columns={[{key:'ingredient_name',label:t('ingredient'),render:r=>name(r.ingredient_name||r.ingredient_id)},{key:'net_qty_per_portion',label:t('net'),numeric:true,render:r=>r.net_qty_per_portion??'—'},{key:'unit',label:t('unit')},{key:'yield_factor',label:t('yield'),numeric:true},{key:'recipe_version',label:t('version')}]}/></SheetDetails>
   </li>})}</ul><Pagination data={state.data} cursor={cursor} setCursor={setCursor}/></section>
   :section==='suppliers'&&rows.length?<section className="panel reference-journal supplier-board"><ul className="supplier-grid">{rows.map(supplier=>{const offers=supplier.offers||[],names=offers.map((r:Row)=>name(items(catalog.data).find(i=>String(i.ingredient_id)===String(r.ingredient_id))?.ingredient_name||r.ingredient_id));return <li className="reference-supplier supplier-card" key={supplier.supplier_id}><div className="supplier-card-head"><h2>{supplier.supplier_name}</h2><span className="supplier-lead">{Number(supplier.lead_time_days)===0?(kk?'Сол күні':'В тот же день'):supplier.lead_time_days==null?'—':(kk?supplier.lead_time_days+' күнде':'через '+supplier.lead_time_days+' дн.')}</span></div>
    <SupplierContact c={c} supplier={supplier.supplier_id} displayName={supplier.supplier_name} expectedName={supplier.supplier_name}/>
    {!offers.length?<p className="reference-footnote">{kk?'Жеткізушінің ұсыныстары жоқ. Сатып алу үшін «Деректер» бөлімінде ұсыныс қосыңыз.':'У поставщика нет предложений. Для расчёта закупки добавьте предложение в разделе «Данные».'}</p>:<><p className="supplier-count"><strong>{offers.length}</strong> {kk?'ұсыныс':'предложений'}</p><p className="supplier-items">{names.slice(0,5).join(' · ')}{names.length>5?(kk?` және тағы ${names.length-5}`:` и ещё ${names.length-5}`):''}</p><SheetDetails className="supplier-offers" lang={lang} summary={<>{kk?'Бағалар мен қаптамалар':'Цены и упаковки'}<ArrowRight size={14}/></>}><h2>{supplier.supplier_name}</h2><p className="reference-footnote">{kk?'Жеткізу':'Поставка'}: {supplier.lead_time_days??'—'} {kk?'күн':'дн.'}</p><Table t={t} rows={offers} columns={[{key:'ingredient_id',label:t('ingredient'),render:r=>name(items(catalog.data).find(i=>String(i.ingredient_id)===String(r.ingredient_id))?.ingredient_name||r.ingredient_id)},{key:'pack_qty',label:t('pack'),numeric:true,render:r=>`${r.pack_qty??'—'} ${items(catalog.data).find(i=>String(i.ingredient_id)===String(r.ingredient_id))?.unit||(kk?'өлшемі белгісіз':'ед. неизвестна')}`},{key:'unit_cost_kzt',label:t('unitCost'),numeric:true,render:r=>r.unit_cost_kzt??'—'},{key:'pack_cost',label:kk?'Қаптама бағасы':'Стоимость упаковки',numeric:true,render:r=>packCost(r.pack_qty,r.unit_cost_kzt)},{key:'min_packs',label:kk?'Ең аз қаптама':'Мин. упаковок',numeric:true},{key:'max_packs',label:kk?'Ең көп қаптама':'Макс. упаковок',numeric:true},{key:'lead_time_days',label:kk?'Жеткізу күні':'Дней доставки',numeric:true}]}/></SheetDetails></>}</li>})}</ul><Pagination data={state.data} cursor={cursor} setCursor={(v:string)=>{if(c.requestTransition)c.requestTransition(()=>setCursor(v));else setCursor(v)}}/></section>
   :<section className="panel reference-journal">{section==='inventory'&&<div className="stock-counted-heading"><h2>{s('counted')}</h2><p>{s('countedHint')}</p><p>{kk?'Жоқ жол — белгісіз қалдық. Нөлдік қалдық бөлек көрсетілуі керек.':'Отсутствующая строка — неизвестный остаток. Нулевой остаток указывается явно.'}</p></div>}<Table t={t} rows={rows} columns={columns}/><Pagination data={state.data} cursor={cursor} setCursor={setCursor}/></section>}
  </DataState>}
  {section==='inventory'&&<StockLedger {...c} countAction={countButton()} countActionInBalance={countInside} countedStock={
   <DataState state={state} t={t} retry={refresh}>
    <section className="panel reference-journal">
     <div className="stock-counted-heading">
      <h2>{s('counted')}</h2>{!stockEmpty&&<p>{s('countedHint')}</p>}
      {!stockEmpty&&<p>{kk?'Жоқ жол — белгісіз қалдық. Нөлдік қалдық бөлек көрсетілуі керек.':'Отсутствующая строка — неизвестный остаток. Нулевой остаток указывается явно.'}</p>}
     </div>
     {stockEmpty?<InventoryCountEmpty c={c} kind={stockEmpty} action={countButton(stockEmpty==='empty'?c.inventoryDate:undefined)} onFirst={()=>setCursor('')}/>:<>
      {state.data?.data_origin===stockContext?.data_origin&&state.data?.usage_mode===stockContext?.usage_mode&&<StockCountSheet context={c}/>}
      <StockShelf key={JSON.stringify([branch,c.inventoryDate,cursor])} renderLotAction={lotAction} rows={rows} columns={columns} day={c.inventoryDate}
       total={state.data?.total} cursor={cursor} nextCursor={state.data?.next_cursor} t={t} lang={lang}/>
      <Pagination data={state.data} cursor={cursor} setCursor={setCursor}/>
     </>}
    </section>
   </DataState>
  }/>}
  {section==='settings'&&<><section className="panel reference-security"><AccountSecurity {...c}/></section>{user?.role==='admin'&&<section className="panel reference-profiles"><BranchProfiles {...c}/></section>}{user?.role==='admin'&&<section className="panel reference-access"><UserAdmin {...c}/></section>}</>}
 </div>;
}
