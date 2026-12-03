import InputProvenance from './InputProvenance';
import SupplierOrderDownload from './SupplierOrderDownload';
import ProcurementBudgetRecovery from './ProcurementBudgetRecovery';
import ProcurementMenuCapacity from './ProcurementMenuCapacity';
import ApprovalOverlap from './ApprovalOverlap';
import ForecastExplanation from './ForecastExplanation';
import ForecastPortionAdjustment from './ForecastPortionAdjustment';
import AutoModelEvidence from './AutoModelEvidence';
import ProductionPlanning,{ProductionBasisSelector,ProductionEvidence,productionQuery,useProductionPlan} from './ProductionPlanning';
import HistoryCoverage from './HistoryCoverage';
import ContinuousHistoryEvidence from './ContinuousHistoryEvidence';
import InventoryCoverage from './InventoryCoverage';
import StockPlanEvidence from './StockPlanEvidence';
import ForecastChart from './ForecastChart';
import {useEffect,useRef,useState} from 'react';
import {AlertTriangle,Activity,ChartNoAxesCombined,FileCode2,Gauge,Layers,ArrowRight,ArrowDownToLine,Check,ChevronLeft,History,ShoppingBasket,SlidersHorizontal,Sparkles,ShieldCheck,X} from 'lucide-react';
import {SheetBackdrop,SheetClose,SheetDetails} from './Sheet';
import {ForecastFactorDetails} from './ForecastFactors';
import {api,type Context,type Row,type Lang,useData,items,name,fmt,date,shiftDate,money,Heading,Button,Badge,DataState,Table,ErrorBox} from './shared';
import JobPanel from './JobPanel';
import RecentRuns from './RecentRuns';
import './planning-ui.css';
import './planning-workflow.css';

const wording=(lang:Lang,kk:string,ru:string)=>lang==='kk'?kk:ru;
const modelName=(model:string,lang:Lang)=>({auto_history:wording(lang,'Бөлімшенің тарихы бойынша таңдау','Подобрать метод по истории филиала'),seasonal_naive_7:wording(lang,'Өткен аптаның ұқсас күні','Такой же день прошлой недели'),rolling_mean_28:wording(lang,'Соңғы 28 күннің орташа мәні','Среднее за последние 28 дней'),hist_gradient_boosting:wording(lang,'Тарихтан үйренетін модель · HGB','Модель на истории продаж · HGB'),hist_gradient_boosting_factors:wording(lang,'Факторлы модель · HGB + 20 фактор','Модель с факторами · HGB + 20 факторов')}[model]||model||'—');
const modelHelp=(model:string,lang:Lang)=>({auto_history:wording(lang,'Үш әдісті өткен сатылыммен салыстырып, таңдалған әдісті кейінгі күндерде тексереді.','Сравнивает три метода на прошлых продажах. Для проверки выбранного метода оставляет отдельные, более поздние даты.'),seasonal_naive_7:wording(lang,'Бір апта бұрын осы күні сатылған порция санын негізге алады.','Берёт за основу число проданных порций в этот день неделю назад.'),rolling_mean_28:wording(lang,'Әр тағамның өткен 28 күндегі орташа сатылымын қолданады.','Использует средние продажи каждого блюда за предыдущие 28 дней.'),hist_gradient_boosting:wording(lang,'Өткен сатылым үлгілерінен үйренеді. Есептелген жағдайда болжам аралығын да көрсетеді.','Учится на закономерностях прошлых продаж. Показывает диапазон, если он рассчитан.'),hist_gradient_boosting_factors:wording(lang,'Тарихқа қоса мерекелерді, Ораза мен айтты, мектеп демалысын, температура болжамын, бөлімшенің жұмысын, бағаны және акцияны ескереді. Болжам күніне алдын ала белгілі мәндер ғана алынады.','Кроме истории учитывает праздники, Рамадан и айты, каникулы, прогноз температуры, работу филиала, цену и акции. Берутся только значения, известные заранее на день прогноза.')}[model]||'');
const strategyName=(strategy:string,lang:Lang)=>({point:wording(lang,'Негізгі болжам бойынша','По точечному прогнозу'),p50:wording(lang,'Медианалық баға бойынша · p50','По медианной оценке · p50'),p90_stress:wording(lang,'Жоғары қажеттілік · p90','Повышенная потребность · p90')}[strategy]||strategy||'—');
const forecastTitle=(target:unknown,lang:Lang)=>wording(lang,`${date(target)} күніне болжам`,`Прогноз на ${date(target)}`);
const planTitle=(target:unknown,lang:Lang)=>wording(lang,`${date(target)} күніне сатып алу`,`Закупка на ${date(target)}`);
const createdAt=(value:unknown,lang:Lang)=>value?new Date(String(value)).toLocaleString(lang==='kk'?'kk-KZ':'ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
const finite=(value:unknown)=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));

function useScopedPlanningData(path:string|null,scope:string){
 const key=scope+'\0'+path;
 const[state,setState]=useState<{scope:string;data:any;loading:boolean;error:any}>({scope:'',data:null,loading:true,error:null});
 useEffect(()=>{let active=true;const controller=new AbortController();setState({scope:key,data:null,loading:!!path,error:null});
  if(path)void api.request(path,{signal:controller.signal})
   .then(data=>{if(active)setState({scope:key,data,loading:false,error:null})})
   .catch(error=>{if(active)setState({scope:key,data:null,loading:false,error})});
  return()=>{active=false;controller.abort()};
 },[key,path]);
 // Never expose the previous branch's options during a scope transition.
 return state.scope===key?state:{scope:key,data:null,loading:!!path,error:null};
}

