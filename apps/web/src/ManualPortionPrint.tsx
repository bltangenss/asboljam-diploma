import {useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Printer} from 'lucide-react';
import {manualTarget,savedManualBasis,type SavedManualBasis} from './manualProcurementBasis';
import {acquirePrintSlot,releasePrintSlot} from './printSlot';
import {date,type Context,type Lang} from './shared';
import './production-print.css';
import './manual-portion-print.css';

type Props={c:Context;basis:unknown;basisId:unknown;day:string;disabled?:boolean;freshness?:unknown};
type Paper={lang:Lang;name:string;reason:string;day:string;branch:string;branchName:string;basisId:string;actor:string;
 recorded:string;zone:string;history:boolean;origin:string;mode:string;source:string|null;freshness:'changed'|'unknown'|'unchanged';
 rows:{id:string;name:string;portions:number;version:string}[];total:number};

export default function ManualPortionPrint({c,basis,basisId,day,disabled=false,freshness}:Props){
 const today=manualTarget(c);
 if(!today||!['admin','manager','analyst'].includes(c.user.role)||!c.user.branch_ids?.includes(c.branch)||
    !savedManualBasis(basis,c,basisId,day)||day>today||basis.public_context.data_origin==='SYNTHETIC'&&day!==today)return null;
 const key=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.source,c.dataContext?.timezone,
  c.lang,today,basis.id,day,basis.preview_fingerprint,basis.created_at,freshness,disabled]);
 return <PrintButton key={key} c={c} basis={basis} today={today} disabled={disabled} freshness={freshness}/>;
}

function prepare(c:Context,basis:SavedManualBasis,today:string,freshness:unknown):Paper{
 const ctx=basis.public_context,zone=ctx.timezone||'UTC';
 const rows=basis.portions.map(row=>({id:row.meal_id,name:row.meal_name,portions:row.portions,version:basis.recipe_evidence.versions[row.meal_id]}));
 const recorded=new Intl.DateTimeFormat(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone,day:'2-digit',month:'2-digit',
  year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(basis.created_at));
 return {lang:c.lang,name:basis.name,reason:basis.reason,day:basis.target_date,branch:c.branch,branchName:c.branchName||c.branch,
  basisId:basis.id,actor:basis.actor_id,recorded,zone,history:basis.target_date<today,origin:ctx.data_origin,mode:ctx.usage_mode,
  source:ctx.source?ctx.source.source_id+' · '+ctx.source.mapping_version:null,
  freshness:freshness==='changed'||freshness==='unchanged'?freshness:'unknown',rows,total:rows.reduce((sum,row)=>sum+row.portions,0)};
}

function PrintButton({c,basis,today,disabled,freshness}:{c:Context;basis:SavedManualBasis;today:string;disabled:boolean;freshness:unknown}){
 const slot=useId(),pending=useRef(false),[paper,setPaper]=useState<Paper|null>(null),[notice,setNotice]=useState<'busy'|'error'|null>(null);
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const release=()=>{pending.current=false;if(releasePrintSlot(slot))document.body.classList.remove('production-print-active')};
 useLayoutEffect(()=>()=>release(),[slot]);
 useLayoutEffect(()=>{
  if(!paper)return;
  let cancelled=false,second=0;
  document.body.classList.add('production-print-active');
  const finish=()=>{if(!cancelled){release();setPaper(null)}};
  window.addEventListener('afterprint',finish);
  const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
   if(cancelled||!pending.current)return;
   try{window.print()}catch{setNotice('error');finish()}
  })});
  return()=>{cancelled=true;cancelAnimationFrame(first);cancelAnimationFrame(second);window.removeEventListener('afterprint',finish);release()};
 },[paper,slot]);
 function start(){
  if(disabled||pending.current)return;
  if(!acquirePrintSlot(slot)){setNotice('busy');return}
  pending.current=true;setNotice(null);
  try{setPaper(prepare(c,basis,today,freshness))}catch{release();setNotice('error')}
 }
 return <div className="production-print-action manual-portion-print-action">
  <button type="button" className="button secondary" disabled={disabled||!!paper} onClick={start}>
   <Printer size={16} aria-hidden="true"/>{w('Аспазға арналған мәзірді басып шығару','Распечатать меню для повара')}
  </button>
  {paper&&<div className="production-print-prepared"><button type="button" className="text-button" onClick={()=>setPaper(null)}>
   {w('Баспа көшірмесін жабу','Закрыть печатную копию')}</button></div>}
  {notice&&<p role="status">{notice==='busy'?w('Алдымен ашық баспа көшірмесін жабыңыз.','Сначала закройте другую печатную копию.'):
   w('Мәзірді басып шығару мүмкін болмады. Әрекетті қайталаңыз.','Не удалось распечатать меню. Попробуйте ещё раз.')}</p>}
  {paper&&createPortal(<MenuPaper paper={paper}/>,document.body)}
 </div>;
}

