import {type Lang,type Row,date,shiftDate} from './shared';

export const platformFields=[
 ['sales_after_discounts_kzt','Жеңілдіктерден кейінгі сатылым','Продажи после скидок','Қайтарымдар әлі шегерілмеген.','До вычета возвратов.'],
 ['refunds_kzt','Қайтарымдар','Возвраты','Есептегі қайтарым сомасы, оң сан.','Сумма возвратов в отчёте, положительным числом.'],
 ['commission_kzt','Платформа комиссиясы','Комиссия площадки','Платформаның өз комиссиясы.','Комиссия самой площадки.'],
 ['other_withholdings_kzt','Өзге ұсталымдар','Другие удержания','Мұнда комиссия мен қайтарымды қайта қоспаңыз.','Удержания помимо комиссии и возвратов.'],
 ['compensation_kzt','Платформа өтемақысы','Компенсация площадки','Сатылымға кірмеген бөлек өтемақы жолы.','Отдельная строка компенсации, которая ещё не вошла в продажи.'],
] as const;
export type AmountKey=typeof platformFields[number][0];
export type Transfer={amount_kzt:string;transfer_date:string;bank_reference:string};
export const wFor=(lang:Lang)=>(kk:string,ru:string)=>lang==='kk'?kk:ru;
export function cents(value:unknown,signed=false,maxInteger=12){
 if(typeof value!=='string')return null;
 const match=/^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(value);
 if(!match||match[2].length>maxInteger||(!signed&&match[1]))return null;
 const minor=BigInt(match[2])*100n+BigInt((match[3]||'').padEnd(2,'0'));
 return match[1]?-minor:minor;
}
export function decimal(value:bigint){
 const abs=value<0n?-value:value;
 return (value<0n?'-':'')+(abs/100n).toString()+'.'+(abs%100n).toString().padStart(2,'0');
}
export function expectedPayout(values:Partial<Record<AmountKey,string>>){
 const amounts=platformFields.map(([key])=>cents(values[key]));
 if(amounts.some(n=>n===null))return null;
 const [sales,refunds,commission,other,compensation]=amounts as bigint[];
 return sales-refunds-commission-other+compensation;
}
export const validDay=(day:unknown):day is string=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&shiftDate(day,0)===day;
export const validRef=(ref:string)=>/^[\p{L}\p{N} ._\/+#:№-]{1,80}$/u.test(ref.trim())&&ref.trim().length>0;
export function validDocument(doc:Row|null,branch:string){
 if(!doc||doc.branch_id!==branch||typeof doc.id!=='string'||!Number.isSafeInteger(doc.version)||doc.version<1||!doc.channel_code||!doc.report_reference||!validDay(doc.period_start)||!validDay(doc.period_end)||doc.period_end<doc.period_start||doc.currency!=='KZT')return false;
 if(doc.status==='voided')return doc.report===null;
 const r=doc.report;
 if(doc.status!=='reported'||!r||r.complete!==true||!Array.isArray(r.bank_transfers))return false;
 const expected=expectedPayout(r);
 if(expected===null||cents(r.expected_payout_kzt,true,18)!==expected)return false;
 if(r.bank_match==='unmatched')return !r.bank_transfers.length&&r.match_status==='awaiting_transfer'&&r.actual_transfer_kzt===null&&r.discrepancy_kzt===null;
 if(r.bank_match!=='exclusive_complete'||!r.bank_transfers.length||r.bank_transfers.length>50)return false;
 const values=r.bank_transfers.map((t:Transfer)=>t&&validDay(t.transfer_date)&&typeof t.bank_reference==='string'&&t.bank_reference.trim()?cents(t.amount_kzt,true):null);
 if(values.some((value:bigint|null)=>value===null))return false;
 const actual=values.reduce((sum:bigint,n:bigint)=>sum+n,0n);
 return cents(r.actual_transfer_kzt,true,18)===actual&&cents(r.discrepancy_kzt,true,18)===actual-expected&&r.match_status===(actual===expected?'matched':'difference');
}
export function statusLabel(doc:Row,lang:Lang){
 const w=wFor(lang);if(doc.status==='voided')return w('Күші жойылды','Аннулирован');
 switch(doc.report?.match_status){
 case 'awaiting_transfer':return w('Банкпен салыстыруды күтуде','Ожидает сверки с банком');
 case 'difference':return w('Айырма бар','Есть расхождение');
 case 'matched':return w('Сомалар сәйкес','Суммы совпали');
 default:return w('Белгісіз','Неизвестно');
 }
}
export function PlatformSettlementValues({doc,lang}:{doc:Row;lang:Lang}){
 const w=wFor(lang),report=doc.report;
 if(doc.status==='voided')return <p>{w('Бұл нұсқадағы есептің күші жойылды.','В этой версии отчёт аннулирован.')}</p>;
 if(!report)return <p>{w('Есеп сомалары белгісіз.','Суммы отчёта неизвестны.')}</p>;
 const money=(v:unknown)=>typeof v==='string'?v+' ₸':'—';
 return <>
  <p><strong>{statusLabel(doc,lang)}</strong></p>
  <dl className="cash-values" data-testid="settlement-outcomes">
   <div><dt>{w('Есеп бойынша төленуі тиіс','К выплате по отчёту')}</dt><dd>{money(report.expected_payout_kzt)}</dd></div>
   <div><dt>{w('Расталған банк аударымдары','Подтверждено банком')}</dt><dd>{report.actual_transfer_kzt==null?w('Әлі салыстырылмаған','Ещё не сверено'):money(report.actual_transfer_kzt)}</dd></div>
   <div><dt>{w('Банк пен есеп айырмасы','Разница между банком и отчётом')}</dt><dd>{money(report.discrepancy_kzt)}</dd></div>
  </dl>
  <details><summary>{w('Есептің жолдары мен аударымдары','Строки отчёта и банковские переводы')}</summary>
   <dl className="cash-values">{platformFields.map(([field,kk,ru])=><div key={field}><dt>{w(kk,ru)}</dt><dd>{money(report[field])}</dd></div>)}</dl>
   {report.bank_match==='exclusive_complete'?<ul>{report.bank_transfers.map((r:Transfer)=><li key={r.bank_reference}>{date(r.transfer_date)} · {r.bank_reference} · {money(r.amount_kzt)}</li>)}</ul>:<p>{w('Осы есепке тиесілі барлық аударымдар расталмаған.','Полный список переводов, относящихся к этому отчёту, ещё не подтверждён.')}</p>}
  </details>
 </>;
}