export function Forecasts(c:Context & {id?:string}) {
 const{t,lang,branch,revision,refresh,go,id,user,online}=c;
 const canPlan=c.dataContext?.operations_enabled===true&&['admin','manager'].includes(user?.role||'');
 const state=useData(id?`/forecasts/${id}`:`/forecasts?branch_id=${branch}&limit=200`,revision),meals=useData('/meals?limit=200');
 const[productionLocked,setProductionLocked]=useState(false);
 const productionId=new URLSearchParams(c.route.split('?')[1]||'').get('production_plan_id')||'';
 const production=useProductionPlan(c,id||'',productionId);
 const productionSuffix=productionQuery(productionId),flowBlocked=productionLocked||!!productionId&&!production.ready;
 const [tailScope,setTailScope]=useState<string|null>(null),actions=useRef<HTMLDivElement>(null);
 const [reserveScope,setReserveScope]=useState<string|null>(null);
 const [outlookScope,setOutlookScope]=useState<string|null>(null);
 const[model,setModel]=useState('seasonal_naive_7'),[runId,setRunId]=useState(''),[err,setErr]=useState<any>(null),[busy,setBusy]=useState(false),[filter,setFilter]=useState(''),[historyOpen,setHistoryOpen]=useState(false),[runsOpen,setRunsOpen]=useState(false);
 useEffect(()=>{setRunId('');setErr(null)},[branch,id]);
 useEffect(()=>{setFilter('');setHistoryOpen(false);setRunsOpen(false)},[branch]);
 useEffect(()=>{if(id&&state.data?.branch_id&&String(state.data.branch_id)!==branch)c.setBranch(String(state.data.branch_id))},[id,state.data,branch]);
 const maxOrigin=c.dataContext?.max_forecast_origin??(c.dataContext?.business_date?shiftDate(c.dataContext.business_date,-1):undefined);
 const todayOrigin=c.dataContext?.data_origin==='REAL'&&c.forecastOrigin===c.dataContext?.business_date;
 const finalization=c.dataContext?.current_finalization;
 const todayAllowed=Boolean(finalization?.id&&finalization.business_date===c.forecastOrigin&&maxOrigin===c.forecastOrigin);
 const validOrigin=Boolean(c.forecastOrigin)&&(!maxOrigin||c.forecastOrigin<=maxOrigin)&&(!todayOrigin||todayAllowed)&&(!c.dataContext?.history_start||c.forecastOrigin>=c.dataContext.history_start);
 const requestScope=JSON.stringify([user?.organization_id,user?.id,user?.role,branch,c.dataContext?.data_origin,c.dataContext?.usage_mode,c.dataContext?.source,c.forecastOrigin,todayOrigin?finalization?.id:null]),liveScope=useRef(requestScope);liveScope.current=requestScope;
 const tailAvailable=canPlan&&c.dataContext?.data_origin==='REAL'&&c.dataContext.branch_id===branch&&c.dataContext.source?.branch_id===branch;
 const includeTail=tailAvailable&&tailScope===requestScope;
 const forecastError=err?.scope===requestScope?err.error:null;
 const refused=forecastError?.code==='DATA_HISTORY_INCOMPLETE'?forecastError.details?.coverage:null;
 const insufficientTail=refused?.origin===c.forecastOrigin&&Array.isArray(refused.meals)&&
  refused.meals.some((row:Row)=>row?.last_date!==c.forecastOrigin||row.continuous_days_through_origin<84);
 function chooseTail(){if(tailAvailable&&!busy&&!runId&&validOrigin){setTailScope(requestScope);setErr(null);actions.current?.querySelector('button')?.focus()}}
 const reserveKey=JSON.stringify([requestScope,c.dataContext?.data_origin,c.dataContext?.usage_mode]);
 const includeReserve=model==='hist_gradient_boosting'&&reserveScope===reserveKey;
 const includeOutlook=model==='hist_gradient_boosting'&&outlookScope===reserveKey;
 useEffect(()=>{setReserveScope(null);setOutlookScope(null)},[reserveKey,id]);
 async function start(){if(!canPlan||!validOrigin||!online||busy||runId)return;const scope=requestScope,csrf=api.csrf,current=()=>liveScope.current===scope&&api.csrf===csrf;setBusy(true);setErr(null);try{const r=await api.post('/forecasts',{branch_id:branch,origin:c.forecastOrigin,model,...(includeTail?{history_window:'continuous_tail'}:{}),...(includeReserve?{calibrate_upper:true}:{}),...(includeOutlook?{weekly_outlook:true}:{}),...(todayOrigin?{expected_finalization_id:finalization!.id}:{})});if(current())setRunId(r.run_id)}catch(e){if(current())setErr({scope,error:e})}finally{if(current())setBusy(false)}}
 useEffect(()=>{setTailScope(null);setBusy(false);setErr(null);setRunId('')},[requestScope,id]);
 const d=state.data||{},result=d.result||d,predictions:Row[]=result.predictions||[];
 const nextStockMissing=Boolean(c.dataContext?.data_origin==='REAL'&&result.target_date&&c.dataContext.business_date&&result.target_date>c.dataContext.business_date&&!c.dataContext.inventory_dates?.includes(result.target_date));
 const total=predictions.length&&predictions.every(row=>finite(row.point_forecast))?predictions.reduce((sum,row)=>sum+Number(row.point_forecast),0):null;
 const interval=predictions.some(row=>row.p10!=null);
 const forecastRows=items(state.data).filter(row=>!filter||row.target_date===filter);
 const dayForecast=!id?items(state.data).find(row=>row.target_date===shiftDate(c.forecastOrigin,1)):null;
 return <div className="planning-page">
  <Heading title={id&&result.target_date?forecastTitle(result.target_date,lang):wording(lang,'Болжам','Прогноз')} sub={wording(lang,'Порция болжамы — дайындауға арналған бағдар. Бұл бекітілген өндірістік жоспар емес.','Прогноз порций — ориентир для приготовления. Это не утверждённый производственный план.')} action={id?<Button secondary onClick={()=>go('/forecasts')}><ChevronLeft size={16}/>{t('viewAll')}</Button>:undefined}/>
  {!canPlan&&<div className="alert info" role="status">{t('readOnlyPlanning')}</div>}
  {/* History and past runs are tools, not page sections: chips that open a sheet. */}
  {!id&&<div className="page-tools">
   <details name="page-sheet" className="panel planning-history planning-history-disclosure" open={historyOpen} onToggle={e=>setHistoryOpen(e.currentTarget.open)}><summary><History size={15}/>{wording(lang,'Басқа күндер мен есептеулер тарихы','Другие дни и история расчётов')}</summary>{historyOpen&&<SheetBackdrop close={()=>setHistoryOpen(false)}/>}<div className="sheet"><SheetClose close={()=>setHistoryOpen(false)} lang={lang}/><div className="panel-heading"><div><h2>{wording(lang,'Сақталған болжамдар','Сохранённые прогнозы')}</h2><p>{wording(lang,'Нәтижені ашып, сатып алу жоспарына өтіңіз.','Откройте результат и перейдите к закупке.')}</p></div><div className="planning-list-filter"><label>{wording(lang,'Болжам күні бойынша','По дате прогноза')}<input type="date" value={filter} onChange={e=>setFilter(e.target.value)}/></label>{filter&&<button className="text-button" onClick={()=>setFilter('')}>{wording(lang,'Тазарту','Сбросить')}</button>}</div></div><DataState state={state} t={t} retry={refresh}><Table t={t} rows={forecastRows} rowClick={row=>go('/forecasts/'+row.id)} columns={[{key:'target_date',label:t('forecast'),render:row=><strong>{forecastTitle(row.target_date,lang)}</strong>},{key:'model',label:t('model'),render:row=>modelName(row.model,lang)},{key:'created_at',label:wording(lang,'Есептелген уақыты','Время расчёта'),render:row=>createdAt(row.created_at,lang)},{key:'data_origin',label:t('data'),render:row=><Badge>{row.data_origin??'—'}</Badge>}]}/></DataState></div></details>
   <details name="page-sheet" className="panel planning-runs-disclosure" open={runsOpen} onToggle={e=>setRunsOpen(e.currentTarget.open)}><summary><Activity size={15}/>{t('jobHistory')}</summary>{runsOpen&&<SheetBackdrop close={()=>setRunsOpen(false)}/>}<div className="sheet"><SheetClose close={()=>setRunsOpen(false)} lang={lang}/><RecentRuns key={branch+':'+runId+':'+revision} branch={branch} kind="forecast" t={t} lang={lang} onSelect={setRunId}/></div></details>
  </div>}
  {dayForecast&&<section className="planning-day-entry" aria-label={wording(lang,'Осы күнге сақталған болжам','Сохранённый прогноз на этот день')}><Check size={18} className="day-entry-mark"/><div><span className="planning-eyebrow">{wording(lang,'Осы күнге есептеу бар','На этот день уже есть расчёт')}</span><h2>{forecastTitle(dayForecast.target_date,lang)}</h2></div><Button onClick={()=>go('/forecasts/'+dayForecast.id)}>{wording(lang,'Күн болжамын ашу','Открыть прогноз дня')}<ArrowRight size={17}/></Button></section>}
  {!id&&<section className="planning-workbench planning-composer" aria-label={wording(lang,'Жаңа болжам','Новый прогноз')}>
   <div className="planning-form">
    <h2>{wording(lang,'Жаңа болжам','Новый прогноз')}</h2>
    {/* One sentence of controls: history end → forecast day → method → calculate. */}
    <div className="composer-row">
     <label>{t('originDate')}<input type="date" aria-label={t('originDate')} value={c.forecastOrigin} min={c.dataContext?.history_start||undefined} max={maxOrigin||undefined} disabled={!canPlan||!c.dataContext?.dates_editable} onChange={event=>c.setForecastOrigin(event.target.value)}/></label>
     <ArrowRight size={18} className="composer-arrow" aria-hidden="true"/>
     <label className="planning-preview"><span className="planning-eyebrow">{t('targetDate')}</span><input className="planning-date" value={date(shiftDate(c.forecastOrigin,1))} readOnly/></label>
     <details className="planning-options"><summary><span className="planning-eyebrow">{wording(lang,'Есептеу әдісі','Способ расчёта')}</span><strong>{modelName(model,lang)}</strong></summary><div className="forecast-method-sheet"><label>{t('model')}<select aria-label={t('model')} disabled={!canPlan||busy||!!runId} value={model} onChange={e=>{setReserveScope(null);setOutlookScope(null);setModel(e.target.value)}}>{['auto_history','seasonal_naive_7','rolling_mean_28','hist_gradient_boosting','hist_gradient_boosting_factors'].map(key=><option key={key} value={key}>{modelName(key,lang)}</option>)}</select><small>{modelHelp(model,lang)}</small></label>{model==='hist_gradient_boosting'&&<div className="reserve-choice"><label><input type="checkbox" data-testid="reserve-opt-in" checked={includeReserve} disabled={!canPlan||busy||!!runId} onChange={e=>setReserveScope(e.target.checked?reserveKey:null)}/>{wording(lang,'Дайындауға қосымша қорды салыстыру','Сравнить дополнительный резерв порций')}</label><small>{wording(lang,'Әр тағамға кемінде 112 күн тарих керек. Бөлек есеп қосымша уақыт алады және тарихи кезеңде қосылған порциялар мен шектен асқан күндерді көрсетеді.','Нужны 112 дней истории по каждому блюду. Отдельный расчёт займёт дополнительное время и покажет на прошлом периоде число превышений и добавленных порций.')}</small></div>}
      {model==='hist_gradient_boosting'&&<div className="reserve-choice">
       <label><input type="checkbox" data-testid="outlook-opt-in" checked={includeOutlook} disabled={!canPlan||busy||!!runId} onChange={e=>setOutlookScope(e.target.checked?reserveKey:null)}/>{wording(lang,'14 күндік сұранысты бағалау','Оценить спрос на 14 дней')}</label>
       <small>{wording(lang,'Әр тағамға қатарынан кемінде 140 күн сату тарихы керек. Екі аптаның сатылымын бағалап, оны өткен аптаны қайталаумен салыстырамыз.','Нужны продажи каждого блюда за 140 дней подряд. Модель оценит продажи на две недели и сравнит свою ошибку с повторением прошлой недели.')}</small>
      </div>}
      {tailAvailable&&<div className="reserve-choice"><label><input type="checkbox" data-testid="continuous-history-opt-in" checked={includeTail} disabled={busy||!!runId||!validOrigin||(!includeTail&&insufficientTail)} onChange={e=>{setTailScope(e.target.checked?requestScope:null);setErr(null)}}/>{wording(lang,'Әр тағамның соңғы үздіксіз тарихын алу','Использовать последнюю непрерывную историю каждого блюда')}</label>
       <small>{insufficientTail?wording(lang,'Кемінде бір тағам бойынша таңдалған күнге дейін 84 күн қатарынан жазылмаған. Сату жазбаларын тексеріңіз.','Хотя бы по одному блюду нет 84 дней подряд до выбранной даты. Проверьте исходные записи продаж.'):
        wording(lang,'Әр тағамға таңдалған күнді қоса алғанда кемінде 84 күн қатарынан қажет. Соңғы үзілістен бұрынғы жазбалар есепке кірмейді.','Для каждого блюда нужны хотя бы 84 дня подряд, включая выбранную дату. Записи до последнего пропуска остаются вне расчёта.')}</small></div>}
     </div></details>
     <div className="planning-form-actions" ref={actions}><Button disabled={busy||!!runId||!online||!canPlan||!validOrigin} onClick={start}><Sparkles size={17}/>{t('calculate')}<ArrowRight size={17}/></Button></div>
    </div>
    {includeTail&&<p role="status" data-testid="continuous-history-selected">{wording(lang,'Үздіксіз тарих таңдалды. Әр тағам үшін соңғы үзілістен кейінгі сату жазбалары алынады. Болжамды бастау үшін «Есептеу» түймесін басыңыз.','Выбрана непрерывная история. Для каждого блюда будут взяты продажи после последнего пропуска. Чтобы запустить прогноз, нажмите «Рассчитать».')}</p>}
    <p className="planning-help">{wording(lang,'Болжам тарихтың соңғы күнінен кейінгі бір күнге жасалады. Әр тағамға кемінде 84 күндік үздіксіз сатылым тарихы қажет.','Прогноз строится на один день после конца истории. Для каждого блюда нужны минимум 84 непрерывных дня продаж.')} <button className="text-button" onClick={()=>go('/sales')}>{wording(lang,'Сатылым тарихын қарау','Посмотреть историю продаж')}</button></p>
    {todayOrigin&&todayAllowed&&<p className="planning-help">{wording(lang,'Бүгін қызмет көрсетудің аяқталғаны расталды. Болжам келесі күнге жасалады. Қайта ашу осы негізді ескіртеді. Ертеңгі сатып алуға дәл сол күннің саналған қор кесіндісі қажет.','Обслуживание сегодня подтверждено как завершённое. Прогноз строится на завтра. Повторное открытие сделает это основание устаревшим. Для закупки на завтра нужен пересчитанный срез остатков точно на эту дату.')}</p>}
    {!validOrigin&&<p className="planning-blocker" role="status">{wording(lang,'Тарих шегінде аяқталған күнді таңдаңыз.','Выберите завершённый день в пределах доступной истории.')}</p>}
    {!online&&<p className="planning-blocker">{wording(lang,'Байланыс жоқ. Есептеу үшін интернет байланысын қалпына келтіріңіз.','Нет соединения. Для расчёта восстановите связь.')}</p>}
   </div>
  </section>}
  {forecastError&&<ErrorBox error={forecastError} t={t}/>}{forecastError?.code==='DATA_HISTORY_INCOMPLETE'&&<HistoryCoverage details={forecastError.details} origin={c.forecastOrigin} onUseTail={tailAvailable&&!includeTail&&!busy&&!runId&&validOrigin?chooseTail:undefined} t={t} lang={lang} go={go} importUrl={'/imports?kind=daily_sales&return=forecasts&return_branch='+encodeURIComponent(branch)}/>}
  {!!runId&&<JobPanel key={runId} runId={runId} t={t} onDismiss={()=>setRunId('')} onDone={(key:string)=>{setRunId('');refresh();go('/forecasts/'+key)}}/>}
  <DataState state={state} t={t} retry={refresh}>{id?<>
   <div className="page-tools" key={id}>
    {['admin','manager','analyst'].includes(user?.role||'')&&<SheetDetails lazy group="page-sheet" className="panel detail-panel" lang={lang} summary={<><SlidersHorizontal size={15}/>{wording(lang,'Порцияға түзетуді тексеру','Проверить поправку к порциям')}</>}>
     <ForecastPortionAdjustment context={c} forecast={{...result,...d}} id={id} meals={items(meals.data)}/>
    </SheetDetails>}
    <SheetDetails lazy group="page-sheet" className="panel detail-panel planning-chart-disclosure" lang={lang} summary={<><ChartNoAxesCombined size={15}/>{result.metadata?.weekly_outlook?wording(lang,'Сатылым тарихы және 14 күндік болжам','История продаж и прогноз на 14 дней'):result.metadata?.prep_upper?wording(lang,'Сатылым тарихы және порция қоры','История продаж и резерв порций'):wording(lang,'Сатылым тарихымен салыстыру','Сравнить с историей продаж')}</>}><ForecastChart result={result} branch={branch} t={t} lang={lang} meals={items(meals.data)}/></SheetDetails>
    <SheetDetails group="page-sheet" className="panel detail-panel metrics-panel" lang={lang} summary={<><Gauge size={15}/>{wording(lang,'Болжам сапасы және әдістерді салыстыру','Качество прогноза и сравнение методов')}</>}><MetricsTable result={result} t={t} lang={lang}/></SheetDetails>
    {result.metadata?.factor_model&&<SheetDetails group="page-sheet" className="panel detail-panel forecast-factors-disclosure" lang={lang} summary={<><Layers size={15}/>{wording(lang,'Болжам факторлары','Факторы прогноза')}</>}><ForecastFactorDetails meta={result.metadata.factor_model} context={c}/></SheetDetails>}
    <SheetDetails group="page-sheet" className="panel detail-panel" lang={lang} summary={<><FileCode2 size={15}/>{wording(lang,'Болжамның техникалық мәліметтері','Технические сведения о прогнозе')}</>}><h2>{wording(lang,'Болжамның техникалық мәліметтері','Технические сведения о прогнозе')}</h2><p>{wording(lang,'Есептеу коды','Код расчёта')}: {id} · {result.model}</p><pre>{JSON.stringify(result.metadata,null,2)}</pre><p>{wording(lang,'Мақсат — байқалған сатылым units_sold. Жасырын сұраныс пен oracle деректері оқытуға кірмейді.','Цель — наблюдаемые продажи units_sold. Скрытый спрос и oracle данные исключены из обучения.')}</p></SheetDetails>
   </div>
   <InputProvenance data={d} context={c}/>
   <div className="forecast-result-hero"><div><span className="planning-eyebrow">{wording(lang,'Күтілетін сатылым','Ожидаемые продажи')}</span><strong className="forecast-result-number">{fmt(total,1)} <span>{wording(lang,'порция','порций')}</span></strong><p>{wording(lang,'Барлық тағамдардың нүктелік болжамдарының қосындысы.','Сумма точечных прогнозов по всем блюдам.')}</p></div><div className="forecast-result-context"><span>{modelName(result.model,lang)}</span><strong>{date(result.target_date)}</strong><Badge>{result.data_origin??d.data_origin??'—'}</Badge></div></div>
   {id&&<ContinuousHistoryEvidence result={{...result,...d}} context={c} expectedId={id}/>}
   <AutoModelEvidence result={result} lang={lang} label={modelName}/>
   <div className="alert info"><Activity size={19}/><span>{t('observed')} · {interval?t('interval'):t('noInterval')}</span></div>
   <ForecastExplanation forecast={d} context={c} meals={items(meals.data)}/>
   {String(d.branch_id)===branch&&<ProductionPlanning context={c} forecast={d} forecastId={id} meals={items(meals.data)} selectedId={productionId} onSelect={value=>go('/forecasts/'+encodeURIComponent(id)+(value?'?production_plan_id='+encodeURIComponent(value):''))} onLocked={setProductionLocked}/>}
   {nextStockMissing&&<p className="planning-blocker" role="status">{wording(lang,`${date(result.target_date)} күніне саналған қор кесіндісі жоқ. Сатып алу сол күннің нақты қоры тексерілгенде қолжетімді болады.`, `Нет пересчитанного среза остатков на ${date(result.target_date)}. Закупка станет доступна после проверки фактических остатков на эту дату.`)}</p>}
   <section className="planning-next-step" aria-label={wording(lang,'Болжамнан кейін','После прогноза')}><div><span className="planning-eyebrow">02 / {wording(lang,'Қалдықтарды тексеру','Проверка остатков')}</span><h2>{wording(lang,'Қанша сатып алу керегін біліңіз','Узнайте, сколько нужно докупить')}</h2><p>{wording(lang,`${date(result.target_date)} күніне саналған қалдықтарды тексеріңіз. Содан кейін рецепттер мен жеткізушілерді ескеріп сатып алуды есептеңіз.`, `Проверьте посчитанные остатки на ${date(result.target_date)}. Затем рассчитайте закупку с учётом рецептов и поставщиков.`)}</p>{productionId&&<p className="production-help">{wording(lang,'Сатып алуға таңдалған сақталған дайындау нұсқасы беріледі.','В закупку передаётся выбранный сохранённый вариант приготовления.')}</p>}<p className="muted">{wording(lang,'Болжам қоймадағы қорды өзгертпейді және дайындауға тапсырма жібермейді.','Прогноз не меняет складской остаток и не отправляет задание на приготовление.')}</p></div><div className="planning-next-actions"><Button disabled={flowBlocked} onClick={()=>go('/inventory?forecast='+encodeURIComponent(id||'')+productionSuffix)}>{wording(lang,'Қалдықтарды тексеру','Проверить остатки')}<ArrowRight size={17}/></Button><button className="text-button" disabled={!canPlan||flowBlocked||nextStockMissing} onClick={()=>go('/procurement?forecast='+encodeURIComponent(id||'')+productionSuffix)}>{wording(lang,'Қалдықтар дайын — сатып алуға өту','Остатки готовы — перейти к закупке')}<ArrowRight size={15}/></button></div></section>
  </>:null}</DataState>
 </div>;
}

