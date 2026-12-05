import {useEffect,useState} from 'react';
import {api,date,fmt,name,TableScroll,type Context,type Row} from './shared';
import {cookingStages,validCookingBoard,type CookingBoard} from './cookingBoard';

type Fact={meal_id:string;meal_name?:string;state:string|null;prepared:number|null};
type Props={context:Context;day:string;facts:Fact[];reference:Row|null|undefined;closed:boolean;dirty:boolean};

export function WorkingPlanHint({reference:r,lang}:{reference:Row|null|undefined;lang:Context['lang']}){
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 if(!r)return null;
 const known=r.freshness==='unchanged'&&r.reason===null&&typeof r.production_plan_id==='string'&&
  Number.isSafeInteger(r.selection_version)&&r.selection_version>0;
 return <p className={'day-close-note'+(r.reason&&r.reason!=='no_working_plan'?' alert warning':'')}>
  {known?w('Анықтама үшін таңдалған жұмыс жоспары','Выбранный рабочий план для справки')+' · '+name(r.plan_name||r.production_plan_id)+' · '+w('нұсқа','версия')+' '+r.selection_version:
   r.reason==='no_working_plan'?w('Бұл күнге жұмыс жоспары таңдалмаған.','На этот день рабочий план не выбран.'):
   w('Жұмыс жоспарының негізі расталмады. Жоспарлы порциялар анықтамада көрсетілмейді.',
    'Основание рабочего плана не подтверждено. Плановые порции в справке не показаны.')}
 </p>;
}

export default function DayCloseCooking(props:Props){
 const [open,setOpen]=useState(false),kk=props.context.lang==='kk';
 return <details className="day-close-card day-close-comparison" data-testid="day-close-cooking" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{kk?'Жоспар мен дайындау белгілерін салыстыру':'Сверить план и отметки готовки'}</summary>
  {open&&<CookingComparison {...props}/>}
 </details>;
}

