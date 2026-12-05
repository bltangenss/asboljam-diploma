import {useLayoutEffect,useState} from 'react';
import {api,type Row} from './shared';
import {importCount,importDecimal,manualCatalogAllowed,useManualRow,type ManualImportProps} from './manualImport';
import {supplierCatalog} from './supplierOfferCatalog';
import {packCost} from './supplierPackCost';

const blank=()=>({supplier:'',ingredient:'',unit:'',pack:'',cost:'',min:'',max:'',days:''});
type Catalog={key:string;suppliers:Row[];ingredients:Row[]}|{key:string;failed:true};
export default function SupplierOfferEntry(props:ManualImportProps){
 const {c,disabled,confirmed,onNew,onPreview}=props;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const {row,edit,setRow}=useManualRow(blank,props);
 const [attempt,setAttempt]=useState(0),[response,setResponse]=useState<Catalog|null>(null);
 const allowed=manualCatalogAllowed(c),dc=c.dataContext;
 const scope=JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,dc?.data_origin,dc?.usage_mode,dc?.source,
  c.revision,c.online,allowed,confirmed,attempt]);
 useLayoutEffect(()=>{
  setResponse(null);
  if(!allowed||!c.online||confirmed)return;
  const controller=new AbortController(),session=api.csrf;
  const timer=window.setTimeout(()=>controller.abort(),30000);
  let active=true;
  void Promise.all([supplierCatalog('suppliers',c,controller.signal),supplierCatalog('ingredients',c,controller.signal)])
   .then(([suppliers,ingredients])=>{if(active&&session===api.csrf)setResponse({key:scope,suppliers,ingredients})})
   .catch(()=>{if(active&&session===api.csrf)setResponse({key:scope,failed:true});controller.abort()})
   .finally(()=>window.clearTimeout(timer));
  return ()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[scope]);
 const result=response?.key===scope?response:null;
 const catalog=result&&'suppliers' in result?result:null,failed=result&&'failed' in result;
 const supplier=catalog?.suppliers.find(s=>s.supplier_id===row.supplier),ingredient=catalog?.ingredients.find(i=>i.ingredient_id===row.ingredient);
 const unit=ingredient?.unit,known=Boolean(unit&&unit===row.unit);
 const existing=Boolean(supplier&&ingredient&&supplier.offers.some((offer:Row)=>offer.ingredient_id===row.ingredient));
 const pack=importDecimal(row.pack.trim()),cost=importDecimal(row.cost.trim()),positivePack=pack!==null&&/[1-9]/.test(pack);
 const min=importCount(row.min),max=importCount(row.max),days=importCount(row.days),ordered=min!==null&&max!==null&&Number(min)<=Number(max);
 const valid=Boolean(supplier&&known&&!existing&&positivePack&&cost!==null&&ordered&&days!==null);
 const disabledForm=disabled||!allowed||!c.online;
 if(c.user?.role!=='admin')return null;
 if(confirmed)return <button type="button" className="button secondary" disabled={disabled||!allowed} onClick={()=>{
  onNew();setRow({...blank(),supplier:row.supplier});
 }}>{w('Тағы ұсыныс қосу','Добавить ещё предложение')}</button>;
 function preview(){
  if(!valid||disabledForm)return;
  const fields=['supplier_id','ingredient_id','pack_qty','unit_cost_kzt','min_packs','max_packs','lead_time_days','data_origin'];
  void onPreview(fields.join(',')+'\n'+[row.supplier,row.ingredient,pack,cost,min,max,days,dc!.data_origin].join(',')+'\n');
 }
 return <section className="menu-entry" aria-label={w('Ұсынысты қолмен енгізу','Ручной ввод предложения')}>
  <p>{w('Сақталған жеткізуші мен ингредиентті таңдаңыз. Қаптаманы және осы ұсыныстың жеткізу мерзімін көрсетіңіз.',
   'Выберите сохранённых поставщика и ингредиент. Укажите упаковку и срок поставки по этому предложению.')}</p>
  {!allowed?<p className="alert warning" role="status">{w('Деректер көзі немесе режимі расталмады.','Источник данных или режим не подтверждены.')}</p>:
   !c.online?<p role="status">{w('Анықтамалықтарды тексеру үшін желіге қосылыңыз.','Подключитесь к сети для проверки справочников.')}</p>:
   failed?<div className="alert warning" role="status"><p>{w('Анықтамалықтарды толық тексеру мүмкін болмады.','Не удалось проверить полные справочники.')}</p>
    <button type="button" className="text-button" onClick={()=>setAttempt(v=>v+1)}>{w('Қайталау','Повторить загрузку')}</button></div>:
   !catalog?<p role="status">{c.t('loading')}</p>:
   !catalog.suppliers.length||!catalog.ingredients.length?<div role="status">
    {!catalog.suppliers.length&&<p>{w('Сақталған жеткізуші жоқ.','Сохранённых поставщиков пока нет.')}</p>}
    {!catalog.ingredients.length&&<p>{w('Алдымен ингредиентті және оның өлшем бірлігін сақтаңыз.','Сначала сохраните ингредиент и его единицу учёта.')}</p>}
    <button type="button" className="text-button" onClick={()=>c.go('/data')}>{w('Анықтамалықтарды ашу','Открыть справочники')}</button>
   </div>:null}
  {catalog&&catalog.suppliers.length>0&&catalog.ingredients.length>0&&<fieldset className="menu-entry-row" disabled={disabledForm}>
   <legend>{w('Ұсыныс шарттары','Условия предложения')}</legend>
   <div className="menu-entry-fields">
    <label>{w('Жеткізуші','Поставщик')}<select aria-label={w('Жеткізуші','Поставщик')} value={supplier?row.supplier:''} onChange={e=>edit({...blank(),supplier:e.target.value})}>
     <option value="">{w('Жеткізушіні таңдаңыз','Выберите поставщика')}</option>
     {catalog.suppliers.map(s=><option key={s.supplier_id} value={s.supplier_id}>{s.supplier_name} · {s.supplier_id}</option>)}</select></label>
    <label>{w('Ингредиент','Ингредиент')}<select aria-label={w('Ингредиент','Ингредиент')} value={ingredient?row.ingredient:''} disabled={!supplier} onChange={e=>{
     const next=catalog.ingredients.find(item=>item.ingredient_id===e.target.value);
     edit({...blank(),supplier:row.supplier,ingredient:next?.ingredient_id??'',unit:next?.unit??''});
    }}><option value="">{w('Ингредиентті таңдаңыз','Выберите ингредиент')}</option>
     {catalog.ingredients.map(item=><option key={item.ingredient_id} value={item.ingredient_id}>{item.ingredient_name} · {item.ingredient_id} · {item.unit}</option>)}</select></label>
   </div>
   {supplier&&<p className="muted">{w('Жеткізушінің әдеттегі мерзімі, күн','Обычный срок поставщика, дней')} · {supplier.lead_time_days}</p>}
   {existing&&<p className="alert warning" role="status">{w('Бұл жеткізушінің осы ингредиентке сақталған ұсынысы бар. Басқа жұпты таңдаңыз.',
    'Для этой пары уже сохранено предложение. Выберите другую пару.')}</p>}
   {ingredient&&!known&&<p className="alert warning" role="status">{w('Ингредиенттің өлшем бірлігі өзгерді. Оны қайта таңдаңыз.',
    'Единица ингредиента изменилась. Выберите ингредиент заново.')}</p>}
   {supplier&&known&&!existing&&<>
    <div className="menu-entry-fields">
     <label>{w('Қаптамадағы мөлшер, ','Количество в упаковке, ')+unit}<input inputMode="decimal" autoComplete="off" maxLength={32} value={row.pack}
      aria-invalid={!!row.pack&&!positivePack} onChange={e=>edit({pack:e.target.value})}/></label>
     <label>{w('1 '+unit+' бағасы, ₸','Цена за 1 '+unit+', ₸')}<input inputMode="decimal" autoComplete="off" maxLength={32} value={row.cost}
      aria-invalid={!!row.cost&&cost===null} onChange={e=>edit({cost:e.target.value})}/></label>
     <label>{w('Қаптаманың ең аз саны','Минимум упаковок')}<input inputMode="numeric" autoComplete="off" maxLength={32} value={row.min}
      aria-invalid={!!row.min&&min===null} onChange={e=>edit({min:e.target.value})}/></label>
     <label>{w('Қаптаманың ең көп саны','Максимум упаковок')}<input inputMode="numeric" autoComplete="off" maxLength={32} value={row.max}
      aria-invalid={!!row.max&&(max===null||min!==null&&!ordered)} onChange={e=>edit({max:e.target.value})}/></label>
     <label>{w('Ұсыныс бойынша мерзім, күн','Срок по предложению, дней')}<input inputMode="numeric" autoComplete="off" maxLength={32} value={row.days}
      aria-invalid={!!row.days&&days===null} onChange={e=>edit({days:e.target.value})}/></label>
    </div>
    <p>{w('Бір қаптаманың құны','Стоимость одной упаковки')} · <output data-testid="supplier-pack-cost">{positivePack&&cost!==null?packCost(pack,cost):'—'}</output></p>
    {!!row.pack&&!positivePack&&<p role="status">{w('Қаптаманың мөлшері нөлден үлкен болуы керек.','Количество в упаковке должно быть больше нуля.')}</p>}
    {!!row.cost&&cost===null&&<p role="status">{w('Бірлік бағасын 0 мен 1 000 000 000 000 аралығында, үтірден кейін 9 таңбаға дейін енгізіңіз.',
     'Укажите цену за единицу от 0 до 1 000 000 000 000, до 9 знаков после запятой.')}</p>}
    {min!==null&&max!==null&&!ordered&&<p role="status">{w('Ең көп қаптама саны ең азынан кем болмауы керек.','Максимум упаковок должен быть не меньше минимума.')}</p>}
    {((row.min&&min===null)||(row.max&&max===null)||(row.days&&days===null))&&<p role="status">{w('Қаптама саны мен мерзімді 0 мен 1 000 000 000 аралығындағы бүтін санмен енгізіңіз.',
     'Количество упаковок и срок укажите целыми числами от 0 до 1 000 000 000.')}</p>}
   </>}
  </fieldset>}
  <div className="import-actions"><button type="button" className="button primary" disabled={!valid||disabledForm} onClick={preview}>{w('Ұсынысты тексеру','Проверить предложение')}</button></div>
 </section>;
}
