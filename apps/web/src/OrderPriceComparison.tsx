import {type Row,name} from './shared';

type Wording=(kk:string,ru:string)=>string;
const decimal=(v:unknown,signed=false):v is string=>typeof v==='string'&&v.length<=128&&(signed?/^-?\d+(\.\d+)?$/:/^\d+(\.\d+)?$/).test(v);
const show=(v:string|null)=>v===null?'—':v.replace('.',',');
const change=(v:string)=>v!=='0'&&!v.startsWith('-')?'+'+show(v):show(v);
// A nine-place quantity multiplied by an approved rate of up to 18 places.
const scale=10n**27n;
function exact(value:unknown):bigint|null{
 if(!decimal(value,true))return null;
 const [whole,part='']=value.replace(/^-/,'').split('.');
 if(part.length>27)return null;
 return BigInt(whole+part.padEnd(27,'0'))*(value.startsWith('-')?-1n:1n);
}

function matchesApprovedCost(line:Row,physical:Row,compared:bigint,reference:bigint){
 const parts=line.approved_price_breakdown;
 if(parts===undefined){
  const rate=exact(line.approved_unit_cost_kzt);
  return rate!==null&&compared*rate===reference*scale;
 }
 if(line.approved_unit_cost_kzt!==null||!Array.isArray(parts)||parts.length<2||
    exact(physical.ordered_qty)!==compared||exact(physical.received_qty)!==compared||
    exact(physical.unpriced_qty)!==0n||physical.extra_item!==false||
    exact(physical.known_cost_kzt)!==exact(line.invoice_cost_kzt))return false;
 let totalQty=0n,totalCost=0n;
 const rates=new Set<bigint>();
 for(const part of parts){
  const qty=exact(part?.qty),rate=exact(part?.unit_cost_kzt);
  if(qty===null||qty<=0n||rate===null||rate<0n||rates.has(rate))return false;
  rates.add(rate);totalQty+=qty;totalCost+=qty*rate;
 }
 return totalQty===compared&&totalCost===reference*scale;
}

function verifiedAmounts(doc:Row,physical:Map<string,Row>){
 let billed=0n,approved=0n,covered=false,missing=false;
 const ids=new Set<string>();
 for(const line of doc.rows){
  const saved=physical.get(line.ingredient_id);
  const compared=exact(line.compared_qty),uncovered=exact(line.uncovered_qty),received=exact(saved?.received_qty);
  if(!saved||ids.has(line.ingredient_id)||compared===null||uncovered===null||received===null||received<=0n||compared+uncovered!==received)return false;
  ids.add(line.ingredient_id);
  if(uncovered>0n)missing=true;
  if(compared===0n){
   if(line.approved_price_breakdown!==undefined||!['outside_order','order_price_unknown','invoice_price_unknown'].includes(line.status)||
      line.approved_cost_kzt!==null||line.invoice_cost_kzt!==null||line.difference_kzt!==null)return false;
   continue;
  }
  const invoice=exact(line.invoice_cost_kzt),reference=exact(line.approved_cost_kzt);
  if(line.status!==(uncovered>0n?'partial':'comparable')||invoice===null||reference===null||
     !matchesApprovedCost(line,saved,compared,reference)||invoice-reference!==exact(line.difference_kzt))return false;
  approved+=reference;billed+=invoice;covered=true;
 }
 for(const [id,row] of physical){
  const received=exact(row.received_qty);
  if(received===null||received<0n||(received>0n&&!ids.has(id)))return false;
 }
 if(!covered)return doc.status==='unavailable'&&doc.invoice_cost_kzt===null&&doc.approved_cost_kzt===null&&doc.difference_kzt===null;
 return doc.status===(missing?'partial':'complete')&&billed===exact(doc.invoice_cost_kzt)&&
   approved===exact(doc.approved_cost_kzt)&&billed-approved===exact(doc.difference_kzt);
}