function MenuPaper({paper:p}:{paper:Paper}){
 const w=(kk:string,ru:string)=>p.lang==='kk'?kk:ru;
 const numbers=new Intl.NumberFormat(p.lang==='kk'?'kk-KZ':'ru-RU');
 return <article lang={p.lang} className="production-print-root manual-portion-paper" data-testid="manual-portion-paper">
  <header className="production-print-heading"><h1>{w(date(p.day)+' күнгі қолмен енгізілген мәзір','Ручное меню на '+date(p.day))}</h1><p>{p.name}</p></header>
  <dl className="production-print-meta">
   <div><dt>{w('Филиал','Филиал')}</dt><dd>{p.branchName}{p.branchName!==p.branch&&' ('+p.branch+')'}</dd></div>
   <div><dt>{w('Дерек көзі және режим','Источник и режим')}</dt><dd>{p.origin} / {p.mode}{p.source&&<small>{p.source}</small>}</dd></div>
   <div><dt>{w('Енгізген қызметкердің коды','Код сотрудника, который ввёл порции')}</dt><dd>{p.actor}</dd></div>
   <div><dt>{w('Сақталған уақыты','Сохранено')}</dt><dd>{p.recorded} · {p.zone}</dd></div>
  </dl>
  {(p.history||p.mode==='DEMO'||p.mode==='TEST'||p.freshness!=='unchanged')&&<section className="production-print-notices">
   {p.history&&<p>{w('Мұрағат көшірмесі. Мәзір бұрынғы жұмыс күніне сақталған.','Архивная копия. Меню сохранено на прошедшую рабочую дату.')}</p>}
   {p.mode==='DEMO'&&<p>{w('Оқу сценарийі · синтетикалық деректер.','Демонстрационный сценарий · синтетические данные.')}</p>}
   {p.mode==='TEST'&&<p>{w('Тест режимі.','Тестовый режим.')}</p>}
   {p.freshness==='changed'&&<p>{w('Сақталғаннан кейін бастапқы деректер өзгерді. Төменде сақталған порциялар көрсетілген.','После сохранения исходные данные изменились. В таблице указаны сохранённые порции.')}</p>}
   {p.freshness==='unknown'&&<p>{w('Бастапқы деректердің қазіргі күйі расталмады.','Текущее состояние исходных данных не подтверждено.')}</p>}
  </section>}
  <section className="production-print-reason"><h2>{w('Порция санын таңдау себебі','Почему выбраны эти порции')}</h2><p>{p.reason}</p></section>
  <p className="manual-portion-totals">{w('Тағам саны','Позиций меню')} · {numbers.format(p.rows.length)} &nbsp; {w('Барлық порция','Всего порций')} · {numbers.format(p.total)}</p>
  <table className="production-print-table"><colgroup><col/><col/><col/></colgroup><thead>
   <tr><td className="manual-portion-context" colSpan={3}>{date(p.day)} · {p.branchName}{p.branchName!==p.branch&&' ('+p.branch+')'} · {p.basisId}</td></tr>
   <tr><th scope="col">{w('Тағам және коды','Блюдо и код')}</th><th scope="col">{w('Рецепт нұсқасы','Версия рецепта')}</th><th scope="col">{w('Порция','Порции')}</th></tr></thead>
   <tbody>{p.rows.map(row=><tr key={row.id}><th scope="row">{row.name}<small>{row.id}</small></th><td>{row.version}</td><td>{numbers.format(row.portions)}</td></tr>)}</tbody>
  </table>
  <footer className="production-print-footer"><p>{w('Нақты дайындалған порцияны ауысымды жапқанда белгілеңіз. Қойма қозғалыстары қойма журналында бөлек тіркеледі.',
   'Фактический выпуск отметьте при закрытии смены. Движения ингредиентов регистрируются отдельно в складском журнале.')}</p>
   <p>{w('Мәзір коды','Код меню')} · {p.basisId}</p></footer>
 </article>;
}
