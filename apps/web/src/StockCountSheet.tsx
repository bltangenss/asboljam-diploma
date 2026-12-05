import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Printer} from 'lucide-react';
import {ApiError} from '../../../packages/api-client';
import {api,date,name,type Context,type Lang,type Row} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {acquirePrintSlot,releasePrintSlot} from './printSlot';
import {BRAND} from './Logo';
import {stockWords} from './stockCopy';
import './production-print.css';
import './stock-count-sheet.css';

type Lot={ingredient_id:string;ingredient_name:string;lot_id:string;expiry_date:string;unit:'kg'|'L'};
type Paper={branch:string;branchName:string;basis:string;origin:string;usage:string;sourceLabel:string|null;lang:Lang;lots:Lot[]};
type Notice='empty'|'unverified'|'large'|'forbidden'|'failed'|'occupied';
const idPattern=/^[A-Za-z0-9_-]{1,64}$/;
function validDate(value:unknown):value is string{
 if(typeof value!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const stamp=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
}
function checkedLots(data:Row,c:Context):Lot[]|null{
 const ctx=data.public_context,seen=new Set<string>(),lots:Lot[]=[];
 if(data.branch_id!==c.branch||data.snapshot_date!==c.inventoryDate||!ctx||ctx.branch_id!==c.branch||
    ctx.organization_id!==c.user.organization_id||!matchesWorkspaceSource(ctx,c)||!Array.isArray(data.items)||
    data.total!==data.items.length||data.total>1000)return null;
 for(const raw of data.items){
  if(!raw||typeof raw.ingredient_id!=='string'||!idPattern.test(raw.ingredient_id)||typeof raw.lot_id!=='string'||!idPattern.test(raw.lot_id)||
    typeof raw.ingredient_name!=='string'||!raw.ingredient_name.trim()||!validDate(raw.expiry_date)||!['kg','L'].includes(raw.unit))return null;
  const key=JSON.stringify([raw.ingredient_id,raw.lot_id]);
  if(seen.has(key))return null;
  seen.add(key);
  lots.push({ingredient_id:raw.ingredient_id,ingredient_name:raw.ingredient_name,lot_id:raw.lot_id,expiry_date:raw.expiry_date,unit:raw.unit});
 }
 return lots;
}
const notices:Record<Notice,[string,string]>={
 empty:['Таңдалған күннің кесіндісінде партиялар жоқ.','В срезе за выбранную дату нет записанных партий.'],
 unverified:stockWords.STOCK_COUNT_SHEET_UNVERIFIED,
 large:stockWords.STOCK_COUNT_SHEET_TOO_LARGE,
 forbidden:['Осы бөлімшенің қалдығын көруге рұқсат жоқ.','Нет доступа к остаткам этого филиала.'],
 failed:['Парақты дайындау мүмкін болмады. Қайталап көріңіз.','Не удалось подготовить лист. Попробуйте ещё раз.'],
 occupied:['Алдыңғы баспа терезесін жабыңыз.','Закройте предыдущее окно печати.'],
};

export default function StockCountSheet({context:c}:{context:Context}){
 const scope=JSON.stringify([c.user.id,c.user.organization_id,c.user.role,c.branch,c.inventoryDate,c.dataContext?.source,
  c.dataContext?.data_origin,c.dataContext?.usage_mode,c.revision,c.online,api.csrf]);
 return <CountButton key={scope} context={c}/>;
}
function CountButton({context:c}:{context:Context}){
 const slot=useId(),request=useRef<AbortController|null>(null),release=useRef<()=>void>(()=>{});
 const [busy,setBusy]=useState(false),[paper,setPaper]=useState<Paper|null>(null),[notice,setNotice]=useState<Notice|null>(null);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,dc=c.dataContext;
 const eligible=!!dc&&dc.branch_id===c.branch&&idPattern.test(c.branch)&&matchesWorkspaceSource(dc,c)&&validDate(c.inventoryDate)&&
  ['admin','manager','warehouse','analyst'].includes(c.user.role)&&c.online;
 useEffect(()=>()=>{request.current?.abort();if(releasePrintSlot(slot))document.body.classList.remove('production-print-active')},[slot]);
 useEffect(()=>{
  if(!paper)return;
  let done=false,first=0,second=0;
  document.body.classList.add('production-print-active');
  const close=()=>{
   if(done)return;done=true;if(releasePrintSlot(slot))document.body.classList.remove('production-print-active');
   setPaper(null);setBusy(false);
  };
  release.current=close;window.addEventListener('afterprint',close);
  first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
   if(!done){try{window.print()}catch{setNotice('failed');close()}}
  })});
  return()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);window.removeEventListener('afterprint',close);
   done=true;if(releasePrintSlot(slot))document.body.classList.remove('production-print-active');release.current=()=>{}};
 },[paper,slot]);
 async function prepare(){
  if(!eligible||request.current||busy)return;
  const controller=new AbortController(),csrf=api.csrf;
  request.current=controller;setBusy(true);setNotice(null);
  let printing=false;
  const timeout=window.setTimeout(()=>controller.abort(),30000);
  try{
   const params=new URLSearchParams({branch_id:c.branch,snapshot_date:c.inventoryDate});
   const data=await api.request<Row>('/stock/count-sheet?'+params,{signal:controller.signal});
   if(csrf!==api.csrf||controller.signal.aborted)return;
   const lots=checkedLots(data,c);
   if(lots===null){setNotice('unverified');return}
   if(!lots.length){setNotice('empty');return}
   if(!acquirePrintSlot(slot)){setNotice('occupied');return}
   const source=data.public_context.source;
   printing=true;setPaper({branch:c.branch,branchName:c.branchName||c.branch,basis:data.snapshot_date,
    origin:data.public_context.data_origin,usage:data.public_context.usage_mode,
    sourceLabel:source?source.source_id+' / '+source.mapping_version:null,lang:c.lang,lots});
  }catch(error){
   if(csrf===api.csrf){const code=error instanceof ApiError?error.code:'';
    setNotice(code==='STOCK_COUNT_SHEET_TOO_LARGE'?'large':code==='STOCK_COUNT_SHEET_UNVERIFIED'?'unverified':
     error instanceof ApiError&&error.status===403?'forbidden':'failed')}
  }finally{window.clearTimeout(timeout);request.current=null;if(!printing)setBusy(false)}
 }
 return <div className="stock-count-sheet-action">
  <button type="button" className="button secondary" disabled={!eligible||busy} onClick={()=>void prepare()}>
   <Printer size={16} aria-hidden="true"/>{w('Қайта санау парағын басып шығару','Распечатать лист для пересчёта')}</button>
  {busy&&!paper&&<span role="status">{w('Партиялар тексерілуде…','Проверяем партии…')}</span>}
  {notice&&<p role="status">{notices[notice][c.lang==='kk'?0:1]}</p>}
  {paper&&<button type="button" className="text-button" onClick={()=>release.current()}>{w('Баспа нұсқасын жабу','Закрыть печатную копию')}</button>}
  {paper&&createPortal(<CountPaper paper={paper}/>,document.body)}
 </div>;
}
function CountPaper({paper:p}:{paper:Paper}){
 const w=(kk:string,ru:string)=>p.lang==='kk'?kk:ru;
 return <article className="production-print-root stock-count-sheet" data-testid="stock-count-paper">
  <header className="production-print-heading"><span>{BRAND}</span><h1>{w('Қойма партияларын қайта санау парағы','Лист пересчёта складских партий')}</h1></header>
  <dl className="production-print-meta">
   <div><dt>{w('Бөлімше','Филиал')}</dt><dd>{p.branchName} · {p.branch}</dd></div>
   <div><dt>{w('Партиялар алынған кесінді күні','Дата среза со списком партий')}</dt><dd>{date(p.basis)}</dd></div>
   <div><dt>{w('Нақты санақ күні','Дата фактического пересчёта')}</dt><dd className="stock-paper-line"></dd></div>
   <div><dt>{w('Дерек көзі / режим','Источник / режим')}</dt><dd>{p.origin} / {p.usage}{p.sourceLabel&&<small>{p.sourceLabel}</small>}</dd></div>
  </dl>
  <div className="production-print-notices">
   {p.origin==='SYNTHETIC'&&<p>{w('Көрсетілімге арналған синтетикалық деректер.','Демонстрационные синтетические данные.')}</p>}
   {p.usage==='TEST'&&<p>{w('Жасанды сынақ деректері.','Искусственные тестовые данные.')}</p>}
   <p>{w('Әр партияны өлшеңіз. Нөлді санап тексергеннен кейін ғана жазыңыз.','Взвесьте или измерьте каждую партию. Записывайте ноль только после проверки.')}</p>
  </div>
  <table className="production-print-table"><thead><tr>{[w('Ингредиент / код','Ингредиент / код'),w('Партия коды','Код партии'),
   w('Жарамдылық мерзімі','Годен до'),w('Бірлік','Ед.'),w('Саналды','Посчитано'),w('Ескертпе','Примечание')].map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
   <tbody>{p.lots.map(l=><tr data-known-lot="" key={JSON.stringify([l.ingredient_id,l.lot_id])}><th scope="row">{name(l.ingredient_name)}<small>{l.ingredient_id}</small></th>
    <td>{l.lot_id}</td><td>{date(l.expiry_date)}</td><td>{l.unit}</td><td data-counted=""></td><td></td></tr>)}</tbody>
  </table>
  <section className="stock-count-discovered"><h2>{w('Қосымша табылған партиялар','Партии, найденные при обходе')}</h2>
   <p>{w('Кесіндіден кейін әкелінген немесе бұрын тіркелмеген партияларды осы жерге жазыңыз.','В список могли не попасть партии, привезённые после даты среза или ещё не внесённые в учёт. Впишите их сюда.')}</p>
   <table className="production-print-table"><thead><tr>{[w('Ингредиент / код','Ингредиент / код'),w('Партия коды','Код партии'),
    w('Жарамдылық мерзімі','Годен до'),w('Бірлік','Ед.'),w('Саналды','Посчитано'),w('Ескертпе','Примечание')].map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
    <tbody>{[0,1,2,3].map(i=><tr key={i}>{[0,1,2,3,4,5].map(j=><td key={j}></td>)}</tr>)}</tbody></table>
  </section>
 </article>;
}
