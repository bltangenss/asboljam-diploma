import {useState,type FormEvent} from 'react';
import {date,fmt,name,shiftDate,type Context,type Row} from './shared';
import {useWorkdayData} from './workdayData';
import {matchesWorkspaceSource} from './workspaceSource';
import './kitchen-loss-comparison.css';

type Period={from:string;to:string};
type Selection={baseline:Period;comparison:Period};
const span=(p:Period)=>(Date.parse(p.to+'T00:00:00Z')-Date.parse(p.from+'T00:00:00Z'))/86400000+1;
const valid=(p:Period)=>[p.from,p.to].every(d=>!!d&&shiftDate(d,0)===d)&&span(p)>=1&&span(p)<=28;
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const rate=(v:unknown)=>typeof v==='string'&&/^-?\d+\.\d{2}$/.test(v);
const shown=(v:string|null)=>v==null?'—':v.replace('.',',').replace('-','−');
const fingerprint=(v:Period)=>[v.from,v.to].join('/');
function previous(p:Period):Period{
 const shift=-7*Math.ceil(span(p)/7);
 return {from:shiftDate(p.from,shift),to:shiftDate(p.to,shift)};
}
function inScope(r:Row,s:Selection,c:Context,parent:Row){
 if(!r||r.branch_id!==c.branch||r.data_origin!==parent.data_origin||r.usage_mode!==parent.usage_mode||
    !matchesWorkspaceSource(r,c)||
    r.method!=='matched_meal_weekday_v1'||r.baseline?.date_from!==s.baseline.from||r.baseline.date_to!==s.baseline.to||
    r.comparison?.date_from!==s.comparison.from||r.comparison.date_to!==s.comparison.to||!r.coverage||
    !['calendar_pairs','eligible_calendar_pairs','matched_meal_days','excluded_meal_pairs','unpaired_dates'].every(k=>count(r.coverage[k]))||
    !Array.isArray(r.exclusions)||!Array.isArray(r.meals)||!Array.isArray(r.date_pairs)||!r.standardized)return false;
 const covered={baseline:new Set<string>(),comparison:new Set<string>()};
 let matched=0;
 for(const pair of r.date_pairs){
  if(!pair||!count(pair.matched_meal_days)||!pair.baseline_date&&!pair.comparison_date)return false;
  for(const k of ['baseline','comparison'] as const){
   const d=pair[k+'_date'];
   if(typeof pair[k+'_status']!=='string'||d!==null&&(typeof d!=='string'||shiftDate(d,0)!==d||d<s[k].from||d>s[k].to||covered[k].has(d)))return false;
   if(d!==null)covered[k].add(d);
  }
  matched+=pair.matched_meal_days;
 }
 if(covered.baseline.size!==span(s.baseline)||covered.comparison.size!==span(s.comparison)||matched!==r.coverage.matched_meal_days||
    !r.exclusions.every((x:Row)=>x&&typeof x.reason==='string'&&count(x.baseline)&&count(x.comparison)))return false;
 if(r.status==='no_comparable_pairs')return matched===0&&r.meals.length===0&&r.baseline.sold_portions===null&&r.comparison.sold_portions===null&&
   r.baseline.waste_portions===null&&r.comparison.waste_portions===null&&r.standardized.difference_per_100===null&&r.standardized.baseline_per_100===null&&r.standardized.comparison_per_100===null;
 return r.status==='ready'&&r.coverage.matched_meal_days>0&&count(r.common_exposure_sold)&&r.common_exposure_sold>0&&
  [r.standardized.baseline_per_100,r.standardized.comparison_per_100,r.standardized.difference_per_100].every(rate)&&
  [r.baseline,r.comparison].every(p=>count(p.sold_portions)&&p.sold_portions>0&&count(p.waste_portions))&&
  r.meals.every((m:Row)=>m&&typeof m.meal_id==='string'&&count(m.matched_meal_days)&&m.standardized&&
    [m.standardized.baseline_per_100,m.standardized.comparison_per_100,m.standardized.difference_per_100].every(rate));
}