function MetricsTable({result,t,lang}:{result:any;t:(key:string)=>string;lang:Lang}) {
 const metrics=Array.isArray(result.metrics)?result.metrics:result.selected_model_metrics?[{model:result.model,...result.selected_model_metrics}]:[];
 return <><h2>{wording(lang,'Болжам сапасы және әдістерді салыстыру','Качество прогноза и сравнение методов')}</h2><p>{wording(lang,'Кейінгі 28 күндік уақыттық тест. Бұл өлшемдер болашақ дәлдікке кепілдік бермейді. WAPE сатылым сомасы нөл болса есептелмейді.','Временной тест на последующих 28 днях. Эти метрики не гарантируют будущую точность. WAPE недоступен при нулевой сумме продаж.')}</p><Table t={t} rows={metrics} columns={[{key:'model',label:t('model'),render:row=>modelName(row.model,lang)},...['mae','rmse','wape','bias','coverage','n'].map(key=>({key,label:key.toUpperCase(),numeric:true,render:(row:Row)=>fmt(row[key]??row[key.toUpperCase()]??(key==='n'?row.n_observations:undefined),4)}))]}/></>;
}
function Modal({title,close,closeLabel,children}:any) {
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const d=ref.current,previous=document.activeElement as HTMLElement|null;d?.showModal();return()=>{d?.close();previous?.focus()}},[]);
 return <dialog className="planning-dialog" ref={ref} aria-labelledby="planning-dialog-title" onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===e.currentTarget)close()}}><div className="dialog-head"><h2 id="planning-dialog-title">{title}</h2><button className="icon-button" onClick={close} aria-label={closeLabel}><X size={20}/></button></div>{children}</dialog>;
}

