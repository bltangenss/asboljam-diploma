import {useMemo,useState} from 'react';
import {date,name,shiftDate,type Lang,type Row} from './shared';
import {parseReceiptTable,receiptFields,receiptHeaders,type ReceiptLine,type ReceiptTableResult} from './stockReceiptTable';
import './stock-receipt-table-input.css';

type Props={lang:Lang;text:string;catalog:Row[];existing:ReceiptLine[];businessDate:string;disabled:boolean;
 onText:(text:string)=>void;onAdd:(lines:ReceiptLine[])=>void};
type Reason=ReceiptTableResult['errors'][number]['reason'];
const diagnostics:Record<Reason,[string,string]>={
 columns:['Бірінші жолға «Баған атаулары» бөліміндегі тақырыптарды бір реттен енгізіңіз.','В первой строке укажите заголовки из раздела «Названия колонок», каждый по одному разу.'],
 shape:['Жолдағы ұяшықтар саны тақырыппен бірдей болуы тиіс.','Количество ячеек должно совпадать с числом заголовков.'],
 ingredient:['Ингредиент кодын осы филиалдың анықтамалығымен салыстырыңыз.','Сверьте код ингредиента со справочником этого филиала.'],
 lot:['Партия коды 1–64 латын әрпінен, цифрдан, дефистен немесе төменгі сызықшадан тұрады.','Для кода партии используйте 1–64 латинские буквы, цифры, дефис или подчёркивание.'],
 unit:['Өлшем бірлігі анықтамалықтағы кг немесе л болуы тиіс.','Укажите килограммы или литры согласно единице ингредиента в справочнике.'],
 date:['Жарамдылық мерзімі кіріс күнінен ерте болмауы тиіс. Күнді КК.АА.ЖЖЖЖ немесе ЖЖЖЖ-АА-КК түрінде енгізіңіз.','Проверьте срок годности. Допустимы ДД.ММ.ГГГГ и ГГГГ-ММ-ДД, начиная с даты прихода.'],
 quantity:['Оң мөлшерді тоғызға дейін ондық таңбамен енгізіңіз.','Укажите положительное количество, до девяти знаков после запятой.'],
 price:['Бағаны теңгемен, үтірден кейін ең көбі екі цифрмен енгізіңіз немесе ұяшықты бос қалдырыңыз.','Укажите цену в тенге с точностью до двух знаков после запятой или оставьте ячейку пустой.'],
 duplicate:['Осы ингредиент пен партия кестеде немесе құжат жолдарында бұрыннан бар.','Этот ингредиент и партия уже есть во вставке или среди введённых строк.'],
 limit:['Бір құжатта 500 жолға дейін, бір кірістіруде 256 КиБ дейін болуы мүмкін.','Лимит документа — 500 строк, лимит текста одной вставки — 256 КиБ.'],
 empty:['Баған атауларымен бірге кемінде бір тауар жолын көшіріңіз.','Скопируйте названия колонок и хотя бы одну строку товара.'],
};

