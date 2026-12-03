import {useEffect,useRef,useState} from 'react';
import {api,date,fmt,name,shiftDate,type Context,type Row} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import './forecast-portion-adjustment.css';

type W=(kk:string,ru:string)=>string;
type Props={context:Context;forecast:Row;id:string;meals:Row[]};
type Values={under_portions:number;over_portions:number;score:number;below_days:number;equal_days:number;above_days:number};
type Cohort={cohort:string;observations:number;baseline:Values|null;adjusted:Values|null};
type Report={baseline_target_portions:number;adjusted_target_portions:number;test_start:string;test_end:string;cohorts:Cohort[]};
const groups=['all','no_stockout','stockout','unknown'];
const valueKeys=['under_portions','over_portions','score','below_days','equal_days','above_days'] as const;
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const natural=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const roles=['admin','manager','analyst'];
const reasonText=(reason:string,w:W)=>{
 switch(reason){
 case 'offline':return w('Салыстыру үшін интернетке қосылыңыз.','Для сравнения подключитесь к сети.');
 case 'source':return w('Болжамның филиалы немесе дереккөзі өзгерді. Осы дереккөзбен құрылған болжамды таңдаңыз.','Филиал или источник данных изменился. Откройте прогноз, построенный для текущего источника.');
 case 'evidence_missing':return w('Бұл болжамда өткен 28 күннің салыстыру деректері сақталмаған. Жаңа болжам есептеңіз.','В этом прогнозе не сохранены данные за 28 дней для сравнения. Рассчитайте новый прогноз.');
 case 'meal_unverified':return w('Таңдалған тағамның 28 күндік деректері расталмады.','Для выбранного блюда не подтверждены данные за 28 дней.');
 case 'forbidden':return w('Бұл филиалдың болжамын тексеруге рұқсат жоқ.','Для проверки прогноза этого филиала нужен доступ.');
 case 'network':return w('Сервермен байланыс болмады. Қосылымды тексеріп, қайталаңыз.','Нет связи с сервером. Проверьте соединение и повторите сравнение.');
 default:return w('Сақталған болжам мен салыстыру деректері сәйкес келмейді. Болжамды жаңартып, қайта тексеріңіз.','Не удалось подтвердить соответствие расчёта сохранённому прогнозу. Обновите прогноз и повторите проверку.');
 }
};

function unavailable(props:Props,predictions:Row[]){
 const {context:c,forecast:f,id}=props,s=f.execution_context,meta=f.metadata,marker=meta?.portion_adjustment;
 if(!c.online)return 'offline';
 if(!roles.includes(c.user?.role||''))return 'forbidden';
 if(f.id!==id||f.branch_id!==c.branch||c.dataContext?.branch_id!==c.branch)return 'source';
 if(!marker)return 'evidence_missing';
 if(!s||s.organization_id!==c.user?.organization_id||s.branch_id!==c.branch||!matchesWorkspaceSource(s,c)||
    s.data_origin!==f.data_origin||s.usage_mode!==f.usage_mode||s.origin!==f.origin||s.target_date!==f.target_date)return 'source';
 if(marker.status==='unavailable')return marker.reason==='evidence_missing'?'evidence_missing':'evidence_invalid';
 if(!predictions.length||predictions.some(p=>!p||typeof p.meal_id!=='string'||!p.meal_id||typeof p.point_forecast!=='number'||
    !Number.isFinite(p.point_forecast)||p.point_forecast<0||!natural(Math.round(p.point_forecast)))||
    new Set(predictions.map(p=>p.meal_id)).size!==predictions.length)return 'meal_unverified';
 if(marker.version!==1||marker.status!=='ready'||marker.reason!==null||!hash(marker.evidence_sha256)||marker.meal_count!==predictions.length||marker.test_days!==28||
    marker.observations!==28*predictions.length||!hash(meta.data_hash)||typeof f.model!=='string'||!f.model.trim()||
    shiftDate(f.origin,0)!==f.origin||shiftDate(f.origin,1)!==f.target_date||meta.test_start!==shiftDate(f.origin,-27)||meta.test_end!==f.origin)return 'evidence_invalid';
 return '';
}

