import {useState,type FormEvent} from 'react';
import {ChevronDown,UtensilsCrossed} from 'lucide-react';
import {type Context,type Row,date,fmt,name,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import './menu-launch.css';

const statuses=['estimate','single_analog','sufficient_own_history','insufficient_analogs','missing_recipe'];
const observed=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const reasonNames:Record<string,[string,string]>={
 selected:['Талапқа сай','Подходит'],
 outside_top_three:['Бұдан ұқсас үш тағам таңдалды','Выбраны три более близких блюда'],
 low_similarity:['Рецепт ұқсастығы төмен','Мало сходства в рецептуре'],
 insufficient_weekdays:['Сәйкес апталық күндердегі дерек аз','Мало наблюдений в этот день недели'],
 missing_recipe:['Бұл күнге рецепт жоқ','На эту дату нет рецепта'],
};

export default function MenuLaunch(c:Context){
 const [open,setOpen]=useState(false);
 const kk=c.lang==='kk';
 return <details className="panel menu-launch" data-testid="menu-launch" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary><UtensilsCrossed size={20} aria-hidden="true"/><span><strong>{kk?'Жаңа тағамды іске қосу':'Запуск блюда'}</strong><small>{kk?'Ұқсас тағамдардың сатылымына қарап, алғашқы күнді жоспарлаңыз.':'Спланируйте первый день по продажам похожих блюд.'}</small></span><ChevronDown size={18} aria-hidden="true"/></summary>
  {open&&<LaunchForm key={JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,c.dataContext?.source,c.dataContext?.data_origin,c.dataContext?.usage_mode])} context={c}/>}
 </details>;
}

