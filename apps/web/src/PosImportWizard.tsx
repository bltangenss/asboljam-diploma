import {readPosFile,posFileAccept,posFileError,posFileHint,posEncodingLabel,matchesPosFile,posDelimiterMessage,type PosFile} from './posFile';
import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,Button,type Context,type ImportBatchView} from './shared';
import {PosColumnHints,readPosColumnHints,repeatedScopeMessage} from './PosColumnHints';
import './pos-import.css';

const fields=['date','branch_id','meal_id','units_sold','available_portions','stockout_flag','is_open','promo','price_kzt','data_origin'];
const labels:Record<string,[string,string]>={date:['Күн','Дата'],branch_id:['Бөлімше коды','Код филиала'],meal_id:['Тағам коды','Код блюда'],units_sold:['Сатылған порция','Продано порций'],available_portions:['Қолжетімді порция','Доступно порций'],stockout_flag:['Тағам таусылды: 0/1','Блюдо закончилось: 0/1'],is_open:['Жұмыс күні: 0/1','Открыто: 0/1'],promo:['Акция: 0/1','Акция: 0/1'],price_kzt:['Бір порция бағасы, ₸','Цена порции, ₸'],data_origin:['Деректердің шығу тегі','Происхождение данных']};
type Mapping={mapping_version:'1';columns:Record<string,string>;date_format:string;decimal_separator:string};
type Inspection={received_file_sha256?:string;received_file_encoding?:string;headers:string[];header_sha256:string;received_pos_text_sha256:string;suggested_columns:Record<string,string>;branch_id:string;data_origin:string;validation:string};
type Report={valid:boolean;errors:{row_number:number;field:string;code:string}[];quality:{rows_checked:number;scan_complete:boolean}};
type Source={source_id:string;mapping_version:string;declared_original_sha256?:string};
type Props={c:Context;source:Source;disabled:boolean;onInvalidate:()=>void;onBusy:(busy:boolean)=>void;onPreview:(batch:ImportBatchView)=>void};
const blankMapping=():Mapping=>({mapping_version:'1',columns:{},date_format:'%Y-%m-%d',decimal_separator:'.'});
const hash=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
// Only an explicit mapping profile is stored. CSV text, filenames and row values stay in memory.
function validSaved(value:unknown,headers:string[]):value is Mapping {
 if(!value||typeof value!=='object')return false;
 const m=value as Mapping;
 return Object.keys(m).sort().join(',')==='columns,date_format,decimal_separator,mapping_version'&&m.mapping_version==='1'&&['%Y-%m-%d','%d.%m.%Y','%d/%m/%Y'].includes(m.date_format)&&['.',','].includes(m.decimal_separator)&&Boolean(m.columns)&&typeof m.columns==='object'&&!Array.isArray(m.columns)&&Object.entries(m.columns).every(([field,column])=>fields.includes(field)&&typeof column==='string'&&headers.includes(column))&&fields.slice(0,-1).every(field=>m.columns[field])&&new Set(Object.values(m.columns)).size===Object.values(m.columns).length;
}

