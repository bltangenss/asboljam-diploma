import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {api,name,type Context,type Row} from './shared';
import './stock-count-entry.css';

export type StockCountControl={dirty:()=>boolean;discard:()=>void;saved:()=>void};
type Entry={key:string;ingredient:string;lot:string;expiry:string;quantity:string};
type Props={c:Context;disabled:boolean;confirmed:boolean;onInvalidate:()=>void;onPreview:(csv:string)=>Promise<void>;onControl:(control:StockCountControl)=>void;onNew:()=>void};
const empty=():Entry=>({key:crypto.randomUUID(),ingredient:'',lot:'',expiry:'',quantity:''});
const identifier=/^[A-Za-z0-9_-]{1,64}$/;
function validDate(value:string){const stamp=Date.parse(value+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value}
function decimal(value:string){
 if(!/^\d+(?:[.,]\d{1,9})?$/.test(value)||value.length>32)return null;
 const canonical=value.replace(',','.'),[whole,fraction='']=canonical.split('.'),digits=whole.replace(/^0+(?=\d)/,'');
 if(digits.length>13||digits.length===13&&(digits>'1000000000000'||digits==='1000000000000'&&/[1-9]/.test(fraction)))return null;
 return canonical;
}

/** In-memory measured count. Only the parent owns canonical preview/commit/recovery. */
export default function StockCountEntry({c,disabled,confirmed,onInvalidate,onPreview,onControl,onNew}:Props){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const real=c.dataContext?.data_origin==='REAL',maximum=real?c.dataContext?.business_date||'':'2026-01-01';
 const [day,setDay]=useState(maximum),[rows,setRows]=useState<Entry[]>(()=>[empty()]),[ack,setAck]=useState(false);
 const [catalog,setCatalog]=useState<Row[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(false),[revision,reload]=useState(0);
 const dirty=useRef(false),callbacks=useRef({onControl,onInvalidate});callbacks.current={onControl,onInvalidate};
 const reset=()=>{dirty.current=false;setRows([empty()]);setAck(false);setDay(maximum)};
 const resetLatest=useRef(reset);resetLatest.current=reset;
 useLayoutEffect(()=>{callbacks.current.onControl({dirty:()=>dirty.current,discard:()=>resetLatest.current(),saved:()=>{dirty.current=false}});return()=>callbacks.current.onControl({dirty:()=>false,discard:()=>{},saved:()=>{}})},[]);
 useEffect(()=>{
  let active=true;const controller=new AbortController(),session=api.csrf;setLoading(true);setError(false);setCatalog([]);
  void(async()=>{try{
   const all:Row[]=[],ids=new Set<string>(),cursors=new Set<string>();let cursor='0',total:number|undefined;
   for(;;){
    if(cursors.has(cursor))throw new Error('Repeated catalog cursor');cursors.add(cursor);
    const page=await api.request<Row>('/ingredients?limit=200&cursor='+encodeURIComponent(cursor),{signal:controller.signal});
    if(!active||session!==api.csrf)return;
    if(!Number.isSafeInteger(page.total)||page.total<0||page.total>10000||total!==undefined&&total!==page.total||!Array.isArray(page.items))throw new Error('Incomplete catalog');
    total=page.total;
    for(const row of page.items){if(typeof row.ingredient_id!=='string'||!identifier.test(row.ingredient_id)||ids.has(row.ingredient_id)||!['kg','L'].includes(row.unit)||row.data_origin!==c.dataContext?.data_origin)throw new Error('Invalid catalog');ids.add(row.ingredient_id);all.push(row)}
    if(all.length>total!)throw new Error('Changed catalog');
    if(page.next_cursor==null){if(all.length!==total)throw new Error('Incomplete catalog');break}
    if(typeof page.next_cursor!=='string'||!/^\d+$/.test(page.next_cursor)||!page.items.length)throw new Error('Invalid catalog cursor');cursor=page.next_cursor;
   }
   if(active&&session===api.csrf)setCatalog(all);
  }catch{if(active&&session===api.csrf)setError(true)}finally{if(active&&session===api.csrf)setLoading(false)}})();
  return()=>{active=false;controller.abort()};
 },[revision]);
 function changed(){dirty.current=true;setAck(false);callbacks.current.onInvalidate()}
 function edit(key:string,field:keyof Entry,value:string){changed();setRows(previous=>previous.map(row=>row.key===key?{...row,[field]:value}:row))}
 const ingredients=new Map(catalog.map(row=>[row.ingredient_id,row]));
 const duplicate=new Set(rows.map(row=>row.ingredient+'\0'+row.lot)).size!==rows.length;
 const valid=Boolean(c.branch&&validDate(maximum)&&validDate(day)&&day<=maximum&&(real||day===maximum)&&catalog.length&&!loading&&!error&&!duplicate&&rows.every(row=>ingredients.has(row.ingredient)&&identifier.test(row.lot)&&validDate(row.expiry)&&decimal(row.quantity)!==null));
 const locked=disabled||confirmed||!c.online;
 async function preview(){
  if(locked||!valid||!ack)return;
  const header='branch_id,ingredient_id,lot_id,snapshot_date,expiry_date,on_hand_qty,unit,data_origin';
  const csv=[header,...rows.map(row=>[c.branch,row.ingredient,row.lot,day,row.expiry,decimal(row.quantity),ingredients.get(row.ingredient)!.unit,c.dataContext!.data_origin].join(','))].join('\n')+'\n';
  await onPreview(csv);
 }
 return <section className="stock-count-entry" data-testid="stock-count-entry" aria-label={w('Қалдықтарды қолмен санау','Ручной пересчёт остатков')}>
  <h3>{w('Саналған партияларды енгізіңіз','Введите посчитанные партии')}</h3>
  <p>{w('Бұл — таңдалған күннің басындағы қалдық, сол күнгі қозғалыстарға дейін. Күн ортасындағы санақты бастапқы қалдық деп енгізбеңіз.','Это остатки на начало выбранного дня, до движений этого дня. Не записывайте дневной пересчёт как начальный остаток.')}</p>
  <p>{w('Әр партияның нақты санын, кодын және жарамдылық күнін енгізіңіз. Бос сан белгісіз; нөл тек нақты нөлге арналған.','Укажите фактические количество, код и срок годности каждой партии. Пустое количество неизвестно; ноль означает подтверждённое отсутствие остатка.')}</p>
  {confirmed?<div role="status"><p>{w('Қалдықтар сақталды. Расталған нәтиже төменде.','Остатки сохранены. Подтверждённый результат ниже.')}</p><button className="button secondary" onClick={onNew} disabled={disabled}>{w('Жаңа санақ','Новый пересчёт')}</button></div>:<>
   <label>{w('Бастапқы қалдық күні','Дата начального остатка')}<input type="date" value={day} max={maximum} readOnly={!real} disabled={locked} onChange={event=>{changed();setDay(event.target.value)}}/></label>
   {!real&&<p>{w('Оқу сценарийінің күні: 01.01.2026.','Дата учебного сценария: 01.01.2026.')}</p>}
   {loading&&<p role="status">{w('Ингредиенттер жүктеліп жатыр…','Загружаем ингредиенты…')}</p>}
   {error&&<div className="alert danger" role="alert">{w('Толық анықтамалық жүктелмеді. Санақты тексеру бұғатталған.','Полный справочник не загружен. Проверка пересчёта заблокирована.')}<button className="text-button" disabled={locked} onClick={()=>reload(value=>value+1)}>{w('Қайта жүктеу','Загрузить снова')}</button></div>}
   {!loading&&!error&&!catalog.length&&<p role="status">{w('Алдымен әкімші ингредиент анықтамалығын толтыруы керек.','Сначала администратор должен заполнить справочник ингредиентов.')}</p>}
   {rows.map((row,index)=>{const unit=ingredients.get(row.ingredient)?.unit;return <fieldset key={row.key} data-testid="stock-count-row"><legend>{w('Партия','Партия')} {index+1}</legend><div className="stock-count-fields">
    <label>{w('Ингредиент','Ингредиент')}<select value={row.ingredient} disabled={locked||loading||error} onChange={event=>edit(row.key,'ingredient',event.target.value)}><option value="">{w('Таңдаңыз','Выберите')}</option>{catalog.map(item=><option key={item.ingredient_id} value={item.ingredient_id}>{name(item.ingredient_name)||item.ingredient_id} · {item.ingredient_id} · {item.unit}</option>)}</select></label>
    <label>{w('Партия коды','Партия')}<input value={row.lot} maxLength={64} disabled={locked} onChange={event=>edit(row.key,'lot',event.target.value)} autoComplete="off"/></label>
    <label>{w('Жарамдылық күні','Годен до')}<input type="date" value={row.expiry} disabled={locked} onChange={event=>edit(row.key,'expiry',event.target.value)}/></label>
    <label>{w('Саналғаны','Посчитано')}{unit?', '+unit:''}<input type="text" inputMode="decimal" value={row.quantity} maxLength={32} disabled={locked} onChange={event=>edit(row.key,'quantity',event.target.value)} autoComplete="off"/><small>{w('Өлшем бірлігі анықтамалықтан: ','Единица из справочника: ')}{unit||'—'}</small></label>
   </div><button className="text-button" disabled={locked||rows.length===1} onClick={()=>{changed();setRows(previous=>previous.filter(item=>item.key!==row.key))}}>{w('Партияны алып тастау','Удалить партию')}</button></fieldset>})}
   <button className="button secondary" disabled={locked||rows.length>=200} onClick={()=>{changed();setRows(previous=>[...previous,empty()])}}>{w('Партия қосу','Добавить партию')}</button>
   {duplicate&&<p className="alert warning" role="alert">{w('Ингредиент пен партия коды қайталанбауы керек.','Сочетание ингредиента и кода партии не должно повторяться.')}</p>}
   {rows.some(row=>validDate(row.expiry)&&validDate(day)&&row.expiry<day)&&<p className="alert warning">{w('Кейбір партиялардың мерзімі осы күнге дейін өткен. Нақты қалдық сақталады, бірақ сатып алу есебінде пайдалануға жарамсыз.','Некоторые партии просрочены до выбранной даты. Фактический остаток сохранится, но не будет считаться пригодным в расчёте закупки.')}</p>}
   {dirty.current&&!valid&&!loading&&!error&&<p role="status">{w('Әр партияның ингредиентін, кодын, күнін және санын тексеріңіз. Күн болашақта болмауы, сан 0–1 000 000 000 000 аралығында және 9 ондық таңбадан аспауы керек.','Проверьте ингредиент, код партии, даты и количество в каждой строке. Дата остатка не должна быть будущей; количество — от 0 до 1 000 000 000 000, не более 9 знаков после разделителя.')}</p>}
   <p className="muted">{w('Код: латын әрпі, сан, _ немесе -. Сан: нүкте не үтір, ең көбі 9 ондық таңба. Бар партияның мәнін өзгерту үшін түзету режимі қажет.','Код: латинские буквы, цифры, _ или -. Количество: точка или запятая, до 9 знаков после разделителя. Для изменения уже записанной партии нужен режим исправления.')}</p>
   <label className="stock-count-confirm"><input type="checkbox" checked={ack} disabled={locked} onChange={event=>{dirty.current=true;callbacks.current.onInvalidate();setAck(event.target.checked)}}/><span>{w('Растаймын: бұл таңдалған күннің басындағы нақты қалдықтар.','Подтверждаю: это фактические остатки на начало выбранного дня.')}</span></label>
   <button className="button primary" disabled={locked||!valid||!ack} onClick={()=>void preview()}>{w('Санақты тексеру','Проверить пересчёт')}</button>
   <p>{w('Алдымен тексеру нәтижесі көрсетіледі. Сақтау — төмендегі бөлек растаумен.','Сначала появится результат проверки. Сохранение требует отдельного подтверждения ниже.')}</p>
  </>}
 </section>;
}
