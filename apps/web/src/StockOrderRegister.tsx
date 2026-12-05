import {useState} from 'react';
import {type Context,type Row,date,shiftDate} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {useWorkdayData} from './workdayData';
import type {ReceiptOrder} from './StockOrderFulfillment';
import {readExpectation} from './OrderDeliveryExpectation';

type Status='no_linked_receipts'|'partial'|'covered';
type Item=ReceiptOrder&{
 status:Status;active_receipt_count:number;reversed_receipt_count:number;ordered_line_count:number;
 open_line_count:number;extra_line_count:number;remaining:{kg:string;L:string};
 expectation:ReturnType<typeof readExpectation>;
};
type Coverage={complete:boolean;limit_reached:boolean;unverified_plans:number;unverified_orders:number};
type Register={items:Item[];coverage:Coverage};
type Props={context:Context;asOf:string;revision:number;locked:boolean;visible:boolean;onSelect:(order:ReceiptOrder)=>void};

const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const textId=(v:unknown)=>typeof v==='string'&&v.trim().length>0;
const quantity=(v:unknown)=>typeof v==='string'&&v.length<=48&&/^\d+(?:\.\d{1,9})?$/.test(v);

function readRegister(data:Row|null,c:Context,asOf:string,days:number):Register|null{
 if(!data||data.branch_id!==c.branch||data.as_of!==asOf||data.days!==days||data.date_from!==shiftDate(asOf,1-days)||
  !data.public_context||!matchesWorkspaceSource(data.public_context,c)||data.public_context.currency!=='KZT'||
  data.public_context.timezone!==c.dataContext?.timezone||!Array.isArray(data.items))return null;
 const coverage=data.coverage;
 if(!coverage||typeof coverage.complete!=='boolean'||typeof coverage.limit_reached!=='boolean'||
  !count(coverage.unverified_plans)||!count(coverage.unverified_orders)||
  (coverage.complete&&(coverage.limit_reached||coverage.unverified_plans>0||coverage.unverified_orders>0)))return null;
 const keys=new Set<string>();
 for(const row of data.items){
  if(!row||!textId(row.plan_id)||!textId(row.supplier_id)||!textId(row.supplier_name)||!count(row.plan_version)||row.plan_version<1||
   !textId(row.target_date)||shiftDate(row.target_date,0)!==row.target_date||row.target_date<data.date_from||row.target_date>asOf||
   ![row.ordered_line_count,row.open_line_count,row.extra_line_count,row.reversed_receipt_count,row.active_receipt_count].every(count)||
   row.ordered_line_count<1||row.open_line_count>row.ordered_line_count||!quantity(row.remaining?.kg)||!quantity(row.remaining?.L))return null;
  const hasRemainder=/[1-9]/.test(row.remaining.kg)||/[1-9]/.test(row.remaining.L);
  const expectedStatus=row.active_receipt_count===0?'no_linked_receipts':hasRemainder?'partial':'covered';
  if(hasRemainder!==(row.open_line_count>0)||row.status!==expectedStatus||
   (row.active_receipt_count===0&&(row.open_line_count!==row.ordered_line_count||row.extra_line_count!==0)))return null;
  const key=JSON.stringify([row.plan_id,row.plan_version,row.supplier_id]);
  if(keys.has(key))return null;
  keys.add(key);
 }
 return {items:data.items.map((row:Item)=>({...row,expectation:readExpectation(row.expectation,asOf)})),coverage};
}