export default function StockReceiptTableInput({lang,text,catalog,existing,businessDate,disabled,onText,onAdd}:Props){
 const kk=lang==='kk',w=(a:string,b:string)=>kk?a:b;
 const [open,setOpen]=useState(false),[added,setAdded]=useState(0);
 const units=useMemo(()=>new Map<string,string>(catalog.map(item=>[item.ingredient_id,item.unit])),[catalog]);
 const dateOK=Boolean(businessDate)&&shiftDate(businessDate,0)===businessDate;
 const result=useMemo(()=>text.length&&dateOK?parseReceiptTable(text,units,existing,businessDate):null,[text,units,existing,businessDate,dateOK]);
 const valid=!!result&&result.errorCount===0&&result.lines.length>0;
 const headers=receiptFields.map(field=>receiptHeaders[field][kk?0:1]);
 function cancel(){if(disabled)return;onText('');setAdded(0);setOpen(false)}
 function add(){
  if(disabled||!valid)return;
  onAdd(result.lines);setAdded(result.lines.length);setOpen(false);
 }
 return <section className="stock-receipt-paste" data-testid="stock-receipt-paste">
  <details open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
   <summary>{w('Excel кестесін кірістіру','Вставить таблицу из Excel')}</summary>
   <p>{w('Excel-де тақырыптар мен тауар жолдарын бірге көшіріп, осында қойыңыз. Кодтардың бастапқы нөлдерін сақтаңыз.','Скопируйте из Excel заголовки вместе со строками товаров. Сохраните начальные нули в кодах.')}</p>
   <details><summary>{w('Баған атаулары','Названия колонок')}</summary>
    <p>{w('Бағандардың орнын ауыстыруға болады. Соңғы баған — бір килограммның немесе литрдің бағасы. Баға белгісіз болса, оны бос қалдырыңыз немесе бағанды қоспаңыз.','Колонки можно переставлять. Последняя колонка в образце — цена за один килограмм или литр. Если цена неизвестна, оставьте ячейку пустой или уберите эту колонку.')}</p>
    <textarea readOnly rows={2} className="stock-receipt-headers" aria-label={w('Excel кестесіне арналған тақырыптар','Заголовки для Excel')} value={headers.join('\t')} onFocus={e=>e.target.select()}/>
   </details>
   <label>{w('Excel-дегі жүкқұжат жолдары','Строки накладной из Excel')}
    <textarea rows={5} spellCheck={false} value={text} disabled={disabled} placeholder={headers.slice(0,5).join('\t')}
     onChange={event=>{setAdded(0);onText(event.target.value)}}/>
   </label>
   {text&&!dateOK&&<p className="alert warning" role="status">{w('Жолдарды тексеру үшін кіріс күнін енгізіңіз.','Укажите дату прихода, чтобы проверить строки.')}</p>}
   {result&&result.errorCount>0&&<div className="alert warning" role="alert">
    <strong>{w('Кестедегі қате саны','Ошибок в таблице')} — {result.errorCount}.</strong>
    <ul>{result.errors.map((err,i)=><li key={i}>{w('Жол','Строка')} {err.row} · {diagnostics[err.reason][kk?0:1]}</li>)}</ul>
    {result.errorCount>result.errors.length&&<p>{w('Алғашқы қателер көрсетілді. Мәтінді түзеткеннен кейін есеп толық жаңарады.','Показаны первые ошибки. Исправьте текст для повторного подсчёта.')}</p>}
   </div>}
   {valid&&<div data-testid="stock-paste-checked"><p role="status">{w('Тексерілген жолдар','Проверено строк')} — {result.lines.length}.</p>
    <div className="stock-table" tabIndex={0} role="region" aria-label={w('Кірістірілетін жолдар','Строки для добавления')}><table><thead><tr>{(['ingredient_id','lot_id','expiry_date','quantity','unit','unit_cost_kzt'] as const).map(field=><th scope="col" key={field}>{receiptHeaders[field][kk?0:1]}</th>)}</tr></thead>
     <tbody>{result.lines.slice(0,5).map(row=><tr key={JSON.stringify([row.ingredient_id,row.lot_id])}><th scope="row">{row.ingredient_id}<small className="stock-price-lot">{name(catalog.find(v=>v.ingredient_id===row.ingredient_id)?.ingredient_name||'')}</small></th><td>{row.lot_id}</td><td>{date(row.expiry_date)}</td><td>{row.quantity}</td><td>{row.unit}</td><td>{row.unit_cost_kzt??w('Көрсетілмеген','Не указана')}</td></tr>)}</tbody></table></div>
    {result.lines.length>5&&<p>{w('Алғашқы 5 жол көрсетілді. Қосылғаннан кейін барлық жолды құжатта өңдеуге болады.','Показаны первые 5 строк. После добавления все строки доступны для редактирования в документе.')}</p>}
   </div>}
   <div className="stock-actions"><button type="button" className="button secondary" disabled={disabled||!valid} onClick={add}>{w('Жолдарды жобаға қосу','Добавить строки в черновик')}</button>
    <button type="button" className="text-button" disabled={disabled} onClick={cancel}>{w('Кірістіруден бас тарту','Отменить вставку')}</button></div>
  </details>
  {text.length>0&&<p role="status" className="stock-help">{w('Кірістірілген мәтін әлі жобаға қосылмаған. Құжатты тексеру үшін жолдарды қосыңыз немесе кірістіруден бас тартыңыз. Басқа филиалға өткенде мәтін тазаланады.','Вставленный текст ещё не добавлен в черновик. Добавьте строки или отмените вставку, чтобы проверить документ. При смене филиала текст очищается.')}</p>}
  {!text&&added>0&&<p role="status">{w('Жобаға қосылған жолдар','Добавлено строк в черновик')} — {added}. {w('Құжатты тексермес бұрын мөлшерлерді өзгертуге болады.','Количество можно изменить перед проверкой документа.')}</p>}
 </section>;
}
