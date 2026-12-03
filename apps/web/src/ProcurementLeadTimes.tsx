import {useState} from 'react';
import {type Context,type Row,date,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import {procurementQuantity} from './procurementShortage';
import './procurement-lead-times.css';

type Offer={
 ingredient_id:string; ingredient_name:string|null; shortage_qty:string; unit:'kg'|'L';
 supplier_id:string; supplier_name:string|null; lead_time_days:number; order_by_date:string|null;
};
const nonempty=(value:unknown):value is string=>typeof value==='string' && !!value.trim();
const nullableName=(value:unknown)=>value===null || typeof value==='string';
const calendarDate=(value:unknown):value is string=>typeof value==='string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
 value>='0001-01-01' && shiftDate(value,0)===value;

function matches(report:Row,plan:Row,c:Context){
 return report.method==='frozen_offer_lead_days_v1'&&report.plan_id===plan.id&&report.plan_version===plan.version&&
  report.branch_id===c.branch&&report.branch_id===plan.branch_id&&report.forecast_id===plan.forecast_id&&
  report.target_date===plan.target_date&&report.data_origin===plan.data_origin&&report.usage_mode===plan.usage_mode&&
  matchesWorkspaceSource(report,c);
}

function verifiedGroups(report:Row,plan:Row){
 if(report.status!=='ready'||report.reason!==null||!Array.isArray(report.items)||!Array.isArray(plan.requirements)||!calendarDate(report.target_date))return null;
 const requirements=new Map<string,Row>(),ingredients=new Set<string>();
 for(const row of plan.requirements){
  if(!row||!nonempty(row.ingredient_id)||ingredients.has(row.ingredient_id)||!['kg','L'].includes(row.unit))return null;
  const missing=procurementQuantity(row.shortage_qty);
  if(missing===null)return null;
  ingredients.add(row.ingredient_id);
  if(missing.aboveTolerance)requirements.set(row.ingredient_id,row);
 }
 if(!requirements.size)return null;
 const exclusions=Array.isArray(plan.excluded_offers)?new Set(plan.excluded_offers
  .filter((row:Row)=>row?.reason==='lead_time').map((row:Row)=>JSON.stringify([row.ingredient_id,row.supplier_id]))):null;
 const groups=new Map<string,Offer[]>(),seen=new Set<string>();
 const maxDays=(Date.parse(report.target_date+'T00:00:00Z')-Date.parse('0001-01-01T00:00:00Z'))/86400000;
 for(const option of report.items){
  if(!option||!nonempty(option.ingredient_id)||!nonempty(option.supplier_id)||!nullableName(option.ingredient_name)||
     !nullableName(option.supplier_name)||!Number.isInteger(option.lead_time_days)||option.lead_time_days<=0)return null;
  const requirement=requirements.get(option.ingredient_id),qty=procurementQuantity(option.shortage_qty);
  if(!requirement||typeof option.shortage_qty!=='string'||!qty||qty.key!==procurementQuantity(requirement.shortage_qty)?.key||
     !['kg','L'].includes(option.unit)||option.unit!==requirement.unit)return null;
  const key=JSON.stringify([option.ingredient_id,option.supplier_id]);
  const deadline=option.lead_time_days>maxDays?null:shiftDate(report.target_date,-option.lead_time_days);
  if(option.order_by_date!==deadline||seen.has(key)||(exclusions&&!exclusions.has(key)))return null;
  seen.add(key);
  const group=groups.get(option.ingredient_id);
  if(group){
   if(group[0].ingredient_name!==option.ingredient_name)return null;
   group.push(option);
  }else groups.set(option.ingredient_id,[option]);
 }
 return groups;
}

export default function ProcurementLeadTimes({context:c,plan}:{context:Context;plan:Row}){
 const [open,setOpen]=useState(false),[attempt,setAttempt]=useState(0);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const dc=c.dataContext,saved=plan.execution_context;
 const savedScope=!saved||(saved.branch_id===c.branch&&saved.organization_id===c.user?.organization_id&&
  matchesWorkspaceSource(saved.data_origin==='SYNTHETIC'&&saved.source===undefined?{...saved,source:null}:saved,c));
 const sourceAvailable=!!dc&&dc.branch_id===c.branch&&dc.data_origin===plan.data_origin&&dc.usage_mode===plan.usage_mode&&
  savedScope;
 const path=open&&c.online&&sourceAvailable?'/plans/'+encodeURIComponent(plan.id)+'/lead-time-options':null;
 const result=useWorkdayData(c,path,attempt),report=result.data;
 const matched=report&&matches(report,plan,c);
 const groups=matched?verifiedGroups(report,plan):null;
 const labels:Record<string,string>={
  snapshot_unavailable:w('Бұл жоспардың бастапқы ұсыныстары толық сақталмаған.','В архиве этого плана не сохранился полный набор исходных предложений.'),
  evidence_mismatch:w('Сақталған ұсыныстар осы жоспардың есебімен сәйкес келмеді.','Сохранённые предложения не удалось сверить с расчётом этого плана.'),
  calculation_limit:w('Барлық ұсынысты тексеру есеп шегінен асты.','Объём сохранённых предложений превышает предел проверки.'),
 };
 const sourceError=w('Бұл жоспардың дерек көзін осы бөлімшеде растау мүмкін болмады.','Источник этого плана не удалось подтвердить для выбранного филиала.');
 const mismatch=w('Ұсыныстар осы нұсқаның күнімен немесе тапшылығымен сәйкес келмеді.','Не удалось сверить предложения с датой и дефицитом этой версии плана.');
 const unavailable=matched&&report.status==='unavailable'&&Array.isArray(report.items)&&report.items.length===0&&
  Object.hasOwn(labels,report.reason)?labels[report.reason]:null;
 return <details className="procurement-lead-times" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{w('Қай ұсыныстарға алдын ала тапсырыс беру керек еді?','Какие предложения требовали раннего заказа?')}</summary>
  {open&&(!c.online?<p role="status">{w('Сақталған мерзімдерді көру үшін интернетке қосылыңыз.','Для просмотра сохранённых сроков подключитесь к сети.')}</p>:
   !sourceAvailable?<p role="status">{sourceError}</p>:
   result.loading?<p role="status">{c.t('loading')}</p>:
   result.error?<p role="alert">{result.error.status===409?sourceError:w('Жеткізу мерзімдері жүктелмеді.','Не удалось загрузить сроки предложений.')} <button className="text-button" type="button" onClick={()=>setAttempt(n=>n+1)}>{c.t('retry')}</button></p>:
   !groups?<p role="status">{unavailable||mismatch}</p>:!groups.size?
    <p role="status">{w('Жетіспеген ингредиенттерге алдын ала тапсырыс беруді қажет ететін, қолжетімді қаптамалары бар ұсыныс сақталмаған.',
     'Для дефицитных ингредиентов в расчёте нет предложений с доступными упаковками, которые требовали заказа заранее.')}</p>:<>
    <p>{w('Қажет күні','Дата потребности')} · <time dateTime={report!.target_date}>{date(report!.target_date)}</time>. {w(
     'Тапсырыс күнін есептеу үшін қажетті күннен ұсыныстағы күнтізбелік күн санын шегердік. Тапсырыс берерде жеткізушінің жұмыс күндерін, қолжетімді қаптама санын және бюджетті тексеріңіз.',
     'Чтобы получить дату заказа, из даты потребности вычли срок предложения в календарных днях. Для заказа отдельно проверьте рабочие дни поставщика, наличие упаковок и бюджет.')}</p>
    {Array.from(groups,([ingredient,offers])=><section key={ingredient}>
      <h3>{offers[0].ingredient_name||ingredient} · {w('Жетіспейді','Не хватает')} {procurementQuantity(offers[0].shortage_qty)?.label} {offers[0].unit==='kg'?'кг':'л'}</h3>
      <div className="lead-time-table-wrap"><table aria-label={offers[0].ingredient_name||ingredient}><thead><tr>
       {[w('Жеткізуші','Поставщик'),w('Мерзімі, күн','Срок, дней'),w('Тапсырыстың соңғы күні','Заказать не позднее')].map(label=><th key={label} scope="col">{label}</th>)}
      </tr></thead><tbody>{offers.map(offer=><tr key={offer.supplier_id}>
       <th scope="row"><span>{offer.supplier_name||offer.supplier_id}</span>
        {offer.supplier_name&&<small>{offer.supplier_id}</small>}</th>
       <td>{Number.isSafeInteger(offer.lead_time_days)?offer.lead_time_days:
        w('9 007 199 254 740 991 күннен көп','Более 9 007 199 254 740 991')}</td><td>{offer.order_by_date?<time dateTime={offer.order_by_date}>{date(offer.order_by_date)}</time>:
        w('Күнтізбе ауқымынан тыс','За пределами календаря')}</td>
      </tr>)}</tbody></table></div>
    </section>)}
   </>)}
 </details>;
}
