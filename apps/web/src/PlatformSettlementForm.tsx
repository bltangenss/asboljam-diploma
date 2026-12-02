import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,type Context,type Row} from './shared';
import type {NavigationPhase} from './navigationGuard';
import {cents,decimal,expectedPayout,platformFields,validDay,validDocument,validRef,wFor,type Transfer,type AmountKey} from './PlatformSettlementValues';

type Draft={channel:string;reference:string;start:string;end:string;amounts:Record<AmountKey,string>;complete:boolean;match:boolean;exclusive:boolean;transfers:Transfer[];reason:string};
type Mode='write'|'void';
export type EditSettlement={mode:Mode;record:Row|null};
type Props={c:Context;today:string;edit:EditSettlement;onClose:()=>void;onSaved:(doc:Row)=>void;onConflict:()=>void};
const newTransfer=(today:string):Transfer=>({transfer_date:today,amount_kzt:'',bank_reference:''});
const normalizedRef=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
function initial(record:Row|null,today:string):Draft{
 const report=record?.report;
 return {channel:record?.channel_code||'',reference:record?.report_reference||'',start:record?.period_start||today,end:record?.period_end||today,
  amounts:Object.fromEntries(platformFields.map(([key])=>[key,report?.[key]??''])) as Draft['amounts'],complete:false,
  match:report?.bank_match==='exclusive_complete',exclusive:false,transfers:report?.bank_transfers?.length?report.bank_transfers.map((r:Transfer)=>({...r})):[newTransfer(today)],reason:''};
}
export default function PlatformSettlementForm({c,today,edit,onClose,onSaved,onConflict}:Props){
 const w=wFor(c.lang),base=edit.record,version=base?.version||0,voiding=edit.mode==='void',demo=c.dataContext?.data_origin==='SYNTHETIC';
 const [draft,setDraft]=useState(()=>initial(base,today)),[phase,setPhase]=useState<NavigationPhase>('clean'),[error,setError]=useState(''),[conflict,setConflict]=useState(false);
 const live=useRef<NavigationPhase>('clean'),mounted=useRef(true),frozen=useRef<{path:string;body:Row;key:string}|null>(null);
 const locked=phase==='pending'||phase==='uncertain';
 function move(value:NavigationPhase){live.current=value;setPhase(value)}
 function discard(){if(live.current==='pending'||live.current==='uncertain')return false;onClose();return true}
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>c.registerNavigationBlocker?.({read:()=>live.current,discard}),[c.registerNavigationBlocker]);
 function change(patch:Partial<Draft>){if(live.current==='pending'||live.current==='uncertain')return;setDraft(d=>({...d,...patch}));setError('');move('dirty')}
 function updateTransfer(index:number,patch:Partial<Transfer>){change({exclusive:false,transfers:draft.transfers.map((r,i)=>i===index?{...r,...patch}:r)})}
 const expected=expectedPayout(draft.amounts);
 const bankRefs=draft.transfers.map(x=>normalizedRef(x.bank_reference));
 const transferOK=draft.transfers.length>0&&draft.transfers.every(t=>cents(t.amount_kzt,true)!==null&&validRef(t.bank_reference)&&validDay(t.transfer_date)&&t.transfer_date<=today)&&new Set(bankRefs).size===bankRefs.length;
 const bank=draft.match&&transferOK?draft.transfers.reduce((sum,row)=>sum+cents(row.amount_kzt,true)!,0n):null;
 const canWrite=c.online&&!c.workspaceBlocked&&['admin','manager'].includes(c.user.role);
 const reason=draft.reason.trim(),reasonOK=reason.length>=3&&reason.length<=500;
 const channelOK=/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(draft.channel.trim());
 const valid=!conflict&&canWrite&&(voiding?reasonOK:(!version||reasonOK)&&channelOK&&validRef(draft.reference)&&validDay(draft.start)&&validDay(draft.end)&&draft.start<=draft.end&&draft.end<=today&&(!demo||draft.end===today)&&expected!==null&&draft.complete&&(!draft.match||transferOK&&draft.exclusive));
 async function send(){
  if(live.current==='pending'||!canWrite)return;
  if(!frozen.current){
   if(!valid)return;
   const body:Row=voiding?{branch_id:c.branch,expected_version:version,reason}:{
    branch_id:c.branch,channel_code:draft.channel.trim().toUpperCase(),report_reference:draft.reference.trim(),period_start:draft.start,period_end:draft.end,currency:'KZT',expected_version:version,complete:true,
    ...Object.fromEntries(platformFields.map(([key])=>[key,decimal(cents(draft.amounts[key])!)])),
    bank_match:draft.match?'exclusive_complete':'unmatched',bank_transfers:draft.match?draft.transfers.map(t=>({...t,amount_kzt:decimal(cents(t.amount_kzt,true)!),bank_reference:t.bank_reference.trim()})):[],...(version?{correction_reason:reason}:{})};
   frozen.current={path:voiding?'/platform-settlements/'+encodeURIComponent(base!.id)+'/void':'/platform-settlements',body,key:crypto.randomUUID()};
  }
  const command=frozen.current,csrf=api.csrf;move('pending');setError('');
  try{
   const saved=await api.post(command.path,command.body,{'Idempotency-Key':command.key});if(!mounted.current||csrf!==api.csrf)return;
   if(!validDocument(saved,c.branch)||saved.data_origin!==c.dataContext?.data_origin||saved.usage_mode!==c.dataContext?.usage_mode||saved.version!==version+1||base&&saved.id!==base.id||
      (saved.correction_reason??null)!==(command.body.correction_reason??command.body.reason??null)||
      (voiding?saved.status!=='voided':saved.status!=='reported'||saved.channel_code!==command.body.channel_code||normalizedRef(saved.report_reference)!==normalizedRef(command.body.report_reference)||saved.period_start!==draft.start||saved.period_end!==draft.end||
       saved.report.expected_payout_kzt!==decimal(expected!)||saved.report.bank_match!==command.body.bank_match||!platformFields.every(([key])=>saved.report[key]===command.body[key])||
       saved.report.bank_transfers.length!==command.body.bank_transfers.length||!command.body.bank_transfers.every((sent:Transfer,i:number)=>{const got=saved.report.bank_transfers[i];return got.amount_kzt===sent.amount_kzt&&got.transfer_date===sent.transfer_date&&normalizedRef(got.bank_reference)===normalizedRef(sent.bank_reference)})))throw Error('Unconfirmed settlement');
   frozen.current=null;move('clean');onSaved(saved);
  }catch(e){
   if(!mounted.current||csrf!==api.csrf)return;
   if(!(e instanceof ApiError)||e.status===0||e.status>=500){move('uncertain');setError(w('Сақталғаны расталмады. Сол әрекетті қайталаңыз.','Сохранение не подтверждено. Повторите ту же команду.'));return}
   frozen.current=null;move('dirty');
   if(['SETTLEMENT_VERSION_CONFLICT','SETTLEMENT_SOURCE_CHANGED','SETTLEMENT_WRITE_CONFLICT'].includes(e.code)){setConflict(true);onConflict();setError(w('Есеп нұсқасы немесе дерек көзі өзгерді. Өз мәндеріңізді тексеріп, ағымдағы есепті қайта ашыңыз.','Версия отчёта или его источник изменились. Сверьте свои значения и откройте актуальную версию.'))}
   else if(e.code==='SETTLEMENT_TRANSFER_ALREADY_USED'||e.code==='SETTLEMENT_DUPLICATE_TRANSFER')setError(w('Аударым нөмірі бұрын қолданылған. Ортақ аударымды бірнеше есепке қоспаңыз.','Номер банковской операции уже использован. Общий перевод нельзя повторять в нескольких отчётах.'));
   else setError(w('Сервер жазбаны қабылдамады. Жолдарды тексеріңіз.','Сервер отклонил запись. Проверьте заполненные поля.')+' ('+e.code+')');
  }
 }
 const rows=draft.transfers;
 return <form className="cash-form" data-testid="settlement-form" onSubmit={e=>{e.preventDefault();void send()}}>
  <fieldset disabled={locked}><legend>{voiding?w('Есептің күшін жою','Аннулировать отчёт'):base?w('Есептің жаңа нұсқасы','Новая версия отчёта'):w('Жеткізу платформасының есебі','Отчёт площадки доставки')}</legend>
   {!voiding&&<>
    <div className="cash-fields">
     <label>{w('Платформа коды','Код площадки')}<input maxLength={32} placeholder="WOLT" value={draft.channel} readOnly={!!base} onChange={e=>change({channel:e.target.value})}/></label>
     <label>{w('Платформа есебінің нөмірі','Номер отчёта площадки')}<input maxLength={80} value={draft.reference} readOnly={!!base} onChange={e=>change({reference:e.target.value})}/></label>
     <label>{w('Кезеңнің басы','Начало периода отчёта')}<input type="date" value={draft.start} max={draft.end||today} onChange={e=>change({start:e.target.value})}/></label>
     <label>{w('Кезеңнің соңы','Конец периода отчёта')}<input type="date" value={draft.end} min={draft.start} max={today} readOnly={demo} onChange={e=>change({end:e.target.value})}/></label>
    </div>
    {draft.channel&&!channelOK&&<p role="alert">{w('Кодты латын әрпінен не цифрдан бастаңыз. Қосымша рұқсат етілетін таңбалар — сызықша және астын сызу.','Начните код с латинской буквы или цифры. Допустимы также дефис и подчёркивание.')}</p>}
    {draft.reference&&!validRef(draft.reference)&&<p role="alert">{w('Есептің ішкі нөмірін тексеріңіз.','Проверьте внутренний номер отчёта.')}</p>}
    <h4>{w('Платформа есебінен, ₸','Из отчёта площадки, ₸')}</h4><p>{w('Әр жолды есептен тексеріңіз. Сомасы жоқ жолға 0 жазыңыз.','Сверьте каждую строку с отчётом. Если удержания или компенсации не было, укажите 0.')}</p>
    <div className="cash-fields">{platformFields.map(([key,kk,ru,hkk,hru])=><label key={key}>{w(kk,ru)}<input aria-label={w(kk,ru)} aria-invalid={Boolean(draft.amounts[key]&&cents(draft.amounts[key])===null)} inputMode="decimal" value={draft.amounts[key]} maxLength={16} onChange={e=>change({complete:false,amounts:{...draft.amounts,[key]:e.target.value}})}/><small>{draft.amounts[key]&&cents(draft.amounts[key])===null?w('Нөл немесе оң сома жазыңыз. Үтірден кейін ең көбі екі цифр.','Введите ноль или положительную сумму, до двух цифр после запятой.'):w(hkk,hru)}</small></label>)}</div>
    {expected!==null&&<p>{w('Есеп бойынша төленуі тиіс','К выплате по отчёту')} · <strong>{decimal(expected)} ₸</strong></p>}
    <label className="cash-check"><input type="checkbox" checked={draft.complete} onChange={e=>change({complete:e.target.checked})}/>{w('Есептің барлық сомасын тексердім.','Я проверил все суммы отчёта площадки.')}</label>
    <h4>{w('Банк бойынша салыстыру','Сверка с банком')}</h4><label>{w('Аударымдардың жағдайы','Состояние переводов')}<select value={draft.match?'exclusive_complete':'unmatched'} onChange={e=>change({match:e.target.value==='exclusive_complete',exclusive:false})}>
     <option value="unmatched">{w('Толық аударымдар әлі расталмаған','Полный список переводов ещё не подтверждён')}</option><option value="exclusive_complete">{w('Тек осы есепке тиесілі барлық аударым бар','Есть все переводы именно по этому отчёту')}</option></select></label>
    {!draft.match?<p>{w('Аударымның бір бөлігін әлі күтіп отырсаңыз немесе бір аударым бірнеше есепті қамтыса, есепті осы күйде қалдырыңыз.','Если ещё ждёте часть выплаты или один перевод покрывает несколько отчётов, оставьте отчёт в ожидании сверки.')}</p>:<>
     <p>{w('Ақша түссе — оң сан, шегерілсе — теріс сан. Операцияның ішкі нөмірін жазыңыз, карта мен шот нөмірін енгізбеңіз.','Зачисление укажите положительным числом, списание — со знаком минус. Укажите внутренний номер операции без реквизитов карты или счёта.')}</p>
     {rows.map((t,i)=><fieldset key={i}><legend>{w('Банк аударымы','Банковский перевод')} {i+1}</legend><div className="cash-fields">
      <label>{w('Сома, ₸','Сумма, ₸')} {i+1}<input inputMode="text" maxLength={17} aria-invalid={Boolean(t.amount_kzt&&cents(t.amount_kzt,true)===null)} value={t.amount_kzt} onChange={e=>updateTransfer(i,{amount_kzt:e.target.value})}/></label>
      <label>{w('Банк күні','Дата операции')} {i+1}<input type="date" max={today} value={t.transfer_date} onChange={e=>updateTransfer(i,{transfer_date:e.target.value})}/></label>
      <label>{w('Операцияның ішкі нөмірі','Внутренний номер операции')} {i+1}<input maxLength={80} value={t.bank_reference} onChange={e=>updateTransfer(i,{bank_reference:e.target.value})}/></label>
     </div>{rows.length>1&&<button type="button" className="text-button" onClick={()=>change({exclusive:false,transfers:rows.filter((_,n)=>n!==i)})}>{w('Аударымды алып тастау','Убрать перевод')} {i+1}</button>}</fieldset>)}
     <button type="button" className="text-button" disabled={rows.length>=50} onClick={()=>change({exclusive:false,transfers:[...rows,newTransfer(today)]})}>{w('Аударым қосу','Добавить перевод')}</button>
     {bankRefs.some((ref,i)=>ref&&bankRefs.indexOf(ref)!==i)&&<p role="alert">{w('Әр операцияның нөмірі бөлек болуы керек.','Каждой операции нужен свой внутренний номер.')}</p>}
     {bank!==null&&expected!==null&&<p>{w('Банк сомасы','Сумма банка')} · {decimal(bank)} ₸. {w('Банк сомасы мен есеп айырмасы','Банк минус отчёт')} · {decimal(bank-expected)} ₸.</p>}
     <label className="cash-check"><input type="checkbox" checked={draft.exclusive} onChange={e=>change({exclusive:e.target.checked})}/>{w('Барлық аударымдар көрсетілді және әрқайсысы тек осы есепке тиесілі.','Я проверил, что перечислены все переводы и каждый относится только к этому отчёту.')}</label>
    </>}
   </>}
   {version>0&&<label>{voiding?w('Күшін жою себебі','Причина аннулирования'):w('Түзету себебі','Причина исправления')}<input maxLength={500} value={draft.reason} onChange={e=>change({reason:e.target.value})}/></label>}
  </fieldset>
  {error&&<p role="alert" className="alert warning">{error}</p>}
  <div className="cash-actions"><button className="button primary" disabled={phase==='pending'||(phase==='uncertain'?!canWrite:!valid)}>{phase==='uncertain'?w('Сол әрекетті қайталау','Повторить ту же команду'):voiding?w('Күшін жоюды растау','Подтвердить аннулирование'):w('Платформа есебін сақтау','Сохранить отчёт площадки')}</button>
   <button className="text-button" type="button" disabled={locked} onClick={discard}>{w('Болдырмау','Отменить')}</button></div>
 </form>;
}
