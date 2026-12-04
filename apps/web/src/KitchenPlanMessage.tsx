import {useRef,useState} from 'react';
import {Copy} from 'lucide-react';
import {type Context,type Row,date,name} from './shared';

function singleLine(value:unknown){
 return String(value??'').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ').replace(/\s+/g,' ').trim();
}

function withCode(label:unknown,id:unknown){
 const title=singleLine(label),code=singleLine(id);
 return title&&title!==code?title+' ['+code+']':code;
}

export default function KitchenPlanMessage({plan,context:c}:{plan:Row;context:Context}){
 const kk=c.lang==='kk';
 const field=useRef<HTMLTextAreaElement>(null);
 const operation=useRef(0);
 const [status,setStatus]=useState<'idle'|'copied'|'manual'>('idle');
 const [includeReason,setIncludeReason]=useState(false);
 const reason=singleLine(plan.reason);
 const unknown=kk?'белгісіз':'неизвестно';
 const origin=singleLine(plan.data_origin)||unknown;
 const mode=singleLine(plan.usage_mode||plan.execution_context?.usage_mode)||unknown;
 const lines=[
  kk?'Дайындау жоспарының нұсқасы':'Вариант плана приготовления',
  singleLine(plan.name)||singleLine(plan.id),
  [withCode(c.branchName,plan.branch_id),date(plan.target_date)].join(' · '),
  (kk?'Дерек көзі мен режимі':'Источник и режим')+' · '+origin+' / '+mode,
 ];
 if(origin==='SYNTHETIC'||mode==='DEMO')lines.push(kk?'Демонстрациялық деректер.':'Демонстрационные данные.');
 else if(mode==='TEST')lines.push(kk?'Сынақ режиміндегі жоспар.':'План в тестовом режиме.');
 if(plan.input_freshness!=='unchanged'){
  lines.push(plan.input_freshness==='changed'
   ?(kk?'Бастапқы деректер өзгерген. Ас әзірлер алдында жоспарды тексеріңіз.':'Исходные данные изменились. Проверьте план перед готовкой.')
   :(kk?'Бастапқы деректердің өзектілігі белгісіз.':'Актуальность исходных данных неизвестна.'));
 }
 lines.push('',kk?'Дайындау, порция':'Приготовить, порций');
 for(const row of plan.portions){
  lines.push(withCode(name(row.meal_name),row.meal_id)+' — '+row.portions);
 }
 if(includeReason&&reason)lines.push('',(kk?'Жоспарға түсініктеме':'Комментарий к плану')+' · '+reason);
 lines.push('',(kk?'Нұсқа ID':'ID варианта')+' · '+singleLine(plan.id));
 const message=lines.join('\n');
 async function copy(){
  const current=++operation.current;
  try{
   await navigator.clipboard.writeText(message);
   if(current===operation.current)setStatus('copied');
  }catch{
   if(current!==operation.current)return;
   field.current?.focus();
   field.current?.select();
   setStatus('manual');
  }
 }
 return <details className="kitchen-plan-message" onToggle={event=>{
  if(!event.currentTarget.open){operation.current++;setStatus('idle')}
 }}>
  <summary>{kk?'Аспазға арналған мәтін':'Текст для повара'}</summary>
  {reason&&<label className="kitchen-plan-note"><input type="checkbox" checked={includeReason}
   onChange={event=>{operation.current++;setStatus('idle');setIncludeReason(event.target.checked)}}/>
   {kk?'Жоспар түсініктемесін қосу':'Включить комментарий к плану'}</label>}
  <label>{kk?'Сақталған порциялар жоспары':'Сохранённый план порций'}
   <textarea ref={field} readOnly value={message} rows={6} dir="auto"/>
  </label>
  <button type="button" className="button secondary" onClick={copy}><Copy size={16} aria-hidden="true"/>{kk?'Мәтінді көшіру':'Скопировать текст'}</button>
  {status!=='idle'&&<p role="status">{status==='copied'
   ?(kk?'Мәтін көшірілді.':'Текст скопирован.')
   :(kk?'Мәтін таңдалды. Құрылғыдағы «Көшіру» пәрменін қолданыңыз.':'Текст выделен. Используйте команду «Копировать» на устройстве.')}</p>}
 </details>;
}
