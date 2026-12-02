import {date,shiftDate,type Lang,type Row} from './shared';
import './forecast-meal-reliability.css';

const model='hist_gradient_boosting';
const validDay=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&shiftDate(v,0)===v;
const nonnegative=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const count=(n:unknown,days:number)=>Number.isInteger(n)&&nonnegative(n)&&n<=days;
const nearly=(a:number,b:number)=>Math.abs(a-b)<=1e-8*Math.max(1,Math.abs(a),Math.abs(b));
const range=(first:string,last:string)=>date(first)+' – '+date(last);

function validFit(fit:Row|null,target:string){
 return !!fit&&validDay(fit.train_start)&&validDay(fit.train_end)&&fit.train_start<=fit.train_end&&
  validDay(fit.calibration_start)&&fit.train_end<fit.calibration_start&&fit.calibration_end===shiftDate(fit.calibration_start,27)&&
  target===shiftDate(fit.calibration_end,1)&&fit.calibration_count===28;
}
function validGuide(result:Row,report:Row){
 const origin=result.origin||result.forecast_origin||result.metadata?.history_end;
 return result.model===model&&report.model===model&&report.version===1&&report.method==='one_sided_positive_residual'&&report.target==='observed_units_sold'&&
  report.branch_id===String(result.branch_id)&&report.origin===origin&&validDay(origin)&&report.target_date===result.target_date&&report.target_date===shiftDate(origin,1)&&
  typeof report.data_hash==='string'&&report.data_hash.length>0&&report.data_hash===result.metadata?.data_hash&&report.calibration_days===28&&report.rank===27&&report.required_days===112&&report.nominal_upper===0.9;
}
export default function ForecastUpperReserve({result,mealId,mealName,lang}:{result:Row;mealId:string;mealName:string;lang:Lang}){
 const report=result.metadata?.prep_upper;
 if(!report)return null;
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const title=w(`${mealName}: қосымша порция қоры`,`Резерв порций для блюда «${mealName}»`);
 const fallback=<section className="meal-reliability" data-testid="prep-upper"><h3>{title}</h3><p>{w('Сақталған салыстыруды осы тағам мен күнге растау мүмкін болмады.','Не удалось подтвердить сохранённое сравнение для этого блюда и даты.')}</p></section>;
 if(!validGuide(result,report))return fallback;
 if(report.status==='unavailable'&&report.reason==='insufficient_continuous_history'){
  const short=Array.isArray(report.short_meals)?report.short_meals:[];
  const selected=short.find((r:Row)=>r.meal_id===mealId&&count(r.available_days,111));
  return <section className="meal-reliability" data-testid="prep-upper"><h3>{title}</h3>
   <p>{w('Қор есептелмеді. Есепке кірген әр тағам бойынша кемінде 112 күн үздіксіз сатылым тарихы қажет.','Резерв не рассчитан. Для каждого блюда в расчёте нужны как минимум 112 дней непрерывной истории продаж.')}{selected&&' '+w(`Осы тағамда ${selected.available_days} күн бар.`,`По этому блюду есть ${selected.available_days} дн.`)}</p>
   {short.length>0&&<details><summary>{w('Қай тағамдарға тарих жетпейді?','По каким блюдам не хватило истории?')}</summary><ul>{short.filter((r:Row)=>typeof r?.meal_id==='string'&&count(r.available_days,111)).map((r:Row)=><li key={r.meal_id}>{result.predictions?.find((p:Row)=>p.meal_id===r.meal_id)?.meal_name||r.meal_id} · {r.available_days} / 112</li>)}</ul></details>}
  </section>;
 }
 const test=report.retrospective,fit=report.target_fit;
 const rows=Array.isArray(report.meals)?report.meals.filter((r:Row)=>r?.meal_id===mealId):[];
 const row=rows.length===1?rows[0]:null,check=row?.validation;
 if(report.status!=='ready'||!test||!validDay(test.test_start)||test.test_end!==report.origin||test.test_end!==shiftDate(test.test_start,27)||test.test_origin!==shiftDate(test.test_start,-1)||!validFit(test,test.test_start)||!validFit(fit,report.target_date)||
    !check||check.observations!==28||!count(check.raw_exceedances,28)||!count(check.adjusted_exceedances,28)||check.adjusted_exceedances>check.raw_exceedances||
    ![check.raw_mean_upper,check.adjusted_mean_upper,check.added_portions,row.raw_upper,row.added_portions,row.adjusted_upper].every(nonnegative)||
    !nearly(check.adjusted_mean_upper,check.raw_mean_upper+check.added_portions)||!nearly(row.adjusted_upper,row.raw_upper+row.added_portions))return fallback;
 const nf=new Intl.NumberFormat(lang==='kk'?'kk-KZ':'ru-RU',{maximumFractionDigits:2});
 const n=(v:number)=>v>0&&v<0.01?'< '+nf.format(0.01):nf.format(v);
 return <section className="meal-reliability" data-testid="prep-upper" aria-label={title}>
  <h3>{title}</h3>
  <h4>{w('Өткен 28 күндегі тексеру','Проверка на 28 прошлых днях')} · {range(test.test_start,test.test_end)}</h4>
  <dl className="meal-reliability-main">
   <div><dt>{w('Сатылым шектен асқан күндер','Дни, когда продажи превысили ориентир')}</dt><dd data-testid="reserve-exceedances">{w(`Қорсыз ${check.raw_exceedances} · қормен ${check.adjusted_exceedances}`,`Без резерва ${check.raw_exceedances} · с резервом ${check.adjusted_exceedances}`)}</dd></div>
   <div><dt>{w('Күніне орташа қосылған порция','Дополнительные порции в день в среднем')}</dt><dd data-testid="reserve-test-add">{n(check.added_portions)}</dd></div>
  </dl>
  <h4>{w('Дайындау бағдары','Ориентир для приготовления')} · {date(report.target_date)}</h4>
  <dl className="meal-reliability-main" data-testid="reserve-target">
   <div><dt>{w('Бөлек модельдің жоғарғы шегі','Верхняя граница отдельной модели')}</dt><dd>{n(row.raw_upper)}</dd></div>
   <div><dt>{w('Қосымша қор, порция','Резерв, порций')}</dt><dd>{n(row.added_portions)}</dd></div>
   <div><dt>{w('Қормен бірге, порция','Ориентир с резервом, порций')}</dt><dd>{n(row.adjusted_upper)}</dd></div>
  </dl>
  <p>{w('Қор бөлек модель үшін есептелді. Негізгі болжам, асүй жоспары және сатып алу сақталған күйінде қалады. Дайындалатын мөлшерді басқарушы таңдайды.','Резерв рассчитан для отдельной модели. Количество для приготовления выбирает управляющий. Основной прогноз, план кухни и закупка сохраняют свои значения.')}</p>
  <details key={mealId}><summary>{w('Қор қалай есептелді?','Как подобран резерв?')}</summary>
   <p>{w(`Тексеруге арналған модель ${date(test.train_end)} дейінгі деректермен оқытылды. Қорды таңдау кезеңі — ${range(test.calibration_start,test.calibration_end)}. Осыдан кейін модельді қайта оқытпай 28 күндегі нәтижені тексердік.`,`Для проверки модель обучили по данным до ${date(test.train_end)}. Резерв подобрали за ${range(test.calibration_start,test.calibration_end)}, затем испытали на следующих 28 днях. На протяжении подбора и проверки модель сохраняла обученные параметры.`)}</p>
   <p>{w(`${date(report.target_date)} күніне жеке есеп: модель ${date(fit.train_end)} дейін оқытылды, қорды таңдау кезеңі — ${range(fit.calibration_start,fit.calibration_end)}. 28 күнде сатылым жоғарғы шектен қанша порцияға асқанын есептеп, теріс айырманы нөлге теңестірдік. Өсу ретімен 27-ші мән қор ретінде алынды.`,`Для ${date(report.target_date)} использовали отдельный расчёт. История обучения заканчивается ${date(fit.train_end)}, период подбора резерва — ${range(fit.calibration_start,fit.calibration_end)}. За каждый из 28 дней взяли превышение продаж над верхней границей, при отсутствии превышения — ноль. Резервом стало 27-е значение по возрастанию.`)}</p>
   <p>{w('Өткен күндердегі сатылым тағам ерте біткенде қанағаттандырылмаған сұранысты толық көрсетпейді. Болашақ күндегі нақты сатылым өзгеруі мүмкін.','История отражает зарегистрированные продажи. Если блюдо закончилось раньше, часть спроса могла остаться за пределами наблюдения. Продажи в будущую смену могут отличаться.')}</p>
  </details>
 </section>;
}
