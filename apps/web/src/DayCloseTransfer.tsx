import {readPosFile,posFileAccept,posFileError,posFileHint,posEncodingLabel,matchesPosFile,matchesPosText,pastedPosDigest,declaredPosDelimiter,posDelimiterMessage,type PosFile} from './posFile';
import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,type Context,type Row} from './shared';
import type {NavigationPhase} from './navigationGuard';
import {useWorkdayData} from './workdayData';
import PosterDraftTransfer from './PosterDraftTransfer';
import {PosColumnHints,readPosColumnHints,repeatedScopeMessage} from './PosColumnHints';
import './day-close-transfer.css';

export type TransferControl={phase:NavigationPhase;discard:()=>boolean};
type Mapping={columns:Record<string,string>;date_format:string;decimal_separator:string;ignored_columns:string[]};
type Preview={received_file_sha256?:string;received_file_encoding?:string;kind:string;branch_id:string;business_date:string;expected_version:number;data_origin:string;valid:boolean;can_apply:boolean;proposal_sha256:string|null;received_text_sha256:string;mapping_sha256:string;counts:{rows_seen:number;rows_checked:number;matched_meals:number;filled_fields:number;unchanged_fields:number};scan_complete:boolean;errors:{row_number:number;field:string;code:string}[];conflicts:{meal_id:string;field:string;code:string;current:unknown;incoming:unknown}[];preview:{meal_id:string;meal_name:string;units_sold:number;price_kzt:string|null;filled_fields:string[]}[];draft_only:boolean;operational_writes:boolean};
export type TransferProps={c:Context;data:Row;disabledReason:string;onControl:(control:TransferControl)=>void;onApplied:(receipt:Row,rows:Preview['preview'])=>Promise<void>;onReload:()=>Promise<void>};
const fields=['meal_id','units_sold','price_kzt','date','branch_id','data_origin'];
const labels:Record<string,[string,string]>={meal_id:['Тағам коды','Код блюда'],units_sold:['Сатылған порция','Продано порций'],price_kzt:['Бір порция бағасы, ₸','Цена порции, ₸'],date:['Файлдағы күн','Дата в файле'],branch_id:['Файлдағы бөлімше коды','Код филиала в файле'],data_origin:['Файлдағы деректердің шығу тегі','Происхождение данных в файле'],sales_unit:['Сатылым бірлігі','Единица продаж'],currency:['Валюта','Валюта']};
const blankMapping=():Mapping=>({columns:{},date_format:'%Y-%m-%d',decimal_separator:'.',ignored_columns:[]});
const digest=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

/** Sparse sales stay in a draft; CSV contents and exact retry commands live only in memory. */
export default function DayCloseTransfer(props:TransferProps){
 const {c,data,disabledReason}=props;
 const copy=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [source,setSource]=useState<'none'|'csv'|'poster'>('none');
 const [revision,retry]=useState(0);
 const status=useWorkdayData(c,c.dataContext?.data_origin==='REAL'&&data.data_origin==='REAL'?'/day-close/poster/status?branch_id='+encodeURIComponent(c.branch):null,revision);
 const enabled=status.data?.branch_id===c.branch&&status.data?.enabled===true;
 return <section className="day-close-transfer" aria-label={copy('Касса сатылымын жобаға қосу','Продажи кассы в черновик')}>
  <h2>{copy('Кассадан сатылымды толтыру','Заполнить продажи из кассы')}</h2>
  {disabledReason&&<p role="status">{disabledReason}</p>}
  {enabled&&source==='none'&&<p>{copy('Сатылған порцияларды Poster есебінен, файлдан немесе кестеден алыңыз. Жобаға қосар алдында нәтижені тексересіз.','Возьмите продажи из Poster, файла или таблицы. Перед переносом в черновик вы проверите результат.')}</p>}
  <PosterDraftTransfer {...props} active={source==='poster'} available={enabled&&source==='none'} choose={open=>setSource(open?'poster':'none')}/>
  <div hidden={source==='poster'}><CsvTransfer {...props} posterAvailable={enabled} choose={open=>setSource(open?'csv':'none')}/></div>
  {status.error&&source==='none'&&<p role="status">{copy('Poster қосылымын тексеру мүмкін болмады.','Не удалось проверить подключение Poster.')} <button className="text-button" onClick={()=>retry(n=>n+1)}>{c.t('retry')}</button></p>}
 </section>;
}

