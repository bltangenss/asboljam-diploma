import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,type Context,type Row} from './shared';
import {cashText} from './CashDayValues';
import {type NavigationPhase} from './navigationGuard';
import {matchesWorkspaceSource} from './workspaceSource';
import {buildDrawerReport,displayed,drawerScope,draftFrom,groups,matchesSaved,measures,referenceReason,validDrawerRevision} from './CashDrawerValues';
import {cents,decimal} from './PlatformSettlementValues';

type Command={url:string;key:string;body:Row};
export default function CashDrawerForm({c,base,current,day,voiding,close,refresh,saved}:{c:Context;base:Row;current:Row|null;day:string;voiding:boolean;close:()=>void;refresh:()=>void;saved:()=>void}){
 const w=cashText(c.lang);
 const [version,setVersion]=useState<number>(base.version),[draft,setDraft]=useState(()=>draftFrom(base.report));
 const [phase,setPhase]=useState<NavigationPhase>('clean'),phaseRef=useRef<NavigationPhase>('clean');
 const [error,setError]=useState(''),[conflict,setConflict]=useState(false),[sourceChanged,setSourceChanged]=useState(false);
 const frozen=useRef<Command|null>(null),mounted=useRef(true);
 function transition(v:NavigationPhase){phaseRef.current=v;setPhase(v)}
 function discard(){if(['uncertain','pending'].includes(phaseRef.current))return false;close();return true}
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>c.registerNavigationBlocker?.({read:()=>phaseRef.current,discard}),[c.registerNavigationBlocker]);
 const locked=phase==='pending'||phase==='uncertain';
 const stale=!!current&&current.version!==version;
 const sameSource=current?.scope_token===base.scope_token&&!sourceChanged;
 function edit(update:Partial<typeof draft>){
  if(['uncertain','pending'].includes(phaseRef.current))return;
  setDraft(d=>({...d,...update}));setError('');transition('dirty');
 }
 const report=buildDrawerReport(draft),preview=report&&measures(report),reason=draft.reason.trim();
 const permission=!c.workspaceBlocked&&['admin','manager'].includes(c.user.role);
 const valid=!!current?.write_allowed&&sameSource&&!stale&&!conflict&&permission&&
  (voiding?current.report&&referenceReason(reason):report&&(version===0||referenceReason(reason)));
 async function send(){
  if(!permission||!c.online||phaseRef.current==='pending')return;
  if(!frozen.current){
   if(!valid)return;
   const core={branch_id:c.branch,business_date:day,expected_version:version,expected_scope_token:base.scope_token};
   frozen.current={url:'/cash-drawer-day'+(voiding?'/void':''),key:crypto.randomUUID(),body:voiding?{...core,reason}:
    {...core,scope:drawerScope,currency:'KZT',...report,...(version>0?{reason}:{})}};
  }
  const command=frozen.current,csrf=api.csrf;
  transition('pending');setError('');
  try{
   const res=await api.post(command.url,command.body,{'Idempotency-Key':command.key});
   if(!mounted.current||api.csrf!==csrf)return;
   if(res.branch_id!==c.branch||res.business_date!==day||res.currency!=='KZT'||res.scope!==drawerScope||
      res.current_source!==true||res.scope_token!==base.scope_token||!matchesWorkspaceSource(res,c)||
      !validDrawerRevision(res)||res.version!==command.body.expected_version+1||(res.reason??null)!==(command.body.reason??null)||
      (voiding?res.status!=='voided':!res.report||!matchesSaved(res.report,command.body)))throw new Error('Unconfirmed drawer command');
   frozen.current=null;transition('clean');saved();
  }catch(e){
   if(!mounted.current||api.csrf!==csrf)return;
   if(!(e instanceof ApiError)||e.status===0||e.status>=500){
    transition('uncertain');setError(w('Сақтау нәтижесі белгісіз. Сол әрекетті қайта тексеріңіз.','Сохранение не подтверждено. Повторите ту же команду, чтобы проверить результат.'));return;
   }
   frozen.current=null;transition('dirty');
   if(e.code==='DRAWER_SOURCE_CHANGED'){setSourceChanged(true);setError(w('Дерек көзі өзгерді. Енгізуді жабыңыз да, жаңа дерек көзін тексеріңіз.','Источник филиала изменился. Закройте ввод и проверьте новый источник.'));refresh()}
   else if(['DRAWER_VERSION_CONFLICT','DRAWER_NOT_ACTIVE'].includes(e.code)){setConflict(true);setError(w('Күннің жазбасы өзгерді. Өз мәндеріңізді жаңа нұсқамен салыстырыңыз.','Запись за день изменилась. Сопоставьте свои значения с новой версией.'));refresh()}
   else setError(e.status===403?w('Жазуға рұқсат жоқ.','Нет доступа к записи.'):w('Сомаларды, дереккөздер мен күнді тексеріңіз.','Проверьте суммы, источники и дату.')+' ('+e.code+')');
  }
 }
 return <form className="cash-form drawer-form" onSubmit={e=>{e.preventDefault();void send()}}>
  <fieldset disabled={locked}><legend>{voiding?w('Тексеру жазбасының күшін жою','Аннулирование сверки'):w('Сомаларды құжаттан көшіріңіз','Перенесите суммы из документов')}</legend>
   {!voiding&&<><p>{w('Белгісіз соманы бос қалдырыңыз. Қозғалыс болмағаны расталса, 0 енгізіңіз. Әр толтырылған топқа ішкі құжат нөмірін жазыңыз.','Неизвестную сумму оставьте пустой. Если документ подтверждает отсутствие движения, введите 0. Для каждой заполненной группы укажите внутренний номер документа.')}</p>
    {groups.map(g=><fieldset className="drawer-group" key={g.key}><legend>{w(g.label[0],g.label[1])}</legend>
     {g.key==='cash_tender'&&<p>{w('Аралас төлемнің тек қолма-қол бөлігін жазыңыз. Сатылымды жеңілдіктен кейін, сатып алушыға берілген қайтарым ақшаны шегеріп есептеңіз. Қайтарылған тауар үшін қолма-қол төленген соманы бөлек көрсетіңіз.','При смешанной оплате берите только наличную часть продажи после скидок и выдачи сдачи. Возвраты, фактически выданные наличными, внесите отдельно.')}</p>}
     {g.key==='movements'&&<p>{w('Жәшіктер арасындағы ақша қозғалысын қоспаңыз. Ақша бөлек сейфке ауыстырылса, журнал бойынша оны бір рет қана шығысқа немесе инкассацияға жазыңыз.','Перемещения между ящиками филиала пропустите. Передачу в отдельный сейф укажите один раз по журналу как выдачу или инкассацию.')}</p>}
     {g.key==='cash_tender'&&<label>{w('Төлем дерегінің түрі','Тип источника оплат')}<select value={draft.kind} onChange={e=>edit({kind:e.target.value})}>
      <option value="">—</option><option value="cash_tender_report">{w('Қолма-қол төлем есебі','Отчёт по наличным оплатам')}</option><option value="cash_register_journal">{w('Касса журналы','Кассовый журнал')}</option>
     </select></label>}
     <div className="cash-fields">{g.fields.map(([,id,kk,ru])=><label key={id}>{w(kk,ru)}, ₸<input inputMode="decimal" maxLength={15} value={draft.amounts[id]} aria-invalid={Boolean(draft.amounts[id]&&cents(draft.amounts[id])===null)} onChange={e=>edit({amounts:{...draft.amounts,[id]:e.target.value}})}/></label>)}</div>
     {g.fields.some(([,id])=>draft.amounts[id]&&cents(draft.amounts[id])===null)&&<p>{w('Теріс емес соманы теңгемен, тиынға дейін енгізіңіз.','Введите неотрицательную сумму в тенге с точностью до тиына.')}</p>}
     <label>{w('Құжаттың ішкі нөмірі','Внутренний номер документа')}<input maxLength={80} required={g.fields.some(([,id])=>!!draft.amounts[id])} value={draft.references[g.key]} onChange={e=>edit({references:{...draft.references,[g.key]:e.target.value}})}/></label>
    </fieldset>)}</>}
   {(version>0||voiding)&&<label>{voiding?w('Күшін жою себебі','Причина аннулирования'):w('Өзгерту себебі','Причина исправления')}<input maxLength={500} value={draft.reason} onChange={e=>edit({reason:e.target.value})}/></label>}
  </fieldset>
  {!voiding&&preview?.expected!=null&&<p>{w('Енгізілген құжаттар бойынша күтілетін қалдық','По введённым документам ожидается')} <strong>{displayed(decimal(preview.expected))}</strong>. {w('Қайта санау айырмасы','Разница с пересчётом')} · {preview.difference===null?w('белгісіз','неизвестна'):(preview.difference>0n?'+':'')+displayed(decimal(preview.difference))}.</p>}
  {(conflict||stale)&&current&&sameSource&&<p role="alert">{w('Қазіргі нұсқа','Актуальная версия')} · {current.version}. {(!voiding||!!current.report)&&<button type="button" className="text-button" disabled={locked} onClick={()=>{setVersion(current.version);setConflict(false);edit({reason:''})}}>{w('Осы нұсқамен салыстырдым','Я сверил данные с этой версией')}</button>}</p>}
  {error&&<p role="alert">{error}</p>}
  <div className="cash-actions"><button type="submit" className="button primary" disabled={!c.online||phase==='pending'||(phase==='uncertain'?!permission:!valid)}>
   {phase==='uncertain'?w('Сол әрекетті қайталау','Повторить ту же команду'):voiding?w('Күшін жоюды растау','Подтвердить аннулирование'):w('Қолма-қол ақшаны салыстыруды сақтау','Сохранить сверку наличности')}</button>
   <button type="button" disabled={locked} className="text-button" onClick={discard}>{c.t('cancel')}</button>
  </div>
 </form>;
}
