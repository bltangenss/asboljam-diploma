import {date,shiftDate,type Lang,type Row} from './shared';
import './forecast-demand-outlook.css';

const nonnegative=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
const whole=(v:unknown):v is number=>nonnegative(v)&&Number.isSafeInteger(v);
const same=(a:number,b:number)=>Math.abs(a-b)<=1e-9*Math.max(1,Math.abs(a),Math.abs(b));
const validDate=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&shiftDate(s,0)===s;
const range=(a:string,b:string)=>date(a)+' – '+date(b);

function validFit(fit:Row|undefined,cutoff:string,count:number){
  return !!fit&&fit.last_training_target===cutoff&&fit.last_train_origin===shiftDate(cutoff,-14)&&
    whole(fit.training_origins_per_meal)&&fit.training_origins_per_meal>=1&&fit.training_origins_per_meal<=84&&
    fit.first_train_origin===shiftDate(fit.last_train_origin,1-fit.training_origins_per_meal)&&
    fit.training_rows===fit.training_origins_per_meal*14*count;
}

function selectedOutlook(report:Row,mealId:string,forecastMeals:Set<string>){
  if(report.status!=='ready'||report.available_common_days<140||report.meal_count>50||!validFit(report.target_fit,report.origin,report.meal_count))return null;
  const folds=report.validation?.origins;
  if(!Array.isArray(folds)||folds.length!==4||!folds.every((fold,i)=>{
    const cutoff=shiftDate(report.origin,-56+14*i);
    return fold?.origin===cutoff&&fold.test_start===shiftDate(cutoff,1)&&fold.test_end===shiftDate(cutoff,14)&&validFit(fold.fit,cutoff,report.meal_count);
  }))return null;
  if(!Array.isArray(report.meals)||report.meals.length!==report.meal_count||
    report.meals.some((r:Row)=>!r||!forecastMeals.has(r.meal_id))||new Set(report.meals.map((r:Row)=>r.meal_id)).size!==report.meal_count)return null;
  const meal=report.meals.find((r:Row)=>r.meal_id===mealId),scores=meal?.validation;
  if(!meal||!Array.isArray(meal.days)||meal.days.length!==14||!Array.isArray(meal.weeks)||meal.weeks.length!==2||
    scores?.observations!==56||!nonnegative(scores.model_mae)||!nonnegative(scores.baseline_mae)||!Array.isArray(scores.weeks)||scores.weeks.length!==2)return null;
  if(!meal.days.every((day:Row,i:number)=>day?.horizon===i+1&&day.date===shiftDate(report.origin,i+1)&&nonnegative(day.model_estimate)&&nonnegative(day.baseline_estimate)))return null;
  if(!meal.weeks.every((week:Row,i:number)=>{
    const slice:Row[]=meal.days.slice(7*i,7*i+7),error=scores.weeks[i];
    return week?.week===i+1&&week.date_from===slice[0].date&&week.date_to===slice[6].date&&
      nonnegative(week.model_total)&&nonnegative(week.baseline_total)&&same(week.model_total,slice.reduce((n,r)=>n+r.model_estimate,0))&&
      same(week.baseline_total,slice.reduce((n,r)=>n+r.baseline_estimate,0))&&error?.week===i+1&&error.origins===4&&
      nonnegative(error.model_total_mae)&&nonnegative(error.baseline_total_mae);
  }))return null;
  return meal;
}

