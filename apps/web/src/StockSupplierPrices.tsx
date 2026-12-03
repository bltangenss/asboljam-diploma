import {useEffect,useState} from 'react';
import {date,name,shiftDate,type Context,type Row} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import {receiptBasisLabel} from './ReceiptBasis';
import './stock-supplier-prices.css';

type Props={context:Context;ingredients:Row[];asOf:string;basis:string;validDate:boolean;revision:number;initialOpen:boolean};
type Metrics={
 document_count:number;quantity:string;priced_quantity:string;unpriced_quantity:string;last_date:string|null;
 priced_value_kzt:string|null;min_unit_cost_kzt:string|null;max_unit_cost_kzt:string|null;weighted_unit_cost_kzt:string|null;
 basis_document_counts:Record<Basis,number>;
};
type Basis='external_invoice'|'internal_market_record'|'legacy';
type Supplier=Metrics&{supplier_name:string|null};
type Coverage={status:'complete'|'partial'|'unavailable';reason:string|null;ledger_opening_date:string|null;
 covered_from:string|null;covered_through:string|null;unverified_documents:number|null;limit_reached:boolean};
type Comparison={coverage:Coverage;items:Supplier[];totals:Metrics|null;total_groups:number|null;next_cursor:number|null};
const bases:Basis[]=['external_invoice','internal_market_record','legacy'];
const pageSize=25;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const day=(v:unknown):v is string=>typeof v==='string'&&!!v&&shiftDate(v,0)===v;
function amount(value:unknown,places=9){
 if(typeof value!=='string'||value.length>50||!/^\d+(?:\.\d+)?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return fraction.length>places?null:BigInt(whole+fraction.padEnd(places,'0'));
}
function validMetrics(row:Metrics,from:string,through:string,filter:Basis|null){
 if(!row||!count(row.document_count)||!row.basis_document_counts)return false;
 const counts=bases.map(b=>row.basis_document_counts[b]);
 if(!counts.every(count)||counts.reduce((sum,n)=>sum+n,0)!==row.document_count||
    (filter&&row.basis_document_counts[filter]!==row.document_count))return false;
 const qty=amount(row.quantity),priced=amount(row.priced_quantity),unknown=amount(row.unpriced_quantity);
 if(qty===null||priced===null||unknown===null||qty!==priced+unknown)return false;
 if(row.document_count===0?(row.last_date!==null||qty!==0n):(!day(row.last_date)||row.last_date<from||row.last_date>through||qty===0n))return false;
 const prices=[row.min_unit_cost_kzt,row.weighted_unit_cost_kzt,row.max_unit_cost_kzt];
 if(priced===0n)return row.priced_value_kzt===null&&prices.every(price=>price===null);
 const [min,mean,max]=prices.map(v=>amount(v)),value=amount(row.priced_value_kzt,11);
 // KZT value has 11 places (quantity × price), quantity and the rounded unit price have nine.
 const calculated=value===null?null:(value*10000000n+priced/2n)/priced;
 return min!==null&&mean!==null&&max!==null&&min<=mean&&mean<=max&&mean===calculated;
}
function readComparison(data:Row|null,c:Context,ingredient:Row,asOf:string,days:number,basis:string,cursor:number):Comparison|null{
 const from=shiftDate(asOf,1-days);
 const filter=basis==='unspecified'?'legacy':(bases.includes(basis as Basis)?basis as Basis:null);
 if(basis&&!filter)return null;
 if(!data||data.branch_id!==c.branch||data.ingredient_id!==ingredient.ingredient_id||
    !['kg','L'].includes(ingredient.unit)||data.unit!==ingredient.unit||data.as_of!==asOf||data.date_from!==from||
    data.days!==days||data.receipt_basis!==filter||data.cursor!==cursor||data.limit!==pageSize||
    !data.public_context||!matchesWorkspaceSource(data.public_context,c)||c.dataContext?.currency!=='KZT'||data.public_context.currency!=='KZT'||
    data.public_context.timezone!==c.dataContext?.timezone||!Array.isArray(data.items)||data.items.length>pageSize)return null;
 const coverage:Coverage=data.coverage;
 if(!coverage||typeof coverage.limit_reached!=='boolean'||
    !(coverage.unverified_documents===null||count(coverage.unverified_documents))||
    !(coverage.ledger_opening_date===null||day(coverage.ledger_opening_date)))return null;
 if(coverage.status==='unavailable'){
  if(!['ledger_missing','before_opening','scan_limit','unverified_data'].includes(coverage.reason||'')||
     coverage.limit_reached!==(coverage.reason==='scan_limit')||
     (coverage.reason==='ledger_missing')!==(coverage.ledger_opening_date===null)||
     coverage.covered_from!==null||coverage.covered_through!==null||data.items.length!==0||
     data.totals!==null||data.total_groups!==null||data.next_cursor!==null)return null;
  return {coverage,items:[],totals:null,total_groups:null,next_cursor:null};
 }
 if(!day(coverage.ledger_opening_date)||coverage.ledger_opening_date>asOf||coverage.limit_reached||
    coverage.unverified_documents!==0||coverage.covered_through!==asOf)return null;
 const partial=coverage.ledger_opening_date>from,coveredFrom=partial?coverage.ledger_opening_date:from;
 if(coverage.covered_from!==coveredFrom||coverage.status!==(partial?'partial':'complete')||
    coverage.reason!==(partial?'period_before_opening':null)||!count(data.total_groups)||!validMetrics(data.totals,coveredFrom,asOf,filter))return null;
 const length=Math.min(pageSize,Math.max(0,data.total_groups-cursor));
 if(data.items.length!==length||data.next_cursor!==(cursor+length<data.total_groups?cursor+length:null)||
    data.total_groups>data.totals.document_count||(data.total_groups===0)!==(data.totals.document_count===0))return null;
 const names=new Set<string|null>();
 let documents=0,priced=0n,unpriced=0n;
 for(const row of data.items as Supplier[]){
  if(!validMetrics(row,coveredFrom,asOf,filter)||!row.document_count||row.document_count>data.totals.document_count||
     !(row.supplier_name===null||typeof row.supplier_name==='string'&&row.supplier_name.trim().length>0)||
     names.has(row.supplier_name))return null;
  documents+=row.document_count;
  priced+=amount(row.priced_quantity)!;
  unpriced+=amount(row.unpriced_quantity)!;
  names.add(row.supplier_name);
 }
 const fullPage=cursor===0&&data.next_cursor===null;
 if(documents>data.totals.document_count||priced>amount(data.totals.priced_quantity)!||unpriced>amount(data.totals.unpriced_quantity)!||
    (fullPage&&(documents!==data.totals.document_count||priced!==amount(data.totals.priced_quantity)||unpriced!==amount(data.totals.unpriced_quantity))))return null;
 return {coverage,items:data.items,totals:data.totals,total_groups:data.total_groups,next_cursor:data.next_cursor};
}

export default function StockSupplierPrices({initialOpen,...props}:Props){
 const [open,setOpen]=useState(initialOpen),kk=props.context.lang==='kk';
 return <section className="stock-supplier-prices" id="stock-supplier-prices">
  <button type="button" className="button secondary" aria-expanded={open} aria-controls="stock-supplier-comparison-form"
   onClick={()=>setOpen(value=>!value)}>{kk?'Жеткізушілерді салыстыру':'Сравнить поставщиков'}</button>
  {open&&<ComparisonForm {...props}/>}
 </section>;
}

function ComparisonForm({context:c,ingredients,asOf,basis,validDate,revision}:Omit<Props,'initialOpen'>){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [id,setId]=useState(''),[days,setDays]=useState(7),[cursor,setCursor]=useState(0);
 const [submitted,setSubmitted]=useState(''),[attempt,setAttempt]=useState(0);
 const ingredient=ingredients.find(item=>item.ingredient_id===id),from=shiftDate(asOf,1-days);
 const eligible=!!ingredient&&['kg','L'].includes(ingredient.unit)&&validDate&&c.online&&!!c.dataContext;
 const key=JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,c.dataContext?.source,c.dataContext?.usage_mode,
  c.dataContext?.data_origin,c.revision,c.online,asOf,basis,id,days]);
 useEffect(()=>{setSubmitted('');setCursor(0)},[key]);
 const active=eligible&&submitted===key;
 const query=new URLSearchParams({branch_id:c.branch,ingredient_id:id,as_of:asOf,days:String(days),cursor:String(cursor),limit:String(pageSize)});
 if(basis)query.set('receipt_basis',basis==='unspecified'?'legacy':basis);
 const state=useWorkdayData(c,active?'/stock/supplier-price-comparison?'+query:null,revision+attempt);
 const report=active&&ingredient?readComparison(state.data,c,ingredient,asOf,days,basis,cursor):null;
 const unit=ingredient?.unit==='kg'?'кг':'л',unnamed=w('Жеткізуші көрсетілмеген','Поставщик не указан');
 const fmt=(value:string)=>value.replace('.',',');
 function run(){setCursor(0);setSubmitted(key);setAttempt(n=>n+1)}
 const basisName=(b:Basis)=>receiptBasisLabel(b==='legacy'?'unspecified':b,c.lang);
 const reasons:Record<string,string>={
  ledger_missing:w('Бұл филиалда қойма журналы әлі ашылмаған.','В этом филиале складской журнал ещё не открыт.'),
  before_opening:w('Таңдалған кезең қойма журналы ашылғанға дейін аяқталған.','Выбранный период закончился до открытия складского журнала.'),
  scan_limit:w('Құжаттар тексеру шегінен асты. Күнді өзгертіңіз немесе қысқарақ кезеңді таңдаңыз.','Объём документов превышает предел проверки. Измените дату или выберите более короткий период.'),
  unverified_data:w('Кіріс құжаттарының деректерін растау мүмкін болмады.','Не удалось подтвердить сведения приходных документов.'),
 };
 return <div id="stock-supplier-comparison-form">
  <p className="stock-help">{w('Кірістер осы филиалдағы барлық жеткізушінің құжатта көрсетілген атауы бойынша топтастырылған. Орташа баға бағасы көрсетілген мөлшерге қарай есептеледі.',
   'Приходы этого филиала сгруппированы по точным названиям всех поставщиков в документах. Средняя взвешена по количеству с указанной ценой.')}</p>
  <form className="stock-fields supplier-comparison-fields" onSubmit={e=>{e.preventDefault();if(eligible)run()}}>
   <label>{w('Салыстырылатын ингредиент','Ингредиент для сравнения')}<select value={id} onChange={e=>setId(e.target.value)}>
    <option value="">{w('Ингредиент таңдаңыз','Выберите ингредиент')}</option>
    {ingredients.map(item=><option key={item.ingredient_id} value={item.ingredient_id}>{name(item.ingredient_name)||item.ingredient_id} · {item.ingredient_id}</option>)}
   </select></label>
   <label>{w('Салыстыру кезеңі','Период сравнения')}<select value={days} onChange={e=>setDays(Number(e.target.value))}>
    {[7,14,28].map(n=><option key={n} value={n}>{n} {w('күн','дней')}</option>)}</select></label>
   <button type="submit" className="button secondary" disabled={!eligible||state.loading}>{w('Салыстыруды көрсету','Показать сравнение')}</button>
  </form>
  {validDate&&<p className="stock-meta">{c.branchName||c.branch} · {date(from)} — {date(asOf)} · {basis?receiptBasisLabel(basis,c.lang):w('Барлық кіріс негіздері','Все основания прихода')}</p>}
  {!validDate&&<p role="status">{w('Жоғарыдағы күнді тексеріңіз.','Проверьте дату в фильтре выше.')}</p>}
  {!c.online&&<p role="status">{w('Бағаларды салыстыру үшін желіге қосылыңыз.','Для сравнения цен подключитесь к сети.')}</p>}
  {active&&(state.loading?<p role="status">{c.t('loading')}</p>:state.error||!report?
   <p className="alert warning" role="alert">{w('Осы филиал, ингредиент және кезең бойынша деректерді растау мүмкін болмады.',
    'Не удалось подтвердить данные для этого филиала, ингредиента и периода.')} <button type="button" className="text-button" onClick={run}>{c.t('retry')}</button></p>:
   report.coverage.status==='unavailable'?<p className="alert warning" role="status">{reasons[report.coverage.reason!]}
    {report.coverage.reason==='unverified_data'&&count(report.coverage.unverified_documents)&&' '+w('Тексерілмеген құжаттар','Непроверенных документов')+' — '+report.coverage.unverified_documents+'.'}</p>:<>
   {report.coverage.status==='partial'&&<p className="alert warning" role="status">{w('Кезең толық қамтылмаған. Журналдағы деректер басталатын күн — ',
    'Период покрыт частично. Журнал содержит данные с ')}{date(report.coverage.covered_from!)}.</p>}
   {report.items.length>0?<div className="stock-table supplier-comparison-table" role="region" tabIndex={0} aria-label={w('Жеткізушілер бойынша бағалар','Цены по поставщикам')}>
    <table><thead><tr>{[w('Жеткізуші','Поставщик'),w('Орташа өлшенген баға','Средневзвешенная цена')+', ₸/'+unit,w('Баға ауқымы','Диапазон цен')+', ₸/'+unit,
     w('Бағасы бар','С ценой')+', '+unit,w('Бағасы жоқ','Без цены')+', '+unit,w('Құжаттар','Документы'),w('Соңғы сатып алу','Последняя покупка')].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
     <tbody>{report.items.map(row=><tr key={JSON.stringify(row.supplier_name)}>
      <th scope="row">{row.supplier_name??unnamed}{row.supplier_name===unnamed&&<small className="stock-price-lot">
       {w('Құжаттағы атау','Название из документа')}</small>}</th>
      <td>{row.weighted_unit_cost_kzt===null?w('Бағасы белгісіз','Цена неизвестна'):fmt(row.weighted_unit_cost_kzt)}</td>
      <td>{row.min_unit_cost_kzt===null?'—':fmt(row.min_unit_cost_kzt)+' – '+fmt(row.max_unit_cost_kzt!)}</td>
      <td>{fmt(row.priced_quantity)}</td><td>{fmt(row.unpriced_quantity)}</td><td>{row.document_count}
       <small className="stock-price-lot">{bases.filter(b=>row.basis_document_counts[b]>0).map(b=>basisName(b)+' · '+row.basis_document_counts[b]).join(' / ')}</small></td>
      <td>{date(row.last_date!)}</td></tr>)}</tbody></table></div>:
    <p className="stock-empty">{cursor>0?w('Бұл бетте жазбалар жоқ.','На этой странице записей нет.'):
     w('Журналмен қамтылған кезеңде осы шарттарға сәйкес кірістер жоқ.','За период, охваченный журналом, приходов по этим условиям нет.')}</p>}
   {report.totals&&report.totals.document_count>0&&<p className="stock-meta">{w('Барлық бет бойынша','По всем страницам')} · {w('құжаттар','документов')} {report.totals.document_count}
    {' · '+w('бағасы бар','с ценой')+' '+fmt(report.totals.priced_quantity)+' '+unit+' · '+w('бағасы жоқ','без цены')+' '+fmt(report.totals.unpriced_quantity)+' '+unit}</p>}
   {(cursor>0||report.next_cursor!==null)&&<div className="stock-actions"><button type="button" className="button secondary" disabled={cursor===0}
    onClick={()=>setCursor(Math.max(0,cursor-pageSize))}>{w('Алдыңғы жеткізушілер','Предыдущие поставщики')}</button>
    <button type="button" className="button secondary" disabled={report.next_cursor===null} onClick={()=>{if(report.next_cursor!==null)setCursor(report.next_cursor)}}>
     {w('Келесі жеткізушілер','Следующие поставщики')}</button></div>}
   </>)}
 </div>;
}