function CsvTransfer({c,data,disabledReason,onControl,onApplied,onReload,choose,posterAvailable}:TransferProps&{choose:(open:boolean)=>void;posterAvailable:boolean}){
 const copy=(kk:string,ru:string)=>c.lang==='kk'?kk:ru,label=(field:string)=>labels[field]?.[c.lang==='kk'?0:1]||field;
 const [open,setOpen]=useState(false),[selectedFile,setSelectedFile]=useState<PosFile|null>(null),[filename,setFilename]=useState(''),[delimiter,setDelimiter]=useState(',');
 const [entryMode,setEntryMode]=useState<'file'|'paste'>('file'),[pastedText,setPastedText]=useState(''),[pastedSha,setPastedSha]=useState('');
 const [headers,setHeaders]=useState<string[]>([]),[mapping,setMapping]=useState<Mapping>(blankMapping),[scopeAck,setScopeAck]=useState(false),[draftAck,setDraftAck]=useState(false);
 const [hints,setHints]=useState<ReturnType<typeof readPosColumnHints>|null>(null);
 const [preview,setPreview]=useState<Preview|null>(null),[busy,setBusy]=useState(''),[uncertain,setUncertain]=useState(false),[error,setError]=useState('');
 const callbacks=useRef({onControl,onApplied,onReload});callbacks.current={onControl,onApplied,onReload};
 const mounted=useRef(true),generation=useRef(0),busyRef=useRef(false),uncertainRef=useRef(false),command=useRef<{body:string;key:string}|null>(null);
 const setPhase=(phase:NavigationPhase)=>callbacks.current.onControl({phase,discard:()=>{if(busyRef.current||uncertainRef.current)return false;reset();return true}});
 function reset(){++generation.current;command.current=null;uncertainRef.current=false;setUncertain(false);setSelectedFile(null);setFilename('');setPastedText('');setPastedSha('');setHeaders([]);setMapping(blankMapping());setScopeAck(false);setDraftAck(false);setPreview(null);setError('');setOpen(false);choose(false);setPhase('clean')}
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;++generation.current;callbacks.current.onControl({phase:'clean',discard:()=>true})}},[]);
 const blocked=Boolean(disabledReason)||Boolean(busy)||uncertain||!c.online;
 const mapped=Object.values(mapping.columns),unused=headers.filter(header=>!mapped.includes(header));
 const missingScope=headers.filter(header=>hints?.scope.has(header)&&mapping.columns[hints.scope.get(header)!]!==header);
 const optional=unused.filter(header=>!hints?.scope.has(header));
 const ready=headers.length>0&&Boolean(hints&&mapping.columns.meal_id&&mapping.columns.units_sold)&&!hints?.duplicates.size&&!missingScope.length&&new Set(mapped).size===mapped.length&&unused.every(header=>mapping.ignored_columns.includes(header));
 const source=c.dataContext?.data_origin==='REAL'?c.dataContext.source:{source_id:'manual_day_close_csv',mapping_version:'day-close-transfer-v1'};
 const isPaste=entryMode==='paste';
 const inputBody=()=>isPaste?{csv_text:pastedText}:{file_base64:selectedFile?.base64};
 const matchesTransfer=(result:Preview|Row)=>isPaste?matchesPosText(pastedSha,result,'transfer'):matchesPosFile(selectedFile,result);
 const common=()=>({branch_id:c.branch,business_date:data.business_date,expected_version:data.version,...inputBody(),delimiter,mapping,declared_data_origin:c.dataContext?.data_origin,declared_sales_unit:'portion',declared_currency:'KZT',source:source?{source_id:source.source_id,mapping_version:source.mapping_version}:null,acknowledge_file_scope:true});
 function invalidate(){++generation.current;setPreview(null);setDraftAck(false);setError('');command.current=null}
 function changeMapping(next:Mapping){invalidate();setScopeAck(false);setMapping(next)}
 function openInput(mode:'file'|'paste'){
  setEntryMode(mode);setDelimiter(mode==='paste'?'\t':',');choose(true);setOpen(true);
 }
 function changeText(text:string){
  invalidate();setPastedText(text);setPastedSha('');setHeaders([]);setHints(null);setMapping(blankMapping());setScopeAck(false);setPhase(text?'dirty':'clean');
  const declared=declaredPosDelimiter(text);
  if(declared)setDelimiter(declared);
 }
 function explain(problem:unknown){
  const code=problem instanceof ApiError?problem.code:'';
  if(code==='POS_DELIMITER_MISMATCH')return posDelimiterMessage(c.lang);
  if(code==='POS_SCOPE_AMBIGUOUS'&&problem instanceof ApiError)return repeatedScopeMessage(problem.details,label,copy);
  if(code==='POS_UNIT_MAPPING_INVALID')return copy('Валюта мен сату бірлігін бөлек тексеріңіз. Бұл бағандарды тауарға немесе сатылған порция санына сәйкестендіруге болмайды.','Подтвердите отдельную проверку валюты и единицы продажи. Они не могут служить кодом блюда или количеством порций.');
  if(code==='POS_HEADER_FORBIDDEN')return copy('Жеке және зерттеу бағандарын файлдан алып тастаңыз. Оларды өткізіп жіберуге болмайды.','Удалите персональные и исследовательские колонки из файла. Их нельзя просто пропустить.');
  if(code==='POS_SCOPE_MAPPING_REQUIRED')return copy('Файлдағы күн, бөлімше және деректердің шығу тегі бағандарын өз өрістеріне сәйкестендіріңіз. Оларды өткізіп жіберуге болмайды.','Сопоставьте колонки даты, филиала и происхождения данных с их полями. Эти колонки нельзя пропустить.');
  if(code==='DAY_CLOSED')return copy('Күн жабылған. Өзгерту үшін оны әдеттегі формада қайта ашыңыз.','День закрыт. Для изменения откройте его снова в обычной форме.');
  if(code==='TRANSFER_CONFLICT')return copy('Сақталған деректермен қайшылық бар. Ешбір мән ауыстырылмады.','Есть конфликт с сохранёнными данными. Значения не заменены.');
  if(code==='TRANSFER_NO_CHANGES')return copy('Жобаға қосатын жаңа мәндер жоқ.','Новых значений для черновика нет.');
  if(code==='TRANSFER_DRAFT_LIMIT')return copy('Қосқаннан кейін жобада 1000-нан астам тағам болады. Файл мен сақталған жобаның құрамын тексеріңіз.','После переноса в черновике будет больше 1000 блюд. Проверьте состав файла и сохранённого черновика.');
  if(code==='STALE_VERSION'||code==='TRANSFER_PREVIEW_CHANGED')return copy('Жоба немесе анықтамалық өзгерді. Сақталған жоба жүктелді; файлды қайта тексеріңіз.','Черновик или справочник изменился. Загружен сохранённый черновик; проверьте файл заново.');
  if(problem instanceof ApiError&&problem.status===403)return c.t('forbidden');
  if(problem instanceof ApiError&&problem.status===0)return copy('Сервермен байланыс жоқ. Тексеруді қайталаңыз.','Нет связи с сервером. Повторите проверку.');
  return copy('Касса файлын, бөлгішті және баған сәйкестігін тексеріңіз.','Проверьте файл кассы, разделитель и сопоставление колонок.');
 }
 function diagnostic(code:string){
  if(code==='SALES_UNIT_MISMATCH')return copy('Сатылым бірлігі бүтін порция болуы керек. Салмақ немесе басқа бірлік автоматты түрлендірілмейді.','Продажи должны быть указаны в целых порциях. Вес и другие единицы автоматически не пересчитываются.');
  if(code==='CURRENCY_MISMATCH')return copy('Баға KZT валютасында болуы керек. Басқа валюта автоматты түрлендірілмейді.','Цена должна быть указана в KZT. Другая валюта автоматически не пересчитывается.');
  if(code.includes('DUPLICATE'))return copy('Тағам қайталанады. Кассада бір күнге бір қорытынды жол дайындаңыз.','Блюдо повторяется. Подготовьте в кассе одну итоговую строку на блюдо за день.');
  if(code.includes('MEAL')||code.includes('IDENTIFIER'))return copy('Тағам коды осы бөлімшенің мәзірінде болуы керек.','Код блюда должен существовать в меню этого филиала.');
  if(code.includes('SCOPE')||code.includes('DATE')||code.includes('BRANCH')||code.includes('ORIGIN'))return copy('Файл таңдалған күнге, бөлімшеге және деректер режиміне сәйкес болуы керек.','Файл должен соответствовать выбранной дате, филиалу и режиму данных.');
  return copy('Бастапқы мәнді және таңдалған форматты тексеріңіз.','Проверьте исходное значение и выбранный формат.');
 }
 async function selectFile(file?:File){
  if(!file||blocked)return;invalidate();setSelectedFile(null);setFilename(file.name);setHeaders([]);setMapping(blankMapping());setScopeAck(false);setPhase('dirty');
  const request=generation.current;busyRef.current=true;setBusy('file');setPhase('pending');
  try{
   const opened=await readPosFile(file);
   if(mounted.current&&generation.current===request){setSelectedFile(opened);setDelimiter(opened.delimiter??',')}
  }catch(error){if(mounted.current&&generation.current===request)setError(posFileError(error,c.lang))}
  finally{if(mounted.current&&generation.current===request){busyRef.current=false;setBusy('');setPhase('dirty')}}
 }
 async function inspect(){
  if(blocked||(isPaste?!pastedText.trim():!selectedFile))return;invalidate();setHeaders([]);const request=generation.current,session=api.csrf;busyRef.current=true;setBusy('inspect');setPhase('pending');
  const current=()=>mounted.current&&generation.current===request&&api.csrf===session;
  try{
   const sha=isPaste?await pastedPosDigest(pastedText):'';
   if(!current())return;
   const result=await api.request<Row>('/imports/pos/inspect',{method:'POST',body:JSON.stringify({branch_id:c.branch,...inputBody(),delimiter})});
   if(!current())return;
   const verified=isPaste?matchesPosText(sha,result,'inspect'):matchesPosFile(selectedFile,result);
   if(!verified||result.validation!=='header_only'||result.branch_id!==c.branch||result.data_origin!==c.dataContext?.data_origin||!Array.isArray(result.headers)||result.headers.some((header:unknown)=>typeof header!=='string'))throw new Error('Unconfirmed headers');
   const next=readPosColumnHints(result,fields);
   setPastedSha(sha);setHints(next);setHeaders(result.headers);setScopeAck(false);setMapping({...blankMapping(),columns:next.suggested});
  }catch(problem){if(current())setError(isPaste&&problem instanceof Error&&['size','text'].includes(problem.message)?copy('Тақырыптар мен ұяшықтарды жай мәтін ретінде көшіріңіз. Шегі — 20 MiB.','Скопируйте заголовки и ячейки обычным текстом объёмом до 20 MiB.'):explain(problem))}finally{if(current()){busyRef.current=false;setBusy('');setPhase('dirty')}}
 }
 function validPreview(result:Preview){return matchesTransfer(result)&&result?.kind==='day_close_sales_transfer'&&result.branch_id===c.branch&&result.business_date===data.business_date&&result.expected_version===data.version&&result.data_origin===c.dataContext?.data_origin&&typeof result.valid==='boolean'&&typeof result.can_apply==='boolean'&&result.draft_only===true&&result.operational_writes===false&&typeof result.scan_complete==='boolean'&&Boolean(result.counts)&&Object.values(result.counts).every(value=>Number.isSafeInteger(value)&&value>=0)&&Array.isArray(result.errors)&&result.errors.every(item=>Number.isSafeInteger(item.row_number)&&typeof item.field==='string'&&typeof item.code==='string')&&Array.isArray(result.conflicts)&&result.conflicts.every(item=>typeof item.meal_id==='string'&&typeof item.field==='string'&&typeof item.code==='string')&&Array.isArray(result.preview)&&result.preview.every(row=>typeof row.meal_id==='string'&&typeof row.meal_name==='string'&&Number.isSafeInteger(row.units_sold)&&row.units_sold>=0&&(row.price_kzt===null||typeof row.price_kzt==='string')&&Array.isArray(row.filled_fields))&&(!result.can_apply||result.valid&&result.scan_complete&&digest(result.proposal_sha256)&&digest(result.received_text_sha256)&&digest(result.mapping_sha256)&&!result.errors.length&&!result.conflicts.length&&result.counts.filled_fields>0)}
 async function check(){
  if(blocked||!ready||!scopeAck||!source)return;invalidate();const request=generation.current,session=api.csrf;busyRef.current=true;setBusy('preview');setPhase('pending');
  const current=()=>mounted.current&&generation.current===request&&api.csrf===session;
  try{const result=await api.request<Preview>('/day-close/transfer/preview',{method:'POST',body:JSON.stringify(common())});if(!current())return;if(!validPreview(result))throw new Error('Unconfirmed preview');setPreview(result)}
  catch(problem){if(current()){
   if(problem instanceof ApiError&&['STALE_VERSION','TRANSFER_PREVIEW_CHANGED','DAY_CLOSED'].includes(problem.code)){busyRef.current=false;setBusy('');reset();await callbacks.current.onReload()}
   else setError(explain(problem));
  }}finally{if(current()){busyRef.current=false;setBusy('');setPhase('dirty')}}
 }
 async function apply(){
  if(busyRef.current||disabledReason||!c.online||(!uncertainRef.current&&(!preview?.can_apply||!draftAck)))return;
  if(!command.current)command.current={body:JSON.stringify({...common(),proposal_sha256:preview!.proposal_sha256,acknowledge_draft_only:true}),key:crypto.randomUUID()};
  const sent=command.current,request=generation.current,session=api.csrf;busyRef.current=true;setBusy('apply');setError('');setPhase('pending');
  const current=()=>mounted.current&&generation.current===request&&api.csrf===session;
  try{const result=await api.request<Row>('/day-close/transfer/apply',{method:'POST',body:sent.body,headers:{'Idempotency-Key':sent.key}});if(!current())return;
   const payload=JSON.parse(sent.body);
   if(result?.branch_id!==payload.branch_id||result.business_date!==payload.business_date||result.data_origin!==payload.declared_data_origin||result.version!==payload.expected_version+1||result.status!=='draft'||!Array.isArray(result.meals)||result.meals.some((meal:Row)=>typeof meal?.meal_id!=='string'||meal.entry!=null&&(typeof meal.entry!=='object'||Array.isArray(meal.entry)||meal.entry.meal_id!==meal.meal_id))||result.transfer?.proposal_sha256!==payload.proposal_sha256||result.transfer?.draft_only!==true||result.transfer?.received_text_sha256!==preview?.received_text_sha256||result.transfer?.mapping_sha256!==preview?.mapping_sha256||!matchesTransfer(result.transfer))throw new Error('Unconfirmed draft transfer receipt');
   const confirmedRows=preview!.preview;busyRef.current=false;setBusy('');reset();await callbacks.current.onApplied(result,confirmedRows);
  }catch(problem){if(!current())return;
   const unknown=!(problem instanceof ApiError)||problem.status===0||problem.status>=500||problem.code==='CONCURRENT_CLOSE';
   uncertainRef.current=unknown;setUncertain(unknown);
   if(!unknown){command.current=null;setPreview(null);setDraftAck(false)}
   if(problem instanceof ApiError&&['STALE_VERSION','TRANSFER_PREVIEW_CHANGED','DAY_CLOSED'].includes(problem.code)){busyRef.current=false;setBusy('');reset();await callbacks.current.onReload();if(mounted.current){choose(true);setOpen(true);setError(explain(problem))}}
   else setError(unknown?'':explain(problem));
  }finally{if(current()){busyRef.current=false;setBusy('');setPhase(uncertainRef.current?'uncertain':'dirty')}}
 }
 const mappingField=(field:string)=><label key={field}>{label(field)}<small>{fields.indexOf(field)<2||[...(hints?.scope.values()||[])].includes(field)?copy('Міндетті','Обязательно'):copy('Міндетті емес','Необязательно')}</small><select aria-label={label(field)} disabled={blocked} value={mapping.columns[field]||''} onChange={event=>{const columns={...mapping.columns};if(event.target.value)columns[field]=event.target.value;else delete columns[field];changeMapping({...mapping,columns,ignored_columns:mapping.ignored_columns.filter(header=>!Object.values(columns).includes(header))})}}><option value="">{copy('Бағанды таңдаңыз','Выберите колонку')}</option>{headers.map(header=><option key={header} value={header} disabled={hints?.units.has(header)||(hints?.scope.has(header)&&hints.scope.get(header)!==field)}>{header}</option>)}</select></label>;
 return <>
  {(open||!posterAvailable)&&<p>{copy('Файлдан немесе кестеден тағам кодтары мен сатылған порция санын алыңыз. Бағасы міндетті емес. Қалған фактілерді күнді жабу алдында өзіңіз тексересіз.','Перенесите коды блюд и проданные порции из файла или таблицы. Цена необязательна. Остальные факты вы проверите перед закрытием дня.')}</p>}
  {!open?<div className="day-transfer-actions">
   <button className="button secondary" disabled={Boolean(disabledReason)||!c.online} onClick={()=>openInput('file')}>{copy('CSV таңдау және тексеру','Выбрать и проверить CSV')}</button>
   <button className="button secondary" disabled={Boolean(disabledReason)||!c.online} onClick={()=>openInput('paste')}>{copy('Кестеден қою','Вставить из таблицы')}</button>
  </div>:<>
   <p className="day-transfer-context"><strong>{c.branchName||c.branch} · {date(data.business_date)}</strong> · {c.dataContext?.data_origin==='SYNTHETIC'?copy('Оқу деректері','Учебные данные'):c.dataContext?.usage_mode==='TEST'?copy('Жасанды тексеру деректері','Искусственные тестовые данные'):copy('Мекеме деректері','Данные заведения')}</p>
   {isPaste?<label>{copy('Сатылым кестесінің ұяшықтары','Ячейки таблицы продаж')}
    <small>{copy('Excel немесе Google Sheets кестесінен тақырыптарды және әр тағамның қорытынды жолын көшіріп, осында қойыңыз. Тағам коды мен порция саны қажет.','Скопируйте из Excel или Google Таблиц заголовки и по одной итоговой строке на блюдо. Вставьте сюда код блюда и количество порций.')}</small>
    <textarea className="day-transfer-paste" rows={5} value={pastedText} disabled={blocked} spellCheck={false} autoComplete="off" aria-label={copy('Сатылым кестесінің ұяшықтары','Ячейки таблицы продаж')} onChange={event=>changeText(event.target.value)}/>
   </label>:<><p>{posFileHint(c.lang)}</p>
   <label>{copy('Сатылым CSV файлы','CSV файл продаж')}<input type="file" accept={posFileAccept} disabled={blocked} onChange={event=>{const file=event.target.files?.[0];event.target.value='';void selectFile(file)}}/></label>
   {filename&&<p className="day-transfer-filename">{filename}{selectedFile&&' · '+posEncodingLabel(selectedFile.encoding)}</p>}</>}
   <div className="day-transfer-grid"><label>{copy('Бөлгіш','Разделитель')}<select disabled={blocked} value={delimiter} onChange={event=>{invalidate();setDelimiter(event.target.value);setHeaders([]);setMapping(blankMapping());setScopeAck(false)}}><option value=",">{copy('Үтір (,)','Запятая (,)')}</option><option value=";">{copy('Нүктелі үтір (;)','Точка с запятой (;)')}</option><option value={'\t'}>{copy('Табуляция','Табуляция')}</option></select></label></div>
   <button className="button secondary" disabled={blocked||(isPaste?!pastedText.trim():!selectedFile)} onClick={inspect}>{copy('Бағандарды оқу','Прочитать колонки')}</button>
   {headers.length>0&&<>
    <p>{copy('Тек баған атаулары оқылды. Ең көбі 1000 қорытынды жол: әр тағамға бір жол. Тағам кодындағы бастапқы нөлдер сақталады.','Прочитаны только заголовки. До 1000 итоговых строк: одна на блюдо. Начальные нули в кодах блюд сохраняются.')}</p>
    <div className="day-transfer-grid">{fields.slice(0,3).map(mappingField)}</div>
    {hints&&<PosColumnHints hints={hints} copy={copy} label={label}/>}
    <details open={Boolean(hints?.scope.size)}><summary>{copy('Файлдағы күнді, бөлімшені және шығу тегін тексеру','Проверить дату, филиал и происхождение в файле')}</summary><div className="day-transfer-grid">{fields.slice(3).map(mappingField)}</div>
     <label>{copy('Файлдағы күн форматы','Формат даты в файле')}<select disabled={blocked} value={mapping.date_format} onChange={event=>changeMapping({...mapping,date_format:event.target.value})}><option value="%Y-%m-%d">YYYY-MM-DD</option><option value="%d.%m.%Y">DD.MM.YYYY</option><option value="%d/%m/%Y">DD/MM/YYYY</option></select></label>
    </details>
    {missingScope.length>0&&!hints?.duplicates.size&&<p className="alert warning" role="status">{copy('Бұл бағандарды өз өрістеріне сәйкестендіру міндетті: ','Эти колонки обязательно сопоставить с их полями: ')}{missingScope.join(', ')}. {copy('Күнді, бөлімшені және деректердің шығу тегін өткізіп жіберуге болмайды.','Дату, филиал и происхождение данных нельзя пропустить.')}</p>}
    {optional.length>0&&<fieldset><legend>{copy('Қолданылмайтын бағандарды растаңыз','Подтвердите колонки, которые не переносим')}</legend>{optional.map(header=><label className="day-transfer-confirm" key={header}><input type="checkbox" disabled={blocked} checked={mapping.ignored_columns.includes(header)} onChange={event=>changeMapping({...mapping,ignored_columns:event.target.checked?[...mapping.ignored_columns,header]:mapping.ignored_columns.filter(value=>value!==header)})}/><span>{hints?.units.has(header)?copy('Бірлік пен валютаны тексеру · ','Проверить единицу или валюту · '):copy('Өткізіп жіберу: ','Пропустить: ')}{header}</span></label>)}</fieldset>}
    {Boolean(hints?.units.size)&&<p>{copy('Касса файлындағы валюта мен сату бірлігі әр жолда тексеріледі. Тек теңгемен және порциямен берілген деректер жарайды.','Валюта и единица продаж из файла проверяются в каждой строке. Для переноса нужны тенге и порции.')}</p>}
    <div className="day-transfer-grid"><label>{copy('Ондық белгі','Десятичный разделитель')}<select disabled={blocked} value={mapping.decimal_separator} onChange={event=>changeMapping({...mapping,decimal_separator:event.target.value})}><option value=".">{copy('Нүкте (.)','Точка (.)')}</option><option value=",">{copy('Үтір (,)','Запятая (,)')}</option></select></label></div>
    {!ready&&<p role="status">{copy('Тағам коды мен сатылған порция бағандарын таңдаңыз. Әр баған бір өріске сәйкес болсын; қалғанын өткізіп жіберуді ашық растаңыз.','Выберите колонки кода блюда и проданных порций. Сопоставьте каждую колонку одному полю, остальные явно отметьте для пропуска.')}</p>}
    <label className="day-transfer-confirm"><input type="checkbox" disabled={blocked} checked={scopeAck} onChange={event=>{invalidate();setScopeAck(event.target.checked)}}/><span>{isPaste?copy('Растаймын: кесте осы бөлімше мен күнге тиесілі, саны — бүтін порциялар, бағасы — бір порцияға теңге.','Подтверждаю: строки относятся к выбранным филиалу и дате, количество указано в целых порциях, цена — в тенге за порцию.'):copy('Растаймын: файл тек осы бөлімше мен күнге тиесілі; саны — бүтін порциялар, бағасы — бір порцияға теңге.','Подтверждаю: файл относится только к указанным филиалу и дате; количество — целые порции, цена — тенге за порцию.')}</span></label>
    <button className="button secondary" disabled={blocked||!ready||!scopeAck||!source} onClick={check}>{copy('Жобаға қосуды алдын ала тексеру','Проверить перенос в черновик')}</button>
   </>}
   {busy&&<p role="status">{busy==='apply'?copy('Жоба сақталып жатыр…','Сохраняем черновик…'):copy('Файл тексеріліп жатыр…','Проверяем файл…')}</p>}
   {error&&<p className="alert danger" role="alert">{error}</p>}
   {preview&&<div className="day-transfer-result">
    <h3>{copy('Алдын ала тексеру','Предварительная проверка')}</h3><p>{copy('Тексерілген жолдар','Проверено строк')}: {preview.counts.rows_checked} / {preview.counts.rows_seen}. {copy('Толтырылатын мәндер','Значений для заполнения')}: {preview.counts.filled_fields}.</p>
    {!preview.scan_complete&&<p className="alert warning">{copy('Файл толық тексерілмеді. Қосу бұғатталған.','Файл проверен не полностью. Перенос заблокирован.')}</p>}
    {preview.errors.length>0&&<div className="alert danger" role="alert"><strong>{copy('Файлда қате бар. Ештеңе сақталмады.','В файле есть ошибки. Ничего не сохранено.')}</strong><ul>{preview.errors.map((item,index)=><li key={index}>{copy('Жол','Строка')} {item.row_number} · {label(item.field)}: {diagnostic(item.code)}</li>)}</ul></div>}
    {preview.conflicts.length>0&&<div className="alert danger" role="alert"><strong>{copy('Сақталған мәндермен қайшылық бар. Олар ауыстырылмайды.','Есть конфликты с сохранёнными значениями. Они не будут заменены.')}</strong><ul>{preview.conflicts.map((item,index)=><li key={index}>{item.meal_id} · {label(item.field)}: {String(item.current??'—')} → {String(item.incoming??'—')}</li>)}</ul></div>}
    {preview.preview.length>0&&<div className="day-transfer-preview" tabIndex={0} role="region" aria-label={copy('Қосылатын сатылымды қарау','Просмотр переносимых продаж')}><table><thead><tr><th>{copy('Тағам','Блюдо')}</th><th>{copy('Сатылғаны','Продано')}</th><th>{copy('Бағасы, ₸','Цена, ₸')}</th></tr></thead><tbody>{preview.preview.map(row=><tr key={row.meal_id}><td><strong>{row.meal_name}</strong><br/><code>{row.meal_id}</code></td><td>{row.units_sold}</td><td>{row.price_kzt??copy('Көрсетілмеген','Не указана')}</td></tr>)}</tbody></table></div>}
    <p className="day-transfer-incomplete">{copy('Тек бос сатылым мәндері толтырылады. Мекеме жұмыс істеді ме, тағам ұсынылды ма, қолжетімді порциялар, тапшылық, акция және асүй есебі автоматты толтырылмайды. Күн жабылмайды; сатылым есебіне өткізу үшін қалған фактілерді тексеріңіз.','Заполняются только пустые значения продаж. Работа заведения, наличие блюда в меню, доступные порции, нехватка, акция и учёт кухни автоматически не заполняются. День остаётся открытым; проверьте остальные факты перед проведением продаж.')}</p>
    {preview.valid&&!preview.can_apply&&!preview.errors.length&&!preview.conflicts.length&&<p role="status">{copy('Жаңа мәндер жоқ. Сақталған деректер өзгермейді.','Новых значений нет. Сохранённые данные не изменятся.')}</p>}
    {preview.can_apply&&<><label className="day-transfer-confirm"><input type="checkbox" disabled={blocked} checked={draftAck} onChange={event=>setDraftAck(event.target.checked)}/><span>{copy('Тек бос мәндерді жобаға қосып, қалған фактілерді қолмен тексеремін.','Добавлю только пустые значения в черновик и проверю остальные факты вручную.')}</span></label><button className="button primary" disabled={blocked||!draftAck} onClick={apply}>{copy('Жобаға бос мәндерді қосу','Заполнить пустые значения в черновике')}</button></>}
   </div>}
   {uncertain&&<div className="alert warning day-transfer-uncertain" role="alert"><p>{copy('Жауап алынбады. Файл мен сұрау сақталды; сол әрекетті қайта тексеріңіз.','Ответ не получен. Файл и запрос сохранены в памяти; проверьте результат той же операции.')}</p><button className="button secondary" disabled={Boolean(busy)||!c.online} onClick={apply}>{copy('Сол қосуды қайта тексеру','Повторить и проверить перенос')}</button></div>}
   <div className="day-transfer-actions"><button className="text-button" disabled={Boolean(busy)||uncertain} onClick={reset}>{isPaste?copy('Кестеден қосуды тоқтату','Отменить перенос из таблицы'):copy('CSV қосуды тоқтату','Отменить перенос CSV')}</button></div>
   <p className="muted">{isPaste?copy('Қойылған мәтін осы бетте ғана сақталады. Журналда оның бақылау сомасы жазылады.','Вставленный текст хранится в памяти этой страницы. В журнал попадает его контрольная сумма.'):copy('Файл осы бет ашық тұрғанда ғана жадта сақталады. Баға түсімнен есептелмейді; қайталанған тағамдар біріктірілмейді.','Файл хранится только в памяти открытой страницы. Цена не вычисляется из выручки; повторяющиеся блюда не объединяются.')}</p>
  </>}
 </>;
}
