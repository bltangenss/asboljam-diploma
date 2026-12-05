import {useCallback,useEffect,useState} from 'react';
import {api,name,type Context,type Row} from './shared';
import {catalogId,importDecimal,useManualRow,type ManualImportProps} from './manualImport';
import {correctionCsv,countCorrectionAllowed,countedDay,countLot,lotPair,lotQuantity,type CountLot} from './stockCountCorrectionBasis';

type Option={lot:CountLot;label:string;key:string};
const maxCountRows=10000,maxChoices=100;
async function loadCountLots(c:Context,day:string,signal:AbortSignal){
 const options:Option[]=[],keys=new Set<string>();
 let total:number|undefined;
 for(;;){
  const cursor=options.length,query=new URLSearchParams({branch_id:c.branch,date_from:day,date_to:day,limit:'200',cursor:String(cursor)});
  const page=await api.request<Row>('/inventory?'+query,{signal});
  if(Number.isSafeInteger(page.total)&&page.total>maxCountRows)throw new RangeError('Count exceeds form limit');
  if(!Array.isArray(page.items)||page.items.length>200||!Number.isSafeInteger(page.total)||page.total<0||
   total!==undefined&&page.total!==total||page.data_origin!==c.dataContext?.data_origin||page.usage_mode!==c.dataContext?.usage_mode)throw new Error('Incomplete count');
  total=page.total;
  for(const r of page.items){
   const lot=countLot(r,c.branch,day,c.dataContext?.data_origin);
   if(!lot)throw new Error('Unverified lot');
   const key=lotPair(lot.ingredient_id,lot.lot_id);
   if(keys.has(key))throw new Error('Duplicate count');
   keys.add(key);options.push({lot,key,label:name(r.ingredient_name||lot.ingredient_id)});
  }
  if(options.length>total!)throw new Error('Count changed');
  if(page.next_cursor===null){if(options.length!==total)throw new Error('Missing lots');return options}
  if(!page.items.length||page.next_cursor!==String(options.length)||options.length>=total!)throw new Error('Invalid count page');
 }
}
export default function StockCountCorrectionEntry(props:ManualImportProps){
 const {c,disabled,confirmed,onPreview,reason=''}=props,w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const q=new URLSearchParams(c.route.split('?')[1]),linked=q.has('count_branch')||q.has('count_date')||q.has('ingredient_id')||q.has('lot_id');
 const linkedDay=q.get('count_date')||'',ingredient=q.get('ingredient_id')||'',lot=q.get('lot_id')||'';
 const linkValid=!linked||q.get('count_branch')===c.branch&&countedDay(c,linkedDay)&&catalogId.test(ingredient)&&catalogId.test(lot);
 const initialDay=linked?linkedDay:c.inventoryDate,initialRow=linked&&linkValid?lotPair(ingredient,lot):'';
 const blank=useCallback(()=>({day:initialDay,choice:initialRow,quantity:'',baseline:'',search:''}),[initialDay,initialRow]);
 const {row,edit}=useManualRow(blank,props),allowed=countCorrectionAllowed(c)&&linkValid,dc=c.dataContext;
 const [attempt,reload]=useState(0),[result,setResult]=useState<{scope:string;session:typeof api.csrf;lots:Option[]|null;tooLarge?:boolean}|null>(null);
 const dayOK=countedDay(c,row.day);
 const session=api.csrf,scope=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,dc?.data_origin,dc?.usage_mode,dc?.source,row.day,c.revision,c.online,allowed,dayOK,confirmed,attempt]);
 useEffect(()=>{
  if(!allowed||!dayOK||!c.online||confirmed)return;
  let active=true;const controller=new AbortController(),timeout=window.setTimeout(()=>controller.abort(),30000);
  void loadCountLots(c,row.day,controller.signal).then(lots=>{if(active)setResult({scope,session,lots:api.csrf===session?lots:null})})
   .catch(e=>{if(active)setResult({scope,session,lots:null,tooLarge:e instanceof RangeError})}).finally(()=>window.clearTimeout(timeout));
  return ()=>{active=false;window.clearTimeout(timeout);controller.abort()};
 },[scope,session]);
 const loaded=result?.scope===scope&&result.session===session?result:null,options=loaded?.lots;
 const selected=options?.find(item=>item.key===row.choice),old=selected?.lot,fingerprint=old?JSON.stringify(old):'';
 const stale=Boolean(row.baseline&&row.baseline!==fingerprint),raw=importDecimal(row.quantity.trim()),next=raw===null?null:lotQuantity(raw);
 const unchanged=old&&next===old.on_hand_qty,locked=disabled||!allowed||!c.online;
 const ready=!locked&&!!old&&!stale&&next!==null&&!unchanged&&reason.trim().length>=3&&reason.trim().length<=1000;
 const search=row.search.trim().toLocaleLowerCase();
 const visible=options?.filter(({label,lot})=>[label,lot.ingredient_id,lot.lot_id].some(value=>value.toLocaleLowerCase().includes(search)))||[];
 const choices=visible.slice(0,maxChoices);
 if(selected&&!choices.some(item=>item.key===selected.key))choices.push(selected);
 const days=Array.isArray(dc?.inventory_dates)?dc.inventory_dates.filter(d=>countedDay(c,d)):[];
 function retry(){edit({quantity:'',baseline:''});reload(n=>n+1)}
 function preview(){
  if(!ready||!old||next===null||api.csrf!==session)return;
  const basis={old,nextQuantity:next};void onPreview(correctionCsv(basis),basis);
 }
 if(!['admin','manager','warehouse'].includes(c.user.role))return null;
 return <section className="menu-entry" data-testid="stock-count-correction" aria-label={w('Саналған партия мөлшерін түзету','Исправление количества партии')}>
  <p>{w('Бастапқы санақта қате жазылған мөлшерді түзетіңіз. Күн ішінде қайта санаған болсаңыз, қоймадағы «Түгендеумен салыстыру» бөлімін пайдаланыңыз.',
   'Исправьте ошибку в записи о количестве на начало дня. Для нового фактического пересчёта откройте на складе «Сверка с пересчётом».')}</p>
  {confirmed?<p role="status">{w('Санақ жолы түзетілді. Қоймада қозғалыс жасалған жоқ.','Количество в срезе исправлено. Складское движение не создавалось.')}</p>:
   !allowed?<p className="alert warning" role="status">{w('Дерек көзін, күнді және бөлімшені растау мүмкін болмады. Қоймада партияны қайта ашыңыз.',
    'Источник, дату или филиал подтвердить не удалось. Откройте партию заново со склада.')}</p>:<>
   <fieldset disabled={locked}>
    <label>{w('Санақ күні','Дата посчитанного среза')}<select value={row.day} onChange={e=>edit({day:e.target.value,choice:'',search:'',quantity:'',baseline:''})}>
     <option value="">{w('Санақ күнін таңдаңыз','Выберите дату среза')}</option>
     {days.map(d=><option key={d} value={d}>{d}</option>)}</select></label>
    {!c.online?<p role="status">{w('Санақты тексеру үшін желіге қосылыңыз.','Для сверки среза подключитесь к сети.')}</p>:
     !dayOK?<p role="status">{w('Осы күнге расталған бастапқы қалдық жоқ.','На выбранную дату подтверждённого среза нет.')}</p>:
     !loaded?<p role="status">{c.t('loading')}</p>:loaded.tooLarge?<p role="alert">{w('Санақта 10 000-нан астам партия бар. Бұл күнді CSV түзету режимінде ашыңыз.',
      'В срезе больше 10 000 партий. Для этой даты используйте исправление через CSV.')}</p>:
     !options?<p role="alert">{w('Санақты толық тексеру мүмкін болмады.','Не удалось проверить все строки среза.')} <button type="button" className="text-button" onClick={retry}>{w('Қайта жүктеу','Повторить загрузку')}</button></p>:
     !options.length?<p role="status">{w('Бұл күнге сақталған партиялар жоқ.','В срезе за эту дату нет сохранённых партий.')}</p>:<>
      <label>{w('Ингредиент немесе партия бойынша іздеу','Поиск по ингредиенту или партии')}<input type="search" value={row.search} maxLength={160}
       onChange={e=>edit({search:e.target.value,choice:'',quantity:'',baseline:''})}/></label>
      <label>{w('Сақталған партия','Сохранённая партия')}<select value={old?row.choice:''} onChange={e=>edit({choice:e.target.value,quantity:'',baseline:''})}>
       <option value="">{w('Партияны таңдаңыз','Выберите партию')}</option>{choices.map(({key,label,lot})=><option key={key} value={key}>{label} · {lot.ingredient_id} · {lot.lot_id} · {lot.unit}</option>)}</select></label>
      {visible.length>maxChoices&&<p role="status">{w('Толық тізімнен іздеу үшін ингредиент атауын немесе партия кодын енгізіңіз.','Уточните название ингредиента или код партии для поиска по всему срезу.')} {choices.length} / {visible.length}</p>}
      {row.choice&&!old&&<p role="alert">{w('Таңдалған партия осы күннің санақ тізімінен табылмады.','Выбранная партия в этом срезе не найдена.')}</p>}
      {old&&<><p>{w('Санақта жазылған мөлшер','В срезе записано')} · <strong>{old.on_hand_qty} {old.unit}</strong> · {w('Жарамдылық күні','Годен до')} {old.expiry_date}</p>
       <label>{w('Түзетілген мөлшер','Исправленное количество')} ({old.unit})<input type="text" inputMode="decimal" autoComplete="off" maxLength={32} value={row.quantity}
        disabled={stale} aria-invalid={!!row.quantity&&next===null} onChange={e=>edit({quantity:e.target.value,baseline:fingerprint})}/></label>
       {row.quantity&&next===null&&<p role="status">{w('0 мен 10¹² аралығындағы мөлшерді, үтірден кейін 9 таңбаға дейін енгізіңіз.','Введите количество от 0 до 10¹² с точностью до девяти знаков после запятой.')}</p>}
       {unchanged&&<p role="status">{w('Бұл мөлшер санақта көрсетілген.','Это количество уже записано в срезе.')}</p>}</>}
      {stale&&<p className="alert warning" role="alert">{w('Партия өзгерді. Дерегін қайта тексеріңіз.','Строка партии изменилась. Проверьте её заново.')}</p>}
      <button type="button" className="text-button" onClick={retry}>{w('Санақты қайта оқу','Перечитать срез')}</button>
     </>}
   </fieldset>
   <p>{w('Бұл түзету журналда жаңа қозғалыс немесе түгендеу негізін жасамайды. Қор көрсеткіші өзгерген жоспарларды қайта тексеріңіз. Бұрын бекітілген құжаттар өз нұсқасын сақтайды.',
    'Исправление меняет исходный срез. Движения и основания журнала сохраняют свою историю. Если срез использовался в расчёте, проверьте актуальность закупки и сверьте журнал. Утверждённые документы сохраняют свою версию.')}</p>
   <button type="button" className="button primary" disabled={!ready} onClick={preview}>{w('Түзетуді тексеру','Проверить исправление количества')}</button>
  </>}
 </section>;
}