function LaunchForm({context:c}:{context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const ctx=c.dataContext,synthetic=ctx?.data_origin==='SYNTHETIC';
 const maxDay=synthetic?'2026-01-01':shiftDate(ctx?.business_date,1);
 const [meal,setMeal]=useState(''),[chosenDay,setChosenDay]=useState<string|null>(null);
 const [submitted,setSubmitted]=useState(false),[resultRevision,reloadResult]=useState(0),[catalogRevision,reloadCatalog]=useState(0);
 const day=chosenDay??maxDay;
 const validDay=!!maxDay&&!!day&&shiftDate(day,0)===day&&day<=maxDay&&(!synthetic||day===maxDay);
 const enabled=Boolean(c.branch)&&ctx?.branch_id===c.branch&&ctx.operations_enabled===true;
 const catalog=useWorkdayData(c,enabled?'/stock/catalog?branch_id='+encodeURIComponent(c.branch):null,catalogRevision);
 const ingredients:Row[]=Array.isArray(catalog.data?.ingredients)?catalog.data.ingredients:[];
 const meals:Row[]=Array.isArray(catalog.data?.meals)?catalog.data.meals:[];
 const validMeal=meals.some(row=>String(row.meal_id)===meal);
 const args=new URLSearchParams({branch_id:c.branch,meal_id:meal,target_date:day});
 const query=enabled&&validMeal&&validDay&&submitted?'/menu-launch?'+args:null;
 const result=useWorkdayData(c,query,resultRevision);
 const report=result.data;
 const ingredientName=(id:string)=>name(ingredients.find(row=>row.ingredient_id===id)?.ingredient_name||id);
 function submit(event:FormEvent){event.preventDefault();if(validMeal&&validDay&&c.online){if(submitted)reloadResult(i=>i+1);setSubmitted(true)}}
 const catalogFailed=catalog.error||!Array.isArray(catalog.data?.meals);
 const validRange=observed(report?.observed_range?.min)&&observed(report?.observed_range?.max)&&report!.observed_range.min<=report!.observed_range.max;
 const validReport=report&&report.branch_id===c.branch&&report.meal_id===meal&&report.target_date===day&&report.data_origin===ctx?.data_origin&&report.usage_mode===ctx?.usage_mode&&statuses.includes(report.status)&&Array.isArray(report.candidates)&&Number.isInteger(report.own_observation_days)&&report.own_observation_days>=0&&
  (report.status==='estimate'?Number.isInteger(report.estimated_observed_sales)&&report.estimated_observed_sales>=0&&validRange:report.estimated_observed_sales===null&&
   (report.status!=='single_analog'||validRange));
 return <div className="menu-launch-body">
  <p className="menu-launch-context">{c.branchName||c.branch} · {ctx?.data_origin||'—'} / {ctx?.usage_mode||'—'}{synthetic||ctx?.usage_mode==='TEST'?w(' · Жасанды мысал',' · Искусственные данные'):null}</p>
  {!enabled?<p role="status">{w('Бөлімшенің дерек көзін баптаңыз.','Настройте источник данных филиала.')}</p>:catalog.loading?<p role="status">{c.t('loading')}</p>:catalogFailed?<div className="alert warning" role="alert">{w('Мәзірді жүктеу мүмкін болмады.','Не удалось загрузить меню.')} <button className="text-button" onClick={()=>reloadCatalog(i=>i+1)}>{c.t('retry')}</button></div>:!meals.length?<p role="status">{w('Алдымен каталогқа тағам қосыңыз.','Сначала добавьте блюдо в каталог.')}</p>:<form onSubmit={submit} className="menu-launch-form">
   <label>{w('Іске қосылатын тағам','Блюдо для запуска')}<select aria-label={w('Іске қосылатын тағам','Блюдо для запуска')} value={meal} onChange={e=>{setSubmitted(false);setMeal(e.target.value)}}><option value="">{w('Тағам таңдаңыз','Выберите блюдо')}</option>{meals.map(row=><option key={row.meal_id} value={row.meal_id}>{name(row.meal_name||row.meal_id)}</option>)}</select></label>
   <label>{w('Ауысым күні','Дата смены')}<input type="date" required value={day} max={maxDay||undefined} min={synthetic?maxDay:undefined} readOnly={synthetic} onChange={e=>{setSubmitted(false);setChosenDay(e.target.value)}}/></label>
   <button className="button primary" type="submit" disabled={!validMeal||!validDay||!c.online||Boolean(query&&result.loading)}>{w('Бағдар алу','Получить ориентир')}</button>
  </form>}
  {query&&(result.loading?<p role="status">{c.t('loading')}</p>:result.error||!validReport?<div className="alert warning" role="alert">{w('Бұл тағамға есепті жүктеу мүмкін болмады.','Не удалось загрузить оценку для выбранного блюда.')} <button className="text-button" onClick={()=>reloadResult(i=>i+1)}>{c.t('retry')}</button></div>:
    <LaunchResult report={report} context={c} ingredientName={ingredientName}/>)}
 </div>;
}

function LaunchResult({report,context:c,ingredientName}:{report:Row;context:Context;ingredientName:(id:string)=>string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const candidates:Row[]=report.candidates,usable=candidates.filter(row=>row.reason==='selected');
 const [showAll,setShowAll]=useState(false);
 const compact=candidates.length>8;
 const visible=compact&&!showAll?(usable.length?usable:candidates.slice(0,5)):candidates;
 const measured=report.status==='estimate';
 const stockouts=usable.some(row=>row.stockout_days>0);
 return <section className="menu-launch-result" aria-label={w('Сатылым бағдары','Ориентир продаж')}>
  {measured?<><div className="launch-estimate"><div><span>{w('Күтілетін сатылым, порция','Ориентир продаж, порций')}</span><strong>{fmt(report.estimated_observed_sales)}</strong></div><div><span>{w('Бақыланған сату ауқымы','Разброс наблюдаемых продаж')}</span><b>{fmt(report.observed_range.min)}–{fmt(report.observed_range.max)}</b></div></div>
   <p>{w('Бағдар бүкіл күнге беріледі. Ауқым осыған ұқсас тағамдардың тіркелген ең төменгі және ең жоғары сатылымын көрсетеді. Бірнеше ауысым болса, порцияларды өзіңіз бөліңіз.','Ориентир рассчитан на весь день. Разброс показывает наименьшие и наибольшие зарегистрированные продажи аналогов. Если смен несколько, распределите порции между ними самостоятельно.')}</p>
   {stockouts&&<p className="alert warning">{w('Кейбір күндері ұқсас тағам таусылған. Мұндай күндері сатылым нақты сұраныстан аз болуы мүмкін.','В отдельные дни похожее блюдо заканчивалось. Продажи в такие дни могли быть ниже спроса.')}</p>}</>:
   <p role="status" className="alert info">{report.status==='sufficient_own_history'?w('Тағамның өз сату тарихы жеткілікті. Күн жоспарында негізгі болжамды пайдаланыңыз.','У блюда достаточно собственной истории продаж. Используйте обычный прогноз в плане дня.'):report.status==='missing_recipe'?w('Бұл күнге тағамның рецепті анықталмады. Рецепт құрамын және күшіне ену күнін тексеріңіз.','Для блюда не удалось определить рецепт на эту дату. Проверьте состав и дату начала действия рецепта.'):report.status==='single_analog'?w('Талапқа бір ғана ұқсас тағам сай келді. Порция санын ұсыну үшін кемінде екі тағам қажет.','Подходит только одно похожее блюдо. Для рекомендации количества порций нужны хотя бы два.'):w('Сенімді бағдар алу үшін ұқсас тағамдардың жарамды бақылаулары жеткіліксіз.','Чтобы дать ориентир, не хватает наблюдений продаж подходящих блюд.')}</p>}
  {report.status==='single_analog'&&<p>{w('Табылған тағамның сатылымы, порция','Фактические продажи найденного аналога, порций')} · <strong>{fmt(report.observed_range.min)}–{fmt(report.observed_range.max)}</strong></p>}
  {report.status==='single_analog'&&stockouts&&<p className="alert warning">{w('Кейбір күндері тағам таусылған. Сату саны сұранысты толық көрсетпеуі мүмкін.','В отдельные дни блюдо заканчивалось. Зарегистрированные продажи могли быть ниже спроса.')}</p>}
  <p className="menu-launch-context">{w('Тағамның өз дерегі, күн','Свои наблюдения, дней')} · {fmt(report.own_observation_days)} / {fmt(report.own_required_days)}{report.history_start&&report.history_end&&<> · {w('Сатылым кезеңі','Период продаж')} {date(report.history_start)} – {date(report.history_end)}</>}</p>
  {report.status==='sufficient_own_history'&&<button className="text-button" onClick={()=>c.go('/forecasts')}>{w('Күн болжамын ашу','Открыть прогноз на день')}</button>}
  {report.recipe_source==='canonical_csv'&&<p className="menu-launch-context">{w('Құрамы қазіргі каталогтан алынған. Рецепттің бұрынғы нұсқасының күні белгісіз.','Состав взят из текущего каталога. В нём нет дат прежних версий рецепта.')}</p>}
  {report.recipe_source==='dated_activations'&&<p className="menu-launch-context">{w('Таңдалған күнге бекітілген рецептура қолданылды.','Использована рецептура, утверждённая на выбранную дату.')}</p>}
  {report.data_origin==='REAL'&&c.dataContext?.business_date&&report.target_date<c.dataContext.business_date&&<p className="menu-launch-context">{w('Өткен күнді есептеу осы күнге дейінгі сатылымның қазіргі жазбаларын пайдаланады. Кейін енгізілген түзетулер ескерілуі мүмкін.','Для прошедшей даты взяты текущие записи о более ранних продажах. Они могут включать внесённые позже исправления.')}</p>}
  {candidates.length>0&&<>
   <h3>{w('Салыстырылған тағамдар','С какими блюдами сравнили')}</h3>
   <p>{w('Соңғы сегіз аптадағы дәл осы апта күнін қарадық. Әр тағамға кемінде төрт күндік сату дерегі және рецепт ұқсастығы 50% қажет. Екі немесе үш тағам табылса, олардың орташа сатылымына сүйенеміз. Ұқсастығы жоғары тағамның салмағы көбірек.','Мы проверили тот же день недели за восемь предыдущих недель. Для каждого блюда нужны хотя бы четыре дня наблюдений и сходство рецептов от 50%. Ориентир строится по средним продажам двух или трёх блюд. Более похожее блюдо получает больший вес.')} {w('Іріктелген тағам','Подходящих блюд отобрано')}: {usable.length}.</p>
   {compact&&<button className="text-button" aria-expanded={showAll} onClick={()=>setShowAll(v=>!v)}>{showAll?w('Қысқа тізімді көрсету','Свернуть список'):`${w('Барлық салыстыруды көрсету','Показать все сравнения')} (${candidates.length})`}</button>}
   <div className="menu-launch-table" tabIndex={0} role="region" aria-label={w('Ұқсас тағамдар','Сравнение аналогов')}><table>
    <thead><tr><th>{c.t('meal')}</th><th>{w('Рецепт ұқсастығы','Сходство рецептов')}</th><th>{w('Бақылау күндері','Дней наблюдений')}</th><th>{w('Орташа сатылым, порция','Средние продажи, порций')}</th><th>{w('Іріктеу нәтижесі','Отбор')}</th></tr></thead>
    <tbody>{visible.map(row=><tr key={row.meal_id}>
     <th scope="row">{name(row.meal_name||row.meal_id)}</th>
     <td>{observed(row.similarity)?`${fmt(row.similarity*100)}%`:'—'}{Array.isArray(row.matched_ingredients)&&row.matched_ingredients.length>0&&<small>{row.matched_ingredients.map(ingredientName).join(', ')}</small>}</td>
     <td>{fmt(row.observation_days)}{row.stockout_days>0&&<small>{w('Тағам таусылған күндер','Дней с нехваткой')}: {fmt(row.stockout_days)}</small>}</td>
     <td>{fmt(row.mean_observed_sales,1)}</td><td>{reasonNames[row.reason]?.[c.lang==='kk'?0:1]||'—'}</td>
    </tr>)}</tbody></table></div></>}
 </section>;
}
