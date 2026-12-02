import {useState} from 'react';
import {ArrowLeft,ArrowRight} from 'lucide-react';
import {type Context,type Row,Heading,Button,DataState,Table,items,date,useData} from './shared';
import WorkloadEditor from './WorkloadEditor';
import WorkloadResult,{validSheet} from './WorkloadResult';
import './workload.css';

export default function KitchenWorkload({context:c}:{context:Context}){
 const q=new URLSearchParams(c.route.split('?')[1]),planId=q.get('production_plan_id')||'',sheetId=q.get('sheet')||'';
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const title=w('Ауысым парақтары','Листы смены');
 const writable=c.dataContext?.operations_enabled===true&&['admin','manager'].includes(c.user?.role);
 const seen=(r:Row)=>r.branch_id===c.branch&&r.data_origin===c.dataContext?.data_origin&&r.usage_mode===c.dataContext?.usage_mode;
 const [page,setPage]=useState(0),[plansPage,setPlansPage]=useState(0);
 const path='/workload-sheets?branch_id='+encodeURIComponent(c.branch);
 const catalog=useData(!sheetId&&!planId?path+'&limit=25&cursor='+page:null,c.revision);
 const plans=useData(!sheetId&&!planId&&writable?'/production-plans?branch_id='+encodeURIComponent(c.branch)+'&limit=25&cursor='+plansPage:null,c.revision);
 const sheet=useData(sheetId?'/workload-sheets/'+encodeURIComponent(sheetId)+'?branch_id='+encodeURIComponent(c.branch):null,c.revision);
 const plan=useData(!sheetId&&planId?'/production-plans/'+encodeURIComponent(planId):null,c.revision);
 const document=sheet.data?.id===sheetId&&seen(sheet.data)&&validSheet(sheet.data,c.branch)?sheet.data:null;
 const chosen=plan.data?.id===planId&&seen(plan.data)&&Array.isArray(plan.data.portions)&&plan.data.portions.length?plan.data:null;
 const invalid=<p role="alert" className="alert warning">{w('Осы бөлімшенің құжатын растау мүмкін болмады.','Не удалось подтвердить документ для этого филиала.')}</p>;
 const back=<Button secondary onClick={()=>c.go('/workload')}><ArrowLeft size={16}/>{title}</Button>;
 const pagination=(offset:number,next:number|null|undefined,set:(n:number)=>void)=>(offset>0||next!=null)&&<div className="workload-pagination">
   <Button secondary disabled={!offset} onClick={()=>set(Math.max(0,offset-25))}>{w('Артқа','Назад')}</Button>
   <Button secondary disabled={next==null} onClick={()=>next!=null&&set(next)}>{w('Әрі қарай','Далее')}</Button></div>;
 if(sheetId)return <div className="workload-page"><Heading title={w('Сақталған ауысым парағы','Сохранённый лист смены')} action={back}/>
   <DataState state={sheet} t={c.t} retry={c.refresh}>{document?<article className="panel workload-panel">
     <h2>{document.plan_name}</h2><p>{date(document.target_date)} · {document.data_origin} / {document.usage_mode}</p><p>{document.reason}</p>
     <WorkloadResult doc={document} context={c}/>
   </article>:invalid}</DataState></div>;
 if(planId)return <div className="workload-page"><Heading title={w('Аспаздар жүктемесі','Загрузка поваров')} action={back}/>
   <DataState state={plan} t={c.t} retry={c.refresh}>{chosen?<article className="panel workload-panel">
     <h2>{chosen.name}</h2><p>{date(chosen.target_date)} · {chosen.data_origin} / {chosen.usage_mode}</p>
     {writable&&chosen.input_freshness==='unchanged'?<WorkloadEditor key={JSON.stringify([c.user.id,c.branch,chosen.id])} plan={chosen} context={c}/>:
      <p className="alert info">{w('Жаңа есепке басқарушының құқығы және өзекті дайындау жоспары қажет.','Для нового расчёта нужны права управляющего и актуальный план приготовления.')}</p>}
   </article>:invalid}</DataState></div>;
 const confirmedList=catalog.data&&seen(catalog.data)&&Array.isArray(catalog.data.items)&&catalog.data.items.every(seen);
 return <div className="workload-page"><Heading title={title} sub={w('Мәзірге қанша адам-минут керек және жоспарланған аспаздар үлгере ме.','Сколько времени потребует меню и успеют ли запланированные повара.')}/>
  <section className="panel workload-panel"><h2>{w('Сақталған парақтар','Сохранённые листы')}</h2>
   <DataState state={catalog} t={c.t} retry={c.refresh}>{confirmedList?<>{catalog.data.items.length?<Table t={c.t} rows={catalog.data.items} columns={[
    {key:'plan_name',label:w('Дайындау жоспары','План приготовления'),render:r=><a href={'/workload?sheet='+encodeURIComponent(r.id)} onClick={e=>{if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey){e.preventDefault();c.go('/workload?sheet='+encodeURIComponent(r.id))}}}>{r.plan_name} · {date(r.target_date)}</a>},
    {key:'status',label:w('Нормалар','Нормы'),render:r=>r.status==='complete'?w('Барлығы көрсетілген','Все указаны'):w('Толық емес','Часть отсутствует')},
    {key:'reason',label:w('Себеп','Причина')}]}/>:<p>{w('Филиалда әлі сақталған ауысым парағы жоқ.','В филиале пока нет сохранённых листов смены.')}</p>}
    {pagination(page,catalog.data.next_cursor,setPage)}</>:invalid}</DataState></section>
  {writable&&<section className="panel workload-panel"><h2>{w('Дайындау жоспары бойынша жаңа парақ','Новый лист по плану приготовления')}</h2>
   <DataState state={plans} t={c.t} retry={c.refresh}>{items(plans.data).filter(seen).length?<ul className="workload-plans">{items(plans.data).filter(seen).map(r=>
    <li key={r.id}><strong>{r.name}</strong><span>{date(r.target_date)}</span><Button secondary onClick={()=>c.go('/workload?production_plan_id='+encodeURIComponent(r.id))}>{w('Жүктемені ашу','Открыть загрузку')}<ArrowRight size={15}/></Button></li>)}</ul>:
    <p>{w('Алдымен болжамнан ашып, тағамдардың порцияларын дайындау жоспарына сақтаңыз.','Сначала откройте прогноз и сохраните порции блюд в плане приготовления.')} <a href="/forecasts" onClick={e=>{e.preventDefault();c.go('/forecasts')}}>{w('Болжамға өту','К прогнозу')}</a></p>}
    {pagination(plansPage,plans.data?.next_cursor==null?null:Number(plans.data.next_cursor),setPlansPage)}</DataState></section>}
 </div>;
}
