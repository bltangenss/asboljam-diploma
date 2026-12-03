import {useEffect,useState} from 'react';
import {ArrowDownToLine,ArrowRight,Check,CircleX} from 'lucide-react';
import {api,Badge,Button,type Context,type Row} from './shared';

function auditVersion(value:unknown):number|null {
 const version=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
 return typeof version==='number'&&Number.isSafeInteger(version)&&version>0?version:null;
}

function decisionTime(timestamp:string,lang:string,zone:string) {
 const options:Intl.DateTimeFormatOptions={dateStyle:'medium',timeStyle:'short'};
 try {
  return new Intl.DateTimeFormat(lang==='kk'?'kk-KZ':'ru-RU',{...options,timeZone:zone}).format(new Date(timestamp))+' · '+zone;
 } catch {
  return new Intl.DateTimeFormat(lang==='kk'?'kk-KZ':'ru-RU',{...options,timeZone:'UTC'}).format(new Date(timestamp))+' · UTC';
 }
}

type Evidence={receipt:Row|null;next:string|null;viewed:number;older:number|null;unversioned:boolean};
const empty:Evidence={receipt:null,next:null,viewed:0,older:null,unversioned:false};

export default function DecisionReceipt({plan,context:c}:{plan:Row;context:Context}) {
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const rejected=plan.status==='rejected';
 const action=rejected?'plan.rejected':'plan.approved';
 const canReadAudit=['admin','manager','analyst'].includes(c.user.role);
 const [proof,setProof]=useState<Evidence>(empty);
 const [cursor,setCursor]=useState('0'),[attempt,setAttempt]=useState(0);
 const [loading,setLoading]=useState(true),[unavailable,setUnavailable]=useState(false);

 useEffect(()=>{
  if(!canReadAudit)return;
  let active=true;
  const controller=new AbortController();
  setLoading(true);setUnavailable(false);
  const query=new URLSearchParams({branch_id:plan.branch_id,limit:'200',cursor});
  void api.request('/audit?'+query,{signal:controller.signal}).then(data=>{
   if(!active)return;
   if(!Array.isArray(data.items))throw new Error('Invalid audit page');
   // The authenticated API scopes the page to the organization. Never borrow a reason or an actor from another decision.
   const events:Row[]=data.items.filter((row:Row)=>row&&row.branch_id===plan.branch_id&&row.entity_id===plan.id&&
    row.action===action&&(row.organization_id==null||row.organization_id===c.user.organization_id));
   const version=auditVersion(plan.version);
   const receipt=version!==null?events.find(row=>auditVersion(row.details?.version)===version)??null:null;
   const versions=events.map(row=>auditVersion(row.details?.version));
   const older=versions.filter((v):v is number=>v!==null&&version!==null&&v<version);
   const candidate=data.next_cursor==null?'':String(data.next_cursor);
   const next=/^\d+$/.test(candidate)&&Number.isSafeInteger(Number(candidate))&&Number(candidate)>Number(cursor)?candidate:null;
   setProof(previous=>({receipt,next,viewed:previous.viewed+data.items.length,
    older:older.length?Math.max(previous.older??0,...older):previous.older,
    unversioned:previous.unversioned||versions.includes(null)}));
  }).catch(()=>{if(active)setUnavailable(true)}).finally(()=>{if(active)setLoading(false)});
  return ()=>{active=false;controller.abort()};
 },[plan.id,plan.branch_id,plan.version,action,c.user.organization_id,canReadAudit,cursor,attempt]);

 const receipt=proof.receipt;
 const next=proof.next;
 const actor=typeof receipt?.actor_id==='string'&&receipt.actor_id.trim()?receipt.actor_id:null;
 const reason=typeof receipt?.details?.reason==='string'&&receipt.details.reason.trim()?receipt.details.reason:null;
 const timestamp=receipt?.created_at;
 const hasTime=typeof timestamp==='string'&&/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp)&&
  Number.isFinite(Date.parse(timestamp));
 let missing:string;
 if(!rejected){
  missing=proof.next?w(`Қаралған ${proof.viewed} оқиғадан осы нұсқаның бекіту жазбасы табылмады. Журналдың келесі бетін тексеруге болады.`,
   `Среди просмотренных событий (${proof.viewed}) запись утверждения этой версии пока не найдена. Можно проверить следующую страницу журнала.`):
   w('Қолжетімді журналдан осы нұсқаның авторы мен уақытын анықтау мүмкін болмады. Жоспардың бекітілген мәртебесі өзгермейді.',
     'По доступному журналу не удалось установить автора и время этой версии. Утверждённый статус плана не меняется.');
 } else if(proof.older!==null){
  missing=w(`Журналдағы бас тарту жазбасы ${proof.older}-нұсқаға қатысты. Ашылған ${plan.version}-нұсқаның авторы мен себебі әзірге белгісіз.`,
   `Найденная запись об отклонении относится к версии ${proof.older}. Автор и причина для открытой версии ${plan.version} пока неизвестны.`);
 } else if(proof.unversioned){
  missing=w('Бас тарту жазбасында жоспар нұсқасы көрсетілмеген. Осы нұсқаның авторы мен себебі белгісіз.',
   'В записи об отклонении отсутствует версия плана. Автор и причина для этой версии неизвестны.');
 } else {
  missing=w('Қаралған оқиғаларда осы нұсқаның бас тарту жазбасы табылмады. Авторы мен себебі әзірге белгісіз.',
   'В просмотренных событиях нет записи об отклонении этой версии. Автор и причина пока неизвестны.');
 }

 const Mark=rejected?CircleX:Check;
 return <section className="decision-receipt" aria-label={w('Жоспар бойынша шешім','Решение по плану')}>
  <div className="decision-receipt-heading"><Mark size={22} aria-hidden="true"/><div>
   <h2>{rejected?w('Жоспар қабылданбады','План отклонён'):w('Бекітілген шешім','Утверждённое решение')}</h2>
   {!rejected&&<p>{w('Шешім сақталды. Жеткізушіге тапсырыс жіберілген жоқ.','Решение сохранено. Заказ поставщику не отправлен.')}</p>}
  </div><Badge>{c.t('version')} {plan.version}</Badge></div>
  {!canReadAudit?<p className="decision-receipt-status" role="status">
   {w('Рөліңіз аудит журналын оқуға рұқсат бермейді. Шешімнің авторы, уақыты мен себебі қолжетімсіз.',
      'Ваша роль не позволяет читать журнал. Автор, время и причина решения недоступны.')}
  </p>:loading?<p className="decision-receipt-status" role="status">{w('Шешім туралы мәліметтер журналдан жүктелуде.','Загружаем сведения о решении из журнала.')}</p>:
   unavailable?<div className="decision-receipt-status" role="status"><p>{rejected?
    w('Аудит журналын жүктеу мүмкін болмады. Бас тартудың авторы, уақыты мен себебі әзірге қолжетімсіз.',
      'Не удалось загрузить журнал. Автор, время и причина отклонения пока недоступны.'):
    w('Бекіту мәртебесі сақталған. Автор мен уақыт туралы журналды қазір жүктеу мүмкін емес.',
      'Статус утверждения сохранён. Сейчас не удалось загрузить автора и время из журнала.')}</p>
    <Button secondary onClick={()=>setAttempt(value=>value+1)}>{w('Мәліметтерді қайта жүктеу','Повторить загрузку сведений')}</Button>
   </div>:!receipt?<div className="decision-receipt-status" role="status"><p>{missing}</p>
    {next!==null&&<Button secondary onClick={()=>setCursor(next)}>{w('Журналдан іздеуді жалғастыру','Продолжить поиск в журнале')}</Button>}
   </div>:<>
    <dl className="decision-receipt-facts"><div><dt>{rejected?w('Кім қабылдамады','Кто отклонил'):w('Кім бекітті','Кто утвердил')}</dt>
     <dd>{!actor?w('Автор туралы мәлімет қолжетімсіз','Сведения об авторе недоступны'):
      actor===c.user.id?<><strong>{w('Сіз','Вы')}{c.user.email?' · '+c.user.email:''}</strong>
       <small>{w('Пайдаланушы коды','Код пользователя')}: {actor}</small></>:
       <><span>{w('Пайдаланушы коды','Код пользователя')}</span><strong>{actor}</strong></>}</dd></div>
     <div><dt>{rejected?w('Қашан қабылданбады','Когда отклонён'):w('Қашан бекітілді','Когда утверждено')}</dt>
      <dd>{hasTime?<time dateTime={timestamp}>{decisionTime(timestamp,c.lang,c.organization?.timezone||'UTC')}</time>:
       w('Уақыт туралы мәлімет қолжетімсіз','Сведения о времени недоступны')}</dd></div></dl>
    {(reason||rejected)&&<p className="decision-receipt-reason"><strong>{rejected?w('Бас тарту себебі','Причина отклонения'):
     w('Шешімнің себебі','Причина решения')}:</strong> {reason||w('Журнал жазбасында себеп көрсетілмеген.','В записи журнала причина не указана.')}</p>}
   </>}
  <div className="decision-receipt-actions">
   {!rejected&&<a className="button primary" href={`/api/v1/plans/${plan.id}/export`}><ArrowDownToLine size={17}/>{w('Сатып алу тізімін жүктеу','Скачать список закупки')}</a>}
   {canReadAudit&&<button className="text-button" onClick={()=>c.go('/audit')}>{w('Аудит журналын ашу','Открыть журнал аудита')}<ArrowRight size={16}/></button>}
  </div>
 </section>;
}
