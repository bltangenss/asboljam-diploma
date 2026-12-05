import {type Context,type Row,date,name,shiftDate} from './shared';
import {receiptUnits,receiptAmount,receiptLineBalance} from './receiptDecimals';
import {matchesWorkspaceSource} from './workspaceSource';

const day=(value:unknown):value is string=>typeof value==='string'&&value.length===10&&shiftDate(value,0)===value;
const label=(value:unknown)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ').replace(/\s+/g,' ').trim():'';
const localAmount=(value:bigint,places=9)=>receiptAmount(value,places).replace('.',',');
const unitName=(value:string)=>value==='kg'?'кг':'л';
type Amounts={received:bigint;unpriced:bigint;knownCost:bigint};
const amounts=():Amounts=>({received:0n,unpriced:0n,knownCost:0n});

function readReceipts(report:Row,kk:boolean){
 const byItem=new Map<string,Amounts>(),seen=new Set<string>(),references:string[]=[];
 let active=0,unknownLines=0;
 for(const doc of report.receipts){
  const number=label(doc?.supplier_invoice_number)||label(doc?.source_reference);
  if(!doc||!number||!label(doc.movement_id)||seen.has(doc.movement_id)||!day(doc.business_date)||
     doc.business_date<report.order.target_date||doc.business_date>report.as_of||
     !['active','reversed'].includes(doc.status)||!Array.isArray(doc.lines)||!doc.lines.length)return null;
  seen.add(doc.movement_id);
  const reference=number+' · '+date(doc.business_date);
  if(doc.status==='reversed'){
   if(!label(doc.reversal_id)||seen.has(doc.reversal_id)||!label(doc.reversal_reference)||
      !day(doc.reversal_date)||doc.reversal_date<doc.business_date||doc.reversal_date>report.as_of)return null;
   seen.add(doc.reversal_id);
   references.push(reference+' · сторно '+label(doc.reversal_reference)+' · '+date(doc.reversal_date));
   continue;
  }
  if(doc.reversal_date!=null||doc.reversal_reference!=null||doc.reversal_id!=null)return null;
  active++;
  references.push(reference+' · '+(kk?'ескерілді':'учтена'));
  const lots=new Set<string>();
  for(const line of doc.lines){
   if(!line||!label(line.ingredient_id)||!label(line.lot_id)||!['kg','L'].includes(line.unit))return null;
   const item=JSON.stringify([line.ingredient_id,line.unit]),lot=JSON.stringify([line.ingredient_id,line.lot_id]);
   const qty=receiptUnits(line.qty),price=receiptUnits(line.unit_cost_kzt,2);
   if(lots.has(lot)||qty===null||qty<=0n||(line.unit_cost_kzt!==null&&price===null))return null;
   lots.add(lot);
   const value=byItem.get(item)??amounts();
   value.received+=qty;
   if(price===null){value.unpriced+=qty;unknownLines++}else value.knownCost+=qty*price;
   byItem.set(item,value);
  }
 }
 return {byItem,references,active,unknownLines};
}

