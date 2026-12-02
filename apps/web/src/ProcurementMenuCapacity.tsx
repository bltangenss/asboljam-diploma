import {useState} from 'react';
import {type Context,type Row,Table,DataState,date,fmt,name,useData} from './shared';

const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const quantity=(v:unknown)=>typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v);
const display=(v:unknown)=>quantity(v)?String(v).replace('.',','):'—';

// The server accepts stored Decimal quantities down to 1E-80, then shows stock
// rounded down to nine places. Keep the original precision when adding a delivery.
const displayStep=10n**71n;
function exactQuantity(value:unknown):bigint|null{
 if(typeof value!=='string'||value.length>128)return null;
 const match=/^\+?(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value);
 if(!match)return null;
 const digits=BigInt(match[1]+(match[2]||''));
 if(digits===0n)return 0n;
 const exponent=Number(match[3]||0)-(match[2]?.length||0);
 if(!Number.isSafeInteger(exponent)||exponent< -80||exponent+digits.toString().length-1>64)return null;
 return digits*10n**BigInt(80+exponent);
}

function validIngredients(doc:Row,plan:Row){
 if(!Array.isArray(plan.requirements))return false;
 const expected=new Map<string,Row>();
 for(const row of plan.requirements){
  if(!row||!row.ingredient_id||expected.has(row.ingredient_id))return false;
  expected.set(row.ingredient_id,row);
 }
 const seen=new Set<string>();
 for(const row of doc.ingredients){
  const saved=expected.get(row?.ingredient_id);
  if(!saved||seen.has(row.ingredient_id)||saved.unit!==row.unit||!['kg','L'].includes(row.unit))return false;
  seen.add(row.ingredient_id);
  const stock=exactQuantity(saved.usable_stock),delivery=exactQuantity(saved.purchased_qty);
  if(stock===null||delivery===null)return false;
  const available=(stock+delivery)/displayStep*displayStep;
  if(exactQuantity(row.usable_stock)!==stock/displayStep*displayStep||exactQuantity(row.planned_delivery)!==delivery/displayStep*displayStep||
     exactQuantity(row.available_qty)!==available)return false;
  if(doc.status==='ready'){
   const used=exactQuantity(row.used_qty),left=exactQuantity(row.remaining_qty);
   // Used quantity is rounded up, remaining quantity down, independently.
   if(used===null||left===null||used%displayStep!==0n||left%displayStep!==0n||left>available||
      used+left<available||used+left>available+displayStep)return false;
  }else if(row.used_qty!==null||row.remaining_qty!==null)return false;
 }
 for(const [id,row] of expected){
  const gross=exactQuantity(row.gross_required);
  if(gross===null||(gross>0n&&!seen.has(id)))return false;
 }
 return true;
}

function matches(doc:Row,plan:Row) {
 return doc?.method==='reserved_maxmin_portions_v1'&&doc.plan_id===plan.id&&doc.plan_version===plan.version&&
   doc.branch_id===plan.branch_id&&doc.forecast_id===plan.forecast_id&&doc.target_date===plan.target_date&&
   doc.usage_mode===plan.usage_mode&&doc.data_origin===plan.data_origin&&doc.production_plan_id===plan.production_plan_evidence?.id;
}
function validMenu(doc:Row,plan:Row){
 if(!matches(doc,plan)||!['ready','minima_infeasible'].includes(doc.status)||!['frozen','not_recorded'].includes(doc.bookings_basis)||
    !Array.isArray(doc.rows)||!Array.isArray(doc.ingredients)||!doc.ingredients.length||!Array.isArray(plan.production_plan_evidence?.portions))return false;
 const requested=new Map<string,number>(plan.production_plan_evidence.portions.map((r:Row)=>[r.meal_id,r.portions]));
 const ids=new Set<string>();
 let total=0,allocated=0;
 for(const row of doc.rows){
  if(!row||ids.has(row.meal_id)||!integer(row.requested_portions)||row.requested_portions!==requested.get(row.meal_id))return false;
  ids.add(row.meal_id);total+=row.requested_portions;
  if(doc.bookings_basis==='frozen'?!integer(row.confirmed_minimum)||row.confirmed_minimum>row.requested_portions:row.confirmed_minimum!==null)return false;
  if(doc.status==='ready'){
   if(!integer(row.allocated_portions)||row.allocated_portions<(row.confirmed_minimum??0)||row.allocated_portions>row.requested_portions||
      row.reduction_portions!==row.requested_portions-row.allocated_portions)return false;
   allocated+=row.allocated_portions;
  }else if(row.allocated_portions!==null||row.reduction_portions!==null)return false;
 }
 if(!requested.size||ids.size!==requested.size||total!==doc.requested_total)return false;
 if(!validIngredients(doc,plan))return false;
 if(doc.status==='minima_infeasible')return doc.allocated_total==null&&doc.ingredients.some((r:Row)=>quantity(r.minimum_short_qty)&&Number(r.minimum_short_qty)>0);
 return allocated===doc.allocated_total&&typeof doc.total_optimal==='boolean';
}