export default function ForecastDemandOutlook({result,branch,mealId,mealName,lang}:{result:Row;branch:string;mealId:string;mealName:string;lang:Lang}){
  const report=result.metadata?.weekly_outlook;
  if(!report)return null;
  const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
  const title=w('14 күндік сатылым болжамы','Прогноз продаж на 14 дней');
  const origin=result.forecast_origin||result.origin||result.metadata.history_end;
  const ids=Array.isArray(result.predictions)?result.predictions.map((r:Row)=>r?.meal_id):[];
  const forecastMeals=new Set<string>(ids);
  const valid=validDate(origin)&&result.branch_id===branch&&result.model==='hist_gradient_boosting'&&report.branch_id===branch&&report.version===1&&
    report.method==='direct_hgb_14'&&report.baseline==='repeat_last_7'&&report.target==='observed_units_sold'&&
    report.origin===origin&&result.target_date===shiftDate(origin,1)&&report.date_from===result.target_date&&report.date_to===shiftDate(origin,14)&&
    typeof report.data_hash==='string'&&report.data_hash.length>0&&report.data_hash===result.metadata.data_hash&&report.required_days===140&&
    whole(report.available_common_days)&&whole(report.meal_count)&&report.meal_count>0&&report.meal_count===ids.length&&
    forecastMeals.size===ids.length&&ids.every((id:unknown)=>typeof id==='string')&&forecastMeals.has(mealId);
  const meal=valid?selectedOutlook(report,mealId,forecastMeals):null;
  const formatter=new Intl.NumberFormat(lang==='kk'?'kk-KZ':'ru-RU',{maximumFractionDigits:2});
  const format=(n:number)=>n>0&&n<0.01?'< 0,01':formatter.format(n);
  function comparison(a:number,b:number){
    if(same(a,b))return w('Қателері бірдей','Ошибки совпали');
    return a<b?w('HGB қатесі төмен','Меньше ошибка у HGB'):w('Өткен аптаны қайталау дәлірек','Точнее было повторение недели');
  }
  let notice=w('Осы тағам, бөлімше мен мерзім үшін нәтижені растау мүмкін болмады.','Не удалось подтвердить результат для этого блюда, филиала и периода.');
  if(valid&&report.status==='unavailable'&&Array.isArray(report.meals)&&report.meals.length===0&&report.validation===null&&report.target_fit===null){
    if(report.reason==='insufficient_common_history'&&report.available_common_days<140)notice=w(
      `Барлық тағамға қатарынан ${report.available_common_days} күн бар. Екі аптаны бағалау үшін 140 күн қажет.`,
      `Общая непрерывная история блюд — ${report.available_common_days} дней. Для оценки нужны 140 дней.`);
    if(report.reason==='meal_limit_exceeded'&&report.meal_count>50&&report.limits?.max_meals===50)notice=w(
      `Мәзірде ${report.meal_count} тағам. Осы есептің шегі — 50.`,`В меню ${report.meal_count} блюд. Расчёт поддерживает до 50.`);
  }
  return <section className="demand-outlook" aria-label={title} data-testid="demand-outlook">
    <h3>{title}</h3>
    {!meal?<p role="status">{notice}</p>:<>
      <p><strong>{mealName}</strong> · {w('Есепке алынған сатылымның соңғы күні','Продажи учтены по')} {date(origin)}.</p>
      {result.input_freshness==='changed'&&<p className="alert warning">{w('Болжам сақталғаннан кейін бастапқы деректер өзгерді.','После сохранения прогноза исходные данные изменились.')}</p>}
      {result.input_freshness!=='unchanged'&&result.input_freshness!=='changed'&&<p>{w('Сақталған бастапқы деректердің өзектілігі белгісіз.','Актуальность исходных данных сохранённого расчёта неизвестна.')}</p>}
      <div className="outlook-weeks">{meal.weeks.map((week:Row)=><article key={week.week}>
        <h4>{range(week.date_from,week.date_to)}</h4>
        <strong>{format(week.model_total)} <small>{w('порция','порций')}</small></strong>
        <p>{w('Өткен аптаны қайталау','Повторение прошлой недели')} · {format(week.baseline_total)}</p>
      </article>)}</div>
      <h4>{w('Өткен кезеңдердегі қателік','Ошибка на прошлых периодах')}</h4>
      <p>{w('Бір-бірімен қабыспайтын төрт 14 күндік кезеңде екі әдіс те нақты сатылыммен салыстырылды. Кестеде 7 күндік сома үшін орташа абсолют қате, порциямен.','Оба метода проверены на продажах за четыре непересекающихся периода по 14 дней. В таблице средняя абсолютная ошибка суммы за 7 дней, в порциях.')}</p>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={w('Апталық қате','Недельная ошибка')}>
        <table><thead><tr><th scope="col">{w('Кезең','Период')}</th><th scope="col">HGB</th><th scope="col">{w('Қайталау','Повтор недели')}</th><th scope="col">{w('Тарих бойынша','По истории')}</th></tr></thead>
          <tbody>{meal.validation.weeks.map((s:Row)=><tr key={s.week}><th scope="row">{s.week===1?w('1–7 күн','Дни 1–7'):w('8–14 күн','Дни 8–14')}</th>
            <td>{format(s.model_total_mae)}</td><td>{format(s.baseline_total_mae)}</td><td>{comparison(s.model_total_mae,s.baseline_total_mae)}</td></tr>)}</tbody></table>
      </div>
      <details><summary>{w('Күндік болжам мен тексеру мерзімдері','Прогноз по дням и даты проверки')}</summary>
        <p>{w('Бір күнге орташа абсолют қате, порциямен','Средняя абсолютная ошибка за день, в порциях')} · HGB {format(meal.validation.model_mae)} · {w('Қайталау','Повтор недели')} {format(meal.validation.baseline_mae)}.</p>
        <div className="table-scroll" tabIndex={0} role="region" aria-label={w('14 күн бойынша сатылым','Продажи по 14 дням')}><table>
          <thead><tr><th scope="col">{w('Күні','Дата')}</th><th scope="col">HGB</th><th scope="col">{w('Қайталау','Повтор недели')}</th></tr></thead>
          <tbody>{meal.days.map((d:Row)=><tr key={d.date}><th scope="row">{date(d.date)}</th><td>{format(d.model_estimate)}</td><td>{format(d.baseline_estimate)}</td></tr>)}</tbody></table></div>
        <h4>{w('Салыстыру мерзімдері','Периоды проверки')}</h4><ul>{report.validation.origins.map((f:Row)=><li key={f.origin}>{range(f.test_start,f.test_end)}</li>)}</ul>
      </details>
    </>}
  </section>;
}
