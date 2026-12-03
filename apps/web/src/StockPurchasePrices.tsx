import {Fragment,useState,type FormEvent} from 'react';
import {ReceiptImpact} from './ReceiptImpact';
import StockSupplierPrices from './StockSupplierPrices';
import {ReceiptBasisField,receiptBasisLabel,receiptNumber} from './ReceiptBasis';
import {type Context,type Row,date,name,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';

type Props={context:Context; ingredients:Row[]; initialDay:string; revision:number};

export default function StockPurchasePrices({context:c,ingredients,initialDay,revision}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const priceLink=new URLSearchParams(c.route.split('?')[1]||''),linkedDay=priceLink.get('price_date');
 const fromToday=priceLink.get('price_branch')===c.branch&&linkedDay&&shiftDate(linkedDay,0)===linkedDay&&
  linkedDay===(c.dataContext?.data_origin==='SYNTHETIC'?'2026-01-01':c.dataContext?.business_date);
 const [selectedDay,setSelectedDay]=useState<string|null>(fromToday?linkedDay:null);
 const asOf=selectedDay??initialDay;
 const [ingredient,setIngredient]=useState('');
 const [basis,setBasis]=useState('');
 const [supplier,setSupplier]=useState(''),[draftSupplier,setDraftSupplier]=useState('');
 const [cursor,setCursor]=useState('');
 const [retry,setRetry]=useState(0);
 const [expanded,setExpanded]=useState('');
 const query=new URLSearchParams({branch_id:c.branch,as_of:asOf,limit:'25',cursor:cursor||'0'});
 if(ingredient)query.set('ingredient_id',ingredient);
 if(supplier)query.set('supplier_name',supplier);
 if(basis)query.set('receipt_basis',basis);
 const maxDate=c.dataContext?.data_origin==='REAL'?c.dataContext.business_date:null;
 const validDate=Boolean(asOf)&&shiftDate(asOf,0)===asOf&&(!maxDate||asOf<=maxDate);
 const state=useWorkdayData(c,validDate?'/stock/purchase-prices?'+query:null,revision+retry);
 const report=state.data;
 const rows:Array<Row>=report?.items||[];
 const ingredientName=(id:string)=>name(ingredients.find(item=>item.ingredient_id===id)?.ingredient_name||id);
 function filterSupplier(event:FormEvent){event.preventDefault();setSupplier(draftSupplier.trim());setCursor('')}
 function signedPercent(value:string){return `${value.startsWith('-')||!/[1-9]/.test(value)?'':'+'}${value}%`}
 return <section className="panel stock-body" aria-label={w('Сатып алу бағалары','Закупочные цены')}>
  <div className="stock-fields">
   <label>{w('Қай күнге дейін','По дату включительно')}<input type="date" value={asOf} max={maxDate||undefined} onChange={event=>{setSelectedDay(event.target.value);setCursor('')}}/></label>
   <label>{c.t('ingredient')}<select value={ingredient} onChange={event=>{setIngredient(event.target.value);setCursor('')}}><option value="">{w('Барлығы','Все ингредиенты')}</option>{ingredients.map(item=><option key={item.ingredient_id} value={item.ingredient_id}>{ingredientName(item.ingredient_id)}</option>)}</select></label>
   <ReceiptBasisField lang={c.lang} filter value={basis} onChange={value=>{setBasis(value);setCursor('')}}/>
  </div>
  <StockSupplierPrices context={c} ingredients={ingredients} asOf={asOf} basis={basis} validDate={validDate}
   revision={revision} initialOpen={priceLink.get('compare')==='suppliers'}/>
  <form className="stock-actions" onSubmit={filterSupplier}>
   <label>{w('Жеткізушінің нақты атауы','Точное название поставщика')}<input value={draftSupplier} maxLength={128} onChange={event=>setDraftSupplier(event.target.value)}/></label>
   <button className="button secondary" type="submit">{w('Сүзу','Применить фильтр')}</button>
   {supplier&&<button type="button" className="text-button" onClick={()=>{setSupplier('');setDraftSupplier('');setCursor('')}}>{w('Барлық жеткізушілер','Все поставщики')}</button>}
  </form>
  {!validDate?<p className="stock-help">{w('Жарамды күнді таңдаңыз.','Выберите допустимую дату.')}</p>:state.loading?<p role="status">{c.t('loading')}</p>:state.error||!report||report.branch_id!==c.branch||report.as_of!==asOf||!Array.isArray(report.items)?<div className="alert warning" role="alert">{w('Кіріс құжаттарының бағалары жүктелмеді.','Не удалось загрузить цены из приходных документов.')} <button type="button" className="text-button" onClick={()=>setRetry(value=>value+1)}>{w('Қайталау','Повторить')}</button></div>:<>
   {rows.length?<div className="stock-table" tabIndex={0} role="region" aria-label={w('Баға тарихы','История цен')}><table><thead><tr>
    <th>{w('Кіріс күні','Дата прихода')}</th><th>{c.t('ingredient')}</th><th>{w('Жеткізуші','Поставщик')}</th><th>{w('Бірлік бағасы','Цена за единицу')}</th><th>{w('Алдыңғы бағамен салыстыру','К предыдущей цене')}</th><th>{w('Құжат','Документ')}</th><th>{w('Тағамдар','Блюда')}</th>
   </tr></thead><tbody>{rows.map(row=>{
    const key=JSON.stringify([asOf,ingredient,supplier,basis,cursor,row.movement_id,row.ingredient_id,row.lot_id]);
    return <Fragment key={key}><tr>
    <td>{date(row.business_date)}</td><td>{ingredientName(row.ingredient_id)}</td><td>{row.supplier_name??'—'}</td>
    <td>{row.unit_cost_kzt==null?w('Бағасы белгісіз','Цена неизвестна'):`${row.unit_cost_kzt} ₸/${row.unit}`}</td>
    <td>{row.previous_unit_cost_kzt==null?w('Салыстыруға дерек жоқ','Нет данных для сравнения'):<>{row.change_pct!=null&&<strong>{signedPercent(String(row.change_pct))} · </strong>}{w('бұрын','ранее')} {row.previous_unit_cost_kzt} ₸/{row.unit}</>}</td><td>{receiptNumber(row)}<small className="stock-price-lot">{receiptBasisLabel(row.receipt_basis,c.lang)}</small><small className="stock-price-lot">{c.t('lot')} {row.lot_id}</small></td>
    <td><button type="button" className="text-button" aria-expanded={expanded===key} onClick={()=>setExpanded(expanded===key?'':key)}>{w('Тағамдарға әсері','Влияние на блюда')}</button></td>
   </tr>{expanded===key&&<tr><td colSpan={7}><ReceiptImpact context={c} movementId={row.movement_id} revision={revision}/></td></tr>}</Fragment>;
   })}</tbody></table></div>:<p className="stock-empty">{w('Таңдалған кезеңде кіріс деректері жоқ.','До выбранной даты приходы по этим условиям отсутствуют.')}</p>}
   {(cursor||report.next_cursor!=null)&&<div className="stock-actions"><button type="button" className="button secondary" disabled={!cursor} onClick={()=>setCursor('')}>{w('Басына','К началу')}</button><button type="button" className="button secondary" disabled={report.next_cursor==null} onClick={()=>setCursor(String(report.next_cursor))}>{w('Келесі бет','Следующая страница')}</button></div>}
  </>}
 </section>;
}
