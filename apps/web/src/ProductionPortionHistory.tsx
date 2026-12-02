import {useState} from 'react';
import {date,fmt,shiftDate,type Context,type Row} from './shared';

type Meal={id:string;name:string;portions:number|null};
type Day={date:string;status:'observed'|'not_offered'|'no_evidence';units_sold:number|null;stockout_flag:0|1|null};
type Props={context:Context;forecast:Row;forecastId:string;meals:Meal[];planState:'draft'|'saved'|'choose'|'loading'|'stale'};

function verifiedDays(rows:Row[],id:string,target:string):Day[]|null{
 const matches=rows.filter(item=>item.meal_id===id);
 const available=matches.length===1?matches[0].comparison_days:null;
 if(!Array.isArray(available)||available.length!==8)return null;
 const weekdays=Array.from({length:8},(_,index)=>shiftDate(target,-7*(index+1)));
 const result:Day[]=[];
 for(const day of weekdays){
  const match=available.filter(row=>row?.date===day);
  if(match.length!==1)return null;
  const row=match[0];
  if(row.status==='observed'){
   if(!Number.isSafeInteger(row.units_sold)||row.units_sold<0||(row.stockout_flag!==1&&row.stockout_flag!==0))return null;
  }else if(!['not_offered','no_evidence'].includes(row.status)||row.units_sold!==null||row.stockout_flag!==null)return null;
  result.push(row);
 }
 return result;
}

export default function ProductionPortionHistory({context:c,forecast,forecastId,meals,planState}:Props){
 const [open,setOpen]=useState(false),[mealId,setMealId]=useState('');
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,meal=meals.find(item=>item.id===mealId)||meals[0];
 const result=forecast.result||forecast,explanation=forecast.explanation||result.explanation;
 const matches=forecast.id===forecastId&&forecast.branch_id===c.branch&&forecast.input_freshness==='unchanged'
  &&forecast.data_origin===c.dataContext?.data_origin&&forecast.usage_mode===c.dataContext?.usage_mode
  &&explanation?.source==='saved_job_snapshot'&&explanation.model===result.model&&explanation.target_date===result.target_date;
 const days=open&&matches&&meal&&Array.isArray(explanation.rows)?verifiedDays(explanation.rows,meal.id,result.target_date):null;
 const portions=meal?.portions??null;
 const state=(day:Day)=>day.status!=='observed'?day.status:portions===null?'empty':day.units_sold!>portions?'above':day.stockout_flag===1?'limited':'within';
 const observed=days?.filter(day=>day.status==='observed')||[];
 const labels:Record<string,string>={
  above:w('Сатылым жоспардан асты','Продали больше плана'),
  limited:w('Тағам таусылған, сұраныс жоғары болуы мүмкін','Блюдо закончилось, спрос мог быть выше'),
  within:w('Сатылым осы мөлшерге сыйды','Продажи укладывались в это количество'),
  not_offered:w('Тағам ұсынылмады','Блюдо не предлагалось'),
  no_evidence:w('Расталған дерек жоқ','Нет подтверждённых наблюдений'),empty:'—',
 };
 return <details className="production-portion-history" data-testid="production-portion-history" open={open}
  onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{w('Осындай сегіз күнде бұл порциялар жетер ме еді?','Хватило бы этих порций в восемь таких же дней недели?')}</summary>
  {open&&<div>
   {planState==='loading'?<p role="status">{c.t('loading')}</p>:planState==='stale'||!matches?<p className="alert warning">
    {planState==='stale'||forecast.input_freshness!=='unchanged'?w('Деректердің өзектілігі расталмаған. Жаңа болжам мен жоспарды таңдаңыз.','Актуальность данных не подтверждена. Выберите свежий прогноз и план.'):
     w('Бұл болжамда салыстыруға жарамды сақталған деректер жоқ.','У этой версии прогноза нет подтверждённых данных для сравнения.')}</p>:
    planState==='choose'?<p>{w('Сақталған дайындау нұсқасын таңдаңыз.','Выберите сохранённый вариант приготовления.')}</p>:meal&&<>
    <label>{w('Салыстыруға арналған тағам','Блюдо для сравнения')}<select value={meal.id} onChange={event=>setMealId(event.target.value)}>
     {meals.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    {!days?<p>{w('Осы тағам бойынша сегіз күннің тексерілген деректері сақталмаған.','Для этого блюда в снимке прогноза нет проверенных данных за восемь дней.')}</p>:<>
     {portions===null?<p role="status">{w('Кестеге осы тағамның порция санын енгізіңіз.','Введите целое число порций для этого блюда в таблице плана.')}</p>:
      <p><strong>{planState==='saved'?w('Сақталған жоспар','Сохранённый план'):w('Жоспар жобасы','Черновик плана')} · {fmt(portions)} {w('порция','порц.')}</strong></p>}
     {observed.length===0?<p>{w('Бұл сегіз күнде салыстыруға расталған сатылым жоқ.','За эти восемь дней нет подтверждённых продаж для сравнения.')}</p>:
      portions!==null&&<ul aria-label={w('Салыстыру қорытындысы','Итог сравнения')}>{['above','limited','within'].map(kind=>
       <li key={kind}>{labels[kind]} · <strong>{observed.filter(day=>state(day)===kind).length}</strong></li>)}</ul>}
     <p className="production-help">{w('Расталған күн саны','Дней с подтверждёнными продажами')} {observed.length} / 8. {w('Тағам таусылса, сатылым толық сұранысты көрсетпейді.','Когда блюдо заканчивалось, фактический спрос мог превышать зарегистрированные продажи.')}</p>
     <div className="table-scroll" role="region" tabIndex={0} aria-label={w('Өткен күндердегі сату','Продажи в предыдущие дни')}>
      <table><thead><tr>{[w('Күні','Дата'),w('Сатылған порциялар','Продано порций'),w('Жоспармен салыстыру','Сравнение с планом')].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
       <tbody>{days.map(day=><tr key={day.date}><th scope="row">{date(day.date)}</th><td>{day.status==='observed'?fmt(day.units_sold):'—'}
        {day.stockout_flag===1&&<small> · {w('Таусылды','Закончилось')}</small>}</td><td>{labels[state(day)]}</td></tr>)}</tbody></table>
     </div>
    </>}
   </>}
  </div>}
 </details>;
}
