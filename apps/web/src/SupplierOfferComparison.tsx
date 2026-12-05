import {useMemo,useState} from 'react';
import {compareSupplierOffers,type SupplierComparisonRow} from './compareSupplierOffers';
import {catalogSourceKnown,importDecimal,manualCatalogAllowed} from './manualImport';
import {TableScroll,type Context,type Row} from './shared';
import {useSupplierCatalogs} from './useSupplierCatalogs';
import SupplierOfferPriceHistory,{type OfferHistoryPair} from './SupplierOfferPriceHistory';
import {verifiedPriceRow} from './supplierOfferPriceBasis';
import './supplier-offer-comparison.css';

export default function SupplierOfferComparison({context:c}:{context:Context}){
 const [open,setOpen]=useState(false);
 if(!['admin','manager','analyst'].includes(c.user?.role))return null;
 return <details className="panel reservation-card supplier-comparison" data-testid="supplier-offer-comparison" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{c.lang==='kk'?'Қажетті мөлшерге ұсыныстарды салыстыру':'Сравнить предложения для нужного количества'}</summary>
  {open&&<Comparison key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.data_origin,c.dataContext?.usage_mode,c.dataContext?.source])} c={c}/>}
 </details>;
}

function Comparison({c}:{c:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,dc=c.dataContext;
 const verified=Boolean(c.branch&&catalogSourceKnown(c));
 const {catalog,failed,retry}=useSupplierCatalogs(c,verified);
 const [selected,setSelected]=useState({id:'',unit:''}),[quantity,setQuantity]=useState('');
 const [history,setHistory]=useState<{pair:OfferHistoryPair;catalogKey:string;opener:HTMLElement}|null>(null);
 const ingredient=catalog?.ingredients.find(i=>i.ingredient_id===selected.id);
 const unit=ingredient?.unit,known=Boolean(ingredient&&unit===selected.unit);
 const value=importDecimal(quantity.trim()),positive=value!==null&&/[1-9]/.test(value);
 const result=useMemo(()=>known&&positive&&catalog?compareSupplierOffers(ingredient!,quantity.trim(),catalog.suppliers):null,
  [catalog,ingredient,known,positive,quantity]);
 const withoutQuantity=useMemo(()=>{
  if(!known||quantity.trim()||!catalog)return [];
  return catalog.suppliers.flatMap(s=>{
   const offers=s.offers.filter((r:Row)=>r.ingredient_id===selected.id);
   if(offers.length!==1||'unit' in offers[0]&&offers[0].unit!==unit)return [];
   const terms=verifiedPriceRow(offers[0],s.supplier_id,selected.id,ingredient!.data_origin);
   return terms?[{id:s.supplier_id as string,name:s.supplier_name as string,price:terms.unit_cost_kzt}]:[];
  });
 },[known,quantity,catalog,ingredient,selected.id,unit]);
 if(!verified||!c.online||failed)return <div className="alert warning" role="status"><p>{!c.online?
  w('Анықтамалықтарды тексеру үшін желіге қосылыңыз.','Для сверки справочников подключитесь к сети.'):
  !verified?w('Бөлімше мен деректер көзі расталмады.','Филиал и источник данных не подтверждены.'):
  w('Ұсыныстардың толық тізімін тексеру мүмкін болмады.','Не удалось проверить полный список предложений.')}</p>
  {c.online&&verified&&<button type="button" className="text-button" onClick={retry}>{w('Қайталау','Повторить загрузку')}</button>}</div>;
 if(!catalog)return <p role="status">{c.t('loading')}</p>;
 let checked=catalog.checkedAt+' (UTC)';
 if(dc?.timezone)try{checked=new Date(catalog.checkedAt).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:dc.timezone})+' ('+dc.timezone+')'}catch{/* ISO time remains available for older branch settings. */}
 const context=<div className="supplier-comparison-meta"><p className="muted">{(c.branchName||c.branch)+' · '+dc!.data_origin+' / '+dc!.usage_mode}<br/>
  {w('Ұсыныстар жүктелді','Предложения загружены')} · <time dateTime={catalog.checkedAt}>{checked}</time></p>
  <button type="button" className="text-button" onClick={retry}>{w('Ұсыныстарды жаңарту','Обновить предложения')}</button></div>;
 if(!catalog.suppliers.length||!catalog.ingredients.length)return <>{context}<p role="status">
  {w('Салыстыру үшін сақталған ингредиенттер мен жеткізушілер керек.','Для сравнения нужны сохранённые ингредиенты и поставщики.')}</p></>;
 const opened=history&&history.catalogKey===catalog.key&&history.pair.ingredientId===selected.id?history:null;
 function openHistory(id:string,name:string,price:string,opener:HTMLElement){
  if(!catalog||!ingredient||!known)return;
  setHistory({catalogKey:catalog.key,opener,pair:{supplierId:id,supplierName:name,price,ingredientId:selected.id,ingredientName:ingredient.ingredient_name,unit}});
 }
 function closeHistory(){
  setHistory(null);
  if(opened?.opener.isConnected)opened.opener.focus();
 }
 function status(row:SupplierComparisonRow){
  if(row.status==='eligible')return w('Толық мөлшер · мерзімі 0 күн','Полное количество · срок 0 дней');
  return row.reasons.map(reason=>({
   lead_time:w('Жеткізу мерзімі, күн','Срок поставки, дней')+' · '+row.lead_time_days,
   no_packs:w('Қолжетімді қаптама жоқ','Нет доступных упаковок'),
   max_packs:w('Қаптама шегі жеткіліксіз','Не хватает лимита упаковок'),
   invalid_terms:w('Ұсыныс шарттары расталмады','Условия предложения не подтверждены'),
  })[reason]).join(' · ');
 }
 return <>
  {context}
  <p>{w('Ингредиентті таңдаңыз. Қаптамалар құнын салыстыру үшін қажет мөлшерді енгізіңіз немесе баға тарихын көру үшін жеткізушіні таңдаңыз. Қойма қалдығы, бюджет және жеткізушіде тауардың бар-жоғы бөлек тексеріледі.',
   'Выберите ингредиент. Для сравнения стоимости упаковок введите нужное количество. Для просмотра истории цены выберите поставщика. Остатки, бюджет и наличие у поставщика проверяются отдельно.')}</p>
  <div className="menu-entry-fields">
   <label>{w('Ингредиент','Ингредиент')}<select aria-label={w('Ингредиент','Ингредиент')} value={ingredient?selected.id:''} onChange={e=>{
    const item=catalog.ingredients.find(i=>i.ingredient_id===e.target.value);setSelected({id:item?.ingredient_id??'',unit:item?.unit??''});setQuantity('');setHistory(null);
   }}><option value="">{w('Ингредиентті таңдаңыз','Выберите ингредиент')}</option>
    {catalog.ingredients.map(i=><option key={i.ingredient_id} value={i.ingredient_id}>{i.ingredient_name} · {i.ingredient_id} · {i.unit}</option>)}</select></label>
   <label>{w('Сатып алуға қажет','Нужно купить')+(known?', '+unit:'')}<input value={quantity} inputMode="decimal" maxLength={32} autoComplete="off"
    disabled={!known} aria-invalid={Boolean(quantity)&&!positive} onChange={e=>setQuantity(e.target.value)}/></label>
  </div>
  {withoutQuantity.length>0&&<label>{w('Жеткізушінің баға тарихы','История цены у поставщика')}
   <select aria-label={w('Жеткізушінің баға тарихы','История цены у поставщика')} value={opened?.pair.supplierId||''} onChange={e=>{
    const s=withoutQuantity.find(entry=>entry.id===e.target.value);
    if(s)openHistory(s.id,s.name,s.price,e.currentTarget);else setHistory(null);
   }}><option value="">{w('Жеткізушіні таңдаңыз','Выберите поставщика')}</option>
    {withoutQuantity.map(s=><option key={s.id} value={s.id}>{s.name} · {s.id}</option>)}</select></label>}
  {ingredient&&!known&&<p role="status">{w('Өлшем бірлігі өзгерді. Ингредиентті қайта таңдаңыз.','Единица учёта изменилась. Выберите ингредиент заново.')}</p>}
  {known&&quantity&&!positive&&<p role="status">{w('Нөлден үлкен, 1 000 000 000 000-нан аспайтын мөлшерді енгізіңіз. Үтірден кейін 9 таңбаға дейін.',
   'Введите положительное количество до 1 000 000 000 000, до 9 знаков после запятой.')}</p>}
  {known&&positive&&(result===null?<p className="alert warning" role="status">{w('Анықтамалықтар сәйкес келмеді. Ұсыныстарды қайта тексеріңіз.','Справочники не согласованы. Перепроверьте предложения.')}</p>:
   !result.length?<p role="status">{w('Бұл ингредиентке сақталған ұсыныс жоқ.','Для этого ингредиента нет сохранённых предложений.')}</p>:<>
    <p>{w('Толық мөлшерге және нөл күндік мерзімге сай','Полное количество при сроке 0 дней')} · {result.filter(r=>r.status==='eligible').length} / {result.length}.
     {' '}{w('Олар қаптамалардың толық құны бойынша реттелді.','Такие предложения отсортированы по полной стоимости упаковок.')}</p>
    <TableScroll t={c.t} ariaLabel={w('Сақталған ұсыныстар бойынша есеп','Расчёт по сохранённым предложениям')}><table className="kitchen-table">
     <thead><tr>{[w('Жеткізуші','Поставщик'),w('Ұсыныс шарттары','Условия предложения'),w('Қаптама саны','Упаковок'),w('Көлем','Количество'),
      w('Толық құны','Полная стоимость'),w('Жеткізу','Поставка')].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
     <tbody>{result.map(r=>{
      const edit=manualCatalogAllowed(c)&&r.status!=='unverified'?'/imports?'+new URLSearchParams({kind:'supplier_offers',mode:'correction',
       entry:'supplier-price',supplier_id:r.supplier_id,ingredient_id:selected.id,price_branch:c.branch}):null;
      const [whole,fraction]=r.total_cost_kzt?.split('.')??[];
      return <tr key={r.supplier_id}>
      <th scope="row">{r.supplier_name}<small className="day-menu-code">{r.supplier_id}</small></th>
      <td>{r.pack_qty===null?'—':r.pack_qty+' '+unit+' / '+w('қапт.','уп.')}{r.unit_cost_kzt!==null&&<small>{r.unit_cost_kzt+' ₸ / '+unit}</small>}
       {r.min_packs!==null&&r.max_packs!==null&&<small>{w('Шек','Лимиты')} · {r.min_packs}–{r.max_packs} {w('қапт.','уп.')}</small>}
       {r.status!=='unverified'&&r.unit_cost_kzt!==null&&<small><button className="text-button" type="button"
        aria-expanded={opened?.pair.supplierId===r.supplier_id} onClick={e=>openHistory(r.supplier_id,r.supplier_name,r.unit_cost_kzt!,e.currentTarget)}>
        {w('Баға тарихы','История цены')}</button></small>}
       {edit&&<small><a href={edit} onClick={e=>{e.preventDefault();c.go(edit)}}>{w('Бағаны жаңарту','Обновить цену')}</a></small>}</td>
      <td>{r.packs??'—'}</td>
      <td>{r.quantity!==null?r.quantity+' '+unit:r.max_qty!==null?w('Шек','Лимит')+' · '+r.max_qty+' '+unit:'—'}
       {r.surplus_qty!==null&&<small>{w('Артығы','Излишек')} · {r.surplus_qty} {unit}</small>}
       {r.shortfall_qty!==null&&r.shortfall_qty!=='0'&&<small>{w('Жетпейді','Не хватает')} · {r.shortfall_qty} {unit}</small>}</td>
      <td><span className={'supplier-comparison-amount'+((r.total_cost_kzt?.length??0)>20?' is-long':'')}>
       {whole!==undefined?<>{whole}{fraction&&<><wbr/>.{fraction}</>}{' ₸'}</>:'—'}</span></td><td>{status(r)}</td>
     </tr>})}</tbody></table></TableScroll>
   </>)}
  {opened&&<SupplierOfferPriceHistory c={c} pair={opened.pair} onClose={closeHistory}/>}
 </>;
}
