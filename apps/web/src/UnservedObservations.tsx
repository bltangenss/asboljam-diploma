import {date,fmt,type Context,type Row} from './shared';

export default function UnservedObservations({context:c,rows,archive=false}:{context:Context;rows:Row[];archive?:boolean}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 return <>{rows.some(obs=>obs.stockout_time||obs.replenished_time)&&<p className="production-help">{w(
  'Минуттар бір күнде жазылған екі белгі арасындағы уақытты көрсетеді. Берілмеген порцияны қызметкерлер бөлек санайды.',
  'Минуты показывают промежуток между двумя отметками одной даты. Невыданные порции сотрудники считают отдельно.')}</p>}
 <ul>{rows.map(obs=><li key={obs.business_date}>
  {archive?<a href={'/day-close?date='+obs.business_date} onClick={e=>{if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey){e.preventDefault();c.go('/day-close?date='+obs.business_date)}}}>{date(obs.business_date)}</a>:date(obs.business_date)}
  {' · '}{obs.unserved_portions===null?w('саналмаған','не считали'):fmt(obs.unserved_portions)+' '+w('порция','порц.')}
  <div>{obs.stockout_time||obs.replenished_time?<>
   {w('Тағам таусылды','Закончилось')} · {obs.stockout_time??w('уақыты белгісіз','время неизвестно')}.{' '}
   {w('Қайта беріле бастады','Снова выдавали')} · {obs.replenished_time??w('уақыты белгісіз','время неизвестно')}.
   {obs.recorded_interval_minutes!=null?' '+w('Екі белгі арасы','Между отметками')+' · '+fmt(obs.recorded_interval_minutes)+' '+w('мин','мин')+'.'
    :obs.stockout_time&&obs.replenished_time?' '+w('Бір күн ішіндегі уақыт аралығын анықтау мүмкін емес.','Интервал в пределах одного дня определить нельзя.'):null}
  </>:w('Уақыт жазылмаған.','Время не записано.')}</div>
 </li>)}</ul></>;
}
