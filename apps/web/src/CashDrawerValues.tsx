import {type Lang,type Row} from './shared';
import {cashText} from './CashDayValues';
import {cents,decimal} from './PlatformSettlementValues';

export const drawerScope='all_branch_till_drawers';
export const groups=[
 {key:'opening',label:['Күн басындағы қалдық','Остаток на начало дня'],fields:[['amount_kzt','opening_kzt','Күн басындағы қолма-қол ақша','Наличные на начало дня']]},
 {key:'cash_tender',label:['Қолма-қол төлем есебі','Отчёт по наличным оплатам'],fields:[
  ['sales_before_refunds_kzt','sales_before_refunds_kzt','Қолма-қол сатылым, қайтарымды шегергенге дейін','Продажи за наличные до вычета возвратов'],
  ['refunds_kzt','refunds_kzt','Қолма-қол қайтарым','Возвраты наличными']]},
 {key:'movements',label:['Кассадағы ақша қозғалысы','Движения денег в кассах'],fields:[
  ['paid_in_kzt','paid_in_kzt','Кассаға бөлек енгізілді','Отдельно внесено в кассы'],
  ['paid_out_excluding_collection_kzt','paid_out_excluding_collection_kzt','Инкассациядан басқа берілген ақша','Выдано из касс без инкассации'],
  ['collected_kzt','collected_kzt','Инкассацияға тапсырылды','Передано на инкассацию']]},
 {key:'counted',label:['Күн соңындағы қайта санау','Пересчёт на конец дня'],fields:[['amount_kzt','counted_kzt','Нақты қайта саналған ақша','Фактически пересчитано наличных']]},
] as const;
export type DrawerDraft={amounts:Record<string,string>;references:Record<string,string>;kind:string;reason:string};
export const tenderKinds=['cash_tender_report','cash_register_journal'];
export const referenceOK=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>=1&&v.length<=80;
export const displayed=(v:string)=>v.replace('.',',').replace('-','−')+' ₸';
export function draftFrom(report:Row|null):DrawerDraft{
 const amounts:Record<string,string>={},references:Record<string,string>={};
 for(const g of groups){
  const value=report?.[g.key];references[g.key]=value?.reference??'';
  for(const [key,id] of g.fields)amounts[id]=value?.[key]??'';
 }
 return {amounts,references,kind:report?.cash_tender?.source_kind??'',reason:''};
}
export function measures(report:Row){
 const missing:string[]=[];
 const values:Record<string,bigint>={};
 let observed=0;
 for(const g of groups){
  const group=report[g.key];
  if(group!==null&&(!group||!referenceOK(group.reference)||
    (g.key==='cash_tender'&&!tenderKinds.includes(group.source_kind))))return null;
  let groupKnown=0;
  for(const [key,id] of g.fields){
   const v=group===null?null:group[key];
   if(v===null){missing.push(id);continue}
   const amount=cents(v);
   if(amount===null)return null;
   values[id]=amount;groupKnown++;observed++;
  }
  if(group!==null&&!groupKnown)return null;
 }
 const expected=missing.every(id=>id==='counted_kzt')?
  values.opening_kzt+values.sales_before_refunds_kzt-values.refunds_kzt+values.paid_in_kzt-values.paid_out_excluding_collection_kzt-values.collected_kzt:null;
 const difference=expected!==null&&values.counted_kzt!==undefined?values.counted_kzt-expected:null;
 return {missing,expected,difference,observed};
}
export function validDrawerRevision(row:Row){
 if(!Number.isSafeInteger(row?.version)||row.version<0)return false;
 if(row.status==='missing')return row.version===0&&row.report===null;
 if(row.status==='voided')return row.version>0&&row.report===null&&referenceReason(row.reason);
 const report=row.report;
 if(!report||!row.version||!['incomplete','reconciled'].includes(row.status))return false;
 const evidence=measures(report);
 if(!evidence||!evidence.observed||!Array.isArray(report.missing_fields))return false;
 const match=(expected:bigint|null,value:unknown)=>expected===null?value===null:cents(value,true,15)===expected;
 return report.missing_fields.length===evidence.missing.length&&evidence.missing.every(id=>report.missing_fields.includes(id))&&
  match(evidence.expected,report.expected_kzt)&&match(evidence.difference,report.difference_kzt)&&
  (row.status==='reconciled')===(evidence.difference!==null);
}
export const referenceReason=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>=3&&v.length<=500;
export function buildDrawerReport(d:DrawerDraft){
 const data:Row={};
 for(const g of groups){
  const next:Row={reference:d.references[g.key].trim()};let used=false;
  for(const [key,id] of g.fields){
   const raw=d.amounts[id].trim();
   if(!raw){next[key]=null;continue}
   const amount=cents(raw);if(amount===null)return null;
   next[key]=decimal(amount);used=true;
  }
  if(!used){if(next.reference||g.key==='cash_tender'&&d.kind)return null;data[g.key]=null;continue}
  if(!referenceOK(next.reference))return null;
  if(g.key==='cash_tender'){if(!tenderKinds.includes(d.kind))return null;next.source_kind=d.kind}
  data[g.key]=next;
 }
 return measures(data)?.observed?data:null;
}
export function matchesSaved(saved:Row,input:Row){
 return groups.every(g=>{
  const got=saved[g.key],sent=input[g.key];
  if(got===null||sent===null)return got===sent;
  return got.reference===sent.reference&&(g.key!=='cash_tender'||got.source_kind===sent.source_kind)&&
   g.fields.every(([k])=>sent[k]===null?got[k]===null:cents(got[k])===cents(sent[k]));
 });
}
export function DrawerValues({report,lang}:{report:Row;lang:Lang}){
 const w=cashText(lang),unknown=w('Белгісіз','Неизвестно');
 const amount=(v:string|null)=>v===null?unknown:displayed(v);
 const difference=report.difference_kzt===null?null:cents(report.difference_kzt,true,15);
 return <div className="drawer-values">
  <dl className="cash-values">
   <div><dt>{w('Құжаттар бойынша болуы тиіс','Ожидается по документам')}</dt><dd>{amount(report.expected_kzt)}</dd></div>
   <div><dt>{w('Нақты қайта саналды','Фактически пересчитано')}</dt><dd>{amount(report.counted?.amount_kzt??null)}</dd></div>
   <div><dt>{w('Айырма · нақты сома минус күтілетін сома','Разница · пересчитано минус ожидаемое')}</dt><dd>{difference!==null&&difference>0n?'+':''}{amount(report.difference_kzt)}</dd></div>
  </dl>
  {report.expected_kzt!==null&&cents(report.expected_kzt,true,15)!<0n&&<p>{w('Теріс есептік қалдық шықты. Алғашқы құжаттардағы сомаларды тексеріңіз.','Получился отрицательный расчётный остаток. Проверьте суммы в источниках.')}</p>}
  {difference!==null&&<p>{difference===0n?w('Саналған сома құжаттағы қалдықпен сәйкес келді.','Пересчёт совпал с документами.'):difference<0n?w('Қайта саналған ақша құжат бойынша қалдықтан аз.','Пересчитанная сумма меньше остатка по документам.'):w('Қайта саналған ақша құжат бойынша қалдықтан көп.','Пересчитанная сумма больше остатка по документам.')}</p>}
  {report.missing_fields.length>0&&<p>{w('Дерек жетіспейді','Не хватает данных')} · {groups.flatMap(g=>g.fields.filter(f=>report.missing_fields.includes(f[1])).map(f=>w(f[2],f[3]))).join(', ')}.</p>}
  <details><summary>{w('Сомалар мен бастапқы құжаттар','Суммы и исходные документы')}</summary>
   {groups.map(g=><div key={g.key}><h4>{w(g.label[0],g.label[1])}</h4><p>{report[g.key]?.reference||unknown}</p>
    {g.key==='cash_tender'&&report[g.key]&&<p>{report[g.key].source_kind==='cash_tender_report'?w('Қолма-қол төлем есебі','Отчёт по наличным оплатам'):w('Касса журналы','Кассовый журнал')}</p>}
    <dl className="cash-values">{g.fields.map(([key,id,kk,ru])=><div key={id}><dt>{w(kk,ru)}</dt><dd>{amount(report[g.key]?.[key]??null)}</dd></div>)}</dl>
   </div>)}
  </details>
 </div>;
}
