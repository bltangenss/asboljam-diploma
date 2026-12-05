import {useCallback} from 'react';
import {manualCatalogAllowed,useManualRow,catalogId,importDecimal,type ManualImportProps} from './manualImport';
import {useSupplierCatalogs} from './useSupplierCatalogs';
import {priceCsv,verifiedPriceRow} from './supplierOfferPriceBasis';
import {supplierOfferBillionths} from './compareSupplierOffers';
import {receiptAmount} from './receiptDecimals';
import type {Row} from './shared';

export default function SupplierOfferPriceEntry(props:ManualImportProps){
 const {c,disabled,confirmed,reason='',onPreview,onNew}=props;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const query=new URLSearchParams(c.route.split('?')[1]);
 const sid=query.get('supplier_id')||'',iid=query.get('ingredient_id')||'';
 const linked=query.get('price_branch')===c.branch&&catalogId.test(sid)&&catalogId.test(iid);
 const blank=useCallback(()=>({supplier:linked?sid:'',ingredient:linked?iid:'',price:'',baseline:''}),[linked,sid,iid]);
 const {row,edit,setRow}=useManualRow(blank,props);
 const allowed=manualCatalogAllowed(c),{catalog,failed,retry}=useSupplierCatalogs(c,allowed&&!confirmed);
 const supplier=catalog?.suppliers.find(s=>s.supplier_id===row.supplier);
 const offered=new Set<string>((supplier?.offers||[]).map((r:Row)=>r.ingredient_id));
 const ingredient=catalog?.ingredients.find(i=>i.ingredient_id===row.ingredient);
 const matches=supplier?.offers.filter((r:Row)=>r.ingredient_id===row.ingredient);
 const unit=ingredient?.unit,old=ingredient&&matches?.length===1&&(!('unit' in matches[0])||matches[0].unit===unit)?
  verifiedPriceRow(matches[0],row.supplier,row.ingredient,c.dataContext!.data_origin!):null;
 const fingerprint=old?JSON.stringify([unit,old]):'',changed=Boolean(row.baseline&&row.baseline!==fingerprint);
 const entered=importDecimal(row.price.trim()),scaled=entered===null?null:supplierOfferBillionths(entered);
 const locked=disabled||!allowed||!c.online,valid=Boolean(!locked&&old&&!changed&&scaled!==null&&reason.trim().length>=3&&reason.trim().length<=1000);
 if(c.user?.role!=='admin')return null;
 if(confirmed)return <button type="button" className="button secondary" disabled={locked} onClick={()=>{onNew();setRow(blank());retry()}}>
  {w('Басқа бағаны жаңарту','Обновить другую цену')}</button>;
 function refresh(){edit({price:'',baseline:''});retry()}
 function preview(){
  if(!valid||!old||scaled===null)return;
  const basis={old,nextPrice:receiptAmount(scaled)};
  void onPreview(priceCsv(basis),basis);
 }
 return <section className="menu-entry" aria-label={w('Ұсыныс бағасын түзету','Изменение цены предложения')}>
  <p>{w('Сақталған ұсынысты таңдаңыз. Жаңа баға келесі сатып алуларды есептеуде қолданылады.',
   'Выберите сохранённое предложение. Новая цена будет использоваться при следующих расчётах закупки.')}</p>
  {!allowed||!c.online?<p className="alert warning" role="status">{w('Дерек көзі мен желіге қосылымды тексеріңіз.','Проверьте источник данных и подключение к сети.')}</p>:
   failed?<p className="alert warning" role="status">{w('Анықтамалықтарды толық тексеру мүмкін болмады.','Не удалось проверить полные справочники.')} <button type="button" className="text-button" disabled={locked} onClick={refresh}>{w('Қайталау','Повторить загрузку')}</button></p>:
   !catalog?<p role="status">{c.t('loading')}</p>:<>
    <fieldset disabled={locked}><div className="menu-entry-fields">
     <label>{w('Жеткізуші','Поставщик')}<select aria-label={w('Жеткізуші','Поставщик')} value={row.supplier} onChange={e=>edit({supplier:e.target.value,ingredient:'',price:'',baseline:''})}>
      <option value="">{w('Жеткізушіні таңдаңыз','Выберите поставщика')}</option>
      {catalog.suppliers.filter(s=>s.offers.length).map(s=><option key={s.supplier_id} value={s.supplier_id}>{s.supplier_name} · {s.supplier_id}</option>)}</select></label>
     <label>{w('Ингредиент','Ингредиент')}<select aria-label={w('Ингредиент','Ингредиент')} disabled={!supplier} value={row.ingredient} onChange={e=>edit({ingredient:e.target.value,price:'',baseline:''})}>
      <option value="">{w('Ингредиентті таңдаңыз','Выберите ингредиент')}</option>
      {catalog.ingredients.filter(i=>offered.has(i.ingredient_id)).map(i=><option key={i.ingredient_id} value={i.ingredient_id}>{i.ingredient_name} · {i.ingredient_id} · {i.unit}</option>)}</select></label></div>
     {!catalog.suppliers.some(s=>s.offers.length)&&<p role="status">{w('Сақталған ұсыныстар жоқ.','Сохранённых предложений пока нет.')}</p>}
     {row.supplier&&row.ingredient&&!old&&<p className="alert warning" role="status">{w('Осы жұптың ұсынысы мен шарттары расталмады.','Предложение и условия для этой пары не подтверждены.')}</p>}
     {old&&<><p>{w('Қазіргі баға','Текущая цена')} · {old.unit_cost_kzt} ₸ / {unit}</p>
      <p>{w('Қаптама','Упаковка')} · {old.pack_qty} {unit} · {w('Қаптама саны','Количество упаковок')} {old.min_packs}–{old.max_packs} · {w('Жеткізу мерзімі, күн','Срок поставки, дней')} · {old.lead_time_days}</p>
      <label>{w('Жаңа баға','Новая цена')} (₸ / {unit})<input inputMode="decimal" autoComplete="off" maxLength={32} value={row.price}
       aria-invalid={!!row.price&&scaled===null} disabled={changed} onChange={e=>edit({price:e.target.value,baseline:fingerprint})}/></label>
      {!!row.price&&scaled===null&&<p role="status">{w('0 мен 1 000 000 000 000 аралығындағы бағаны, үтірден кейін 9 таңбаға дейін енгізіңіз.',
       'Введите цену от 0 до 1 000 000 000 000, до 9 знаков после запятой.')}</p>}</>}
     {changed&&<p className="alert warning" role="status">{w('Ұсыныс өзгерді. Оны қайта жүктеп, жаңа бағаны тексеріңіз.','Условия предложения изменились. Обновите предложение и проверьте цену заново.')}</p>}
     <button type="button" className="text-button" onClick={refresh}>{w('Ұсынысты қайта жүктеу','Обновить предложение')}</button>
    </fieldset></>}
  <button type="button" className="button primary" disabled={!valid} onClick={preview}>{w('Баға өзгерісін тексеру','Проверить изменение цены')}</button>
 </section>;
}
