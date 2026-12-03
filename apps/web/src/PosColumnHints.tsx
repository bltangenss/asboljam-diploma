import type {Row} from './shared';

const scopeFields=new Set(['date','branch_id','data_origin']);
type Copy=(kk:string,ru:string)=>string;
type Hints={
 suggested:Record<string,string>;
 scope:Map<string,string>;
 units:Map<string,string>;
 duplicates:Map<string,string[]>;
 ambiguous:Map<string,string[]>;
};

export function repeatedScopeMessage(error:Record<string,unknown>|undefined,label:(field:string)=>string,copy:Copy){
 const details=error?.details;
 const value=details&&typeof details==='object'&&'duplicate_scope_fields' in details?details.duplicate_scope_fields:null;
 const fields=Array.isArray(value)?[...new Set(value.filter((v):v is string=>typeof v==='string'&&scopeFields.has(v)))]:[];
 const names=fields.length?fields.map(field=>'«'+label(field)+'»').join(', '):copy('күн, филиал немесе деректердің шығу тегі','дата, филиал или происхождение данных');
 return copy('Файлда бір өріске бірнеше баған сәйкес келеді','В файле повторяются колонки одного поля')+' — '+names+'. '+
  copy('Әр өріске бір ғана баған қалдырып, файлды қайта оқыңыз.','Оставьте по одной колонке для каждого поля и прочитайте файл заново.');
}

/** Header spellings are recognized by the server. Keep its original strings for the mapping. */
export function readPosColumnHints(result:Row,fields:string[]):Hints{
 const headers=result.headers;
 if(!Array.isArray(headers)||headers.length===0||headers.length>64||headers.some(header=>typeof header!=='string'||!header.length)||
    new Set(headers).size!==headers.length)throw new Error('Invalid POS headers');
 const entries=(value:unknown):[string,any][]=>{
  if(value===undefined)return [];
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid POS column hints');
  return Object.entries(value);
 };
 const scope=new Map<string,string>(),units=new Map<string,string>(),groups=new Map<string,string[]>();
 for(const [header,field] of entries(result.scope_columns)){
  if(!headers.includes(header)||!scopeFields.has(field))throw new Error('Invalid scope column');
  scope.set(header,field);
  groups.set(field,[...(groups.get(field)||[]),header]);
 }
 for(const [header,field] of entries(result.unit_columns)){
  if(!headers.includes(header)||!['currency','sales_unit'].includes(field)||scope.has(header))throw new Error('Invalid unit column');
  units.set(header,field);
 }
 const duplicates=new Map([...groups].filter(([,names])=>names.length>1)),ambiguous=new Map<string,string[]>();
 for(const [field,names] of entries(result.ambiguous_columns)){
  if(!Array.isArray(names)||names.length<2||new Set(names).size!==names.length||names.some(header=>!headers.includes(header)))throw new Error('Invalid ambiguous columns');
  if(fields.includes(field))ambiguous.set(field,names);
 }
 const suggestions=entries(result.suggested_columns).filter(([field])=>fields.includes(field));
 if(new Set(suggestions.map(([,header])=>header)).size!==suggestions.length)throw new Error('Duplicate POS suggestion');
 const suggested:Record<string,string>={};
 for(const [field,header] of suggestions){
  if(!headers.includes(header)||units.has(header)||(scope.has(header)&&scope.get(header)!==field))throw new Error('Invalid POS suggestion');
  if(!ambiguous.has(field)&&!duplicates.has(field))suggested[field]=header;
 }
 return {suggested,scope,units,duplicates,ambiguous};
}

export function PosColumnHints({hints,label,copy}:{hints:Hints;label:(field:string)=>string;copy:Copy}){
 const count=Object.keys(hints.suggested).length;
 return <>
  {count>0&&<p>{copy('Атауы бойынша танылған өрістер саны','Распознано полей по названиям колонок')} — {count}. {copy('Таңдалған бағандарды тексеріңіз.','Проверьте выбранные колонки.')}</p>}
  {hints.duplicates.size>0&&<div className="alert warning" role="alert">
   <strong>{copy('Файлдағы қайталанған бағандарды тексеріңіз.','Проверьте повторяющиеся колонки в файле.')}</strong>
   <ul>{[...hints.duplicates].map(([field,headers])=><li key={field}>{label(field)} — {headers.map(h=>'«'+h+'»').join(', ')}</li>)}</ul>
   <p>{copy('Әр өріске бір ғана баған қалдырып, файлды қайта таңдаңыз.','Оставьте в файле одну колонку для каждого указанного поля и выберите файл снова.')}</p>
  </div>}
  {[...hints.ambiguous].filter(([field])=>!hints.duplicates.has(field)).map(([field,headers])=><p key={field} role="status">
   {copy('Қай баған сәйкес келетінін таңдаңыз','Выберите подходящую колонку')} · {label(field)} — {headers.map(h=>'«'+h+'»').join(', ')}.
  </p>)}
 </>;
}
