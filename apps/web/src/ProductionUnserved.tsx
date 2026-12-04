import UnservedObservations from './UnservedObservations';
import {useEffect,useRef,useState} from 'react';
import {date,fmt,shiftDate,type Context,type Row} from './shared';
import {checkedUnservedReport} from './unservedReportGuard';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';

type Props={context:Context;forecast:Row;forecastId:string;mealId:string;mealName:string};
const validDay=(day:unknown):day is string=>typeof day==='string'&&day.length===10&&shiftDate(day,0)===day;

function periodFor({context:c,forecast:f,forecastId,mealId}:Props){
 const dc=c.dataContext,source=f.execution_context,result=f.result||f,target=result.target_date;
 if(!dc||!source||!validDay(target)||!validDay(source.origin)||shiftDate(source.origin,1)!==target
    ||f.id!==forecastId||f.branch_id!==c.branch||dc.branch_id!==c.branch||f.input_freshness!=='unchanged'
    ||source.organization_id!==c.user?.organization_id||source.branch_id!==c.branch||source.target_date!==target
    ||source.origin!==result.origin||source.data_origin!==f.data_origin||source.usage_mode!==f.usage_mode||!matchesWorkspaceSource(source,c)
    ||!Array.isArray(result.predictions)||result.predictions.filter((row:Row)=>row?.meal_id===mealId).length!==1)return null;
 const last=dc.data_origin==='REAL'?dc.business_date:dc.target_date;
 if(!validDay(last))return null;
 const to=last<source.origin?last:source.origin,from=shiftDate(to,-27);
 return validDay(from)&&from>='0001-01-01'?{from,to,target}:null;
}

export default function ProductionUnserved(props:Props){
 const [open,setOpen]=useState(false),{context:c,mealName}=props;
 const trigger=useRef<HTMLButtonElement>(null);
 const label=c.lang==='kk'?'Қонақтарға берілмеген порциялар':'Не выдано гостям';
 return <><button ref={trigger} type="button" className="text-button production-unserved-trigger" aria-haspopup="dialog"
   aria-label={label+' · '+mealName+' ('+props.mealId+')'} onClick={()=>setOpen(true)}>{label}</button>
  {open&&<UnservedDialog {...props} label={label} close={()=>{setOpen(false);trigger.current?.focus({preventScroll:true})}}/>}</>;
}

function UnservedDialog(props:Props&{label:string;close:()=>void}){
 const {context:c,mealId,mealName,label,close}=props,w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const dialog=useRef<HTMLDialogElement>(null),[attempt,retry]=useState(0),period=periodFor(props);
 useEffect(()=>{const el=dialog.current;el?.showModal();return()=>{el?.close()}},[]);
 function dismiss(){dialog.current?.close();close()}
 const params=period&&new URLSearchParams({branch_id:c.branch,meal_id:mealId,before_plan_date:period.target,
  date_from:period.from,date_to:period.to,cursor:'0',limit:'1'});
 const state=useWorkdayData(c,params&&c.online?'/kitchen-losses/unserved?'+params:null,attempt);
 const report=period&&checkedUnservedReport(state.data,c,period.from,period.to,0,1,{mealId,beforePlanDate:period.target})?state.data:null;
 const t=report?.totals,cv=report?.coverage;
 return <dialog ref={dialog} aria-label={label+' · '+mealName} className="production-unserved-dialog" onCancel={event=>{event.preventDefault();dismiss()}}>
  <header><h3>{label}</h3><button type="button" className="text-button" onClick={dismiss}>{w('Жабу','Закрыть')}</button></header>
  <p><strong>{mealName}</strong> · {mealId}</p>
  {period&&<p>{date(period.from)} — {date(period.to)} · {w('жоспар күні','план на')} {date(period.target)}</p>}
  {!period?<p role="alert">{w('Осы жоспардың күнін немесе бөлімшенің дерек көзін растау мүмкін болмады.','Не удалось подтвердить дату плана или источник данных филиала.')}</p>
   :!c.online?<p role="alert">{w('Жабылған ауысымдарды тексеру үшін желіге қосылыңыз.','Подключитесь к сети, чтобы проверить закрытые смены.')}</p>
   :state.loading?<p role="status">{w('Ауысымдарды тексеріп жатырмыз…','Проверяем закрытые смены…')}</p>
   :state.error||!report?<div role="alert"><p>{state.error?.status===403?w('Жабылған ауысымдарға қол жеткізуге рұқсат жоқ.','Нет доступа к закрытым сменам.'):w('Ауысым деректерін растау мүмкін болмады.','Не удалось подтвердить сведения из закрытых смен.')}</p>
    <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>{c.t('retry')}</button></div>
   :<><p>{w('Қызмет көрсетіліп, жабылған ауысымдар','Закрытые смены с обслуживанием')} · <strong>{cv.closed_service_days} / {cv.calendar_days}</strong></p>
    {cv.excluded_closed_days>0&&<p>{w('Деректері расталмаған жабық күндер','Исключено закрытых дней с неподтверждёнными данными')} · {cv.excluded_closed_days}.</p>}
    {t.cases===0?<p>{cv.closed_service_days?w('Қамтылған ауысымдарда осы тағамның біткені белгіленбеген.','В охваченных сменах нет отметок, что это блюдо закончилось.'):
     w('Осы кезеңге қызмет көрсетілген расталған жабық ауысымдар жоқ.','За этот период нет подтверждённых закрытых смен с обслуживанием.')}</p>
     :<><p>{w('Саналған жағдайларда берілмеген порциялар','Не выдано порций по подсчитанным случаям')} · <strong>{t.unserved_from_counted===null?w('саны белгісіз','количество неизвестно'):fmt(t.unserved_from_counted)}</strong></p>
      <p>{w('Тағам біткен күндер','Дней, когда блюдо закончилось')} · {t.cases}. {w('Порция саналды','Считали порции')} · {t.counted_cases}. {w('Нөл порция тіркелді','Записали ноль порций')} · {t.zero_cases}. {w('Порция саналмады','Не считали порции')} · {t.unknown_cases}.</p>
      <details><summary>{w('Күндер бойынша уақыт белгілері','Отметки времени по дням')}</summary>
       <UnservedObservations context={c} rows={report.meals[0].observations}/>
      </details></>}
    <p className="production-help">{w('Бұл — қазір жабық тұрған ауысымдардағы қызметкерлердің жазбалары. Кейін жабылған немесе түзетілген ауысым қорытындыны өзгертеді. Сатылым болжамы бөлек сақталады. Дайындау санын өзіңіз таңдайсыз.',
     'Сведения взяты из актуальных закрытых смен. Позднее закрытие или исправление меняет сводку. Прогноз продаж хранится отдельно. Количество для приготовления выбираете вы.')}</p></>}
 </dialog>;
}
