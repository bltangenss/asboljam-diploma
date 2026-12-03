import {type Context,type Row,date,name,shiftDate} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';

const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
function confirmed(result:Row,context:Context,expectedId:string){
 const m=result.metadata?.history_window,exec=result.execution_context;
 if(!m||m.mode!=='continuous_tail'||result.id!==expectedId||result.branch_id!==context.branch||result.data_origin!=='REAL'||
    !exec||exec.organization_id!==context.user.organization_id||exec.branch_id!==context.branch||!matchesWorkspaceSource(exec,context)||
    result.usage_mode!==exec.usage_mode||typeof result.origin!=='string'||result.origin!==m.origin||exec.origin!==m.origin||
    result.target_date!==shiftDate(m.origin,1)||exec.target_date!==result.target_date||
    !Array.isArray(m.meals)||!count(m.meal_count)||m.meal_count<1||m.meal_count>255||m.meals.length!==m.meal_count||
    !Array.isArray(result.predictions)||result.predictions.length!==m.meal_count||!count(m.used_observations)||!count(m.omitted_observations))return false;
 const predicted=new Set(result.predictions.map((p:Row)=>p?.meal_id)),seen=new Set<string>();
 let used=0,omitted=0;
 for(const meal of m.meals){
  if(!meal||typeof meal.meal_id!=='string'||!meal.meal_id||seen.has(meal.meal_id)||!predicted.has(meal.meal_id)||
     meal.end!==m.origin||!count(meal.used_days)||meal.used_days<84||meal.used_days>3652059||!count(meal.omitted_observations)||
     typeof meal.start!=='string'||meal.start!==shiftDate(meal.end,1-meal.used_days))return false;
  seen.add(meal.meal_id);used+=meal.used_days;omitted+=meal.omitted_observations;
 }
 return used===m.used_observations&&omitted===m.omitted_observations;
}
export default function ContinuousHistoryEvidence({result,context:c,expectedId}:{result:Row;context:Context;expectedId:string}){
 if(result.metadata?.history_window==null)return null;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 if(!confirmed(result,c,expectedId))return <p className="alert warning" role="alert" data-testid="continuous-history-result">
  {w('Осы болжамда пайдаланылған күндерді растау мүмкін болмады.','Не удалось подтвердить, какие дни использованы для этого прогноза.')}</p>;
 const evidence=result.metadata.history_window;
 const names=new Map(result.predictions.map((p:Row)=>[p.meal_id,p.meal_name]));
 return <section className="panel detail-panel" data-testid="continuous-history-result">
  <h2>{w('Үздіксіз тарих бойынша болжам','Прогноз по непрерывной истории')}</h2>
  <p>{w('Қамтылған тағамдар','Блюд в расчёте')} · {evidence.meal_count}. {w('Пайдаланылған «тағам–күн» жазбалары','Использовано записей «блюдо и день»')} · {evidence.used_observations}.
   {' '}{w('Бұрынғы кезеңнен алынбаған сату жазбалары','Более ранних записей продаж вне расчёта')} · {evidence.omitted_observations}.</p>
  <details><summary>{w('Әр тағам бойынша алынған күндер','Показать использованные даты по блюдам')}</summary>
   <div className="cash-table"><table><thead><tr>{[w('Тағам','Блюдо'),w('Қай күннен','С даты'),w('Қай күнге дейін','По дату'),w('Алынған күн','Дней учтено'),w('Бұрынғы жазбалар','Ранних записей вне расчёта')].map(label=><th key={label}>{label}</th>)}</tr></thead>
    <tbody>{evidence.meals.map((meal:Row)=><tr key={meal.meal_id}><th>{name(names.get(meal.meal_id)||meal.meal_id)}</th><td>{date(meal.start)}</td><td>{date(meal.end)}</td><td>{meal.used_days}</td><td>{meal.omitted_observations}</td></tr>)}</tbody></table></div>
  </details>
 </section>;
}
