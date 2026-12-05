import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,Button,date,ErrorBox,name,type Context,type Row} from './shared';
import {useSalesMealCatalog} from './SalesMealFilter';
import ManualPortionEditor,{portionCount,type PortionEntry} from './ManualPortionEditor';
import {manualId,manualPreview,manualTarget,savedManualBasis,validManualBudget,type ManualBasis,
 type ManualBasisInput,type ManualBasisView,type SavedManualBasis} from './manualProcurementBasis';
import {stockText} from './stockCopy';
import JobPanel from './JobPanel';
import ManualPortionPrint from './ManualPortionPrint';
import InventoryCoverage from './InventoryCoverage';
import type {NavigationPhase} from './navigationGuard';
import ManualBasisHistory,{ManualActivityRows,basisHistoryLink} from './ManualBasisHistory';
import {activityPage,historyUrl,pageMark,useHistoryPages} from './manualBasisHistoryData';

const path='/procurement/manual-bases';
const basisUrl=basisHistoryLink;
const scope=(c:Context,day:string)=>JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,
 c.dataContext?.source,c.dataContext?.usage_mode,day]);
const unknownWrite=(e:unknown,alreadyUncertain:boolean)=>!(e instanceof ApiError)||[0,408,425,429].includes(e.status)||
 e.status>=500||e.status===409&&['CONCURRENT_RETRY','MANUAL_PROCUREMENT_CONCURRENT_RETRY'].includes(e.code)||
 alreadyUncertain&&[401,403].includes(e.status);
function sendCommand(route:string,body:unknown,key:string){
 return api.request<Row>(route,{method:'POST',body:JSON.stringify(body),headers:{'Idempotency-Key':key},signal:AbortSignal.timeout(30000)});
}
function readRecovery(key:string):Row|null{
 try{const row=JSON.parse(sessionStorage.getItem(key)||'null');return row&&typeof row==='object'&&!Array.isArray(row)?row:null}catch{return null}
}
function storeRecovery(key:string,value:Row|null){
 try{if(value)sessionStorage.setItem(key,JSON.stringify(value));else sessionStorage.removeItem(key)}catch{/* Memory still holds the command for this page. */}
}
function useCommand(c:Context){
 const active=useRef(true),phase=useRef<NavigationPhase>('clean'),pending=useRef(false),token=api.csrf;
 useEffect(()=>{
  active.current=true;
  const unregister=c.registerNavigationBlocker?.({read:()=>phase.current,
   discard:()=>{if(pending.current||phase.current==='uncertain')return false;phase.current='clean';return true}});
  return()=>{active.current=false;unregister?.()};
 },[c.registerNavigationBlocker]);
 return {active:()=>active.current&&api.csrf===token,phase,pending};
}

