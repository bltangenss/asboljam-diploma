import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,name,shiftDate,type Context,type Row} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {receiptUnits,receiptAmount} from './receiptDecimals';

function verified(result:Row,c:Context,meal:string,day:string,portions:number,catalog:Row[]){
 const proof=result?.recipe_evidence;
 if(result?.branch_id!==c.branch||result.business_date!==day||!result.public_context||
    !matchesWorkspaceSource(result.public_context,c)||result.portions?.[meal]!==portions||
    Object.keys(result.portions).length!==1||typeof result.versions?.[meal]!=='string'||
    !result.versions[meal].trim()||Object.keys(result.versions).length!==1||
    proof?.version!=='recipe-stock-v1'||proof.rounding!=='ceil_9_decimal_places_after_ingredient_aggregation'||
    !Array.isArray(proof.rows)||!proof.rows.length||!Array.isArray(result.requirements)||
    proof.rows.length!==result.requirements.length)return false;
 const expected=new Map<string,{qty:bigint;unit:string}>();
 for(const row of proof.rows){
  const net=receiptUnits(row.net_qty_per_portion),yieldFactor=receiptUnits(row.yield_factor);
  if(row.meal_id!==meal||row.portions!==portions||row.recipe_version!==result.versions[meal]||
     !['kg','L'].includes(row.unit)||!catalog.some(item=>item.ingredient_id===row.ingredient_id&&item.unit===row.unit)||
     expected.has(row.ingredient_id)||net===null||net<=0n||yieldFactor===null||yieldFactor<=0n||yieldFactor>1000000000n)return false;
  expected.set(row.ingredient_id,{qty:(net*BigInt(portions)*1000000000n+yieldFactor-1n)/yieldFactor,unit:row.unit});
 }
 for(const row of result.requirements){
  const expectedRow=expected.get(row.ingredient_id);
  if(!expectedRow||expectedRow.unit!==row.unit||expectedRow.qty!==receiptUnits(row.gross_required))return false;
  expected.delete(row.ingredient_id);
 }
 return expected.size===0;
}

export default function RecipeBatch({context:c,meal,catalog}:{context:Context;meal:string;catalog:Row[]}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [portions,setPortions]=useState(''),[day,setDay]=useState(c.inventoryDate||'');
 const [result,setResult]=useState<Row|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const mounted=useRef(true),pending=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 const count=/^[1-9]\d{0,9}$/.test(portions)?Number(portions):0;
 const valid=count>0&&count<=1000000000&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&shiftDate(day,0)===day;
 function edit(action:()=>void){setResult(null);setError('');action()}
 async function calculate(event:FormEvent){
  event.preventDefault();if(pending.current||!valid||!c.online)return;
  pending.current=true;setBusy(true);setError('');setResult(null);const csrf=api.csrf;
  try{
   const response=await api.request('/stock/recipe-requirements',{method:'POST',
    body:JSON.stringify({branch_id:c.branch,business_date:day,portions:{[meal]:count}}),signal:AbortSignal.timeout(30000)});
   if(!mounted.current||api.csrf!==csrf)return;
   if(!verified(response,c,meal,day,count,catalog))throw new Error('Unverified recipe result');
   setResult(response);
  }catch(problem){if(mounted.current&&api.csrf===csrf)setError(problem instanceof ApiError&&problem.code==='STOCK_RECIPE_REQUIRED'?
   w('Бұл күнге толық рецепт қажет.','На выбранную дату нужен полный рецепт.'):
   w('Рецепт бойынша есеп жүктелмеді. Күнді және рецепт нұсқасын тексеріп, қайталаңыз.','Расчёт по рецепту не получен. Проверьте дату и версию рецепта, затем повторите.'))}
  finally{pending.current=false;if(mounted.current&&api.csrf===csrf)setBusy(false)}
 }
 return <details className="stock-body" data-testid="recipe-batch"><summary>{w('Порция санына шикізатты есептеу','Рассчитать сырьё на порции')}</summary>
  <form onSubmit={event=>void calculate(event)}><fieldset disabled={busy}><div className="stock-fields">
   <label>{w('Порция саны','Количество порций')}<input inputMode="numeric" value={portions} onChange={e=>edit(()=>setPortions(e.target.value))}/></label>
   <label>{w('Рецепт қолданылатын күн','Дата действия рецепта')}<input type="date" value={day} onChange={e=>edit(()=>setDay(e.target.value))}/></label>
  </div><button className="button secondary" type="submit" disabled={!valid||!c.online}>{busy?c.t('loading'):w('Есептеу','Рассчитать')}</button></fieldset></form>
  {error&&<p className="alert warning" role="alert">{error}</p>}
  {result&&<><p role="status">{w('Порция саны','Порций')} {result.portions[meal]} · {w('Рецепт','Рецепт')} {result.versions[meal]} · {date(result.business_date)}</p>
   <div className="stock-table"><table><thead><tr><th scope="col">{c.t('ingredient')}</th><th scope="col">{w('Рецепт бойынша шикізат','Потребность по рецепту')}</th></tr></thead>
    <tbody>{result.requirements.map((row:Row)=><tr key={row.ingredient_id}><th scope="row">{name(catalog.find(item=>item.ingredient_id===row.ingredient_id)?.ingredient_name||row.ingredient_id)}</th>
     <td>{receiptAmount(receiptUnits(row.gross_required)!).replace('.',',')} {row.unit}</td></tr>)}</tbody></table></div>
   <p className="stock-help">{w('Партиялардың бар-жоғын және мерзімін іріктеу парағында тексеріңіз.','Наличие и сроки годности партий проверьте в листе отбора.')}</p>
  </>}
 </details>;
}