function DecisionReceipt({plan,context}:{plan:Row;context:Context}) {
 const{lang,user,go,organization}=context;
 const[receipt,setReceipt]=useState<Row|null>(null),[cursor,setCursor]=useState('0'),[next,setNext]=useState<string|null>(null),[attempt,setAttempt]=useState(0),[loading,setLoading]=useState(true),[unavailable,setUnavailable]=useState(false),[viewed,setViewed]=useState(0);
 useEffect(()=>{
  let active=true;const controller=new AbortController();setLoading(true);setUnavailable(false);setNext(null);
  // The plan's created_at is calculation time. Decision identity/time comes only
  // from its exact branch, entity, action and version in the existing audit API.
  const query=new URLSearchParams({branch_id:String(plan.branch_id),limit:'200',cursor});
  void api.request('/audit?'+query.toString(),{signal:controller.signal}).then(data=>{
   if(!active)return;
   const rows:Row[]=Array.isArray(data.items)?data.items:[];
   const match=rows.find(row=>String(row.branch_id)===String(plan.branch_id)&&row.entity_id===plan.id&&row.action==='plan.approved'&&Number(row.details?.version)===Number(plan.version));
   setReceipt(match||null);setViewed(count=>count+rows.length);
   const candidate=data.next_cursor==null?null:String(data.next_cursor);
   setNext(candidate!==null&&/^\d+$/.test(candidate)&&Number(candidate)>Number(cursor)?candidate:null);
  }).catch(()=>{if(active)setUnavailable(true)}).finally(()=>{if(active)setLoading(false)});
  return()=>{active=false;controller.abort()};
 },[plan.id,plan.branch_id,plan.version,cursor,attempt]);
 const timestamp=receipt?.created_at,validTimestamp=typeof timestamp==='string'&&Number.isFinite(Date.parse(timestamp));
 let timeText='—';
 if(validTimestamp){
  let zone=organization?.timezone||'UTC';
  try{timeText=new Intl.DateTimeFormat(lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(new Date(timestamp))+' · '+zone}
  catch{zone='UTC';timeText=new Intl.DateTimeFormat(lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(new Date(timestamp))+' · '+zone}
 }
 const actor=typeof receipt?.actor_id==='string'&&receipt.actor_id?receipt.actor_id:null;
 const ownDecision=actor!==null&&actor===user.id;
 return <section className="decision-receipt" aria-label={wording(lang,'Жоспар бойынша шешім','Решение по плану')}>
  <div className="decision-receipt-heading"><Check size={22}/><div><h2>{wording(lang,'Бекітілген шешім','Утверждённое решение')}</h2><p>{wording(lang,'Шешім сақталды. Жеткізушіге тапсырыс жіберілген жоқ.','Решение сохранено. Заказ поставщику не отправлен.')}</p></div><Badge>{context.t('version')} {plan.version}</Badge></div>
  {loading?<p className="decision-receipt-status" role="status">{wording(lang,'Бекіту мәліметтері журналдан жүктелуде.','Загружаем сведения об утверждении из журнала.')}</p>:unavailable?<div className="decision-receipt-status" role="status"><p>{wording(lang,'Бекіту мәртебесі сақталған. Автор мен уақыт туралы журналды қазір жүктеу мүмкін емес.','Статус утверждения сохранён. Сейчас не удалось загрузить автора и время из журнала.')}</p><Button secondary onClick={()=>setAttempt(value=>value+1)}>{wording(lang,'Мәліметтерді қайта жүктеу','Повторить загрузку сведений')}</Button></div>:receipt?<>
   <dl className="decision-receipt-facts"><div><dt>{wording(lang,'Кім бекітті','Кто утвердил')}</dt><dd>{actor?ownDecision?<><strong>{wording(lang,'Сіз','Вы')}{user.email?' · '+user.email:''}</strong><small>{wording(lang,'Пайдаланушы коды','Код пользователя')}: {actor}</small></>:<><span>{wording(lang,'Пайдаланушы коды','Код пользователя')}</span><strong>{actor}</strong></>:wording(lang,'Автор туралы мәлімет қолжетімсіз','Сведения об авторе недоступны')}</dd></div><div><dt>{wording(lang,'Қашан бекітілді','Когда утверждено')}</dt><dd>{validTimestamp?<time dateTime={timestamp}>{timeText}</time>:wording(lang,'Уақыт туралы мәлімет қолжетімсіз','Сведения о времени недоступны')}</dd></div></dl>
   {typeof receipt.details?.reason==='string'&&receipt.details.reason&&<p className="decision-receipt-reason"><strong>{context.t('reason')}: </strong>{receipt.details.reason}</p>}
  </>:<div className="decision-receipt-status" role="status"><p>{next!==null?wording(lang,`Қаралған ${viewed} оқиғадан осы нұсқаның бекіту жазбасы табылмады. Журналдың келесі бетін тексеруге болады.`,`Среди просмотренных событий (${viewed}) запись утверждения этой версии пока не найдена. Можно проверить следующую страницу журнала.`):wording(lang,'Қолжетімді журналдан осы нұсқаның авторы мен уақытын анықтау мүмкін болмады. Жоспардың бекітілген мәртебесі өзгермейді.','По доступному журналу не удалось установить автора и время этой версии. Утверждённый статус плана не меняется.')}</p>{next!==null&&<Button secondary onClick={()=>setCursor(next)}>{wording(lang,'Журналдан іздеуді жалғастыру','Продолжить поиск в журнале')}</Button>}</div>}
  <div className="decision-receipt-actions"><a className="button primary" href={`/api/v1/plans/${plan.id}/export`}><ArrowDownToLine size={17}/>{wording(lang,'Сатып алу тізімін жүктеу','Скачать список закупки')}</a><button className="text-button" onClick={()=>go('/audit')}>{wording(lang,'Аудит журналын ашу','Открыть журнал аудита')}<ArrowRight size={16}/></button></div>
 </section>;
}

function forecastRows(forecast:Row|undefined|null):Row[] {
 const rows=forecast?.result?.predictions??forecast?.predictions;
 return Array.isArray(rows)?rows:[];
}
function hasForecastQuantile(rows:Row[],key:'p50'|'p90'){
 if(!rows.length)return false;
 const meals=new Set<string>();
 return rows.every(row=>{
  if(!row||typeof row.meal_id!=='string'||!row.meal_id||meals.has(row.meal_id))return false;
  meals.add(row.meal_id);
  const value=row[key];
  const numeric=typeof value==='number'?value:typeof value==='string'&&/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)?Number(value):NaN;
  return Number.isFinite(numeric)&&numeric>=0;
 });
}

export function Procurement(c:Context & {id?:string}) {
 const{t,lang,branch,id,revision,refresh,go,user,online}=c;
 const canPlan=c.dataContext?.operations_enabled===true&&['admin','manager'].includes(user?.role||'');
 const forecastScope=JSON.stringify([user?.organization_id,user?.id,branch,revision]);
 const state=useData(id?`/plans/${id}`:`/plans?branch_id=${branch}&limit=200`,revision),forecasts=useScopedPlanningData('/forecasts?branch_id='+encodeURIComponent(branch)+'&limit=200',forecastScope),ingredients=useData('/ingredients?limit=200'),suppliers=useData('/suppliers?limit=200'),branches=useData('/branches?limit=200');
 const query=new URLSearchParams(c.route.split('?')[1]||'');
 const requestedForecast=query.get('forecast')||'',productionId=query.get('production_plan_id')||'',selectionScope=branch+'\0'+requestedForecast;
 const productionSuffix=productionQuery(productionId);
 const[selection,setSelection]=useState<{scope:string;id:string;issue:'foreign'|'unavailable'|null}>({scope:selectionScope,id:requestedForecast,issue:null});
 const forecastId=selection.scope===selectionScope?selection.id:requestedForecast,selectionIssue=selection.scope===selectionScope?selection.issue:null;
 const production=useProductionPlan(c,forecastId,id?'':productionId),productionBlocked=!!productionId&&!production.ready;
 const setForecastId=(value:string)=>setSelection({scope:selectionScope,id:value,issue:null});
 const[editedBudget,setEditedBudget]=useState({scope:'',value:''}),[scenario,setScenario]=useState({scope:'',value:'point'}),[runId,setRunId]=useState(''),[err,setErr]=useState<any>(null),[busy,setBusy]=useState(false),[reason,setReason]=useState(''),[ack,setAck]=useState(false),[statusFilter,setStatusFilter]=useState(''),[historyOpen,setHistoryOpen]=useState(false),[runsOpen,setRunsOpen]=useState(false),[evidenceOpen,setEvidenceOpen]=useState(false),[detailsOpen,setDetailsOpen]=useState(false);
 const fromPlan=!id&&!!forecastId&&requestedForecast===forecastId&&query.get('branch_id')===branch;
 const suggestedBudget=fromPlan?query.get('budget')||'':'';
 const suggestedStrategy=fromPlan?query.get('strategy'):'';
 const validBudget=(value:string)=>/^\d{1,10}(?:\.\d{1,2})?$/.test(value)&&Number(value)<=1_000_000_000;
 const preset=validBudget(suggestedBudget)?suggestedBudget:'';
 const scenarioScope=JSON.stringify([user?.organization_id,user?.id,branch,forecastId,productionId,preset,suggestedStrategy]);
 const budgetScope=JSON.stringify([user?.organization_id,user?.id,branch,preset?scenarioScope:'']);
 const budget=editedBudget.scope===budgetScope?editedBudget.value:preset||'150000';
 const initialStrategy=suggestedStrategy==='p50'||suggestedStrategy==='p90_stress'?suggestedStrategy:'point';
 const strategy=productionId?'point':scenario.scope===scenarioScope?scenario.value:initialStrategy;
 const [draft,setDraft]=useState<{scope:string;id:string;version:number;action:'approve'|'reject';key:string}|null>(null);
 const [changedDecisionScope,setChangedDecisionScope]=useState('');
 const decisionScope=JSON.stringify([user?.organization_id,user?.id,user?.role,branch,id,c.dataContext?.source]);
 const currentDecisionScope=useRef(decisionScope);currentDecisionScope.current=decisionScope;
 useEffect(()=>{setRunId('');setErr(null);setForecastId(requestedForecast)},[branch,id,requestedForecast]);
 useEffect(()=>{setStatusFilter('');setHistoryOpen(false);setRunsOpen(false)},[branch]);
 useEffect(()=>{setEvidenceOpen(false);setDetailsOpen(false)},[branch,id]);
 const listedForecasts=items(forecasts.data).filter(row=>row.branch_id==null||String(row.branch_id)===branch);
 useEffect(()=>{if(!requestedForecast&&!forecastId&&!selectionIssue&&listedForecasts.length)setForecastId(String(listedForecasts[0].id))},[forecasts.data,requestedForecast,forecastId,selectionIssue]);
 useEffect(()=>{if(id&&state.data?.branch_id&&String(state.data.branch_id)!==branch)c.setBranch(String(state.data.branch_id))},[id,state.data,branch]);
 const listedForecast=listedForecasts.find(f=>f.id===forecastId);
 const needsLinkedForecast=!id&&!!forecastId&&!forecasts.loading&&(!listedForecast||listedForecast.branch_id==null);
 const listedRows=forecastRows(listedForecast);
 const hasListedFields=String(listedForecast?.branch_id)===branch&&listedRows.length>0&&listedRows.every(row=>row&&typeof row==='object'&&'p50' in row&&'p90' in row);
 const needsQuantiles=!id&&!productionId&&!!listedForecast&&!hasListedFields;
 const linkedForecast=useScopedPlanningData(needsLinkedForecast||needsQuantiles?'/forecasts/'+encodeURIComponent(forecastId):null,forecastScope);
 const verifiedLinked=!linkedForecast.loading&&String(linkedForecast.data?.id)===forecastId&&String(linkedForecast.data?.branch_id)===branch?linkedForecast.data:null;
 const selected=verifiedLinked||(needsLinkedForecast||linkedForecast.data?null:listedForecast);
 const predictions=forecastRows(verifiedLinked||(hasListedFields?listedForecast:null));
 const hasP50=hasForecastQuantile(predictions,'p50'),hasP90=hasForecastQuantile(predictions,'p90');
 const strategyAvailable=!!productionId||strategy==='point'||(strategy==='p50'?hasP50:hasP90);
 const missingFutureStock=Boolean(c.dataContext?.data_origin==='REAL'&&selected?.target_date&&c.dataContext.business_date&&selected.target_date>c.dataContext.business_date&&!c.dataContext.inventory_dates?.includes(selected.target_date));
 const forecastOptions=verifiedLinked&&!listedForecast?[verifiedLinked,...listedForecasts]:listedForecasts;
 useEffect(()=>{
  if(!(needsLinkedForecast||needsQuantiles)||linkedForecast.loading)return;
  if((needsLinkedForecast&&(!linkedForecast.data||linkedForecast.error))||(linkedForecast.data&&String(linkedForecast.data.id)!==forecastId))setSelection({scope:selectionScope,id:'',issue:'unavailable'});
  else if(linkedForecast.data&&String(linkedForecast.data.branch_id)!==branch)setSelection({scope:selectionScope,id:'',issue:linkedForecast.data.branch_id==null?'unavailable':'foreign'});
 },[needsLinkedForecast,needsQuantiles,linkedForecast.loading,linkedForecast.data,linkedForecast.error,forecastId,branch,selectionScope]);
 const d=state.data||{},r=d.result||d;
 const reviewed=draft&&draft.scope===decisionScope&&draft.id===d.id&&draft.version===d.version&&
  d.branch_id===branch&&d.status==='ready'?draft:null;
 const dialog=reviewed?.action;
 const decisionKey=useRef<string|null>(null);decisionKey.current=reviewed?.key??null;
 const invalidDraft=!!draft&&(draft.scope!==decisionScope||(!state.loading&&!reviewed));
 useEffect(()=>{
  if(invalidDraft){setDraft(null);setReason('');setAck(false);setChangedDecisionScope(decisionScope)}
 },[invalidDraft,decisionScope]);
 function openDecision(action:'approve'|'reject'){
  if(!id||id!==d.id||d.branch_id!==branch||d.status!=='ready'||!Number.isSafeInteger(d.version)||d.version<1)return;
  setDraft({scope:decisionScope,id,version:d.version,action,key:crypto.randomUUID()});
  setReason('');setAck(false);setChangedDecisionScope('');
 }
 function reviewUpdatedPlan(){
  setDraft(null);setReason('');setAck(false);setChangedDecisionScope(decisionScope);refresh();
 }
 const currentBranch=name(items(branches.data).find(row=>String(row.branch_id)===String(d.branch_id||branch))?.branch_name||d.branch_id||branch);
 const ing=(row:Row)=>name(row.ingredient_name||items(ingredients.data).find(i=>String(i.ingredient_id)===String(row.ingredient_id))?.ingredient_name||row.ingredient_id);
 const supplierName=(row:Row)=>name(row.supplier_name||items(suppliers.data).find(s=>String(s.supplier_id)===String(row.supplier_id))?.supplier_name||row.supplier_id);
 const lines:Row[]=r.lines||[],requirements:Row[]=r.requirements||[],shortages=requirements.filter(row=>Number(row.shortage_qty)>0);
 const supplierGroups=Array.from(new Set(lines.map(row=>String(row.supplier_id)))).map(key=>({key,rows:lines.filter(row=>String(row.supplier_id)===key)}));
 const filteredPlans=items(state.data).filter(row=>!statusFilter||row.status===statusFilter);
 const dayPlans=!id?items(state.data).filter(row=>row.target_date===(selected?.target_date||shiftDate(c.forecastOrigin,1))):[];
 async function calculate(){if(!canPlan||!online||busy||runId||!forecastId||!validBudget(budget)||!selected||!strategyAvailable||productionBlocked||missingFutureStock)return;setBusy(true);setErr(null);try{const run=await api.post('/procurement',{branch_id:branch,forecast_id:forecastId,budget,strategy:productionId?'point':strategy,...(productionId?{production_plan_id:productionId}:{})});setRunId(run.run_id)}catch(e){setErr(e)}finally{setBusy(false)}}
 async function decision(){
  if(!reviewed||!canPlan||!online||busy||reason.trim().length<3||
     (reviewed.action==='approve'&&(d.input_freshness!=='unchanged'||Number(r.shortage_count)>0&&!ack)))return;
  const command=reviewed,csrf=api.csrf;
  const sameView=()=>currentDecisionScope.current===command.scope&&api.csrf===csrf;
  setBusy(true);setErr(null);
  try{
   await api.post('/plans/'+encodeURIComponent(command.id)+'/'+command.action,
    {expected_version:command.version,reason,acknowledge_shortage:ack},{'Idempotency-Key':command.key});
   if(sameView()){if(decisionKey.current===command.key)setDraft(null);refresh()}
  }catch(error){
   if(sameView()){if(decisionKey.current===command.key){setErr(error);setDraft(null)}refresh()}
  }finally{setBusy(false)}
 }
 const strategyHelp=strategy==='p90_stress'?wording(lang,'Жоғарғы жеке бағалардың қосындысы — стресс сценарийі. Барлық сұранысқа 90% кепілдік бермейді.','Сумма верхних индивидуальных оценок — стрессовый сценарий. Не даёт совместной гарантии 90%.'):strategy==='p50'?wording(lang,'Әр тағамның медианалық бағасы қолданылады.','Используется медианная оценка каждого блюда.'):wording(lang,'Әр тағамның нүктелік болжамы қолданылады.','Используется точечный прогноз каждого блюда.');
 return <div className="planning-page">
  <Heading title={id&&r.target_date?planTitle(r.target_date,lang):t('procurement')} sub={wording(lang,'Не сатып алу керек, қанша тұрады және не жетпейді.','Что купить, сколько это стоит и чего не хватит.')} action={id?<div className="planning-heading-actions"><Button secondary onClick={()=>go('/procurement')}><ChevronLeft size={16}/>{t('viewAll')}</Button><a className="button secondary" href={`/api/v1/plans/${id}/export`}><ArrowDownToLine size={16}/>{t('export')}</a></div>:undefined}/>
  {!canPlan&&<div className="alert info" role="status">{t('readOnlyPlanning')}</div>}
  {!id&&<div className="page-tools">
   <details name="page-sheet" className="panel planning-history planning-history-disclosure" open={historyOpen} onToggle={e=>setHistoryOpen(e.currentTarget.open)}><summary><History size={15}/>{wording(lang,'Барлық күндер мен нұсқалар','Все дни и версии')}</summary>{historyOpen&&<SheetBackdrop close={()=>setHistoryOpen(false)}/>}<div className="sheet"><SheetClose close={()=>setHistoryOpen(false)} lang={lang}/><div className="panel-heading"><div><h2>{wording(lang,'Сатып алу жоспарлары','Планы закупки')}</h2><p>{wording(lang,'Нәтижені ашыңыз, тапшылықты тексеріп, шешімді сақтаңыз.','Откройте результат, проверьте дефицит и сохраните решение.')}</p></div><label>{t('status')}<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="">{wording(lang,'Барлық жоспарлар','Все планы')}</option>{['ready','approved','rejected'].map(status=><option key={status} value={status}>{t(status)}</option>)}</select></label></div><DataState state={state} t={t} retry={refresh}><Table t={t} rows={filteredPlans} rowClick={row=>go('/procurement/'+row.id)} columns={[{key:'target_date',label:t('procurement'),render:row=><strong>{planTitle(row.target_date,lang)}</strong>},{key:'total_cost',label:t('purchaseCost'),numeric:true,render:row=>money(row.total_cost)},{key:'shortage_count',label:t('shortages'),numeric:true,render:row=><span className={Number(row.shortage_count)>0?'text-danger':''}>{fmt(row.shortage_count)}</span>},{key:'version',label:t('version'),numeric:true},{key:'status',label:t('status'),render:row=><Badge tone={row.status==='approved'?'green':'amber'}>{t(row.status)}</Badge>}]}/></DataState></div></details>
   <details name="page-sheet" className="panel planning-runs-disclosure" open={runsOpen} onToggle={e=>setRunsOpen(e.currentTarget.open)}><summary><Activity size={15}/>{t('jobHistory')}</summary>{runsOpen&&<SheetBackdrop close={()=>setRunsOpen(false)}/>}<div className="sheet"><SheetClose close={()=>setRunsOpen(false)} lang={lang}/><RecentRuns key={branch+':'+runId+':'+revision} branch={branch} kind="procurement" t={t} lang={lang} onSelect={setRunId}/></div></details>
  </div>}
  {!id&&dayPlans.length>0&&<section className="planning-day-entry" aria-label={wording(lang,'Осы күнге сақталған сатып алу','Сохранённая закупка на этот день')}><Check size={18} className="day-entry-mark"/><div><span className="planning-eyebrow">{wording(lang,'Осы күннің соңғы сақталған есебі','Последний сохранённый расчёт на этот день')}</span><h2>{planTitle(dayPlans[0].target_date,lang)}</h2><p>{money(dayPlans[0].total_cost)} · {t(dayPlans[0].status)} · {t('shortages')}: {fmt(dayPlans[0].shortage_count)}</p></div><Button onClick={()=>go('/procurement/'+dayPlans[0].id)}>{wording(lang,'Күн сатып алуын ашу','Открыть закупку дня')}<ArrowRight size={17}/></Button></section>}
  {!id&&<section className="planning-workbench planning-composer" aria-label={wording(lang,'Жаңа сатып алу жоспары','Новый план закупки')}><div className="planning-form">
   <h2>{wording(lang,'Жаңа сатып алу есебі','Новый расчёт закупки')}</h2>
   <div className="composer-row"><label className="planning-field-wide">{t('forecast')}<select aria-label={t('forecast')} disabled={!canPlan} value={forecastId} onChange={e=>{setForecastId(e.target.value);go('/procurement?forecast='+encodeURIComponent(e.target.value))}}><option value="">{wording(lang,'Болжамды таңдаңыз','Выберите прогноз')}</option>{forecastOptions.map(f=><option key={f.id} value={f.id}>{date(f.target_date)} · {modelName(f.model,lang)} · {createdAt(f.created_at,lang)}</option>)}</select></label>
    <label>{t('budget')}<input type="number" min="0" max="1000000000" step="0.01" aria-label={t('budget')} aria-describedby="procurement-budget-help" disabled={!canPlan} value={budget} onChange={e=>setEditedBudget({scope:budgetScope,value:e.target.value})}/></label>
    <span className="planning-preview"><span className="planning-eyebrow">{wording(lang,'Сатып алу күні','День закупки')}</span><strong className="planning-date">{date(selected?.target_date)}</strong></span>
    {!productionId&&<details className="planning-options"><summary><span className="planning-eyebrow">{wording(lang,'Сценарий','Сценарий')}</span><strong>{strategyName(strategy,lang)}</strong></summary>
     <label className="planning-field-wide">{t('strategy')}<select aria-label={t('strategy')} disabled={!canPlan} value={strategy} onChange={e=>setScenario({scope:scenarioScope,value:e.target.value})}>
      <option value="point">{strategyName('point',lang)}</option>
      {(hasP50||strategy==='p50')&&<option value="p50" disabled={!hasP50}>{strategyName('p50',lang)}</option>}
      {(hasP90||strategy==='p90_stress')&&<option value="p90_stress" disabled={!hasP90}>{strategyName('p90_stress',lang)}</option>}
     </select><small>{strategyHelp}</small></label>
     {needsQuantiles&&linkedForecast.loading&&<p role="status">{wording(lang,'Сақталған болжамның квантильдерін тексерудеміз…','Проверяем квантили сохранённого прогноза…')}</p>}
     {needsQuantiles&&linkedForecast.error&&<p role="status">{wording(lang,'Квантильдерді тексеру мүмкін болмады.','Не удалось проверить квантили.')} <button className="text-button" onClick={refresh}>{t('retry')}</button></p>}
    </details>}
    <div className="planning-form-actions"><Button disabled={!forecastId||!validBudget(budget)||!selected||!strategyAvailable||productionBlocked||missingFutureStock||busy||!!runId||!online||!canPlan} onClick={calculate}><SlidersHorizontal size={17}/>{t('calculate')}<ArrowRight size={17}/></Button>{forecastId&&<button className="text-button" onClick={()=>go('/inventory?forecast='+encodeURIComponent(forecastId)+productionSuffix)}>{wording(lang,'Қалдықтарды тексеруге оралу','Вернуться к проверке остатков')}<ArrowRight size={15}/></button>}</div></div>
    {missingFutureStock&&<p className="planning-blocker" role="status">{wording(lang,`${date(selected!.target_date)} күніне саналған қор кесіндісі жоқ. Ертеңгі сатып алу қолжетімсіз: бүгінгі қалдық ертеңгі деп қабылданбайды. Болашақ күнге қор ойдан енгізілмейді.`, `Нет пересчитанного среза остатков на ${date(selected!.target_date)}. Закупка на завтра недоступна: сегодняшний остаток не считается завтрашним. Не создавайте предполагаемый срез на будущую дату.`)}</p>}
   {forecastId&&<ProductionBasisSelector context={c} forecastId={forecastId} selectedId={productionId} onSelect={value=>go('/procurement?forecast='+encodeURIComponent(forecastId)+productionQuery(value))}/>}
   {forecasts.error&&<div className="alert warning" role="alert">{wording(lang,'Болжамдар тізімін жүктеу мүмкін болмады.','Не удалось загрузить список прогнозов.')} <button className="text-button" onClick={refresh}>{t('retry')}</button></div>}
   {selectionIssue&&<div className="alert warning" role="alert">{selectionIssue==='foreign'?wording(lang,'Сілтемедегі болжам басқа бөлімшеге тиесілі. Осы бөлімшенің болжамын таңдаңыз.','Прогноз по ссылке относится к другому филиалу. Выберите прогноз текущего филиала.'):wording(lang,'Сілтемедегі болжамды тексеру мүмкін болмады. Қолжетімді болжамды таңдаңыз немесе қайта жүктеңіз.','Не удалось проверить прогноз по ссылке. Выберите доступный прогноз или повторите загрузку.')}{selectionIssue==='unavailable'&&requestedForecast&&<button className="text-button" onClick={()=>setForecastId(requestedForecast)}>{t('retry')}</button>}</div>}
   {forecastId&&!selected&&!selectionIssue&&<p className="planning-help" role="status">{wording(lang,'Таңдалған болжам мен бөлімшені тексерудеміз…','Проверяем выбранный прогноз и его филиал…')}</p>}
   {!forecastId&&<p className="planning-blocker">{t('newForecast')} <button className="text-button" onClick={()=>go('/forecasts')}>{wording(lang,'Болжамға өту','Перейти к прогнозам')}<ArrowRight size={15}/></button></p>}
   {!online&&<p className="planning-blocker">{wording(lang,'Байланыс жоқ. Есептеу үшін байланысты қалпына келтіріңіз.','Нет соединения. Для расчёта восстановите связь.')}</p>}
   <p className="planning-help"><span id="procurement-budget-help">{wording(lang,'Бюджет жеткізу ақысы мен салықсыз.','Бюджет без доставки и налогов.')}</span> {wording(lang,'Қалдық дәл осы күнге саналған болуы керек. Бекіту жеткізушіге тапсырыс жібермейді.','Остатки должны быть посчитаны именно на эту дату. Утверждение не отправляет заказ поставщику.')}</p>
  </div></section>}
  {err&&<ErrorBox error={err} t={t} retry={()=>{setErr(null);refresh()}}/>}{err&&<InventoryCoverage context={c} code={err.code} details={err.details} t={t} lang={lang} go={go} importUrl={'/imports?kind=inventory_lots&return=inventory&return_branch='+encodeURIComponent(branch)+'&forecast='+encodeURIComponent(forecastId)+productionSuffix}/>}
  {!!runId&&<JobPanel key={runId} runId={runId} t={t} onDismiss={()=>setRunId('')} onDone={(key:string)=>{setRunId('');refresh();go('/procurement/'+key)}}/>}
  <DataState state={state} t={t} retry={refresh}>{id?<>
   <div className="page-tools"><details name="page-sheet" open={evidenceOpen} onToggle={e=>setEvidenceOpen(e.currentTarget.open)} className="panel detail-panel procurement-evidence"><summary>{wording(lang,'Неліктен осынша','Почему столько')}</summary>{evidenceOpen&&<SheetBackdrop close={()=>setEvidenceOpen(false)}/>}<div className="sheet"><SheetClose close={()=>setEvidenceOpen(false)} lang={lang}/><div className="panel-heading"><div><h2>{t('requirements')}</h2><p>{wording(lang,'Рецепт бойынша қажеттілік → жарамды қалдық → сатып алу → тапшылық немесе артық қор.','Потребность по рецептам → годный остаток → закупка → дефицит или излишек.')}</p></div></div><Table t={t} rows={[...requirements].sort((a,b)=>Number(b.shortage_qty)-Number(a.shortage_qty))} columns={[{key:'ingredient_id',label:t('ingredient'),render:ing},{key:'unit',label:t('unit')},...['gross_required','usable_stock','purchased_qty','shortage_qty','excess_qty'].map((key,i)=>({key,label:t(['need','stock','quantity','shortage','excess'][i]),numeric:true,render:(row:Row)=><span className={key==='shortage_qty'&&Number(row[key])>0?'text-danger':''}>{fmt(row[key],3)}</span>}))]}/><StockPlanEvidence result={r} lang={lang}/></div></details><details name="page-sheet" open={detailsOpen} onToggle={e=>setDetailsOpen(e.currentTarget.open)} className="panel detail-panel"><summary>{wording(lang,'Есептеу негізі және техникалық мәліметтер','Основания расчёта и технические сведения')}</summary>{detailsOpen&&<SheetBackdrop close={()=>setDetailsOpen(false)}/>}<div className="sheet"><SheetClose close={()=>setDetailsOpen(false)} lang={lang}/><dl className="planning-detail-list"><div><dt>{t('forecast')}</dt><dd><button className="text-button" onClick={()=>go('/forecasts/'+d.forecast_id+(r.production_plan_id?'?production_plan_id='+encodeURIComponent(r.production_plan_id):''))}>{wording(lang,'Бастапқы болжамды ашу','Открыть исходный прогноз')}<ArrowRight size={14}/></button></dd></div><div><dt>{t('snapshot')}</dt><dd>{date(r.metadata?.snapshot_date)}</dd></div><div><dt>{t('version')}</dt><dd>{d.version??'—'}</dd></div><div><dt>{wording(lang,'Есептеу коды','Код расчёта')}</dt><dd>{id}</dd></div><div><dt>{wording(lang,'Рецепт нұсқалары','Версии рецептов')}</dt><dd>{r.recipe_versions?.join(', ')||'—'}</dd></div><div><dt>{wording(lang,'Оңтайландыру мәртебесі','Статус оптимизации')}</dt><dd>{r.solver_status??'—'}</dd></div></dl><p>{wording(lang,'Жеткізу ақысы мен салық қамтылмаған. Әр ұсыныс бойынша жеткізу мерзімі нөл күн болуы керек.','Доставка и налоги не включены. Для используемого предложения срок поставки должен быть ноль дней.')}</p><Table t={t} rows={lines} columns={[{key:'ingredient_id',label:t('ingredient'),render:ing},{key:'supplier_id',label:t('supplier'),render:supplierName},{key:'unit_cost_kzt',label:t('unitCost'),numeric:true,render:row=>money(row.unit_cost_kzt)},{key:'min_packs',label:wording(lang,'Ең аз упаковка','Минимум упаковок'),numeric:true},{key:'max_packs',label:wording(lang,'Ең көп упаковка','Максимум упаковок'),numeric:true}]}/></div></details></div>
   <InputProvenance data={d} context={c}/>
   <div className="context-line"><Badge tone={d.status==='approved'?'green':'amber'}>{t(d.status)}</Badge><span>{date(r.target_date)}</span><span>{r.demand_basis==='production_plan'?wording(lang,'Сақталған дайындау жоспары бойынша','По сохранённому плану приготовления'):strategyName(r.strategy,lang)}</span></div>
   {r.demand_basis==='production_plan'&&(r.production_plan_evidence?<ProductionEvidence plan={r.production_plan_evidence} context={c}/>:<p className="alert warning">{wording(lang,'Дайындау негізінің мәліметтері қолжетімсіз.','Подробности основания приготовления недоступны.')}</p>)}
   <section className="purchase-result-summary"><div className="purchase-total"><span className="planning-eyebrow">{t('purchaseCost')}</span><strong>{money(r.total_cost)}</strong><p>{wording(lang,'Упаковкалар бойынша есептелген сатып алу.','Закупка рассчитана целыми упаковками.')}</p></div><dl><div><dt>{t('budget')}</dt><dd>{money(r.budget)}</dd></div><div><dt>{t('remaining')}</dt><dd>{money(r.remaining_budget)}</dd></div><div><dt>{t('shortages')}</dt><dd className={Number(r.shortage_count)>0?'text-danger':''}>{fmt(r.shortage_count)}</dd></div></dl></section>
   <div className={`planning-check ${r.constraints_valid===true?'verified':'unverified'}`}><ShieldCheck size={19}/><span>{r.constraints_valid===true?wording(lang,'Упаковка, бюджет және сыйымдылық шектеулері тексерілді.','Ограничения упаковок, бюджета и вместимости проверены.'):wording(lang,'Шектеулер тексерілгені расталмаған. Нәтижені тексеріңіз.','Проверка ограничений не подтверждена. Проверьте результат.')}</span></div>
   {Number(r.shortage_count)>0&&<section className="shortage-decision" aria-label={wording(lang,'Не жетпейді','Чего не хватит')}><div><AlertTriangle size={23}/><h2>{wording(lang,'Не жетпейді','Чего не хватит')} · {r.shortage_count}</h2></div><p>{wording(lang,'Бұл қажеттілікті жоспар толық жаппайды. Есептеудің «оптимал» мәртебесі тапшылық жоқ дегенді білдірмейді.','План покрывает эту потребность не полностью. Оптимальный статус решателя не означает отсутствия дефицита.')}</p><ul>{shortages.map(row=><li key={row.ingredient_id}><strong>{ing(row)}</strong><span>{fmt(row.shortage_qty,3)} {row.unit}</span></li>)}</ul>
    {id&&d.id===id&&d.branch_id===branch&&r.budget_recovery&&<ProcurementBudgetRecovery context={c} plan={{...r,...d}} report={r.budget_recovery} requirements={requirements} canPlan={canPlan}/>}
    {id&&d.id===id&&d.branch_id===branch&&r.demand_basis==='production_plan'&&r.production_plan_evidence?.id&&<ProcurementMenuCapacity key={JSON.stringify([c.user.id,branch,id,d.version])} context={c} plan={{...r,...d}}/>}
   </section>}
   {d.status==='approved'&&<DecisionReceipt key={`${d.id}:${d.branch_id}:${d.version}`} plan={d} context={c}/>}
   <section className="panel procurement-result"><div className="panel-heading"><div><h2>{wording(lang,'Не сатып алу керек','Что купить')}</h2><p>{wording(lang,'Жеткізушілер бойынша. Упаковка саны, мөлшері және құны.','По поставщикам. Количество упаковок, фасовка и стоимость.')}</p></div></div>{supplierGroups.length?supplierGroups.map(group=><div className="supplier-order-group" key={group.key}><h3>{supplierName(group.rows[0])}<span>{group.rows.length} {wording(lang,'жол','поз.')}</span></h3><Table t={t} rows={group.rows} columns={[{key:'ingredient_id',label:t('ingredient'),render:ing},{key:'packs',label:t('packs'),numeric:true,render:row=>fmt(row.packs)},{key:'pack_qty',label:t('pack'),numeric:true,render:row=>`${fmt(row.pack_qty,3)} ${row.unit??'—'}`},{key:'purchased_qty',label:t('quantity'),numeric:true,render:row=>`${fmt(row.purchased_qty,3)} ${row.unit??'—'}`},{key:'line_cost_kzt',label:t('lineCost'),numeric:true,render:row=>money(row.line_cost_kzt)}]}/>
    {id && d.id===id && d.status==='approved' && d.branch_id===branch && <div className="supplier-order-actions">
      <SupplierOrderDownload key={JSON.stringify([c.user.id,branch,id,d.version,group.key])}
        planId={id} version={d.version} supplier={group.key} supplierName={supplierName(group.rows[0])} lang={lang}/>
      <button type="button" className="text-button" onClick={()=>go('/inventory?'+new URLSearchParams({
        task:canPlan?'receipt':'orders',branch_id:branch,receipt_plan:id,receipt_version:String(d.version),receipt_supplier:group.key}))}>
        {canPlan?wording(lang,'Қоймаға қабылдау','Принять на склад'):wording(lang,'Қабылдауды салыстыру','Сверить приёмку')}<ArrowRight size={15}/>
      </button>
    </div>}
   </div>):<div className="planning-no-orders"><ShoppingBasket size={27}/><h3>{wording(lang,'Сатып алуға упаковка таңдалмаған','Упаковки для закупки не выбраны')}</h3><p>{Number(r.shortage_count)>0?wording(lang,'Жоспарда тапшылық бар. Бюджетті, ұсыныстарды және қажеттілікті тексеріңіз.','В плане есть дефицит. Проверьте бюджет, предложения и потребность.'):r.solver_status==='no_purchase_required'?wording(lang,'Осы есептеу бойынша қосымша сатып алу қажет емес.','По этому расчёту дополнительная закупка не нужна.'):wording(lang,'Нөлдік сатып алу қажеттілік жоқ дегенді білдірмейді. Қажеттіліктерді қарап шығыңыз.','Нулевая закупка сама по себе не означает отсутствия потребности. Просмотрите потребности.')}</p></div>}</section>
   {changedDecisionScope===decisionScope&&id===d.id&&d.branch_id===branch&&<p role="status">
    {['approved','rejected'].includes(d.status)
     ? wording(lang,'Бұл жоспар бойынша шешім қабылданды. Тексеру терезесі жабылды.','По этому плану уже приняли решение. Окно проверки закрыто.')
     : wording(lang,'Жоспар немесе оның нұсқасы өзгерді. Шешім қабылдау үшін терезені қайта ашыңыз.','План или его версия изменились. Откройте решение заново.')}
   </p>}
   {id===d.id&&d.branch_id===branch&&d.status==='ready'&&<section className="panel approval-panel decision-bar"><span className="approval-icon"><ShieldCheck size={25}/></span><div><h2>{t('confirm')}</h2><p>{t('internalOnly')}</p>{!['admin','manager'].includes(user?.role||'')&&<p>{t('forbidden')}</p>}{d.input_freshness!=='unchanged'&&<p className="text-danger">{wording(lang,'Бастапқы деректердің өзектілігі расталмаған. Бекітуге дейін жаңа есептеу жасаңыз.','Актуальность исходных данных не подтверждена. Перед утверждением выполните новый расчёт.')}</p>}</div><Button secondary disabled={!online||!['admin','manager'].includes(user?.role||'')} onClick={()=>openDecision('reject')}>{t('reject')}</Button><Button disabled={!online||d.input_freshness!=='unchanged'||!['admin','manager'].includes(user?.role||'')} onClick={()=>openDecision('approve')}><Check size={17}/>{t('confirm')}</Button></section>}
   {dialog&&<Modal title={t(dialog==='approve'?'confirm':'reject')} close={()=>setDraft(null)} closeLabel={t('cancel')}><p className="planning-dialog-date">{planTitle(r.target_date,lang)}</p><p>{wording(lang,'Бөлімше','Филиал')}: <strong>{currentBranch}</strong></p><div className="dialog-summary"><span>{t('version')} {d.version}</span><strong>{money(r.total_cost)}</strong><Badge tone={r.shortage_count?'amber':'green'}>{t('shortage')}: {r.shortage_count}</Badge></div><p>{t('internalOnly')}</p>
    {dialog==='approve'&&id===d.id&&d.branch_id===branch&&<ApprovalOverlap key={JSON.stringify([c.user.id,branch,id,d.version,c.dataContext?.source])} context={c} plan={{...r,...d}} onStale={reviewUpdatedPlan}/>}
    <label>{t('reason')}<textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000} required/></label>{Number(r.shortage_count)>0&&dialog==='approve'&&<label className="checkbox-label"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>{t('acknowledge')}</label>}<div className="dialog-actions"><Button secondary onClick={()=>setDraft(null)}>{t('cancel')}</Button><Button disabled={!canPlan||!online||busy||reason.trim().length<3||(dialog==='approve'&&Number(r.shortage_count)>0&&!ack)} onClick={decision}>{t(dialog==='approve'?'confirm':'reject')}</Button></div></Modal>}
  </>:null}</DataState>
 </div>;
}