export default function ProcurementMenuCapacity({context:c,plan}:{context:Context;plan:Row}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [open,setOpen]=useState(false),[attempt,setAttempt]=useState(0);
 const endpoint='/plans/'+encodeURIComponent(plan.id)+'/kitchen-capacity?branch_id='+encodeURIComponent(c.branch);
 const load=useData(open?endpoint:null,attempt);
 const doc=load.data;
 const valid=!!doc&&validMenu(doc,plan);
 const missing=w('Бұл сатып алу үшін сақталған деректерден мәзірді растау мүмкін болмады.','Для этой закупки не удалось подтвердить меню по сохранённым исходным данным.');
 const reason:Record<string,string>={
   manual_plan_required:w('Сақталған бүтін порция жоспары қажет.','Нужен сохранённый план с целыми порциями.'),
   snapshot_unavailable:w('Бастапқы есеп деректері толық сақталмаған.','Исходный снимок расчёта неполон.'),
   evidence_mismatch:w('Рецепт немесе тапсырыс негіздері өзара сәйкес емес.','Данные рецептов, закупки или заказов не согласуются.'),
   calculation_limit:w('Мәзір көлемі тексерілген есеп шегінен асып кетті.','Объём меню превышает предел проверяемого расчёта.')};
 const ready=valid&&doc.status==='ready',caps=doc?.ingredients||[];
 const unit=(r:Row,key:string)=>display(r[key])+' '+r.unit;
 return <details className="procurement-menu-capacity" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>{w('Осы сатып алумен қанша порция дайындауға болады?','Сколько порций получится с этой закупкой?')}</summary>
  {open&&<><p>{w('Есеп жоспардағы қаптамалар толық жеткізілді деп қарайды. Негізі — сатып алу кезіндегі саналған қор мен сол кездегі рецепттер.','В этом сценарии все запланированные упаковки доставлены. Расчёт использует остатки и рецепты, сохранённые при формировании закупки.')} · {date(plan.target_date)}</p>
   <DataState state={load} t={c.t} retry={()=>setAttempt(v=>v+1)}>
   {!valid?<p role="status">{doc&&matches(doc,plan)&&doc.status==='unavailable'?reason[doc.reason]||missing:missing}</p>:<>
     {doc.bookings_basis==='not_recorded'&&<p role="status">{w('Осы нұсқада броньдар бөлек сақталмаған. Асүйге тапсырма берер алдында тапсырыстарды тексеріңіз.','В этом варианте брони отдельно не зафиксированы. Сверьте заказы перед передачей меню на кухню.')}</p>}
     {ready?<><h3>{w('Мәзірге жететін порциялар','Порции, которые помещаются в расчёт')}</h3>
      <p><strong>{fmt(doc.allocated_total)} / {fmt(doc.requested_total)}</strong> {w('жоспарланған порция','запланированных порций')}. {w('Ортақ ингредиент әр тағамға бір рет қана бөлінген.','Общий запас ингредиента распределён между блюдами без повторного учёта.')}</p>
      {doc.total_optimal===false&&<p role="status">{w('Бұл — тексерілген нұсқа. Іздеу шегіне жеткендіктен жалпы порция санының ең көп мәні расталмады.','Этот вариант проверен. Достигнут предел поиска, поэтому максимум общего числа порций не подтверждён.')}</p>}
      <Table t={c.t} rows={[...doc.rows].sort((a,b)=>b.reduction_portions-a.reduction_portions||String(a.meal_id).localeCompare(String(b.meal_id)))} columns={[
       {key:'meal_id',label:c.t('meal'),render:r=>name(r.meal_name||r.meal_id)},
       {key:'requested_portions',label:w('Жоспарда','В плане'),numeric:true},
       ...(doc.bookings_basis==='frozen'?[{key:'confirmed_minimum',label:w('Тапсырыс бойынша ең аз саны','Минимум по заказам'),numeric:true}]:[]),
       {key:'allocated_portions',label:w('Осы нұсқада','В этом варианте'),numeric:true},
       {key:'reduction_portions',label:w('Қысқарту','Сокращение'),numeric:true}]}/>
       <p>{w('Алдымен тіркелген тапсырыс минимумы, одан соң әр тағам үшін қалған жоспардың ең аз сақталған үлесі ескеріледі. Содан кейін жалпы порция саны ұлғайтылады.','Сначала сохраняются зафиксированные минимумы по заказам. Затем расчёт сохраняет как можно большую долю оставшегося плана для каждого блюда и увеличивает общее количество порций.')}</p>
      </>:<p role="status"><strong>{w('Тапсырыс минимумы да орындалмайды.','Даже зафиксированные заказы не помещаются.')}</strong> {w('Асүй жоспарын өзгертпес бұрын жетіспейтін ингредиенттерді тексеріңіз.','Проверьте дефицит по ингредиентам перед изменением плана кухни.')}</p>}
      <details open={!ready}><summary>{w('Ингредиенттер балансы','Баланс ингредиентов')}</summary>
       <Table t={c.t} rows={ready?caps:caps.filter((r:Row)=>Number(r.minimum_short_qty)>0)} columns={[
        {key:'ingredient_id',label:c.t('ingredient'),render:r=>name(r.ingredient_name||r.ingredient_id)},
        {key:'usable_stock',label:w('Саналған қор','Посчитано'),numeric:true,render:r=>unit(r,'usable_stock')},
        {key:'planned_delivery',label:w('Жоспардағы жеткізу','Плановая поставка'),numeric:true,render:r=>unit(r,'planned_delivery')},
        {key:'available_qty',label:w('Жалпы','Всего'),numeric:true,render:r=>unit(r,'available_qty')},
        ...(ready?[{key:'used_qty',label:w('Мәзірге','На меню'),numeric:true,render:(r:Row)=>unit(r,'used_qty')},{key:'remaining_qty',label:w('Қалатыны','Останется'),numeric:true,render:(r:Row)=>unit(r,'remaining_qty')}]:
          [{key:'minimum_short_qty',label:w('Тапсырысқа жетпейді','Не хватает на заказы'),numeric:true,render:(r:Row)=>unit(r,'minimum_short_qty')}])]}/>
      </details></>}
   </DataState></>}
  </details>;
}