export function ManualBasisEvidence({basis,c}:{basis:ManualBasis;c:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 return <section className="manual-recipe-result" aria-label={w('Порциялар мен рецептуралар','Порции и рецептуры')}>
  <h3>{basis.name}</h3><p>{basis.reason}</p>
  <p><strong>{date(basis.target_date)} · {c.branchName||c.branch}</strong> · {basis.public_context.usage_mode}</p>
  <table><thead><tr><th>{w('Тағам','Блюдо')}</th><th>{w('Порциялар','Порции')}</th><th>{w('Рецепт нұсқасы','Версия рецепта')}</th></tr></thead>
   <tbody>{basis.portions.map(row=><tr key={row.meal_id}><td>{name(row.meal_name)} · {row.meal_id}</td>
    <td>{row.portions}</td><td>{basis.recipe_evidence.versions[row.meal_id]}</td></tr>)}</tbody></table>
  <details><summary>{w('Рецепт бойынша қажетті шикізат','Валовая потребность по рецептам')} · {basis.requirements.length}</summary>
   <table><thead><tr><th>{w('Ингредиент','Ингредиент')}</th><th>{w('Өңдеуге дейін','До обработки')}</th></tr></thead>
    <tbody>{basis.requirements.map(row=><tr key={row.ingredient_id}><td>{name(row.ingredient_name)} · {row.ingredient_id}</td>
     <td>{row.gross_required} {row.unit}</td></tr>)}</tbody></table></details>
 </section>;
}
function Recorded({basis,c}:{basis:SavedManualBasis;c:Context}){
 return <p>{c.lang==='kk'?'Енгізген қызметкер':'Внёс сотрудник'} · {basis.actor_id} · <time dateTime={basis.created_at}>
  {new Date(basis.created_at).toLocaleString(c.lang==='kk'?'kk-KZ':'ru-RU',{timeZone:c.dataContext?.timezone||'UTC'})}</time></p>;
}
export function SealedManualBasis({row,c,disabled=false}:{row:Row;c:Context;disabled?:boolean}){
 const evidence=row.manual_basis_evidence;
 return savedManualBasis(evidence,c,row.manual_basis_id,row.target_date)?
  <details className="panel detail-panel" data-testid="sealed-manual-basis"><summary>
   {c.lang==='kk'?'Қолмен енгізілген порциялар':'Порции, введённые вручную'} · {evidence.name}</summary>
   <Recorded basis={evidence} c={c}/><ManualPortionPrint c={c} basis={evidence} basisId={row.manual_basis_id} day={row.target_date} disabled={disabled} freshness={row.input_freshness}/>
   <ManualBasisEvidence basis={evidence} c={c}/></details>:
  <p className="alert warning" role="alert">{c.lang==='kk'?'Сақталған порцияларды растау мүмкін болмады.':'Не удалось подтвердить сохранённые порции.'}</p>;
}
function Failure({c,error}:{c:Context;error:unknown}){
 if(!error)return null;
 const code=error instanceof ApiError?error.code:'',stock=stockText(c.lang)(code);
 if(code&&stock!==code)return <p role="alert">{stock} {code==='STOCK_RECIPE_NOT_ACTIVE'&&
  <button type="button" className="text-button" onClick={()=>c.go('/inventory?task=recipes')}>{c.lang==='kk'?'Рецепттерді тексеру':'Проверить рецепты'}</button>}</p>;
 return <><ErrorBox error={error} t={c.t}/>{error instanceof ApiError&&<InventoryCoverage context={c} code={code} details={error.details} t={c.t} lang={c.lang} go={c.go}/>}</>;
}

function Create({c,day}:{c:Context;day:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const catalog=useSalesMealCatalog(c),command=useCommand(c),request=useRef<AbortController|null>(null);
 const [title,setTitle]=useState(''),[reason,setReason]=useState(''),[entries,setEntries]=useState<PortionEntry[]>([]);
 const [preview,setPreview]=useState<ManualBasis|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null);
 const [uncertain,setUncertain]=useState(false),key=useRef('');
 useEffect(()=>()=>{request.current?.abort();request.current=null},[]);
 const menu=new Map(catalog.meals.map(row=>[row.meal_id,row.meal_name]));
 const input:ManualBasisInput={branch_id:c.branch,target_date:day,name:title.trim(),reason:reason.trim(),
  portions:entries.map(row=>({meal_id:row.id,portions:portionCount(row.portions,true)??-1}))};
 const valid=Boolean(c.online&&api.csrf&&catalog.status==='ready'&&input.name&&input.reason.length>=3&&
  !/[\p{C}]/u.test(input.name+input.reason)&&input.portions.length>0&&input.portions.some(row=>row.portions>0)&&
  input.portions.every(row=>menu.has(row.meal_id)&&row.portions>=0));
 function edit(action:()=>void){
  if(command.pending.current||uncertain)return;
  request.current?.abort();request.current=null;setBusy(false);setError(null);setPreview(null);key.current='';
  command.phase.current='dirty';action();
 }
 async function inspect(){
  if(!valid||busy||uncertain)return;
  const controller=new AbortController();request.current=controller;setBusy(true);setPreview(null);setError(null);
  const timer=window.setTimeout(()=>controller.abort(),30000);
  try{
   const data=await api.request<Row>(path+'/preview',{method:'POST',body:JSON.stringify(input),signal:controller.signal});
   if(!command.active()||request.current!==controller)return;
   if(!manualPreview(data,c,day,input)||!data.portions.every(row=>menu.get(row.meal_id)===row.meal_name))
    throw Error(w('Алдын ала нәтиже мәзірге сәйкес келмеді.','Предварительный расчёт не соответствует выбранному меню.'));
   setPreview(data);
  }catch(e){if(command.active()&&request.current===controller)setError(e)}
  finally{window.clearTimeout(timer);if(command.active()&&request.current===controller){setBusy(false);request.current=null}}
 }
 async function save(){
  if(!valid||!preview||busy||command.pending.current)return;
  setBusy(true);setError(null);command.pending.current=true;command.phase.current='pending';
  const recovery='asboljam-manual-save:'+scope(c,day)+':'+preview.preview_fingerprint;
  const old=readRecovery(recovery);
  key.current=key.current||(manualId(old?.key)?old!.key:crypto.randomUUID());
  storeRecovery(recovery,{key:key.current});
  try{
   const receipt=await sendCommand(path,{...input,expected_fingerprint:preview.preview_fingerprint},key.current);
   if(!command.active())return;
   if(!manualId(receipt?.id)||receipt.organization_id!==c.user.organization_id||receipt.branch_id!==c.branch||
    receipt.target_date!==day||receipt.demand_basis!=='manual_portions'||receipt.preview_fingerprint!==preview.preview_fingerprint)
    throw Error(w('Сақтау жауабы расталмады. Сол әрекетті қайта тексеріңіз.','Ответ о сохранении не подтверждён. Повторите ту же команду.'));
   storeRecovery(recovery,null);command.phase.current='clean';command.pending.current=false;
   c.go(basisUrl(c.branch,receipt.id));
  }catch(e){if(command.active()){
   const unsure=unknownWrite(e,uncertain);setUncertain(unsure);command.phase.current=unsure?'uncertain':'dirty';setError(e);
   if(!unsure){storeRecovery(recovery,null);key.current='';setPreview(null)}
  }}finally{if(command.active()){command.pending.current=false;setBusy(false)}}
 }
 return <div className="manual-recipe-form">
  <p>{w('Тағамдар мен порцияларды таңдаңыз. Әр таңдалған тағамның осы күнге белсенді рецепті қажет. Кемінде бір порция оң болуы керек.','Выберите блюда и укажите порции. Для каждого выбранного блюда нужен активный на эту дату рецепт. Хотя бы у одного блюда должно быть больше нуля порций.')}</p>
  <fieldset className="manual-basis-fields" disabled={command.pending.current||uncertain}>
   <label>{w('Есеп атауы','Название расчёта')}<input maxLength={120} value={title} onChange={e=>edit(()=>setTitle(e.target.value))}/></label>
   <label>{w('Осы порциялардың негізі','Почему выбраны эти порции')}<input maxLength={1000} value={reason} onChange={e=>edit(()=>setReason(e.target.value))}/></label>
   <ManualPortionEditor c={c} catalog={catalog} entries={entries} edit={rows=>edit(()=>setEntries(rows))} allowZero max={1000}/>
  </fieldset>
  {!preview&&<Button secondary disabled={!valid||busy} onClick={inspect}>{w('Порциялар мен рецепттерді тексеру','Проверить порции и рецептуры')}</Button>}
  {preview&&<><ManualBasisEvidence basis={preview} c={c}/>
   <p>{w('Сақтағаннан кейін бұл порциялар мен себеп сатып алу есебінің негізі болады.','После сохранения эти порции и причина станут основанием для расчёта закупки.')}</p>
   <Button disabled={!valid||busy} onClick={save}>{uncertain?w('Сақтау нәтижесін тексеру','Проверить результат сохранения'):w('Осы порцияларды сақтау','Сохранить эти порции')}</Button></>}
  <Failure c={c} error={error}/>
 </div>;
}

function Saved({c,day,id,suggested}:{c:Context;day:string;id:string;suggested:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,command=useCommand(c);
 const recovery='asboljam-manual-run:'+scope(c,day)+':'+id;
 const [previous]=useState(()=>readRecovery(recovery));
 const recovered=typeof previous?.key==='string'&&manualId(previous.key)&&typeof previous.budget==='string'&&validManualBudget(previous.budget);
 const key=useRef<string>(recovered?previous!.key:'');
 const [budget,setBudget]=useState<string>(recovered?previous!.budget:suggested),[run,setRun]=useState<string>(recovered&&manualId(previous?.run)?previous!.run:'');
 const [uncertain,setUncertain]=useState(Boolean(recovered&&!run)),[busy,setBusy]=useState(false);
 const [basis,setBasis]=useState<ManualBasisView|null>(null),[error,setError]=useState<unknown>(null),[loading,setLoading]=useState(true),[attempt,setAttempt]=useState(0);
 const [variant,setVariant]=useState(''),[existingRun,setExistingRun]=useState('');
 const writer=['manager','admin'].includes(c.user.role);
 const activityPath=basis?historyUrl(path+'/'+encodeURIComponent(id)+'/activity',c.branch):null;
 const activity=useHistoryPages(c,activityPath,raw=>activityPage(raw,c,basis!.target_date,id,basis!.preview_fingerprint),row=>row.run_id);
 const complete=activity.loaded&&!activity.partial&&!activity.unknown&&!activity.next;
 const listed=activity.items.length>0,newVariant=listed&&variant!==''&&variant===activity.first;
 const queueVisible=writer&&!existingRun&&(uncertain||complete&&(!listed||newVariant));
 useEffect(()=>{
  const controller=new AbortController();let active=true;
  const timer=window.setTimeout(()=>controller.abort(),30000);
  setLoading(true);setBasis(null);setError(null);
  void api.request<Row>(path+'/'+encodeURIComponent(id)+'?'+new URLSearchParams({branch_id:c.branch}),{signal:controller.signal})
   .then(data=>{
    if(!active||!command.active())return;
    if(!['unchanged','changed','unknown'].includes(data?.input_freshness)||!savedManualBasis(data,c,id,data?.target_date))
     throw Error(w('Сақталған негізді растау мүмкін болмады.','Не удалось подтвердить сохранённое основание.'));
    setBasis(data as ManualBasisView);
   }).catch(e=>{if(active&&command.active())setError(e)}).finally(()=>{window.clearTimeout(timer);if(active&&command.active())setLoading(false)});
  return()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[attempt,c.branch,id,c.revision]);
 const current=basis&&basis.input_freshness==='unchanged'&&basis.target_date===day;
 async function queue(){
  if(!basis||!queueVisible||!c.online||!api.csrf||busy||run||command.pending.current||!validManualBudget(budget)||!current&&!uncertain)return;
  setBusy(true);setError(null);command.pending.current=true;command.phase.current='pending';
  let submitted=false;
  try{
   if(!uncertain){
    const latest=await api.request<Row>(activityPath!,{signal:AbortSignal.timeout(30000)});
    if(!command.active())return;
    const head=activityPage(latest,c,basis.target_date,id,basis.preview_fingerprint);
    if(head.partial||head.unknown||pageMark(head)!==activity.first){
     setVariant('');activity.reload();setError(Error(w('Есептер тізімі өзгерді. Қолда бар нұсқаларды қайта қараңыз.','Список расчётов изменился. Проверьте существующие варианты ещё раз.')));
     command.phase.current='clean';return;
    }
   }
   key.current=key.current||crypto.randomUUID();storeRecovery(recovery,{key:key.current,budget});submitted=true;
   const receipt=await sendCommand('/procurement',{branch_id:c.branch,manual_basis_id:id,budget,strategy:'point'},key.current);
   if(!command.active())return;
   if(receipt?.status!=='queued'||!manualId(receipt.run_id))throw Error(w('Есептеу тапсырмасын растау мүмкін болмады.','Ответ о запуске расчёта не подтверждён.'));
   storeRecovery(recovery,{key:key.current,budget,run:receipt.run_id});setRun(receipt.run_id);
   setUncertain(false);command.phase.current='clean';
  }catch(e){if(command.active()){
   const unsure=submitted&&unknownWrite(e,uncertain);setError(e);setUncertain(unsure);command.phase.current=unsure?'uncertain':'clean';
   if(!submitted){activity.reload();setVariant('')}
   if(!unsure){key.current='';storeRecovery(recovery,null)}
  }}finally{if(command.active()){command.pending.current=false;setBusy(false)}}
 }
 async function openResult(resultId:string,own=false){
  if(!manualId(resultId)||!basis)return;
  try{
   const plan=await api.request<Row>('/plans/'+encodeURIComponent(resultId),{signal:AbortSignal.timeout(30000)});
   if(!command.active())return;
   const result=plan?.result||plan;
   if(plan.id!==resultId||plan.branch_id!==c.branch||plan.forecast_id!==null||result.demand_basis!=='manual_portions'||
     plan.manual_basis_id!==id||result.manual_basis_id!==id||result.target_date!==basis.target_date||
     !savedManualBasis(result.manual_basis_evidence,c,id,basis.target_date)||
     result.manual_basis_evidence.preview_fingerprint!==basis.preview_fingerprint)
    throw Error(w('Бұл нәтиженің осы порцияларға тиесілі екені расталмады.','Не удалось подтвердить, что результат относится к этим порциям.'));
   if(own){command.phase.current='clean';storeRecovery(recovery,null)}c.go('/procurement/'+encodeURIComponent(resultId));
  }catch(e){if(command.active())setError(e)}
 }
 if(loading)return <p role="status">{w('Сақталған порциялар тексерілуде…','Проверяем сохранённые порции…')}</p>;
 if(!basis)return <><Failure c={c} error={error}/><Button secondary onClick={()=>setAttempt(x=>x+1)}>{c.t('retry')}</Button></>;
 return <div className="manual-recipe-form">
  <Recorded basis={basis} c={c}/><ManualPortionPrint c={c} basis={basis} basisId={id} day={basis.target_date} disabled={busy||uncertain||command.pending.current} freshness={basis.input_freshness}/>
  <ManualBasisEvidence basis={basis} c={c}/>
  {!current&&<p className="alert warning" role="status">{basis.target_date!==day?
   w('Негіз басқа ауысым күніне сақталған. Бүгінгі күн үшін порцияларды қайта таңдаңыз.','Основание сохранено на другую смену. Для сегодняшней закупки выберите порции заново.'):
   w('Сақталған мәзір немесе рецептура өзгерген немесе расталмады. Порцияларды қайта тексеріңіз.','Сохранённое меню или рецептура изменились либо не подтверждены. Заново проверьте порции.')}</p>}
  <section className="manual-history" data-testid="manual-basis-activity"><h3>{w('Осы порциялар бойынша есептер','Расчёты по этим порциям')}</h3>
   {activity.loading&&<p role="status">{w('Бұрынғы есептер тексерілуде…','Проверяем предыдущие расчёты…')}</p>}
   {activity.error&&<p role="alert">{w('Осы порцияларға қатысты есептер расталмады.','Не удалось проверить расчёты по этим порциям.')} <button type="button" className="text-button" onClick={activity.reload}>{c.t('retry')}</button></p>}
   {(activity.partial||activity.unknown>0)&&<p role="status">{w('Есептер тарихы толық расталмады.','История расчётов подтверждена не полностью.')} <button type="button" className="text-button" onClick={activity.reload}>{c.t('retry')}</button></p>}
   {!listed&&complete&&<p role="status">{w('Бұл порциялар бойынша есептер әзірге жоқ.','По этим порциям пока нет расчётов.')}</p>}
   {listed&&<ManualActivityRows c={c} items={activity.items} disabled={busy||uncertain||!!run} openResult={id=>void openResult(id)} openRun={id=>{setExistingRun(id);setError(null)}}/>}
   {activity.next&&!activity.error&&<button type="button" className="text-button" disabled={activity.loading} onClick={activity.more}>{w('Бұрынғы есептерді көрсету','Показать предыдущие расчёты')}</button>}
   {!run&&!existingRun&&writer&&current&&listed&&complete&&!uncertain&&<>
    <p>{w('Алдыңғы нұсқаларды тексеріңіз. Қайта есептеу жеке нұсқа жасайды. Екі сатып алуды да бекітсеңіз, бір қажеттілік екі рет есептелуі мүмкін.','Проверьте предыдущие варианты. Новый расчёт создаст отдельную закупку. Если утвердить обе, одна потребность может быть учтена дважды.')}</p>
    {!newVariant&&<button type="button" className="button secondary" onClick={()=>setVariant(activity.first)}>{w('Басқа нұсқаны есептеу','Рассчитать другой вариант')}</button>}</>}
  </section>
  {queueVisible&&!run&&<><p>{w('Есеп осы күнгі саналған қалдықтарды, жарамды партияларды, жеткізу шарттарын және бюджетті ескереді. Нәтижені басқарушы бөлек бекітеді.','Расчёт учтёт посчитанные на эту дату остатки, годные партии, условия поставщиков и бюджет. Готовую закупку управляющий утверждает отдельно.')}</p>
   <label>{w('Сатып алу бюджеті, ₸','Бюджет закупки, ₸')}<input inputMode="decimal" maxLength={13} value={budget} disabled={busy||uncertain||!current} onChange={e=>{
    setBudget(e.target.value.replace(',','.'));key.current='';setError(null);
   }}/></label>
   {!!suggested&&!recovered&&suggested===budget&&<small>{w('Бюджет сілтемеден алынды. Есептеуді бастамас бұрын соманы тексеріңіз.','Бюджет подставлен из ссылки. Проверьте сумму перед запуском расчёта.')}</small>}
   {!!budget&&!validManualBudget(budget)&&<small>{w('0–1 000 000 000 ₸. Үтірден кейін екі таңбаға дейін.','От 0 до 1 000 000 000 ₸, до двух знаков после запятой.')}</small>}
   <Button disabled={!c.online||!api.csrf||busy||!validManualBudget(budget)||!current&&!uncertain} onClick={queue}>
    {uncertain?w('Есептеу тапсырмасын тексеру','Проверить запуск расчёта'):w('Осы порциялар бойынша сатып алуды есептеу','Рассчитать закупку по этим порциям')}</Button></>}
  {!!(run||existingRun)&&<JobPanel key={(run||existingRun)+':'+attempt} runId={run||existingRun} t={c.t} onDone={result=>void openResult(result,!!run)} onDismiss={()=>{
   if(run){setRun('');key.current='';storeRecovery(recovery,null)}setExistingRun('');setError(null);setVariant('');activity.reload();
  }}/>}
  <Failure c={c} error={error}/>
  {(run||existingRun)&&!!error&&<button className="text-button" onClick={()=>setAttempt(x=>x+1)}>{w('Нәтижені қайта тексеру','Повторно проверить результат')}</button>}
  {!busy&&!uncertain&&!run&&!existingRun&&<button className="text-button" type="button" onClick={()=>c.go(basisUrl(c.branch))}>{w('Сақталған порцияларға оралу','Вернуться к сохранённым порциям')}</button>}
 </div>;
}

export default function ManualProcurement({context:c}:{context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,day=manualTarget(c);
 const query=new URLSearchParams(c.route.split('?')[1]||''),id=query.get('manual_basis_id'),branch=query.get('branch_id');
 const budget=query.get('budget')||'',suggested=validManualBudget(budget)?budget:'';
 const writer=['manager','admin'].includes(c.user.role);
 if(!day||!writer&&c.user.role!=='analyst')return <p className="alert warning" role="status">{w('Осы филиалда қолмен сатып алуды есептеу қолжетімсіз.','Ручной расчёт закупки для этого филиала недоступен.')}</p>;
 if(id!==null&&(!manualId(id)||branch!==c.branch)||branch!==null&&branch!==c.branch)return <p className="alert warning" role="alert">
  {w('Сілтеме таңдалған филиалға сәйкес келмейді.','Ссылка не соответствует выбранному филиалу.')} <button className="text-button" onClick={()=>c.go(basisUrl(c.branch))}>
  {w('Жаңа есеп бастау','Начать новый расчёт')}</button></p>;
 return <section className="panel manual-procurement" data-testid="manual-procurement">
  <h2>{w('Өз порцияларыңыз бойынша сатып алу','Закупка по своим порциям')}</h2>
  {!id&&<p>{w('Порцияларды басқарушы белгілейді. Сату тарихы қажет емес.','Порции задаёт управляющий. История продаж для этого расчёта не требуется.')} <strong>{date(day)}</strong> · {c.branchName||c.branch}</p>}
  {id?<Saved key={JSON.stringify([scope(c,day),id,suggested,api.csrf])} c={c} day={day} id={id} suggested={suggested}/>:<>
   <ManualBasisHistory key={scope(c,day)+api.csrf} c={c} today={day}/>
   {writer&&<><h3>{w('Жаңа порцияларды енгізу','Ввести новые порции')}</h3><Create key={scope(c,day)+api.csrf} c={c} day={day}/></>}</>}
 </section>;
}
