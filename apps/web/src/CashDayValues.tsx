import {type Lang,type Row} from './shared';

export const cashText=(lang:Lang)=>(kk:string,ru:string)=>lang==='kk'?kk:ru;
export const validMoney=(v:unknown,negative=false)=>typeof v==='string'&&(negative?/^-?\d+(?:\.\d{1,2})?$/:/^\d+(?:\.\d{1,2})?$/).test(v);
export function validTotals(value:Row|null|undefined){
 return Boolean(value&&Number.isSafeInteger(value.sale_receipt_count)&&value.sale_receipt_count>=0&&
  validMoney(value.sales_amount_kzt)&&validMoney(value.refund_amount_kzt)&&validMoney(value.net_turnover_kzt,true)&&
  (value.sale_receipt_count===0?value.average_sale_receipt_kzt===null:validMoney(value.average_sale_receipt_kzt)));
}
export const sourceLabel=(value:string,lang:Lang)=>value==='z_report'?cashText(lang)('Кассаның Z-есебі','Z-отчёт кассы'):cashText(lang)('Касса бағдарламасының күндік есебі','Дневной отчёт кассовой системы');
export function CashDayValues({value,lang}:{value:Row;lang:Lang}){
 const w=cashText(lang);
 const fields=[
  [w('Жеңілдіктерден кейін төленген сатылым','Оплаченные продажи после скидок'),value.sales_amount_kzt+' ₸'],
  [w('Сату чектері','Чеки продаж'),String(value.sale_receipt_count)],
  [w('Ақшалай қайтарым','Денежные возвраты'),value.refund_amount_kzt+' ₸'],
  [w('Қайтарымнан кейінгі айналым','Оборот за вычетом возвратов'),value.net_turnover_kzt+' ₸'],
  [w('Орташа сату чегі','Средний чек продажи'),value.average_sale_receipt_kzt===null?w('Анықталмайды · сату чегі жоқ','Не определён · нет чеков продаж'):value.average_sale_receipt_kzt+' ₸'],
 ];
 return <dl className="cash-values">{fields.map(([label,text])=><div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>;
}