function validValues(v:Values|null,n:number,under:number,over:number){
 return !!v&&valueKeys.every(k=>natural(v[k]))&&v.below_days+v.equal_days+v.above_days===n&&v.under_portions>=v.below_days&&
  v.over_portions>=v.above_days&&(v.under_portions>0)===(v.below_days>0)&&(v.over_portions>0)===(v.above_days>0)&&
  v.score===v.under_portions*under+v.over_portions*over;
}

function readReport(props:Props,row:Row,meal:Row,delta:number,under:number,over:number):{error:string;report?:Report}{
 const {context:c,forecast:f,id}=props,bad={error:'evidence_invalid'};
 if(!row||row.forecast_id!==id||row.branch_id!==c.branch||row.meal_id!==meal.meal_id||row.model!==f.model||
    row.origin!==f.origin||row.target_date!==f.target_date||row.delta!==delta||row.underage_weight!==under||row.overage_weight!==over||
    row.method!=='fixed_holdout_portion_offset_v1'||!matchesWorkspaceSource(row,c))return bad;
 if(row.status==='unavailable'&&['evidence_missing','evidence_invalid','meal_unverified'].includes(row.reason)){
  const absent=['test_start','test_end','observations','evidence_sha256','baseline_target_portions','adjusted_target_portions'];
  return absent.every(key=>row[key]===null)&&Array.isArray(row.cohorts)&&!row.cohorts.length&&
   (row.data_hash===null||row.data_hash===f.metadata.data_hash)?{error:row.reason}:bad;
 }
 const baseline=Math.round(meal.point_forecast),adjusted=Math.max(0,baseline+delta);
 if(row.status!=='ready'||row.reason!==null||row.evidence_sha256!==f.metadata.portion_adjustment.evidence_sha256||row.data_hash!==f.metadata.data_hash||
    row.test_start!==f.metadata.test_start||row.test_end!==f.origin||row.observations!==28||
    row.baseline_target_portions!==baseline||!natural(adjusted)||row.adjusted_target_portions!==adjusted||
    !Array.isArray(row.cohorts)||row.cohorts.length!==groups.length)return bad;
 const cohorts:Cohort[]=row.cohorts;
 for(const [i,g] of cohorts.entries()){
  if(!g||g.cohort!==groups[i]||!natural(g.observations)||g.observations>28)return bad;
  if(g.observations===0){if(g.baseline!==null||g.adjusted!==null)return bad;continue}
  const a=g.baseline,b=g.adjusted;
  if(!a||!b||!validValues(a,g.observations,under,over)||!validValues(b,g.observations,under,over))return bad;
  if(delta===0&&valueKeys.some(k=>a[k]!==b[k]))return bad;
  const less=a.under_portions-b.under_portions,more=b.over_portions-a.over_portions;
  if(delta>0&&(less<0||more<0||less+more!==delta*g.observations||b.below_days>a.below_days||b.above_days<a.above_days))return bad;
  if(delta<0&&(less>0||more>0||-(less+more)>-delta*g.observations||b.below_days<a.below_days||b.above_days>a.above_days))return bad;
 }
 const [all,...parts]=cohorts;
 if(all.observations!==28||parts.reduce((n,p)=>n+p.observations,0)!==28)return bad;
 for(const key of valueKeys)for(const side of ['baseline','adjusted'] as const)
  if(parts.reduce((n,p)=>n+(p[side]?.[key]??0),0)!==all[side]?.[key])return bad;
 return {error:'',report:{baseline_target_portions:baseline,adjusted_target_portions:adjusted,test_start:row.test_start,test_end:row.test_end,cohorts}};
}

function Comparison({cohort:g,w}:{cohort:Cohort;w:W}){
 if(!g.baseline||!g.adjusted)return <p>{w('Тексеру кезеңінде мұндай күндер болған жоқ.','В проверочном периоде дней с таким признаком нет.')}</p>;
 const labels={under_portions:w('Есептен артық сатылды, порция','Продано сверх расчёта, порций'),
  over_portions:w('Есеп сатылымнан артық, порция','Расчёт превысил продажи, порций'),score:w('Шартты айып ұпайлары','Условные штрафные баллы')};
 return <table className="portion-compare-table"><thead><tr><th scope="col">{w('Көрсеткіш','Показатель')}</th><th scope="col">{w('Бастапқы','Без поправки')}</th><th scope="col">{w('Түзетілген','С поправкой')}</th></tr></thead>
  <tbody>{(['under_portions','over_portions','score'] as const).map(key=><tr key={key}><th scope="row">{labels[key]}</th>
   {[g.baseline!,g.adjusted!].map((v,i)=><td key={i}>{fmt(v[key])}{key!=='score'&&<small>{w('Күн саны','Дней')} · {v[key==='under_portions'?'below_days':'above_days']}</small>}</td>)}</tr>)}</tbody></table>;
}