function CookingComparison({context:c,day,facts,reference,closed,dirty}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [board,setBoard]=useState<CookingBoard|null>(null),[phase,setPhase]=useState<'loading'|'ready'|'error'>('loading');
 const [refresh,setRefresh]=useState(0),[checked,setChecked]=useState('');
 useEffect(()=>{
  setBoard(null);setChecked('');
  if(!c.online){setPhase('error');return}
  let active=true;const controller=new AbortController(),timer=window.setTimeout(()=>controller.abort(),30000);
  setPhase('loading');
  void api.request('/cooking-queue?'+new URLSearchParams({branch_id:c.branch,target_date:day}),{signal:controller.signal}).then(value=>{
   if(!active)return;
   if(!validCookingBoard(value,c,day))throw new Error('Cooking reference is not verified');
   setBoard(value);setChecked(new Date().toISOString());setPhase('ready');
  }).catch(()=>{if(active)setPhase('error')}).finally(()=>window.clearTimeout(timer));
  return()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.data_origin,c.dataContext?.usage_mode,
  c.dataContext?.timezone,c.dataContext?.source,c.revision,c.online,day,refresh]);
 const byMeal=new Map(facts.map(fact=>[fact.meal_id,fact]));
 const amount=(meal:string)=>{
  const fact=byMeal.get(meal),n=fact?.state==='sold'?fact.prepared:null;
  return typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=1e9?n:null;
 };
 const current=Boolean(board?.selection&&board.plan_freshness==='unchanged');
 const changed=Boolean(board?.selection&&reference&&board.selection.id!==reference.selection_id);
 const extra=facts.filter(fact=>amount(fact.meal_id)!==null&&!board?.rows.some(row=>row.meal_id===fact.meal_id));
 return <div>
  <p>{w('«Дайын» белгісі дайындалған порциялар саны емес. Нақты санды өлшеп, күннің есебіне енгізіңіз. Әртүрлі жоспарлардың порциялары қосылмайды.',
   'Отметка «Готово» не измеряет число приготовленных порций. Фактическое количество укажите в учёте дня. Порции разных вариантов плана не складываются.')}</p>
  <p className="day-close-note">{closed?w('Төменде жабылған күннің сақталған фактісі көрсетілген.','Ниже показан сохранённый факт закрытого дня.'):
   dirty?w('Төмендегі факт — формаға енгізілген, әлі сақталмаған мәндер.','Факт ниже — введённые в форму значения, ещё не сохранённые.'):
   w('Төмендегі факт — күн есебінің ағымдағы жобасы.','Факт ниже — текущий черновик учёта дня.')}</p>
  <button type="button" className="text-button" disabled={!c.online||phase==='loading'} onClick={()=>setRefresh(v=>v+1)}>{w('Дайындау белгілерін жаңарту','Обновить отметки готовки')}</button>
  {phase==='loading'&&<p role="status">{c.t('loading')}</p>}
  {phase==='error'&&<p className="alert warning" role="status">{w('Дайындау белгілері жүктелмеді. Күннің нақты есебін толтыруға болады.',
   'Отметки готовки не загрузились. Фактический учёт дня можно продолжить.')}</p>}
  {board&&<>
   <p className="day-close-note">{c.branchName||c.branch} · {date(day)} · {w('Тексерілді','Проверено')} {' '}
    <time dateTime={checked}>{new Date(checked).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:board.timezone})}</time></p>
   {changed&&<p className="alert info" role="status">{w('Форма ашылғаннан бері жұмыс жоспары ауыстырылды. Төменде тексеру сәтіндегі таңдалған жоспар көрсетілген.',
    'После открытия формы рабочий план изменился. Ниже показан вариант, выбранный на момент проверки.')}</p>}
   {!current&&<p className="alert info" role="status">{board.selection?w('Жоспардың негізі расталмады. Жоспармен айырма есептелмейді.',
    'Основание плана не подтверждено. Разница с планом не рассчитывается.'):w('Бұл күнге жұмыс жоспары таңдалмаған.','На этот день рабочий план не выбран.')}</p>}
   {current&&board.selection&&<>
    <h3>{name(board.selection.plan_name)} · {w('нұсқа','версия')} {board.selection.version}</h3>
    {board.rows.length===0?<p>{w('Жұмыс жоспарында дайындалатын тағамдар жоқ.','В рабочем плане нет блюд для приготовления.')}</p>:
     <TableScroll t={c.t} ariaLabel={w('Жоспар және енгізілген дайын порциялар','План и введённые приготовленные порции')}>
      <table className="kitchen-table"><thead><tr><th scope="col">{w('Тағам','Блюдо')}</th><th scope="col">{w('Жоспар','План')}</th>
       <th scope="col">{w('Асүй белгісі','Отметка кухни')}</th><th scope="col">{w('Дайындалғаны','Приготовлено')}</th><th scope="col">{w('Жоспармен айырма','К плану')}</th></tr></thead>
       <tbody>{board.rows.map(row=>{const actual=amount(row.meal_id),difference=actual===null?null:actual-row.planned_portions;return <tr key={row.meal_id}>
        <th scope="row">{name(row.meal_name)}<small className="day-menu-code">{row.meal_id}</small></th><td>{fmt(row.planned_portions)}</td>
        <td>{w(...cookingStages[row.state])}</td><td>{actual===null?w('Өлшенбеген','Не измерено'):fmt(actual)}</td>
        <td>{difference===null?'—':difference===0?w('Сәйкес','Совпадает'):difference>0?w(`${fmt(difference)} артық`,`На ${fmt(difference)} больше`):w(`${fmt(-difference)} кем`,`На ${fmt(-difference)} меньше`)}</td>
       </tr>})}</tbody></table>
     </TableScroll>}
   </>}
   {current&&extra.length>0&&<div><h3>{w('Кезекке кірмеген дайындалған тағамдар','Приготовленные блюда вне очереди')}</h3><ul>
    {extra.map(fact=><li key={fact.meal_id}>{name(fact.meal_name||fact.meal_id)} · {fact.meal_id} · {fmt(amount(fact.meal_id))} {w('порция','порц.')}</li>)}
   </ul></div>}
   {board.previous_rows.length>0&&<details><summary>{w('Алдыңғы жоспарлардағы белгілер','Отметки по прежним планам')} · {board.previous_rows.length}</summary>
    <ul>{board.previous_rows.map(row=><li key={JSON.stringify([row.selection_id,row.meal_id])}>
     {name(row.meal_name)} · {row.meal_id} · {w('нұсқа','версия')} {row.selection_version} · {row.planned_portions} {w('жоспарлы порция','порц. по плану')} · {w(...cookingStages[row.state])}
    </li>)}</ul>
   </details>}
  </>}
 </div>;
}
