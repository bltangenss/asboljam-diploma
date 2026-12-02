import {date,shiftDate,type Lang,type Row} from './shared';
import './forecast-meal-reliability.css';

const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const count=(value:unknown,limit:number):value is number=>finite(value)&&Number.isInteger(value)&&value>=0&&value<=limit;
const baselines=new Set(['seasonal_naive_7','rolling_mean_28']);
function evidence(result:Row,mealId:string){
 const meta=result.metadata,report=meta?.meal_backtest;
 if(report?.version!==1||report.model!==result.model||report.target!=='units_sold'||report.bias_definition!=='predicted_minus_observed'||
    report.test_days!==28||!report.data_hash||report.data_hash!==meta.data_hash||report.test_start!==meta.test_start||report.test_end!==meta.test_end||
    typeof report.test_start!=='string'||shiftDate(report.test_start,27)!==report.test_end||!Array.isArray(report.meals))return null;
 const matches=report.meals.filter((entry:Row)=>entry?.meal_id===mealId);
 if(matches.length!==1)return null;
 const row=matches[0],n=row.observations;
 if(n!==report.test_days||!finite(row.mae)||row.mae<0||!finite(row.bias)||!count(row.underpredicted_days,n)||!count(row.overpredicted_days,n)||row.underpredicted_days+row.overpredicted_days>n)return null;
 const interval=row.interval;
 if(baselines.has(report.model)){
  if(interval!==null||report.nominal_coverage!==null)return null;
 }else if(!interval||report.nominal_coverage!==0.8||!count(interval.above_p90_days,n)||!count(interval.below_p10_days,n)||!count(interval.covered_days,n)||
    interval.above_p90_days+interval.below_p10_days+interval.covered_days!==n||!finite(interval.coverage)||Math.abs(interval.coverage-interval.covered_days/n)>1e-8||!finite(interval.mean_width)||interval.mean_width<0)return null;
 return {report,row};
}

export default function ForecastMealReliability({result,mealId,mealName,lang}:{result:Row;mealId:string;mealName:string;lang:Lang}){
 const data=evidence(result,mealId);
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const title=w(`${mealName}: болжам қаншалықты дәл болды?`,`Насколько точным был прогноз для блюда «${mealName}»?`);
 const number=(value:number)=>new Intl.NumberFormat(lang==='kk'?'kk-KZ':'ru-RU',{maximumFractionDigits:1}).format(value);
 const portions=(value:number)=>value>0&&value<0.1?'< '+number(0.1):number(value);
 if(!data)return <section data-testid="meal-reliability" className="meal-reliability" aria-label={title}><h3>{title}</h3><p>{w('Сақталған болжамда осы тағамның тексерілген қателері туралы толық дерек жоқ.','В сохранённом прогнозе нет полных результатов проверки по этому блюду.')}</p></section>;
 const {report,row}=data,interval=row.interval;
 const mode=result.usage_mode??result.execution_context?.usage_mode;
 return <section data-testid="meal-reliability" className="meal-reliability" aria-label={title}>
  <h3>{title}</h3>
  <dl className="meal-reliability-main"><div><dt>{interval?w('Сатылым жоғарғы шектен асты','Продажи превысили верхнюю границу'):w('Сатылым нүктелік болжамнан асты','Продажи превысили точечный прогноз')}</dt><dd data-testid="meal-above">{w(`${row.observations} күннің ${interval?interval.above_p90_days:row.underpredicted_days} күнінде`,`${interval?interval.above_p90_days:row.underpredicted_days} из ${row.observations} дней`)}</dd></div>
   <div><dt>{w('Орташа қате, порция','Средняя ошибка в порциях')}</dt><dd data-testid="meal-mae">{portions(row.mae)}</dd></div></dl>
  <p>{date(report.test_start)} – {date(report.test_end)}{result.data_origin&&` · ${result.data_origin}`}{mode&&` / ${mode}`}. {interval?w('Сатылым жоғарғы шектен асқан күндері сол мөлшерде дайындалған тағам жетпей қалуы мүмкін. Тағамның біткен-бітпегенін ауысым жазбасынан тексеріңіз.','В дни превышения порций, приготовленных по верхней границе, могло не хватить. Узнать, закончилось ли блюдо, можно по записям смены.'):w('Бұл әдіс бір сан береді. Тексеруде ол тәуліктік сатылыммен салыстырылды.','Этот метод даёт точечный прогноз. Его сравнили с зарегистрированными продажами за каждый день.')}</p>
  <details key={mealId}><summary>{w('Өткен күндердегі қателерді қарау','Разобрать ошибки по прошлым дням')}</summary>
   <p>{w('Орташа қатені есептегенде, әр күннің болжамы мен сатылымының айырмасын таңбасыз алдық.','Для средней ошибки взяли разницу между прогнозом и продажами за каждый день по модулю. Поэтому завышение в один день не погашает занижение в другой.')}</p>
   {interval&&<p>{w(`Сатылым аралыққа ${interval.covered_days} күн кірді (${number(interval.coverage*100)}%). Төменгі шектен төмені — ${interval.below_p10_days} күн. Аралықтың орташа ені — ${portions(interval.mean_width)} порция.`,`Продажи попали в интервал в ${interval.covered_days} из ${row.observations} дней (${number(interval.coverage*100)}%). Ниже нижней границы — ${interval.below_p10_days} дн. Средняя ширина интервала в порциях — ${portions(interval.mean_width)}.`)}</p>}
   <p>{w(`Нүктелік болжам сатылымнан төмен болған күндер — ${row.underpredicted_days}, жоғары болған күндер — ${row.overpredicted_days}.`,`Точечный прогноз был ниже продаж в ${row.underpredicted_days} дн., выше — в ${row.overpredicted_days} дн.`)} {row.bias===0?w('Орташа ығысу нөлге тең.','Среднее смещение равно нулю.'):w(`Орта есеппен болжам сатылымнан ${row.bias<0?'төмен':'жоғары'} болды. Айырмасы, порция — ${portions(Math.abs(row.bias))}.`,`В среднем прогноз был ${row.bias<0?'ниже':'выше'} продаж. Разница в порциях — ${portions(Math.abs(row.bias))}.`)}</p>
  </details>
 </section>;
}