export default function ForecastPortionAdjustment(props:Props){
 const {context:c,forecast:f,meals,id}=props,w:W=(kk,ru)=>c.lang==='kk'?kk:ru;
 const predictions:Row[]=Array.isArray(f.predictions)?f.predictions:[];
 const [mealId,setMealId]=useState(''),[amount,setAmount]=useState('0'),[cost,setCost]=useState('1:1');
 const meal=predictions.find(p=>p?.meal_id===(mealId||predictions[0]?.meal_id));
 const delta=Number(amount),validDelta=/^-?\d+$/.test(amount)&&Number.isInteger(delta)&&Math.abs(delta)<=50;
 const [under,over]=cost.split(':').map(Number),reason=unavailable(props,predictions);
 const scope=JSON.stringify([id,c.user?.organization_id,c.user?.id,c.user?.role,c.branch,c.dataContext?.source,c.revision,
  f.model,f.origin,f.target_date,f.metadata?.data_hash,f.execution_context?.source,f.input_freshness,reason,meal?.meal_id,meal?.point_forecast,amount,cost]);
 const session=api.csrf;
 const [reply,setReply]=useState<{scope:string;session:string;busy?:boolean;error?:string;report?:Report}|null>(null);
 const request=useRef<AbortController|null>(null),live=useRef(scope);live.current=scope;
 useEffect(()=>{setReply(null);return()=>request.current?.abort()},[scope,session]);
 const shown=reply?.scope===scope&&reply.session===session&&!reason?reply:null;
 const label=(p:Row)=>name(meals.find(x=>x.meal_id===p.meal_id)?.meal_name||p.meal_name||p.meal_id);
 async function compare(){
  if(reason||!validDelta||!meal||shown?.busy)return;
  request.current?.abort();const controller=new AbortController();request.current=controller;
  const current=()=>!controller.signal.aborted&&live.current===scope&&api.csrf===session;
  const params=new URLSearchParams({branch_id:c.branch,meal_id:meal.meal_id,delta:String(delta),underage_weight:String(under),overage_weight:String(over)});
  setReply({scope,session,busy:true});
  try{
   const row=await api.request<Row>('/forecasts/'+encodeURIComponent(id)+'/portion-adjustment?'+params,{signal:controller.signal});
   if(current())setReply({scope,session,...readReport(props,row,meal,delta,under,over)});
  }catch(e){
   if(!current())return;
   const {status,code}=e as {status?:number;code?:string};
   setReply({scope,session,error:code==='SOURCE_CONTEXT_CHANGED'||code==='BRANCH_MISMATCH'?'source':status===403?'forbidden':status===0?'network':'evidence_invalid'});
  }
 }
 const groupsText=[w('Барлық күн','Все дни'),w('Тапшылық болмаған күндер','Дни без дефицита'),w('Тапшылық белгіленген күндер','Дни с дефицитом'),w('Тапшылық туралы дерек жоқ','Дни без сведений о дефиците')];
 return <section className="portion-adjustment" data-testid="portion-adjustment" aria-label={w('Порцияға түзетуді тексеру','Проверить поправку к порциям')}>
  <h2>{w('Порцияға түзетуді тексеру','Проверить поправку к порциям')}</h2>
  <p>{w('Күн сайын бірдей порцияны қосу немесе алу өткен 28 күнде нәтижені қалай өзгертер еді?','Как изменился бы расчёт за 28 прошедших дней, если ежедневно добавлять или убирать одинаковое количество порций?')}</p>
  {reason?<p role="status" className="alert warning">{reasonText(reason,w)}</p>:<>
   <p className="portion-source">{c.branchName||c.branch} · {f.data_origin} / {f.usage_mode}</p>
   {f.input_freshness!=='unchanged'&&<p className="alert warning" role="status">{f.input_freshness==='changed'?
    w('Бастапқы деректер содан бері өзгерді. Салыстыруда болжамды есептеген кезде сақталған мәндер қолданылады.','Исходные данные с тех пор изменились. Сравнение использует значения, сохранённые при расчёте.'):
    w('Бастапқы деректердің қазіргі өзектілігі расталмады. Салыстыруда болжамды есептеген кезде сақталған мәндер қолданылады.','Текущая актуальность исходных данных не подтверждена. Сравнение использует значения, сохранённые при расчёте.')}</p>}
   <div className="portion-fields">
    <label>{w('Тағам','Блюдо')}<select value={meal?.meal_id||''} onChange={e=>setMealId(e.target.value)}>{predictions.map(p=><option key={p.meal_id} value={p.meal_id}>{label(p)}</option>)}</select></label>
    <label>{w('Түзету, порция','Поправка, порций')}<input type="number" min="-50" max="50" step="1" value={amount} onChange={e=>setAmount(e.target.value)} aria-invalid={!validDelta}/></label>
    <label>{w('Қате салмағы','Вес ошибки')}<select value={cost} onChange={e=>setCost(e.target.value)}>
     <option value="1:1">{w('Екі қатенің салмағы бірдей · 1:1','Обе ошибки равны · 1:1')}</option>
     <option value="3:1">{w('Кем есептеу үш есе қымбат · 3:1','Занизить расчёт втрое дороже · 3:1')}</option>
     <option value="1:3">{w('Артық есептеу үш есе қымбат · 1:3','Завысить расчёт втрое дороже · 1:3')}</option></select></label>
   </div>
   {!validDelta&&<p className="alert warning" role="status">{w('−50 мен +50 арасындағы бүтін санды енгізіңіз.','Введите целое число от −50 до +50.')}</p>}
   <button className="button primary" type="button" disabled={!validDelta||!meal||shown?.busy} onClick={compare}>{w('Өткен сатылыммен салыстыру','Сравнить на прошлых продажах')}</button>
   {shown?.busy&&<p role="status">{c.t('loading')}</p>}{shown?.error&&<p className="alert warning" role="alert">{reasonText(shown.error,w)}</p>}
   {shown?.report&&<div className="portion-result" data-testid="portion-adjustment-result">
    <h3>{w('Болжам күні','На дату прогноза')} · {date(f.target_date)}</h3>
    <dl className="portion-target"><div><dt>{w('Бастапқы есеп, порция','Без поправки, порций')}</dt><dd>{fmt(shown.report.baseline_target_portions)}</dd></div>
     <div><dt>{w('Түзетілген есеп, порция','С поправкой, порций')}</dt><dd>{fmt(shown.report.adjusted_target_portions)}</dd></div></dl>
    <p>{w('Нүктелік болжам бүтін порцияға дөңгелектенеді (0,5 жоғары қарай). Содан кейін күндік түзету қосылады. Ең аз мән — 0.','Точечный прогноз округляется до ближайшей целой порции (0,5 вверх). Затем прибавляется поправка. Нижняя граница — 0.')}</p>
    <h3>{w('Өткен сатылыммен салыстыру','Сравнение с прошлыми продажами')}</h3><p>{date(shown.report.test_start)} — {date(shown.report.test_end)} · 28 {w('күн','дней')}</p>
    <p>{w('Әр кем есептелген порцияға берілетін ұпай','Баллов за каждую недостающую по расчёту порцию')} — {under}. {w('Әр артық есептелген порцияға','За каждую порцию сверх продаж')} — {over}. {w('Ұпай неғұрлым аз болса, айырма соғұрлым аз.','Меньше баллов означает меньшую ошибку с выбранными весами.')}</p>
    <Comparison cohort={shown.report.cohorts[0]} w={w}/>
    {shown.report.cohorts.slice(1).map((g,i)=><details key={g.cohort} className="portion-cohort"><summary>{groupsText[i+1]} · {g.observations}</summary><Comparison cohort={g} w={w}/></details>)}
    <p className="portion-note">{w('Салыстыруда кассада тіркелген сатылым қолданылады. Тағам таусылса, толық сұраныс белгісіз. Есептің сатылымнан артық бөлігі нақты есептен шығарылған мөлшерді көрсетпейді.','Сравнение учитывает зарегистрированные продажи. Если блюдо закончилось, полный спрос неизвестен. Превышение расчёта над продажами само по себе не показывает, сколько списали.')}</p>
   </div>}
  </>}
 </section>;
}