export default function PosImportWizard({c,source,disabled,onInvalidate,onBusy,onPreview}:Props){
 const kk=c.lang==='kk',copy=(a:string,b:string)=>kk?a:b,label=(field:string)=>labels[field]?.[kk?0:1]||field;
 const [selectedFile,setSelectedFile]=useState<PosFile|null>(null),[filename,setFilename]=useState(''),[delimiter,setDelimiter]=useState(','),[inspection,setInspection]=useState<(Inspection&{hints:ReturnType<typeof readPosColumnHints>})|null>(null),[mapping,setMapping]=useState<Mapping>(blankMapping);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[report,setReport]=useState<Report|null>(null),[storageKey,setStorageKey]=useState(''),[saved,setSaved]=useState<Mapping|null>(null),[notice,setNotice]=useState('');
 const version=useRef(0),mounted=useRef(true),busyCallback=useRef(onBusy);busyCallback.current=onBusy;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;++version.current;busyCallback.current(false)}},[]);
 const missing=fields.slice(0,-1).filter(field=>!mapping.columns[field]);
 const unused=inspection?.headers.filter(header=>!Object.values(mapping.columns).includes(header))||[];
 const missingScope=[...(inspection?.hints.scope||[])].filter(([header,field])=>mapping.columns[field]!==header);
 const unmapped=unused.filter(header=>!inspection?.hints.units.has(header));
 const duplicate=new Set(Object.values(mapping.columns)).size!==Object.values(mapping.columns).length;
 const ready=Boolean(inspection&&!missing.length&&!unused.length&&!duplicate&&!missingScope.length&&!inspection.hints.duplicates.size&&!inspection.hints.units.size);
 const blocked=disabled||busy||!c.online;
 function invalidate(){++version.current;setReport(null);setError('');setNotice('');onInvalidate()}
 function changeMapping(next:Mapping){invalidate();setConfirmed(false);setMapping(next)}
 function explain(e:unknown){
  const code=e instanceof ApiError?e.code:'';
  if(code==='POS_DELIMITER_MISMATCH')return posDelimiterMessage(c.lang);
  if(code==='POS_SCOPE_AMBIGUOUS'&&e instanceof ApiError)return repeatedScopeMessage(e.details,label,copy);
  if(code==='POS_SCOPE_MAPPING_REQUIRED')return copy('Файлдағы күнді, филиалды және деректердің шығу тегін өз өрістерімен сәйкестендіріңіз.','Сопоставьте дату, филиал и происхождение из файла с их полями.');
  if(code==='POS_UNIT_MAPPING_INVALID')return copy('Валюта мен сату бірлігі бөлек бағандарда берілсе, файлды күнді жабу бетінде тексеріңіз.','Проверьте выгрузку с отдельными колонками валюты или единицы продаж на странице закрытия дня.');
  if(code==='POS_HEADER_FORBIDDEN')return copy('Жеке немесе зерттеу бағандарын файлдан алып тастаңыз.','Удалите из файла персональные и исследовательские колонки.');
  if(code==='POS_ORIGIN_MISMATCH')return copy('Деректердің шығу тегі жұмыс кеңістігіне сәйкес емес.','Происхождение данных не соответствует рабочему пространству.');
  if(code==='POS_BRANCH_MISMATCH')return copy('Барлық жол таңдалған бөлімшеге тиесілі болуы керек.','Все строки должны относиться к выбранному филиалу.');
  if(code==='POS_FILE_HASH_MISMATCH')return copy('Файлдың хеші сәйкес емес. Дерек көзі баптауын тексеріңіз.','Хеш файла не совпадает. Проверьте настройки источника.');
  if(code==='POS_MAPPING_INVALID')return copy('Міндетті өрістерді бірегей файл бағандарымен сәйкестендіріңіз.','Сопоставьте обязательные поля с отдельными колонками файла.');
  if(e instanceof ApiError&&e.status===403)return c.t('forbidden');
  if(e instanceof ApiError&&e.status===0)return copy('Сервермен байланыс жоқ. Қайта тексеріңіз.','Нет связи с сервером. Повторите проверку.');
  return copy('Касса файлын, бөлгішті және баған атауларын тексеріңіз. Қате түзелмесе, кейін қайталаңыз.','Проверьте файл кассы, разделитель и названия колонок. Если ошибка остаётся, повторите позже.');
 }
 async function selectFile(file?:File){
  if(!file||blocked)return;invalidate();const next=version.current;setSelectedFile(null);setFilename(file.name);setInspection(null);setMapping(blankMapping());setConfirmed(false);setSaved(null);setStorageKey('');
  setBusy(true);onBusy(true);
  try{
   const opened=await readPosFile(file);
   if(mounted.current&&version.current===next){setSelectedFile(opened);setDelimiter(opened.delimiter??',')}
  }catch(error){if(mounted.current&&version.current===next)setError(posFileError(error,c.lang))}
  finally{if(mounted.current&&version.current===next){setBusy(false);onBusy(false)}}
 }
 async function inspect(){
  if(blocked||!selectedFile)return;invalidate();const next=version.current,session=api.csrf;setBusy(true);onBusy(true);setInspection(null);setSaved(null);setStorageKey('');setConfirmed(false);
  const current=()=>mounted.current&&version.current===next&&api.csrf===session;
  try{
   const result=await api.request<Inspection>('/imports/pos/inspect',{method:'POST',body:JSON.stringify({branch_id:c.branch,file_base64:selectedFile?.base64,delimiter})});
   if(!current())return;
   if(!matchesPosFile(selectedFile,result)||result.validation!=='header_only'||result.branch_id!==c.branch||result.data_origin!==c.dataContext?.data_origin||!Array.isArray(result.headers))throw new Error('Invalid inspection');
   const hints=readPosColumnHints(result,fields);
   setInspection({...result,hints});setMapping({...blankMapping(),columns:hints.suggested});
   const key='asboljam-pos-mapping-v1:'+await hash(JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,source.source_id,source.mapping_version,c.dataContext?.data_origin,delimiter,result.header_sha256]));
   if(!current())return;setStorageKey(key);
   try{const raw=localStorage.getItem(key),value=raw?JSON.parse(raw):null;if(validSaved(value,result.headers))setSaved(value)}catch{setNotice(copy('Браузер баптауды сақтай алмайды. Сәйкестендіруді қолмен орындаңыз.','Браузер не может хранить настройки. Сопоставьте колонки вручную.'))}
  }catch(e){if(current())setError(explain(e))}finally{if(current()){setBusy(false);onBusy(false)}}
 }
 async function preview(){
  if(blocked||!ready||!confirmed)return;invalidate();const next=version.current,session=api.csrf;setBusy(true);onBusy(true);
  const current=()=>mounted.current&&version.current===next&&api.csrf===session;
  try{
   const result=await api.request<{adapter:Report;batch:ImportBatchView|null}>('/imports/pos/preview',{method:'POST',body:JSON.stringify({branch_id:c.branch,file_base64:selectedFile?.base64,delimiter,mapping,declared_data_origin:c.dataContext?.data_origin,declared_sales_unit:'portion',declared_currency:'KZT',source})});
   if(!current())return;
   if(!result.adapter||typeof result.adapter.valid!=='boolean'||!Array.isArray(result.adapter.errors)||!result.adapter.quality||typeof result.adapter.quality.rows_checked!=='number'||typeof result.adapter.quality.scan_complete!=='boolean'||result.adapter.errors.some(item=>!Number.isInteger(item.row_number)||typeof item.field!=='string'||typeof item.code!=='string'))throw new Error('Invalid preview');
   if(result.adapter.valid&&result.batch){
    const batch=result.batch;
    if(!matchesPosFile(selectedFile,batch.source?.pos_adapter)||batch.kind!=='daily_sales'||batch.mode!=='append'||!batch.id||!Array.isArray(batch.branch_ids)||batch.branch_ids.some(branch=>branch!==c.branch)||batch.source?.data_origin!==c.dataContext?.data_origin||typeof batch.can_commit!=='boolean'||typeof batch.valid!=='boolean'||!Array.isArray(batch.preview)||batch.preview.some(row=>row.branch_id!==c.branch||row.data_origin!==c.dataContext?.data_origin))throw new Error('Invalid batch');
    onPreview(batch);
   }else if(result.adapter.valid||result.batch)throw new Error('Invalid batch');
   setReport(result.adapter);
  }catch(e){if(current())setError(explain(e))}finally{if(current()){setBusy(false);onBusy(false)}}
 }
 function saveMapping(){if(!ready||!storageKey||!inspection)return;try{localStorage.setItem(storageKey,JSON.stringify(mapping));setSaved(mapping);setNotice(copy('Баған сәйкестігі осы браузерде сақталды.','Сопоставление сохранено в этом браузере.'))}catch{setNotice(copy('Браузер баптауды сақтай алмады.','Браузер не смог сохранить настройки.'))}}
 function forgetMapping(){try{localStorage.removeItem(storageKey);setSaved(null);setNotice(copy('Сақталған баптау өшірілді.','Сохранённые настройки удалены.'))}catch{setNotice(copy('Баптауды өшіру мүмкін болмады.','Не удалось удалить настройки.'))}}
 const diagnostic=(code:string)=>{
  if(['INVALID_DECIMAL','INVALID_INTEGER','INVALID_FLAG','INVALID_DATE','INVALID_IDENTIFIER','INVALID_VALUE','MISSING_OR_OVERSIZED_VALUE'].includes(code))return copy('Нақты мәнді және таңдалған форматты тексеріңіз.','Проверьте исходное значение и выбранный формат.');
  if(code==='SALES_EXCEED_AVAILABLE')return copy('Сатылған саны қолжетімді порциядан асады.','Продано больше доступных порций.');
  if(code==='DUPLICATE_KEY')return copy('Бір күн, бөлімше және тағам қайталанады. Алдын ала қолмен біріктіріңіз.','Повторяется дата, филиал и блюдо. Подготовьте итоговую дневную строку в источнике.');
  if(code==='POSSIBLE_PERSONAL_DATA'||code==='PERSONAL_OR_ORACLE_COLUMN')return copy('Жеке не зерттеу дерегінің белгісі бар. Бастапқы файлды тексеріңіз.','Обнаружен признак персональных или исследовательских данных. Проверьте исходный файл.');
  if(code==='ORIGIN_CONFLICT')return copy('Шығу тегі расталған режимге сәйкес емес.','Происхождение не совпадает с подтверждённым режимом.');
  return copy('Бастапқы файлды тексеріп, қатені түзетіңіз.','Проверьте и исправьте исходный файл.');
 };
 return <section className="pos-wizard" aria-label={copy('Касса CSV сәйкестендіруі','Сопоставление CSV кассы')}>
  <h3>{copy('Касса экспортының бағандарын сәйкестендіру','Сопоставить колонки экспорта кассы')}</h3>
  <p>{copy('Бір жол — бір күн, бөлімше және тағам. Бөлімше мен тағам кодтары анықтамалықта болуы керек.','Одна строка — день, филиал и блюдо. Коды филиала и блюда должны быть в справочниках.')} {posFileHint(c.lang)}</p>
  <label>{copy('Касса CSV файлы','CSV файл кассы')}<input type="file" accept={posFileAccept} disabled={blocked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void selectFile(file)}}/></label>
  {filename&&<p className="pos-filename">{filename}{selectedFile&&' · '+posEncodingLabel(selectedFile.encoding)}</p>}
  <div className="pos-controls"><label>{copy('Бөлгіш','Разделитель')}<select value={delimiter} disabled={blocked} onChange={e=>{invalidate();setDelimiter(e.target.value);setInspection(null);setMapping(blankMapping());setSaved(null);setStorageKey('');setConfirmed(false)}}><option value=",">{copy('Үтір (,)','Запятая (,)')}</option><option value=";">{copy('Нүктелі үтір (;)','Точка с запятой (;)')}</option><option value={'\t'}>{copy('Табуляция','Табуляция')}</option></select></label><Button secondary disabled={blocked||!selectedFile||!c.branch} onClick={inspect}>{copy('Бағандарды оқу','Прочитать колонки')}</Button></div>
  {busy&&<p role="status">{copy('Файл тексеріліп жатыр…','Проверяем файл…')}</p>}{error&&<div className="alert danger" role="alert">{error}</div>}
  {inspection&&<>
   <p className="muted">{copy('Тек баған атаулары оқылды. Жолдар әлі тексерілген жоқ.','Прочитаны только заголовки. Строки ещё не проверены.')}</p>
   {saved&&<div className="pos-saved"><p>{copy('Осы дерек көзі мен бағандарға арналған баптау табылды. Өзіңіз таңдағанда ғана қолданылады.','Найдены настройки для этого источника и колонок. Они применятся только по вашему выбору.')}</p><Button secondary disabled={blocked} onClick={()=>changeMapping(saved)}>{copy('Сақталған сәйкестікті қолдану','Применить сохранённое сопоставление')}</Button><Button secondary disabled={blocked} onClick={forgetMapping}>{copy('Сақталғанды өшіру','Удалить сохранённое')}</Button></div>}
   <div className="pos-map">{fields.map(field=><label key={field}>{label(field)}<small>{field}{field==='data_origin'?' · '+copy('міндетті емес','необязательно'):''}</small><select aria-label={label(field)} disabled={blocked} value={mapping.columns[field]||''} onChange={e=>{const columns={...mapping.columns};if(e.target.value)columns[field]=e.target.value;else delete columns[field];changeMapping({...mapping,columns})}}><option value="">{field==='data_origin'?copy('Расталған режимнен','Из подтверждённого режима'):copy('Бағанды таңдаңыз','Выберите колонку')}</option>{inspection.headers.map(header=><option key={header} value={header} disabled={inspection.hints.units.has(header)||(inspection.hints.scope.has(header)&&inspection.hints.scope.get(header)!==field)}>{header}</option>)}</select></label>)}</div>
   <div className="pos-controls"><label>{copy('Файлдағы күн форматы','Формат даты в файле')}<select value={mapping.date_format} disabled={blocked} onChange={e=>changeMapping({...mapping,date_format:e.target.value})}><option value="%Y-%m-%d">YYYY-MM-DD</option><option value="%d.%m.%Y">DD.MM.YYYY</option><option value="%d/%m/%Y">DD/MM/YYYY</option></select></label><label>{copy('Ондық белгі','Десятичный разделитель')}<select value={mapping.decimal_separator} disabled={blocked} onChange={e=>changeMapping({...mapping,decimal_separator:e.target.value})}><option value=".">{copy('Нүкте (.)','Точка (.)')}</option><option value=",">{copy('Үтір (,)','Запятая (,)')}</option></select></label></div>
   <PosColumnHints hints={inspection.hints} label={label} copy={copy}/>
   {missingScope.length>0&&!inspection.hints.duplicates.size&&<p className="alert warning" role="status">{copy('Файлдағы бағандарды көрсетілген өрістермен сәйкестендіріңіз','Сопоставьте колонки файла с указанными полями')} · {missingScope.map(([header,field])=>'«'+header+'» → '+label(field)).join(', ')}.</p>}
   {inspection.hints.units.size>0&&<p className="alert warning" role="status">{copy('Валюта немесе сату бірлігі бөлек бағанда берілген. Мұндай файлды күнді жабу бетінде тексеріп, сатылымды жобаға қосуға болады.','Валюта или единица продаж указана отдельной колонкой. На странице закрытия дня можно проверить такой файл и перенести продажи в черновик.')} {[...inspection.hints.units.keys()].join(', ')}.</p>}
   {!ready?<div className="alert info pos-readiness" role="status"><strong>{copy('Импортқа деректер жетіспейді','Данные пока не готовы к импорту')}</strong>{missing.length>0&&<p>{copy('Сәйкестендірілмеген өрістер: ','Не сопоставлены поля: ')}{missing.map(label).join(', ')}.</p>}{unmapped.length>0&&<p>{copy('Қолданылмаған бағандар: ','Не используются колонки: ')}{unmapped.join(', ')}. {copy('Артық бағандарды файлдан алып тастаңыз.','Удалите лишние колонки из файла.')}</p>}{duplicate&&<p>{copy('Бір бағанды екі өріске қолдануға болмайды.','Одна колонка не может соответствовать двум полям.')}</p>}<p>{copy('Жоқ мәндерді нөлмен толтырмаймыз. Қолжетімді порциялар мен тапшылықты нақты есептен қосыңыз немесе күнді жабу формасын қолданыңыз.','Пропуски не заменяются нулями. Дополните доступные порции и нехватку по фактическому учёту или используйте форму закрытия дня.')}</p><Button secondary disabled={blocked} onClick={()=>c.go('/day-close')}>{copy('Күнді жабуға өту','Перейти к закрытию дня')}</Button></div>:<p role="status">{copy('Барлық баған сәйкестендірілді. Енді жолдарды тексеріңіз.','Все колонки сопоставлены. Теперь проверьте строки.')}</p>}
   <label className="pos-confirm"><input type="checkbox" checked={confirmed} disabled={blocked} onChange={e=>{invalidate();setConfirmed(e.target.checked)}}/><span>{copy('Растаймын: саны — бүтін порциялар, бағасы — бір порцияға KZT. Деректердің шығу тегі: ','Подтверждаю: количество — целые порции, цена — KZT за порцию. Происхождение данных: ')}<strong>{c.dataContext?.data_origin}</strong>.</span></label>
   <p className="muted">{copy('Баға түсімнен есептелмейді. Жоқ күндер мен қалдықтар өздігінен қосылмайды.','Цена не вычисляется из выручки. Пропущенные дни и доступные порции автоматически не добавляются.')}</p>
   <div className="pos-actions"><Button disabled={blocked||!ready||!confirmed||!/^[A-Za-z0-9_.:-]{1,64}$/.test(source.source_id)||!/^[A-Za-z0-9_.:-]{1,64}$/.test(source.mapping_version)} onClick={preview}>{copy('Жолдарды тексеру','Проверить строки')}</Button><Button secondary disabled={blocked||!ready||!storageKey} onClick={saveMapping}>{copy('Сәйкестікті осы браузерде сақтау','Запомнить сопоставление в этом браузере')}</Button></div>
   <p className="muted">{copy('Тек баған сәйкестігі мен форматтар сақталады. Файл, оның атауы және сатылым мәндері сақталмайды. Келесі файлға баптау өздігінен қолданылмайды.','Сохраняются только соответствия колонок и форматы. Файл, его имя и значения продаж не сохраняются. Настройки следующего файла нужно применить вручную.')}</p>
  </>}
  {notice&&<p role="status">{notice}</p>}
  {report&&!report.valid&&<div className="alert danger" role="alert"><strong>{copy('Жолдарда қателер бар. Ештеңе импортталған жоқ.','В строках есть ошибки. Ничего не импортировано.')}</strong><ul>{report.errors.map((item,index)=><li key={index}>{copy('Жол','Строка')} {item.row_number} · {label(item.field)}: {diagnostic(item.code)} <code>{item.code}</code></li>)}</ul><p>{copy('Тексерілген жолдар','Проверено строк')}: {report.quality.rows_checked}. {report.quality.scan_complete?copy('Файл толық қаралды.','Файл просмотрен полностью.'):copy('Тексеру толық аяқталмады.','Проверка не завершена полностью.')}</p></div>}
 </section>;
}