export function receiptDiscrepancyText(report:Row,c:Context):string|null{
 const kk=c.lang==='kk',w=(k:string,r:string)=>kk?k:r;
 const order=report.order;
 if(!order||!label(order.supplier_name)||!label(order.supplier_id)||!label(order.plan_id)||
    !Number.isSafeInteger(order.plan_version)||order.plan_version<1||report.branch_id!==c.branch||
    !day(report.as_of)||!day(order.target_date)||order.target_date>report.as_of||
    !report.public_context||!matchesWorkspaceSource(report.public_context,c)||report.public_context.currency!=='KZT'||
    report.public_context.timezone!==c.dataContext?.timezone||!Array.isArray(report.rows)||!report.rows.length||
    !Array.isArray(report.receipts)||!report.receipts.length||!report.totals)return null;
 const invoices=readReceipts(report,kk);
 if(!invoices)return null;
 const shortages:string[]=[],extras:string[]=[],unpriced:string[]=[];
 const seen=new Set<string>();
 let knownCost=0n,hasOrderedItem=false;
 for(const row of report.rows){
  if(!row||!label(row.ingredient_id)||!['kg','L'].includes(row.unit))return null;
  const key=JSON.stringify([row.ingredient_id,row.unit]);
  if(seen.has(key))return null;
  seen.add(key);
  const actual=invoices.byItem.get(key)??amounts(),balance=receiptLineBalance(row);
  if(!balance||(!balance.ordered&&!actual.received)||actual.received!==balance.received||actual.unpriced!==receiptUnits(row.unpriced_qty)||
     actual.knownCost!==receiptUnits(row.known_cost_kzt,11)||
     (actual.unpriced?row.actual_cost_kzt!==null:actual.knownCost!==receiptUnits(row.actual_cost_kzt,11)))return null;
  if(balance.ordered>0n)hasOrderedItem=true;
  const title=label(row.ingredient_name)?name(label(row.ingredient_name))+' ['+label(row.ingredient_id)+']':label(row.ingredient_id);
  const line=(qty:bigint)=>title+' — '+localAmount(qty)+' '+unitName(row.unit);
  if(balance.remaining)shortages.push(line(balance.remaining));
  if(balance.extra)extras.push(line(balance.extra)+(row.extra_item?w(' (өтінімнен тыс)',' (вне заявки)'):''));
  if(actual.unpriced)unpriced.push(line(actual.unpriced));
  knownCost+=actual.knownCost;
 }
 if(!hasOrderedItem||[...invoices.byItem.keys()].some(key=>!seen.has(key))||knownCost!==receiptUnits(report.totals.known_cost_kzt,11)||
    invoices.unknownLines!==report.totals.unpriced_line_count||
    (invoices.unknownLines?report.totals.actual_cost_kzt!==null:knownCost!==receiptUnits(report.totals.actual_cost_kzt,11)))return null;
 const mode=report.public_context;
 const text=[
  w('Өтінім бойынша айырмалар','Лист расхождений по заявке')+' '+label(order.plan_id)+' · v'+order.plan_version,
  w('Жеткізуші','Поставщик')+' · '+label(order.supplier_name)+' ['+label(order.supplier_id)+']',
  'Филиал · '+(label(c.branchName)?label(c.branchName)+' ['+label(c.branch)+']':label(c.branch)),
  w('Өтінім күні','Дата заявки')+' · '+date(order.target_date),
  w('Қай күнге салыстырылды','Сверено на дату')+' · '+date(report.as_of),
  w('Дерек көзі мен режимі','Источник и режим')+' · '+mode.data_origin+' / '+mode.usage_mode,
 ];
 if(mode.data_origin==='SYNTHETIC')text.push(w('Демонстрациялық деректер.','Демонстрационные данные.'));
 else if(mode.usage_mode==='TEST')text.push(w('Сынақ режиміндегі деректер.','Данные тестового режима.'));
 text.push(w('Осы күнге дейін тек осы өтініммен байланыстырылған кірістер ескерілді.','Учтены только приходы, связанные с этой заявкой на указанную дату.'));
 if(!invoices.active)text.push(w('Барлық байланысқан кірістер сторноланды.','Все связанные приходы сторнированы.'));
 if(shortages.length)text.push('',w('Әлі қабылданады','Осталось получить'),...shortages);
 if(extras.length)text.push('',w('Өтінімнен артық қабылданды','Принято сверх заявки'),...extras);
 if(!shortages.length&&!extras.length)text.push('',w('Байланысқан кірістердегі мөлшер өтінімге сәйкес.','По связанным приходам расхождений в количестве нет.'));
 if(unpriced.length)text.push('',w('Бағасы көрсетілмеген мөлшер','Количество без цены в накладных'),...unpriced,
  w('Барлық кірістердің толық құны белгісіз.','Полная стоимость по связанным приходам неизвестна.'));
 if(invoices.active&&(!invoices.unknownLines||knownCost>0n))text.push(
  (invoices.unknownLines?w('Бағасы белгілі жолдардың сомасы','Сумма строк с известной ценой'):w('Жүкқұжаттардағы сома','Сумма по накладным'))+' · '+localAmount(knownCost,11)+' ₸');
 text.push('',w('Байланысқан жүкқұжаттар','Связанные накладные'),...invoices.references);
 return text.join('\n');
}