export default function KitchenLossComparison({context:c,report}:{context:Context;report:Row}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const parent={from:report.date_from,to:report.date_to};
 const long=span(parent)>28;
 const focus={from:long?shiftDate(parent.to,-27):parent.from,to:parent.to};
 const [selected,setSelected]=useState<Selection>(()=>({comparison:focus,baseline:previous(focus)}));
 const [open,setOpen]=useState(false),[submitted,setSubmitted]=useState(''),[attempt,retry]=useState(0),[invalid,setInvalid]=useState(false);
 const selectedKey=fingerprint(selected.baseline)+' '+fingerprint(selected.comparison);
 const allowed=valid(selected.baseline)&&valid(selected.comparison)&&selected.baseline.to<selected.comparison.from&&
  selected.comparison.from>=parent.from&&selected.comparison.to<=parent.to;
 const path='/kitchen-losses/comparison?'+new URLSearchParams({branch_id:c.branch,baseline_from:selected.baseline.from,baseline_to:selected.baseline.to,
  comparison_from:selected.comparison.from,comparison_to:selected.comparison.to});
 const state=useWorkdayData(c,open&&selectedKey===submitted&&allowed?path:null,attempt);
 const doc=state.data&&inScope(state.data,selected,c,report)?state.data:null;
 function change(period:keyof Selection,key:keyof Period,v:string){
  setSelected({...selected,[period]:{...selected[period],[key]:v}});setSubmitted('');setInvalid(false);
 }
 function submit(event:FormEvent){event.preventDefault();setInvalid(!allowed);if(allowed){setSubmitted(selectedKey);retry(n=>n+1)}}
 const labels:Record<string,string>={
  verified:w('Күн расталған','День подтверждён'),unpaired:w('Сәйкес күн жоқ','Нет парной даты'),
  missing_closure:w('Күн жабылмаған','Нет закрытия дня'),draft:w('Жоба','Черновик'),no_service:w('Мекеме жабық','Заведение было закрыто'),
  source_mismatch:w('Дерек көзі сәйкес емес','Различается источник'),missing_seal:w('Қорытынды растау жоқ','Нет итогового подтверждения'),
  invalid_seal:w('Растау жарамсыз','Итоговое подтверждение недействительно'),inconsistent_closure:w('Қорытындылар сәйкес емес','Не сходятся данные закрытия'),
  absent_meal:w('Тағам жазбада жоқ','Нет записи блюда'),not_offered:w('Тағам ұсынылмаған','Блюдо не предлагалось'),
  missing_kitchen:w('Асүй өлшемі жоқ','Нет замера кухни'),incomplete_kitchen:w('Асүй есебі толық емес','Неполный учёт кухни'),
  stockout:w('Тағам таусылған','Блюдо закончилось'),zero_sales:w('Сатылым нөл','Продажи равны нулю'),
  sales_mismatch:w('Сатылым деректері сәйкес емес','Не совпадают записи продаж'),
 };
 const baseName=w('Бұрынғы кезең','Ранний период'),currentName=w('Салыстырылатын кезең','Сравниваемый период');
 const title=w('100 сатылымға шаққандағы есептен шығаруды салыстыру','Сравнить списания на 100 продаж');
 const difference=doc?.standardized?.difference_per_100;
 const magnitude=typeof difference==='string'?shown(difference.replace(/^-/,'')):'';
 const explanation=Number(difference)<0
  ?w(`Бірдей сатылым көлемінде кейінгі кезеңде әр 100 сатылымға ${magnitude} порция аз есептен шығарылды.`,`При одинаковом объёме продаж в позднем периоде списано на ${magnitude} порции меньше на каждые 100 продаж.`)
  :Number(difference)>0
   ?w(`Бірдей сатылым көлемінде кейінгі кезеңде әр 100 сатылымға ${magnitude} порция көп есептен шығарылды.`,`При одинаковом объёме продаж в позднем периоде списано на ${magnitude} порции больше на каждые 100 продаж.`)
   :w('100 сатылымға шаққандағы айырма порцияның жүзден бірінен аз.','При одинаковом объёме продаж разница составляет меньше одной сотой порции на 100 продаж.');
 const fieldset=(p:keyof Selection,title:string)=><fieldset><legend>{title}</legend>{(['from','to'] as const).map(k=><label key={k}>
  {k==='from'?w('Бастап','Начало'):w('Дейін','Конец')}<input required type="date" value={selected[p][k]} onChange={e=>change(p,k,e.target.value)}
   min={p==='comparison'?parent.from:undefined} max={p==='comparison'?parent.to:shiftDate(selected.comparison.from,-1)||undefined}/>
 </label>)}</fieldset>;
 return <details className="kitchen-loss-section kitchen-comparison" data-testid="kitchen-loss-comparison"
  onToggle={e=>{setOpen(e.currentTarget.open);if(!e.currentTarget.open){setSubmitted('');setInvalid(false)}}}>
  <summary>{title}</summary>
  {open&&<>
   <p>{w('Бір филиалдағы бірдей тағамдар мен аптаның сәйкес күндері салыстырылады. Сатылымы бар, мөлшері өлшенген және тағам таусылмаған күндер есепке кіреді.','Сравниваются одни и те же блюда в одном филиале по совпадающим дням недели. Нужны закрытые дни с продажами, замером кухни и без отметки, что блюдо закончилось.')}</p>
   {long&&<p className="alert info">{w('Негізгі есеп 28 күннен ұзақ. Салыстыру үшін соңғы 28 күні таңдалды. Есеп ішінен басқа аралықты таңдауға болады.','Основной отчёт длиннее 28 дней. Для сравнения выбраны его последние 28 дней. Можно выбрать другой отрезок внутри отчёта.')}</p>}
   <form onSubmit={submit} className="kitchen-comparison-form">{fieldset('baseline',baseName)}{fieldset('comparison',currentName)}
    <button className="button secondary" type="submit">{w('Кезеңдерді салыстыру','Сравнить периоды')}</button>
    {valid(selected.comparison)&&fingerprint(selected.baseline)!==fingerprint(previous(selected.comparison))&&<button type="button" className="text-button" onClick={()=>{setSelected({...selected,baseline:previous(selected.comparison)});setSubmitted('');setInvalid(false)}}>{w('Сәйкес апта күндерін бұрынғы кезеңге таңдау','Подобрать более ранние даты с теми же днями недели')}</button>}
   </form>
   {invalid&&<p className="alert warning" role="alert">{w('Әр кезең 1–28 күн болуы тиіс. Бұрынғы кезең салыстыру басталғанға дейін аяқталуы керек.','Каждый период должен занимать от 1 до 28 дней. Ранний период должен закончиться до начала сравниваемого.')}</p>}
   {state.loading&&<p role="status">{w('Күндер мен тағамдар салыстырылуда…','Сопоставляем даты и блюда…')}</p>}
   {(state.error||state.data&&!doc)&&<p role="alert" className="alert warning">{w('Осы бөлімше мен мерзімге салыстыру расталмады. Күндерді тексеріп, қайта есептеңіз.','Не удалось подтвердить сравнение для этого филиала и выбранных дат. Проверьте даты и повторите расчёт.')}</p>}
   {doc&&<section className="kitchen-comparison-result" data-testid="kitchen-comparison-result" aria-live="polite">
    {doc.status==='ready'?<>
     <h3>{w('100 сатылымға шаққандағы есептен шығарылған порциялар','Списано порций на 100 продаж')}</h3>
     <p className="kitchen-comparison-main"><strong>{shown(doc.standardized.baseline_per_100)} → {shown(doc.standardized.comparison_per_100)}</strong>
      <span>{w('Өзгеріс','Изменение')} {Number(doc.standardized.difference_per_100)>0?'+':''}{shown(doc.standardized.difference_per_100)}</span></p>
     <p>{explanation}</p>
     <p>{w('Әр жұп үшін салмақ — екі күндегі сатылымдардың кішісі. Екі кезеңге де осы салмақ берілді.','Каждая пара получила одинаковый вес в обоих периодах. Он равен меньшему из двух количеств проданных порций.')} {w('Салыстырудың ортақ көлемі','Общий объём для сравнения')} · {fmt(doc.common_exposure_sold)} {w('порция','порций')}.</p>
     <div className="kitchen-comparison-volumes">{(['baseline','comparison'] as const).map(p=><div key={p}><strong>{p==='baseline'?baseName:currentName}</strong>
      <p>{date(doc[p].date_from)} — {date(doc[p].date_to)}</p><p>{w('Сатылған порциялар','Продано порций')} {fmt(doc[p].sold_portions)} · {w('Есептен шығарылды','Списано')} {fmt(doc[p].waste_portions)}</p></div>)}</div>
     <p className="muted">{w('Көлемдер тек салыстырылған жұптардан жиналған. Олардың өзгерісі өлшенген екі кезеңнің айырмасын көрсетеді.','Объёмы приведены только по сопоставленным парам. Изменение показывает наблюдаемую разницу между двумя периодами.')}</p>
    </>:<p role="status" className="alert warning">{w('Салыстыруға жарайтын тағам мен күн жұптары жоқ. 100 сатылымға шаққандағы өзгеріс белгісіз.','Нет сопоставимых пар блюд и дней. Изменение списаний на 100 продаж неизвестно.')}</p>}
    <p>{w('Салыстырылған «тағам × күн» жұптары','Сопоставлено пар «блюдо × день»')} {fmt(doc.coverage.matched_meal_days)} · {w('Тексерілген күн жұптары','Пригодных пар дат')} {fmt(doc.coverage.eligible_calendar_pairs)} / {fmt(doc.coverage.calendar_pairs)}
     {' · '}{w('Жұпсыз күндер','Дат без пары')} {fmt(doc.coverage.unpaired_dates)} · {w('Шығарылған тағам жұптары','Исключено пар блюд')} {fmt(doc.coverage.excluded_meal_pairs)}</p>
    {doc.meals.length>0&&<details><summary>{w('Тағамдар бойынша салыстыру','Сравнение по блюдам')}</summary><div className="kitchen-table-wrap"><table className="kitchen-table"><thead><tr>
     {[w('Тағам','Блюдо'),w('Жұптар','Пары'),baseName,currentName,w('100 сатылымға өзгеріс','Изменение на 100 продаж')].map(t=><th key={t} scope="col">{t}</th>)}</tr></thead>
     <tbody>{doc.meals.map((m:Row)=><tr key={m.meal_id}><td>{name(m.meal_name||m.meal_id)}</td><td>{fmt(m.matched_meal_days)}</td><td>{shown(m.standardized.baseline_per_100)}</td><td>{shown(m.standardized.comparison_per_100)}</td><td>{shown(m.standardized.difference_per_100)}</td></tr>)}</tbody></table></div></details>}
    <details><summary>{w('Қай күндер мен жазбалар есепке кірді','Какие дни и записи вошли в сравнение')}</summary>
     <p>{w('Апта күндері ретімен жұпталады: бірінші дүйсенбі бірінші дүйсенбімен салыстырылады. Дәлел жетпегенде оның орнына басқа күн алынбайды.','Даты сопоставляются по порядку в каждом периоде. Первый понедельник сравнивается с первым понедельником. Пропущенный замер оставляет эту пару без данных.')}</p>
     {doc.exclusions.length>0&&<ul>{doc.exclusions.map((e:Row)=><li key={e.reason}>{labels[e.reason]||e.reason} · {baseName} {fmt(e.baseline)} · {currentName} {fmt(e.comparison)}</li>)}</ul>}
     <div className="kitchen-table-wrap"><table className="kitchen-table"><thead><tr><th>{baseName}</th><th>{currentName}</th><th>{w('Тағам жұптары','Пары блюд')}</th></tr></thead>
      <tbody>{doc.date_pairs.map((p:Row)=><tr key={String(p.baseline_date)+'/'+p.comparison_date}>{(['baseline','comparison'] as const).map(k=><td key={k}>{p[k+'_date']?date(p[k+'_date']):'—'}<small>{labels[p[k+'_status']]||p[k+'_status']}</small></td>)}<td>{fmt(p.matched_meal_days)}</td></tr>)}</tbody></table></div>
    </details>
   </section>}
  </>}
 </details>;
}
