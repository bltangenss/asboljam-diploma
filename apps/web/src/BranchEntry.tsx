import {useLayoutEffect,useRef,useState} from 'react';
import {type Context,type ImportBatchView,type WorkspaceDataContext} from './shared';
import {type ManualImportProps} from './manualImport';

const branchCode=/^[A-Za-z0-9_-]{1,64}$/;
const sourceCode=/^[A-Za-z0-9_.:-]{1,64}$/;
const branchCsv=(id:string,title:string,origin:string)=>'branch_id,branch_name,data_origin\n'+id+',"'+title.replaceAll('"','""')+'",'+origin+'\n';

export function matchesBranchImportSource(source:ImportBatchView['source'],dc:Context['dataContext'],code:string){
 const saved=source as (NonNullable<ImportBatchView['source']>&{usage_mode?:string;source_contract?:WorkspaceDataContext['source']})|undefined;
 if(!dc||!saved||saved.data_origin!==dc.data_origin||saved.usage_mode!==dc.usage_mode)return false;
 if(dc.data_origin==='SYNTHETIC')return dc.usage_mode==='DEMO'&&dc.source===null&&saved.source_contract===null;
 const current=dc.source,original=saved.source_contract;
 return dc.data_origin==='REAL'&&!!current&&!!original&&['TEST','PILOT'].includes(saved.usage_mode)&&
  original.branch_id===code&&current.branch_id===code&&original.source_id===current.source_id&&saved.source_id===current.source_id&&
  original.mapping_version===current.mapping_version&&saved.mapping_version===current.mapping_version&&
  original.purpose===current.purpose&&original.purpose===(dc.usage_mode==='TEST'?'test_fixture':'pilot')&&
  String(original.version)==='1'&&String(current.version)==='1';
}

export function matchesFirstBranchPreview(batch:ImportBatchView,csv:string,dc:Context['dataContext'],sourceId:string,mapping:string){
 const row=batch.preview?.[0];
 return batch.kind==='branches'&&batch.status==='preview'&&batch.mode==='append'&&batch.valid===true&&batch.row_count===1&&
  batch.preview?.length===1&&row&&typeof row.branch_id==='string'&&typeof row.branch_name==='string'&&
  batch.branch_ids?.length===1&&batch.branch_ids[0]===row.branch_id&&row.data_origin===dc?.data_origin&&
  batch.source?.source_id===sourceId&&batch.source?.mapping_version===mapping&&matchesBranchImportSource(batch.source,dc,row.branch_id)&&
  branchCsv(row.branch_id,row.branch_name,row.data_origin)===csv;
}

export function firstBranchScope(c:Context){
 const ws=c.workspace,dc=c.dataContext;
 if(!ws||!dc||!c.user?.id||c.user.role!=='admin'||ws.organization.id!==c.user.organization_id||c.branch||
    ws.onboarding.branch_count!==0||ws.onboarding.can_import_branches!==true||dc.branch_id!==null||
    dc.operations_enabled!==true||ws.onboarding.data_policy!==ws.organization.data_policy)return null;
 if(ws.organization.data_policy==='synthetic_only'&&dc.data_origin==='SYNTHETIC'&&dc.usage_mode==='DEMO'&&dc.source===null)
  return {origin:'SYNTHETIC',assignedCode:null};
 const s=dc.source;
 if(ws.organization.data_policy==='real_only'&&dc.data_origin==='REAL'&&s&&typeof s.source_id==='string'&&sourceCode.test(s.source_id)&&
    typeof s.mapping_version==='string'&&sourceCode.test(s.mapping_version)&&typeof s.branch_id==='string'&&branchCode.test(s.branch_id)&&String(s.version)==='1'&&
    (dc.usage_mode==='TEST'&&s.purpose==='test_fixture'||dc.usage_mode==='PILOT'&&s.purpose==='pilot'))
  return {origin:'REAL',assignedCode:s.branch_id};
 return null;
}

export default function BranchEntry({c,disabled,confirmed,onControl,onInvalidate,onPreview}:ManualImportProps){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [enteredCode,setCode]=useState(''),[branchName,setName]=useState('');
 const dirty=useRef(false);
 useLayoutEffect(()=>{
  onControl({dirty:()=>dirty.current,saved:()=>{dirty.current=false},
   discard:()=>{dirty.current=false;setCode('');setName('')}});
  return ()=>onControl({dirty:()=>false,saved:()=>{},discard:()=>{}});
 },[onControl]);
 const scope=firstBranchScope(c);
 if(confirmed||!scope)return null;
 const id=scope.assignedCode??enteredCode.trim(),title=branchName.trim(),goodCode=branchCode.test(id);
 const goodName=!!title&&Array.from(title).length<=255;
 function edit(action:()=>void){dirty.current=true;onInvalidate();action()}
 function preview(){
  if(!scope||!goodCode||!goodName||disabled||!c.online)return;
  void onPreview(branchCsv(id,title,scope.origin));
 }
 return <section className="menu-entry" aria-label={w('Алғашқы бөлімшені қолмен енгізу','Ручной ввод первого филиала')}>
  <div className="menu-entry-fields">
   <label>{w('Бөлімше коды','Код филиала')}<input value={scope.assignedCode??enteredCode} readOnly={scope.assignedCode!==null}
    autoComplete="off" maxLength={64} disabled={disabled} aria-describedby="first-branch-code-help" aria-invalid={!!id&&!goodCode}
    onChange={e=>{if(scope.assignedCode===null)edit(()=>setCode(e.target.value))}}/></label>
   <label>{w('Бөлімше атауы','Название филиала')}<input value={branchName} autoComplete="off" maxLength={510} disabled={disabled}
    aria-invalid={!!title&&!goodName} onChange={e=>edit(()=>setName(e.target.value))}/></label>
  </div>
  <p id="first-branch-code-help" className="muted">{scope.assignedCode!==null?
   w('Код ұйымның тіркелген дерек көзінен алынды. Бөлімшенің атауын өзіңіз енгізіңіз.',
    'Код взят из зарегистрированного источника организации. Введите название вашего филиала.'):
   w('Бөлімшеге тұрақты код беріңіз. Латын әріптерін, цифрларды, дефис пен төменгі сызықты қолдануға болады. Алдыңғы нөлдер сақталады.',
    'Задайте постоянный код филиала. Подойдут латинские буквы, цифры, дефис и нижнее подчёркивание. Начальные нули сохранятся.')}</p>
  {title&&!goodName&&<p role="status">{w('Атау 255 таңбадан аспауы керек.','Название должно содержать до 255 символов.')}</p>}
  <div className="import-actions"><button type="button" className="button primary" disabled={!goodCode||!goodName||disabled||!c.online} onClick={preview}>
   {w('Бөлімшені тексеру','Проверить филиал')}</button></div>
 </section>;
}
