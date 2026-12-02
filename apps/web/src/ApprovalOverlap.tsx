import {useEffect,useRef,useState} from 'react';
import {type Context,type Row,name,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import './approval-overlap.css';

const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const describeQty=(value:string)=>value.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'').replace('.',',');

// Fixed-scale integers preserve the saved decimal strings during addition and comparison.
function quantity(value:unknown):bigint|null{
 if(typeof value!=='string'||value.length>128||!/^\d+(?:\.\d+)?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return BigInt(whole+fraction.padEnd(128,'0'));
}

function matchesReport(report:Row,plan:Row,c:Context){
 const target=typeof plan.target_date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(plan.target_date)&&
  shiftDate(plan.target_date,0)===plan.target_date?plan.target_date:null;
 if(report.plan_id!==plan.id||report.plan_version!==plan.version||report.branch_id!==c.branch||
    report.target_date!==target||!matchesWorkspaceSource(report,c))return false;
 if(report.data_origin!==plan.data_origin&&(report.status!=='unknown'||plan.data_origin!=null))return false;
 if(report.usage_mode!==plan.usage_mode&&(report.status!=='unknown'||plan.usage_mode!=null))return false;
 const cover=report.coverage;
 if(!cover||!count(cover.checked_plans)||!count(cover.incomplete_plans)||typeof cover.limit_reached!=='boolean'||
    !Array.isArray(report.rows)||!Array.isArray(report.reasons))return false;
 if(report.status==='unknown')return !report.rows.length&&report.reasons.some((r:unknown)=>r==='candidate_incomplete'||r==='candidate_source_unverified');
 if(!['overlap','clear','partial'].includes(report.status))return false;
 const complete=cover.incomplete_plans===0&&!cover.limit_reached&&report.reasons.length===0;
 if(report.status==='partial'?complete:!complete)return false;
 if(report.status==='clear')return report.rows.length===0;
 if(report.status==='overlap'&&!report.rows.length)return false;
 if(!Array.isArray(plan.lines))return false;
 const saved=new Map<string,bigint>(),seen=new Set<string>();
 for(const line of plan.lines){
  const qty=quantity(line?.purchased_qty);
  if(qty===null||typeof line.ingredient_id!=='string'||!['kg','L'].includes(line.unit))return false;
  const key=JSON.stringify([line.ingredient_id,line.unit]);
  saved.set(key,(saved.get(key)??0n)+qty);
 }
 for(const row of report.rows){
  if(!row||typeof row.ingredient_id!=='string'||!['kg','L'].includes(row.unit)||
     !Array.isArray(row.approved_plans)||!row.approved_plans.length)return false;
  const key=JSON.stringify([row.ingredient_id,row.unit]);
  const candidate=quantity(row.candidate_qty),approved=quantity(row.approved_qty),overlap=quantity(row.possible_overlap_qty);
  if(seen.has(key)||candidate===null||candidate<=0n||saved.get(key)!==candidate||approved===null||approved<=0n||
     overlap!==(candidate<approved?candidate:approved))return false;
  seen.add(key);
  const ids=new Set<string>();
  let total=0n;
  for(const ref of row.approved_plans){
   const amount=quantity(ref?.approved_qty);
   if(!ref||typeof ref.plan_id!=='string'||!ref.plan_id||ref.plan_id===plan.id||ids.has(ref.plan_id)||
      !count(ref.plan_version)||ref.plan_version<1||amount===null||amount<=0n)return false;
   ids.add(ref.plan_id);total+=amount;
  }
  if(total!==approved)return false;
 }
 return true;
}

export default function ApprovalOverlap({context:c,plan,onStale}:{context:Context;plan:Row;onStale:()=>void}){
 const [attempt,retry]=useState(0);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const path='/plans/'+encodeURIComponent(plan.id)+'/approval-overlap?'+new URLSearchParams({branch_id:c.branch,expected_version:String(plan.version)});
 const read=useWorkdayData(c,path,attempt);
 const staleHandled=useRef(false);
 useEffect(()=>{
  if(read.error?.code==='STALE_VERSION'&&!staleHandled.current){
   staleHandled.current=true;onStale();
  }
 },[read.error,onStale]);
 const report=read.data&&matchesReport(read.data,plan,c)?read.data:null;
 const unavailable=read.error?.code==='STALE_VERSION'
  ?w('Осы жоспардың нұсқасы немесе күйі өзгерді. Шешім алдында жаңартылған жоспарды ашыңыз.','Версия или состояние плана изменились. Перед решением откройте обновлённый план.')
  :read.error?.code==='OVERLAP_SOURCE_CHANGED'
   ?w('Сатып алу басқа дерек көзіне тиесілі. Бөлімшенің дерек көзін тексеріңіз.','Закупка относится к другому источнику. Проверьте источник филиала.')
   :w('Бекітілген жоспарлармен салыстыру мүмкін болмады.','Не удалось сверить ранее утверждённые планы.');
 const reasons:Record<string,string>={
  candidate_incomplete:w('Осы жоспардағы күн немесе көлем толық көрсетілмеген.','В этом плане неполные сведения о дате или количестве.'),
  candidate_source_unverified:w('Осы жоспардың дерек көзі расталмаған.','Источник данных этого плана не подтверждён.'),
  approved_evidence_incomplete:w('Кейбір бекітілген жоспарлардың бастапқы деректері толық емес.','У части утверждённых планов неполные исходные данные.'),
  scan_limit:w('Тексеру шегіне жетті. Тексерілмеген жоспарлар қалды.','Достигнут предел проверки. Остались непроверенные планы.'),
 };
 return <section className="approval-overlap" data-testid="approval-overlap" aria-label={w('Бұрын бекітілген сатып алулар','Ранее утверждённые закупки')}>
  <h3>{w('Осы күнге бұрын не бекітілді?','Что уже утвердили на этот день?')}</h3>
  {read.loading?<p role="status">{w('Осы бөлімшенің жоспарларын тексеріп жатырмыз…','Проверяем планы этого филиала…')}</p>:
   !report?<p role="status">{unavailable} <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>{c.t('retry')}</button></p>:
   <>
    {report.status==='clear'&&(Array.isArray(plan.lines)&&plan.lines.length===0?
     <p>{w('Бұл жоспарда сатып алынатын позициялар жоқ.','В этом плане нет позиций к покупке.')}</p>:
     <p>{w('Тексерілген жоспарларда осы сатып алумен сәйкес позициялар жоқ.','В проверенных планах совпадающих позиций нет.')} {w('Тексерілген жоспар саны','Проверено планов')} · {report.coverage.checked_plans}.</p>)}
    {report.status==='overlap'&&<p>{w('Осы бөлімше мен күнге бірдей өнімдер бұрын да бекітілген.','Для этого филиала на эту дату уже утвердили закупку тех же продуктов.')}</p>}
    {report.status==='partial'&&<><p>{w('Тексеру толық емес. Басқа жоспарларда да сәйкестіктер болуы мүмкін.','Проверка неполная. В других планах тоже могут быть совпадения.')}</p>
     <p>{w('Толық тексерілген жоспар саны','Полностью проверено планов')} · {report.coverage.checked_plans}. {w('Дерегі толық емес жоспар саны','Планов с неполными сведениями')} · {report.coverage.incomplete_plans}.</p></>}
    {report.status==='unknown'&&<p>{w('Сәйкестіктерді анықтауға дерек жеткіліксіз.','Недостаточно данных, чтобы определить совпадения.')}</p>}
    {report.reasons.map((reason:string)=><p key={reason}>{reasons[reason]}</p>)}
    {report.rows.length>0&&<>
     <p>{w('Көлемдер бекітілген жоспарлардан алынды. Нақты жеткізілімді қоймадан тексеріңіз.','Объёмы взяты из утверждённых планов. Фактическое поступление проверьте на складе.')}</p>
     <ul>{report.rows.map((row:Row)=><li key={JSON.stringify([row.ingredient_id,row.unit])}>
      <strong>{name(row.ingredient_name||row.ingredient_id)}</strong>
      <div>{w('Осы жоспарда','В этом плане')} {describeQty(row.candidate_qty)} {row.unit} · {w('бұрын бекітілген','ранее утверждено')} {describeQty(row.approved_qty)} {row.unit}.</div>
      <details><summary>{w('Қайталануы мүмкін көлем','Возможное совпадение')} · {describeQty(row.possible_overlap_qty)} {row.unit}</summary>
       {row.approved_plans.map((ref:Row)=><a key={ref.plan_id} href={'/procurement/'+encodeURIComponent(ref.plan_id)} target="_blank" rel="noopener noreferrer">
        {w('Жоспар','План')} {ref.plan_id} · {w('нұсқа','версия')} {ref.plan_version} · {describeQty(ref.approved_qty)} {row.unit}
       </a>)}
      </details>
     </li>)}</ul>
    </>}
    <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>{w('Қайта салыстыру','Обновить сверку')}</button>
   </>}
 </section>;
}