export default function StockOrderRegister({context:c,asOf,revision,locked,visible,onSelect}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [days,setDays]=useState(7),[filter,setFilter]=useState('waiting'),[term,setTerm]=useState(''),[retry,setRetry]=useState(0);
 const query=new URLSearchParams({branch_id:c.branch,as_of:asOf,days:String(days)});
 const state=useWorkdayData(c,visible?'/stock/order-receipt-register?'+query:null,revision+retry);
 const report=readRegister(state.data,c,asOf,days);
 const search=term.trim().toLocaleLowerCase();
 const matching=report?.items.filter(row=>[row.supplier_name,row.supplier_id,row.plan_id].some(value=>value.toLocaleLowerCase().includes(search)))??[];
 const stopped=matching.filter(row=>row.open_line_count>0&&row.expectation?.state==='stopped');
 const shown=filter==='stopped'?stopped:matching.filter(row=>filter==='all'||row.open_line_count>0&&(filter==='open'||row.expectation?.state!=='stopped'));
 const labels:Record<Status,string>={
  no_linked_receipts:w('Қолданыстағы кіріс жоқ','Нет действующих приходов'),
  partial:w('Ішінара тіркелген','Часть количества учтена'),
  covered:w('Мөлшері толық тіркелген','Количество покрыто'),
 };
 if(!visible)return null;
 return <section data-testid="stock-order-register" aria-label={w('Өтінім қалдықтары','Остаток по заявкам')}>
  <div className="stock-fields"><label>{w('Өтінімдер кезеңі','Период заявок')}<select value={days} onChange={e=>setDays(Number(e.target.value))} disabled={locked}>
   {[7,14,28].map(n=><option key={n} value={n}>{n} {w('күн','дней')}</option>)}
  </select></label>
  <label>{w('Көрсету','Показать')}<select value={filter} onChange={e=>setFilter(e.target.value)} disabled={locked}>
   <option value="waiting">{w('Тексерілетін және күтілетін жеткізілімдер','К проверке и ожиданию')}</option>
   <option value="stopped">{w('Қалдық бар, жеткізуді күтпейміз','С остатком, больше не ждём')}</option>
   <option value="open">{w('Қалдығы бар барлық өтінімдер','Все с остатком по заявке')}</option><option value="all">{w('Барлық өтінім','Все заявки')}</option>
  </select></label>
  <label>{w('Жеткізуші немесе өтінім нөмірі','Поставщик или номер заявки')}<input type="search" value={term} maxLength={160} onChange={e=>setTerm(e.target.value)} disabled={locked}/></label></div>
  <p className="stock-meta">{c.branchName||c.branch} · {date(shiftDate(asOf,1-days))} — {date(asOf)} · {c.dataContext?.data_origin} / {c.dataContext?.usage_mode}</p>
  {state.loading?<p role="status">{c.t('loading')}</p>:state.error||!report?
   <p role="alert" className="alert warning">{w('Өтінім қалдықтарын тексеру мүмкін болмады.','Не удалось проверить остаток по заявкам.')} <button type="button" className="text-button" onClick={()=>setRetry(n=>n+1)}>{c.t('retry')}</button></p>:
   <>
    {!report.coverage.complete&&<p className="alert warning" role="status">{w('Деректердің бір бөлігі ғана тексерілді.','Проверена только часть данных.')}
     {report.coverage.limit_reached&&' '+w('Кезеңді қысқартыңыз: тексерілетін құжаттар саны шектеулі.','Уменьшите период, достигнут предел проверки документов.')}
     {report.coverage.unverified_plans>0&&' '+w('Тексерілмеген жоспарлар','Непроверенных планов')+' — '+report.coverage.unverified_plans+'.'}
     {report.coverage.unverified_orders>0&&' '+w('Тексерілмеген өтінімдер','Непроверенных заявок')+' — '+report.coverage.unverified_orders+'.'}</p>}
    {filter==='waiting'&&stopped.length>0&&<button type="button" className="text-button" disabled={locked} onClick={()=>setFilter('stopped')}>
     {w('Қалдығы бар, жеткізуді енді күтпейтін өтінімдер','Показать заявки с остатком, по которым больше не ждём поставку')} · {stopped.length}</button>}
    {shown.length===0?<p>{report.items.length?w('Берілген сүзгілерге сай өтінім жоқ.','С текущими фильтрами заявок нет.'):
     report.coverage.complete?w('Осы кезеңде бекітілген өтінім жоқ.','За этот период утверждённых заявок нет.'):w('Тексерілген өтінімдер әзірге жоқ.','Проверенных заявок для показа нет.')}</p>:
     <div className="stock-table" role="region" tabIndex={0} aria-label={w('Жеткізушілер бойынша өтінімдер','Заявки по поставщикам')}><table>
      <thead><tr><th scope="col">{w('Жеткізуші және өтінім','Поставщик и заявка')}</th><th scope="col">{w('Байланысқан кірістер','Связанные приходы')}</th>
       <th scope="col">{w('Қалдық, кг','Остаток, кг')}</th><th scope="col">{w('Қалдық, л','Остаток, л')}</th><th scope="col">{w('Әрекет','Действие')}</th></tr></thead>
      <tbody>{shown.map(row=><tr key={JSON.stringify([row.plan_id,row.plan_version,row.supplier_id])}>
       <th scope="row">{row.supplier_name}<small className="stock-price-lot">{date(row.target_date)} · {row.plan_id} · v{row.plan_version}</small></th>
       <td>{labels[row.status]}<small className="stock-price-lot">{w('Қалған позициялар','Позиций с остатком')} · {row.open_line_count} / {row.ordered_line_count}</small>
        {row.expectation?.state==='stopped'&&<small className="stock-price-lot">{w('Жеткізуді енді күтпейміз','Больше не ждём поставку')}</small>}
        {row.expectation?.state==='resumed'&&<small className="stock-price-lot">{w('Жеткізуді қайта күтеміз','Снова ждём поставку')}</small>}
        {row.expectation===null&&<small className="stock-price-lot">{w('Күту туралы шешім расталмады','Решение об ожидании не подтверждено')}</small>}
        {row.active_receipt_count>0&&<small className="stock-price-lot">{w('Қолданыстағы кірістер','Действующих приходов')} · {row.active_receipt_count}</small>}
        {row.reversed_receipt_count>0&&<small className="stock-price-lot">{w('Сторно','Сторно')} · {row.reversed_receipt_count}</small>}
        {row.extra_line_count>0&&<small className="stock-price-lot">{w('Өтінімнен тыс позициялар','Позиций вне заявки')} · {row.extra_line_count}</small>}</td>
       <td>{row.remaining.kg.replace('.',',')}</td><td>{row.remaining.L.replace('.',',')}</td>
       <td><button type="button" className="text-button" disabled={locked} onClick={()=>onSelect(row)} aria-label={w('Өтінімді салыстыру','Сверить заявку')+' '+row.supplier_name+' '+row.plan_id}>
        {w('Салыстыру','Сверить')}</button></td>
      </tr>)}</tbody></table></div>}
   </>}
 </section>;
}