export default function OrderPriceComparison({report,w,draft=false}:{report:Row;w:Wording;draft?:boolean}){
 const comparison=report.price_comparison;
 if(!comparison||comparison.status==='no_receipts')return null;
 const physical=new Map<string,Row>(report.rows.map((row:Row)=>[row.ingredient_id,row]));
 const statuses:Record<string,string>={
  comparable:w('Толық','Полностью'),partial:w('Баға ішінара белгілі','Цена известна частично'),
  outside_order:w('Өтінімнен тыс','Вне заявки'),order_price_unknown:w('Өтінімдегі баға расталмаған','Цена заявки не подтверждена'),
  invoice_price_unknown:w('Жүкқұжатта баға жоқ','В накладной нет цены')};
 const ready=['complete','partial'].includes(comparison.status);
 const valid=comparison.method==='received_quantity_at_approved_rate_v1'&&(ready||comparison.status==='unavailable')&&
  (ready?[comparison.approved_cost_kzt,comparison.invoice_cost_kzt].every(v=>decimal(v))&&decimal(comparison.difference_kzt,true):comparison.difference_kzt===null)&&
  Array.isArray(comparison.rows)&&comparison.rows.length>0&&new Set(comparison.rows.map((r:Row)=>r?.ingredient_id)).size===comparison.rows.length&&
  comparison.rows.every((r:Row)=>r&&physical.has(r.ingredient_id)&&physical.get(r.ingredient_id)?.unit===r.unit&&Object.hasOwn(statuses,r.status)&&
   decimal(r.compared_qty)&&decimal(r.uncovered_qty)&&(r.approved_unit_cost_kzt===null||decimal(r.approved_unit_cost_kzt))&&
   (['comparable','partial'].includes(r.status)?decimal(r.approved_cost_kzt)&&decimal(r.invoice_cost_kzt)&&decimal(r.difference_kzt,true):r.difference_kzt===null))&&verifiedAmounts(comparison,physical);
 const higher=valid&&ready&&comparison.difference_kzt!=='0'&&!comparison.difference_kzt.startsWith('-');
 return <>{draft&&higher&&<p role="status" className="alert warning">{w('Осы жүкқұжаттың салыстырылған жолдары өтінім бағасынан қымбат.','По сопоставленным позициям эта накладная дороже заявки.')} <strong>{change(comparison.difference_kzt)} ₸</strong></p>}
  <details className="stock-price-comparison"><summary>{w('Жүкқұжат пен өтінім бағасын салыстыру','Сравнить цены накладной и заявки')}</summary>
  {!valid?<p role="status">{w('Баға салыстыру деректері расталмады.','Данные для сравнения цен не подтверждены.')}</p>:<>
   <p>{draft?w('Осы құжаттағы мөлшерді өтінім мен жүкқұжат бағасымен салыстырыңыз.','Сравните одни и те же количества из этого документа по цене заявки и по цене накладной.'):w('Бірдей қабылданған мөлшер екі бағамен есептелген. Өтінімдегі тауардың артық жеткізілген бөлігі де есепке алынады.','Сравниваем цены на одно и то же принятое количество. Сюда входит и сверхпоставка товаров из заявки.')}</p>
   {ready?<p><strong>{w('Шот пен өтінім арасындағы айырма','Разница между накладной и заявкой')} {change(comparison.difference_kzt)} ₸</strong>
    <br/>{w('Салыстырылған мөлшер өтінім бағасымен','Сопоставленный объём по ценам заявки')} {show(comparison.approved_cost_kzt)} ₸ · {w('жүкқұжат бойынша','по накладной')} {show(comparison.invoice_cost_kzt)} ₸.</p>:
    <p role="status">{w('Қабылданған тауар бойынша екі баға да расталған жол жоқ.','Среди принятых товаров нет позиций, для которых подтверждены обе цены.')}</p>}
   {comparison.status==='partial'&&<p role="status">{w('Айырма мөлшердің бағасы расталған бөлігіне ғана қатысты.','Разница рассчитана только для части поставки с подтверждёнными ценами.')}</p>}
   <div className="stock-table" role="region" tabIndex={0} aria-label={w('Қабылданған тауар бағасы','Цены принятых товаров')}><table><thead><tr>{[
     w('Шикізат','Ингредиент'),w('Салыстырылды','Сопоставлено'),w('Салыстырудан тыс','Вне сравнения'),w('Өтінім бағасы','Цена заявки'),
     w('Айырма, ₸','Разница, ₸'),w('Негіз','Основание')].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
    {comparison.rows.map((r:Row)=><tr key={r.ingredient_id}><th scope="row">{name(physical.get(r.ingredient_id)?.ingredient_name||r.ingredient_id)}</th>
     <td>{show(r.compared_qty)} {r.unit}</td><td>{show(r.uncovered_qty)} {r.unit}</td>
     <td>{r.approved_price_breakdown?<>{w('Толық жеткізілім','Полная поставка')}<ul>{r.approved_price_breakdown.map((part:Row)=>
      <li key={part.unit_cost_kzt}>{show(part.qty)} {r.unit} × {show(part.unit_cost_kzt)} ₸/{r.unit}</li>)}</ul></>:
      r.approved_unit_cost_kzt===null?'—':show(r.approved_unit_cost_kzt)+' ₸/'+r.unit}</td>
     <td>{r.difference_kzt===null?'—':change(r.difference_kzt)}</td><td>{statuses[r.status]}</td></tr>)}
   </tbody></table></div></>}
 </details></>;
}
