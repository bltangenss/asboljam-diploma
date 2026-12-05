import {useEffect,useMemo,useState} from 'react';
import {type Context,type Row,date,name,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import OrderPriceComparison from './OrderPriceComparison';
import OrderReceiptDiscrepancy from './OrderReceiptDiscrepancy';
import OrderDeliveryExpectation from './OrderDeliveryExpectation';
import SupplierContact from './SupplierContact';
import {receiptUnits as nanounits,receiptAmount as displayUnits,receiptLineBalance} from './receiptDecimals';
import StockOrderRegister from './StockOrderRegister';
import {matchesWorkspaceSource} from './workspaceSource';
import {maxReceiptLines} from './stockReceiptTable';

export type OrderRef={plan_id:string;plan_version:number;supplier_id:string};
export type ReceiptOrder=OrderRef&{supplier_name:string;target_date:string};
export type OutstandingItem={ingredient_id:string;unit:string;quantity:string};
type W=(kk:string,ru:string)=>string;

function isOrderKey(value:unknown):value is OrderRef{
 const row=value as Partial<OrderRef>|null;
 return !!row&&typeof row.plan_id==='string'&&!!row.plan_id&&Number.isSafeInteger(row.plan_version)&&Number(row.plan_version)>0&&typeof row.supplier_id==='string'&&!!row.supplier_id;
}
export function sameReceiptOrder(a:unknown,b:unknown){
 return isOrderKey(a)&&isOrderKey(b)&&a.plan_id===b.plan_id&&a.plan_version===b.plan_version&&a.supplier_id===b.supplier_id;
}
const orderId=(order:OrderRef)=>JSON.stringify([order.plan_id,order.plan_version,order.supplier_id]);
const decimalText=(value:string)=>String(value).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
const positive=(value:unknown)=>typeof value==='string'&&/[1-9]/.test(value);

function orderQuery(branch:string,asOf:string,order:OrderRef){
 return '/stock/order-reconciliation?'+new URLSearchParams({branch_id:branch,as_of:asOf,plan_id:order.plan_id,plan_version:String(order.plan_version),supplier_id:order.supplier_id});
}
function scopedReport(data:Row|null,c:Context,asOf:string,order:OrderRef|null){
 const record=(value:unknown)=>!!value&&typeof value==='object'&&!Array.isArray(value);
 return data&&data.branch_id===c.branch&&data.as_of===asOf&&data.public_context&&matchesWorkspaceSource(data.public_context,c)&&
  sameReceiptOrder(data.order,order)&&typeof data.order.supplier_name==='string'&&record(data.totals)&&
  Array.isArray(data.rows)&&data.rows.every(record)&&Array.isArray(data.receipts)&&data.receipts.every((doc:Row)=>
   record(doc)&&(doc.lines==null||(Array.isArray(doc.lines)&&doc.lines.every(record))))?data:null;
}

function outstandingItems(report:Row,catalog:Row[]):OutstandingItem[]|null{
 const units=new Map(catalog.map(item=>[item.ingredient_id,item.unit]));
 const seen=new Set<string>(),items:OutstandingItem[]=[];
 for(const row of report.rows){
  if(!row||typeof row.ingredient_id!=='string'||!row.ingredient_id||seen.has(row.ingredient_id)||!['kg','L'].includes(row.unit))return null;
  seen.add(row.ingredient_id);
  const balance=receiptLineBalance(row);
  if(!balance)return null;
  if(balance.remaining>0n){
   if(units.get(row.ingredient_id)!==row.unit||items.length>=maxReceiptLines)return null;
   items.push({ingredient_id:row.ingredient_id,unit:row.unit,quantity:displayUnits(balance.remaining)});
  }
 }
 return items;
}

export function OrderReceiptPreview({context:c,body,preview,ingredientName}:{context:Context;body:Row;preview:Row;ingredientName:(id:string)=>string}){
 const w:W=(kk,ru)=>c.lang==='kk'?kk:ru;
 const order=preview.purchase_order;
 const state=useWorkdayData(c,orderQuery(c.branch,body.business_date,order));
 const report=scopedReport(state.data,c,body.business_date,order);
 const remaining=new Map<string,{id:string;unit:string;before:bigint;actual:bigint}>();
 let complete=!!report;
 for(const row of report?.rows||[]){
  const before=nanounits(row.short_qty);
  if(before===null){complete=false;break}
  remaining.set(JSON.stringify([row.ingredient_id,row.unit]),{id:row.ingredient_id,unit:row.unit,before,actual:0n});
 }
 for(const line of body.lines){
  const key=JSON.stringify([line.ingredient_id,line.unit]),qty=nanounits(line.quantity);
  if(qty===null){complete=false;break}
  const row=remaining.get(key)??{id:line.ingredient_id,unit:line.unit,before:0n,actual:0n};
  row.actual+=qty;remaining.set(key,row);
 }
 return <section data-testid="preview-purchase-order"><h4>{w('Өтінімге тіркеледі','Будет связан с заявкой')} {order.plan_id} · v{order.plan_version} · {order.supplier_name}</h4>
  {sameReceiptOrder(body.purchase_order,order)&&preview.branch_id===c.branch&&preview.business_date===body.business_date&&
   <OrderPriceComparison draft w={w} report={{price_comparison:preview.price_comparison,rows:Array.from(remaining.values()).filter(row=>row.actual>0n).map(row=>({ingredient_id:row.id,unit:row.unit,ingredient_name:ingredientName(row.id),received_qty:displayUnits(row.actual)}))}}/>}
  {(preview.order_warnings||[]).map((row:Row)=><p className="alert warning" data-testid="order-extra-warning" key={row.ingredient_id+row.unit}>{w('Өтінімнен тыс','Вне заявки')} · {ingredientName(row.ingredient_id)} ({row.unit})</p>)}
  {state.loading?<p>{c.t('loading')}</p>:!complete?<p className="alert warning">{w('Өтінімдегі ағымдағы қалдықты тексеру мүмкін болмады.','Не удалось проверить текущий остаток по заявке.')}</p>:<div className="stock-table" role="region" tabIndex={0} aria-label={w('Осы жүкқұжаттың әсері','Как накладная изменит остаток заявки')}><table><thead><tr>{[c.t('ingredient'),c.t('unit'),w('Қазір қалды','Осталось до прихода'),w('Бұл жүкқұжатта','В этой накладной'),w('Қалады','Останется'),w('Осы кірістегі артық мөлшер','Из этого прихода сверх заявки')].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
   {Array.from(remaining.values()).filter(row=>row.before>0n||row.actual>0n).map(row=><tr key={row.id+':'+row.unit}><th scope="row">{ingredientName(row.id)}</th><td>{row.unit}</td><td>{displayUnits(row.before)}</td><td>{displayUnits(row.actual)}</td><td>{displayUnits(row.before>row.actual?row.before-row.actual:0n)}</td><td>{displayUnits(row.actual>row.before?row.actual-row.before:0n)}</td></tr>)}
  </tbody></table></div>}
 </section>;
}

export function stockOrderError(code:string,w:W){
 switch(code){
 case 'STOCK_ORDER_NOT_FOUND':case 'STOCK_ORDER_NOT_APPROVED':case 'STOCK_ORDER_VERSION':
  return w('Таңдалған нұсқаны қабылдауға болмайды. Бекітілген өтінімді қайта таңдаңыз.','Эта версия недоступна для приёмки. Выберите утверждённую заявку заново.');
 case 'STOCK_ORDER_SOURCE_MISMATCH':case 'STOCK_ORDER_INCOMPLETE':
  return w('Өтінімнің бастапқы деректерін тексеру мүмкін болмады.','Не удалось подтвердить исходные данные заявки.');
 case 'STOCK_ORDER_SUPPLIER':case 'STOCK_ORDER_BASIS':
  return w('Өтінімдегі жеткізушінің жүкқұжатын таңдаңыз.','Для этой заявки нужна накладная указанного поставщика.');
 case 'STOCK_ORDER_DATE':
  return w('Күнді тексеріңіз: қабылдау өтінім күнінен ерте болмауы тиіс.','Проверьте дату. Приёмку можно связать с заявкой начиная с даты закупки.');
 case 'STOCK_ORDER_NO_MATCH':case 'STOCK_ORDER_UNIT':
  return w('Өлшем бірлігін тексеріңіз. Құжатта өтінімнен кемінде бір тауар болуы керек.','Проверьте единицы. В документе должна быть хотя бы одна заказанная позиция.');
 default:return '';
 }
}

type Props={context:Context;revision:number;listOpen:boolean;locked:boolean;canAttach:boolean;hasLedger:boolean;earliestReceipt?:string;receiptDate:string;
 catalog:Row[];emptyDraft:boolean;linked:ReceiptOrder|null;onAttach:(order:ReceiptOrder,day:string,items?:OutstandingItem[])=>void;
 decisionDisabled:boolean;onDecisionLock:(value:boolean)=>void};
export default function StockOrderFulfillment({context:c,revision,listOpen,locked,canAttach,hasLedger,earliestReceipt,receiptDate,catalog,emptyDraft,linked,onAttach,decisionDisabled,onDecisionLock}:Props){
 const w:W=(kk,ru)=>c.lang==='kk'?kk:ru;
 const params=new URLSearchParams(c.route.split('?')[1]||'');
 const address={plan_id:params.get('receipt_plan')||'',plan_version:Number(params.get('receipt_version')),supplier_id:params.get('receipt_supplier')||''};
 const requested=params.has('receipt_plan')||params.has('receipt_version')||params.has('receipt_supplier');
 const direct=requested&&params.get('branch_id')===c.branch&&isOrderKey(address);
 const demo=c.dataContext?.data_origin==='SYNTHETIC';
 const maxDay=demo?'2026-01-01':c.dataContext?.business_date||'';
 const [expanded,setExpanded]=useState(requested),[selectedDay,setAsOf]=useState(maxDay);
 const [expectationBusy,setExpectationBusy]=useState(false),[contactBusy,setContactBusy]=useState(false);
 useEffect(()=>{onDecisionLock(expectationBusy||contactBusy);return()=>onDecisionLock(false)},[expectationBusy,contactBusy,onDecisionLock]);
 const asOf=linked?receiptDate:selectedDay;
 useEffect(()=>{if(linked)setAsOf(receiptDate)},[linked,receiptDate]);
 const [selected,setSelected]=useState<OrderRef|null>(direct?address:linked);
 const [cursor,setCursor]=useState(''),[retry,setRetry]=useState(0);
 const [archive,setArchive]=useState(false);
 const open=listOpen||expanded||!!linked;
 const dayOK=!!asOf&&shiftDate(asOf,0)===asOf&&(demo?asOf===maxDay:!maxDay||asOf<=maxDay);
 const listParams=new URLSearchParams({branch_id:c.branch,business_date:asOf,limit:'25'});
 if(cursor)listParams.set('cursor',cursor);
 const browsing=open&&dayOK&&!selected&&!linked;
 const list=useWorkdayData(c,browsing&&archive?'/stock/receivable-orders?'+listParams:null,revision+retry);
 const state=useWorkdayData(c,open&&dayOK&&selected?orderQuery(c.branch,asOf,selected):null,revision+retry);
 const provenance=(data:Row)=>data.public_context&&matchesWorkspaceSource(data.public_context,c);
 const validList=list.data&&list.data.branch_id===c.branch&&list.data.business_date===asOf&&provenance(list.data)&&Array.isArray(list.data.items);
 const rows:ReceiptOrder[]=validList?list.data!.items.filter((item:ReceiptOrder)=>isOrderKey(item)&&item.supplier_name&&item.target_date):[];
 const report=scopedReport(state.data,c,asOf,selected);
 const outstanding=report?.rows.some((row:Row)=>positive(row.short_qty));
 const extras=report?.rows.some((row:Row)=>positive(row.excess_qty)||row.extra_item);
 const attached=!!linked&&sameReceiptOrder(linked,selected);
 const items=useMemo(()=>report&&canAttach&&hasLedger&&outstanding?outstandingItems(report,catalog):null,
  [report,catalog,canAttach,hasLedger,outstanding]);
 const retryButton=<button type="button" className="text-button" disabled={locked} onClick={()=>setRetry(n=>n+1)}>{w('Қайталау','Повторить')}</button>;
 return <section className="panel stock-body" aria-label={w('Өтінім бойынша қабылдау','Приёмка по заявке')}>
  {listOpen?<h3>{w('Бекітілген өтінімдер','Утверждённые заявки')}</h3>:<button type="button" className="text-button" disabled={locked||!!linked} aria-expanded={open} onClick={()=>setExpanded(!open)}>{w('Бекітілген өтінімді таңдау','Выбрать утверждённую заявку')}</button>}
  {open&&<>
   <p className="stock-help">{w('Қалдық өтінімдегі мөлшерден оған тіркелген кірістерді шегеру арқылы есептеледі. Нақты жеткізілімді жүкқұжат пен тауар бойынша тексеріңіз.','Остаток считается по приходам, связанным с заявкой. Фактическую поставку сверьте с накладной и товаром.')}</p>
   {requested&&!direct&&<p className="alert warning">{w('Сілтемедегі филиал немесе нұсқа сәйкес келмейді. Өтінімді осы филиалдан таңдаңыз.','Филиал или версия в ссылке не совпадают. Выберите заявку из списка этой точки.')}</p>}
   <div className="stock-fields">
    <label>{w('Қай күнге салыстыру','Сверить на дату')}<input type="date" min={demo?maxDay:undefined} max={maxDay||undefined} value={asOf} disabled={locked||!!linked||demo} onChange={e=>{setAsOf(e.target.value);setCursor('')}}/>{demo?<small>{w('Демо деректері 01.01.2026 күніне берілген.','Демонстрационные данные приведены на 01.01.2026.')}</small>:linked&&<small>{w('Күн кіріс құжатымен бірге өзгереді.','Дату можно изменить в документе прихода.')}</small>}</label>
   </div>
   {!dayOK&&<p className="alert warning">{w('Жарамды күнді таңдаңыз.','Выберите допустимую дату.')}</p>}
   {dayOK&&<StockOrderRegister context={c} asOf={asOf} revision={revision+retry} visible={browsing&&!archive} locked={locked}
    onSelect={order=>setSelected({plan_id:order.plan_id,plan_version:order.plan_version,supplier_id:order.supplier_id})}/>}
   {browsing&&<button type="button" className="text-button" disabled={locked} aria-expanded={archive} onClick={()=>setArchive(!archive)}>
    {archive?w('Кезеңдегі қалдықтарға оралу','Вернуться к остаткам за период'):w('Бұрынғы өтінімдерді іздеу','Найти более раннюю заявку')}</button>}
   {browsing&&archive&&<>
    <div className="stock-fields"><label>{w('Жеткізуші және өтінім','Поставщик и заявка')}<select data-testid="stock-order-select" disabled={locked||!validList} value="" onChange={e=>setSelected(rows.find(row=>orderId(row)===e.target.value)||null)}>
     <option value="">{w('Өтінімді таңдаңыз','Выберите заявку')}</option>
     {rows.map(order=><option key={orderId(order)} value={orderId(order)}>{order.supplier_name} · {date(order.target_date)} · {order.plan_id} · v{order.plan_version}</option>)}
    </select></label>
   </div>
   {list.loading?<p role="status">{c.t('loading')}</p>:!validList?<p className="alert warning">{w('Өтінімдер тізімі жүктелмеді.','Список заявок не загрузился.')} {retryButton}</p>:!rows.length&&<p>{w('Осы бетте қолжетімді өтінім жоқ.','На этой странице доступных заявок нет.')}</p>}
   {validList&&(cursor||list.data!.next_cursor)&&<div className="stock-actions">{cursor&&<button type="button" className="text-button" disabled={locked} onClick={()=>setCursor('')}>{w('Басына','К началу')}</button>}{list.data!.next_cursor&&<button type="button" className="text-button" disabled={locked} onClick={()=>setCursor(String(list.data!.next_cursor))}>{w('Келесі өтінімдер','Следующие заявки')}</button>}</div>}
   </>}
   {selected&&!linked&&<button type="button" className="text-button" disabled={locked} onClick={()=>setSelected(null)}>{w('Өтінімдер тізіміне оралу','Вернуться к списку заявок')}</button>}
   {selected&&dayOK&&(state.loading?<p role="status">{c.t('loading')}</p>:!report?<p className="alert warning" role="alert">{stockOrderError(state.error?.code,w)||w('Өтінімді салыстыру деректері жүктелмеді.','Сверка заявки недоступна.')} {retryButton}</p>:<div data-testid="order-reconciliation">
    <h4>{report.order.supplier_name} · {date(report.order.target_date)}</h4>
    <p className="stock-meta">{w('Өтінім','Заявка')} {report.order.plan_id} · v{report.order.plan_version} · {report.public_context.data_origin} / {report.public_context.usage_mode}</p>
    <p className={outstanding||extras?'alert warning':'alert info'}>{!report.receipts.some((row:Row)=>row.status==='active')?w('Тіркелген жарамды кіріс жоқ.','Действующих приходов по заявке нет.'):outstanding?w('Тіркелген кірістер өтінімдегі мөлшердің бір бөлігін жабады.','Связанные приходы покрывают часть количества по заявке.'):w('Кірістер тапсырыстағы барлық мөлшерді жабады.','Полученные количества покрывают все заказанные позиции.')} {extras&&w('Жоспардан тыс немесе артық мөлшер бар.','Есть дополнительные позиции или количество сверх заказа.')}</p>
    <div className="stock-table" role="region" tabIndex={0} aria-label={w('Жеткізілім мөлшері','Количество по поставке')}><table data-testid="order-reconciliation-lines"><thead><tr>{[c.t('ingredient'),c.t('unit'),w('Тапсырыс','Заказано'),w('Алынды','Принято'),w('Қалды','Ещё получить'),w('Артық','Сверх заказа')].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>
     {report.rows.map((row:Row)=><tr key={row.ingredient_id+':'+row.unit} data-ingredient={row.ingredient_id}><th scope="row">{name(row.ingredient_name||row.ingredient_id)}{row.extra_item&&<small className="stock-price-lot">{w('Өтінімнен тыс','Вне заявки')}</small>}</th><td>{row.unit}</td>{[row.ordered_qty,row.received_qty,row.short_qty,row.excess_qty].map((qty,i)=><td key={i}>{decimalText(qty)}</td>)}</tr>)}
    </tbody></table></div>
    <p>{report.totals.actual_cost_kzt==null?w(`Бағасы көрсетілген тауарлар сомасы ${decimalText(report.totals.known_cost_kzt)} ₸. Бағасыз жолдар саны — ${report.totals.unpriced_line_count}. Толық құны белгісіз.`,`По позициям с ценой получено на ${decimalText(report.totals.known_cost_kzt)} ₸. Строк без цены — ${report.totals.unpriced_line_count}. Полная стоимость неизвестна.`):w(`Тіркелген кірістер сомасы ${decimalText(report.totals.actual_cost_kzt)} ₸.`,`Сумма связанных приходов ${decimalText(report.totals.actual_cost_kzt)} ₸.`)}</p>
    <OrderPriceComparison report={report} w={w}/>
    {report.receipts.length>0&&<ReceiptBreakdown context={c} report={report}/>}
    {report.receipts.length>0&&<OrderReceiptDiscrepancy key={JSON.stringify([orderId(report.order),asOf,c.lang])} context={c} report={report}/>}
    <SupplierContact c={c} supplier={report.order.supplier_id} displayName={report.order.supplier_name} expectedName={report.order.supplier_name}
     disabled={decisionDisabled||expectationBusy} onLock={setContactBusy}/>
    <OrderDeliveryExpectation context={c} report={report} disabled={decisionDisabled||contactBusy} onLock={setExpectationBusy} onRefresh={()=>setRetry(n=>n+1)}/>
    {!!items?.length&&<div><button type="button" className="text-button" data-testid="prepare-outstanding-lines"
     disabled={locked||!emptyDraft||Boolean(earliestReceipt&&asOf<earliestReceipt)} onClick={()=>{setExpanded(true);onAttach(report.order,asOf,items)}}>
     {w('Қалған позициялардан жүкқұжат дайындау','Подготовить накладную по оставшимся позициям')} ({items.length})</button>
     <p className="stock-help">{emptyDraft?w('Өнімдер тізімі көшіріледі. Нақты қабылданған мөлшер мен партияларды тауар бойынша белгілеңіз.',
      'Будет заполнен список ингредиентов. Отметьте фактическое количество и партии при приёмке.'):
      w('Позицияларды тек бос жүкқұжатқа көшіруге болады.','Оставшиеся позиции можно перенести в пустую накладную.')}</p></div>}
    {canAttach&&hasLedger&&!attached&&<><button type="button" className="button secondary" data-testid="attach-stock-order" disabled={locked||Boolean(earliestReceipt&&asOf<earliestReceipt)} onClick={()=>{setExpanded(true);onAttach(report.order,asOf)}}>{w('Осы өтінімге кіріс енгізу','Записать приход по этой заявке')} · {date(asOf)}</button>{earliestReceipt&&asOf<earliestReceipt&&<p className="stock-help">{w('Жаңа кірісті енгізу үшін кейінгі күнді таңдаңыз. Ең ерте күн','Для нового прихода выберите более позднюю дату. Первый доступный день')} · {date(earliestReceipt)}</p>}</>}
    {canAttach&&!hasLedger&&<p className="stock-help">{w('Кірісті енгізу үшін алдымен қойма журналын ашыңыз.','Для записи прихода сначала откройте складской журнал.')}</p>}
   </div>)}
  </>}
 </section>;
}

function ReceiptBreakdown({context:c,report}:{context:Context;report:Row}){
 const w:W=(kk,ru)=>c.lang==='kk'?kk:ru;
 const names=new Map(report.rows.map((row:Row)=>[row.ingredient_id,row.ingredient_name] as const));
 return <details><summary>{w('Байланысқан жүкқұжаттар','Связанные накладные')} ({report.receipts.length})</summary>
  {report.receipts.map((doc:Row)=>{
   const reversed=doc.status==='reversed';
   const number=doc.supplier_invoice_number??doc.source_reference??doc.movement_id;
   const status=reversed?w('Кері жазба','Сторно'):doc.status==='active'?w('Қабылданды','Принята'):w('Күйі белгісіз','Статус неизвестен');
   return <details key={doc.movement_id}>
    <summary>{number} · {date(doc.business_date)} · {status}</summary>
    {reversed&&<p className="stock-help">{w('Кері жазба бойынша бұл жүкқұжаттың мөлшері қабылданған көлемнен шегерілді.',
      'После сторно количество по этой накладной исключено из принятого по заявке.')}
      {' '}{[doc.reversal_reference,doc.reversal_date&&date(doc.reversal_date)].filter(Boolean).join(' · ')}</p>}
    {Array.isArray(doc.lines)&&doc.lines.length>0?<div className="stock-table" role="region" tabIndex={0}
     aria-label={w('Жүкқұжат жолдары','Строки накладной')+' '+number}><table>
     <thead><tr><th scope="col">{c.t('ingredient')}</th><th scope="col">{c.t('lot')}</th>
      <th scope="col">{w('Жүкқұжаттағы мөлшер','Количество по накладной')}</th></tr></thead>
     <tbody>{doc.lines.map((line:Row,index:number)=><tr key={index}>
      <th scope="row">{name(names.get(line.ingredient_id)||line.ingredient_id)}</th><td>{line.lot_id}</td>
      <td>{line.qty==null?'—':decimalText(line.qty)} {line.unit}</td>
     </tr>)}</tbody>
    </table></div>:<p className="stock-help">{w('Жүкқұжат жолдары қолжетімсіз.','Строки накладной недоступны.')}</p>}
   </details>;
  })}
 </details>;
}
