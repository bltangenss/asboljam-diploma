import {catalogId,importCount,manualCatalogAllowed,useManualRow,type ManualImportProps} from './manualImport';

const blank=()=>({id:'',name:'',days:''});
export default function SupplierEntry(props:ManualImportProps){
 const {c,disabled,confirmed,onPreview,onNew}=props;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const {row,edit}=useManualRow(blank,props);
 const allowed=manualCatalogAllowed(c),id=row.id.trim(),title=row.name.trim(),days=importCount(row.days);
 const valid=catalogId.test(id)&&!!title&&Array.from(title).length<=255&&days!==null;
 if(c.user?.role!=='admin')return null;
 if(confirmed)return <button type="button" className="button secondary" disabled={disabled||!allowed} onClick={onNew}>{w('Тағы жеткізуші қосу','Добавить ещё поставщика')}</button>;
 function preview(){
  if(!valid||!allowed||!c.online||disabled)return;
  const quoted='"'+title.replaceAll('"','""')+'"';
  void onPreview('supplier_id,supplier_name,lead_time_days,data_origin\n'+[id,quoted,days,c.dataContext!.data_origin].join(',')+'\n');
 }
 return <section className="menu-entry" aria-label={w('Жеткізушіні қолмен енгізу','Ручной ввод поставщика')}>
  <p>{w('Жеткізуші ұйым бөлімшелеріне ортақ. Сақтаған соң ингредиенттерге оның ұсыныстарын қосуға болады.',
   'Поставщик будет доступен филиалам организации. После сохранения можно добавить его предложения по ингредиентам.')}</p>
  <fieldset className="menu-entry-row" disabled={disabled||!allowed}><legend>{w('Жеткізуші картасы','Карточка поставщика')}</legend>
   <div className="menu-entry-fields">
    <label>{w('Жеткізушінің коды','Код поставщика')}<input autoComplete="off" maxLength={64} value={row.id}
     aria-invalid={!!id&&!catalogId.test(id)} onChange={e=>edit({id:e.target.value})}/></label>
    <label>{w('Жеткізушінің атауы','Название поставщика')}<input autoComplete="off" maxLength={255} value={row.name} onChange={e=>edit({name:e.target.value})}/></label>
    <label>{w('Әдеттегі жеткізу мерзімі, күн','Срок поставки по умолчанию, дней')}<input autoComplete="off" inputMode="numeric" maxLength={32} value={row.days}
     aria-invalid={!!row.days&&days===null} onChange={e=>edit({days:e.target.value})}/></label>
   </div>
   {id&&!catalogId.test(id)&&<p role="status">{w('Кодқа латын әріптері, цифрлар, дефис пен төменгі сызық жарайды.','Для кода подходят латинские буквы, цифры, дефис и нижнее подчёркивание.')}</p>}
   {row.days&&days===null&&<p role="status">{w('Мерзімді 0 мен 1 000 000 000 аралығындағы бүтін күнмен енгізіңіз.','Укажите целое число дней от 0 до 1 000 000 000.')}</p>}
  </fieldset>
  {!allowed&&<p className="alert warning" role="status">{w('Деректер көзі немесе режимі расталмады.','Источник данных или режим не подтверждены.')}</p>}
  <div className="import-actions"><button type="button" className="button primary" disabled={!valid||!c.online||disabled||!allowed} onClick={preview}>
   {w('Жеткізушіні тексеру','Проверить поставщика')}</button></div>
 </section>;
}
