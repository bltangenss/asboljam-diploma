import {useEffect,useRef,useState} from 'react';
import {ApiError} from '../../../packages/api-client';
import {api,date,name,type Context,type Row} from './shared';
import {useSalesMealCatalog} from './SalesMealFilter';
import {catalogId} from './manualImport';
import {stockDay} from './stockCountCorrectionBasis';
import {matchesWorkspaceSource} from './workspaceSource';
import {stockText} from './stockCopy';
import {supplierOfferBillionths} from './compareSupplierOffers';
import './manual-recipe-requirements.css';

type Entry={id:string;portions:string};
type Calculation={meals:{id:string;version:string;since:string;count:number}[];
 ingredients:{id:string;label:string;unit:'kg'|'L';quantity:string}[]};

const portion=(value:string)=>/^\d{1,10}$/.test(value)&&Number(value)>0&&Number(value)<=1_000_000_000?Number(value):null;
const object=(value:unknown):value is Row=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const id=(value:unknown):value is string=>typeof value==='string'&&catalogId.test(value);
const unit=(value:unknown):value is 'kg'|'L'=>value==='kg'||value==='L';

function verifiedCalculation(response:Row,c:Context,day:string,requested:Record<string,number>):Calculation|null{
 const proof=response?.recipe_evidence,dated=proof?.dated_recipes,dc=c.dataContext!;
 const scope=(ctx:unknown)=>object(ctx)&&matchesWorkspaceSource(ctx,c)&&ctx.timezone===dc.timezone&&ctx.currency===dc.currency;
 if(response?.branch_id!==c.branch||response.business_date!==day||!scope(response.public_context)||
    dated?.version!=='dated-recipes-v1'||dated.organization_id!==c.user.organization_id||dated.branch_id!==c.branch||
    dated.effective_date!==day||!scope(dated.data_context)||proof.version!=='recipe-stock-v1'||
    proof.rounding!=='ceil_9_decimal_places_after_ingredient_aggregation'||!Array.isArray(dated.activations)||
    !Array.isArray(response.requirements)||!object(response.portions)||!object(response.versions))return null;
 const meals=new Map<string,Calculation['meals'][number]>(),ingredients=new Map<string,{unit:'kg'|'L';label:string}>();
 const count=Object.keys(requested).length;
 if(Object.keys(response.portions).length!==count||Object.keys(response.versions).length!==count||dated.activations.length!==count)return null;
 for(const activation of dated.activations){
  const meal=activation?.meal_id,version=activation?.recipe_version;
  if(!id(meal)||!Object.hasOwn(requested,meal)||meals.has(meal)||response.portions[meal]!==requested[meal]||
    typeof version!=='string'||!version.trim()||response.versions[meal]!==version||
    !stockDay(activation.effective_date)||activation.effective_date>day||!Array.isArray(activation.rows)||!activation.rows.length)return null;
  meals.set(meal,{id:meal,version,since:activation.effective_date,count:requested[meal]});
  const seen=new Set<string>();
  for(const row of activation.rows){
   const key=row?.ingredient_id,catalog=row?.ingredient_catalog;
   if(!id(key)||seen.has(key)||!unit(row.unit)||!object(catalog)||catalog.ingredient_id!==key||
       catalog.unit!==row.unit||catalog.data_origin!==dc.data_origin)return null;
   seen.add(key);
   const label=typeof catalog.ingredient_name==='string'?catalog.ingredient_name.trim():'';
   const previous=ingredients.get(key);
   if(previous&&previous.unit!==row.unit)return null;
   ingredients.set(key,{unit:row.unit,label:previous&&previous.label!==label?'':label});
  }
 }
 const rows:Calculation['ingredients']=[];
 for(const row of response.requirements){
  const ingredient=ingredients.get(row?.ingredient_id);
  const quantity=supplierOfferBillionths(row?.gross_required);
  if(!ingredient||ingredient.unit!==row.unit||quantity===null||quantity<=0n)return null;
  rows.push({id:row.ingredient_id,label:ingredient.label,unit:ingredient.unit,quantity:row.gross_required});
  ingredients.delete(row.ingredient_id);
 }
 return ingredients.size?null:{meals:[...meals.values()],ingredients:rows};
}

function Form({c,day}:{c:Context;day:string}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const catalog=useSalesMealCatalog(c);
 const [search,setSearch]=useState(''),[pick,setPick]=useState(''),[entries,setEntries]=useState<Entry[]>([]);
 const [result,setResult]=useState<Calculation|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>{pending.current?.abort();pending.current=null},[]);
 const cancel=()=>{pending.current?.abort();pending.current=null;setBusy(false);setResult(null);setError('')};
 const edit=(list:Entry[])=>{cancel();setEntries(list)};
 const selected=new Set(entries.map(row=>row.id)),available=catalog.meals.filter(row=>!selected.has(row.meal_id));
 const needle=search.trim().toLocaleLowerCase(c.lang);
 const matches=needle?available.filter(row=>[row.meal_id,row.meal_name,name(row.meal_name)].some(x=>x.toLocaleLowerCase(c.lang).includes(needle))):available;
 const options=matches.slice(0,100),known=new Map(catalog.meals.map(row=>[row.meal_id,row.meal_name]));
 const canCalculate=catalog.status==='ready'&&entries.length>0&&entries.every(row=>known.has(row.id)&&portion(row.portions)!==null);
 async function calculate(){
  if(!canCalculate||busy)return;
  cancel();
  const controller=new AbortController();pending.current=controller;setBusy(true);
  const session=api.csrf,active=()=>pending.current===controller&&api.csrf===session;
  let timedOut=false;
  const timer=window.setTimeout(()=>{timedOut=true;controller.abort()},30000);
  try{
   const settings=await api.request<Row>('/settings?'+new URLSearchParams({branch_id:c.branch}),{signal:controller.signal});
   if(!active())return;
   const current=settings?.data_context;
   if(settings?.organization?.id!==c.user.organization_id||!current||current.branch_id!==c.branch||current.business_date!==day||
    current.operations_enabled!==true||current.timezone!==c.dataContext?.timezone||current.currency!==c.dataContext?.currency||
    !matchesWorkspaceSource(current,c)){setError('scope');return}
   const portions=Object.fromEntries(entries.map(row=>[row.id,portion(row.portions)!]));
   const response=await api.request<Row>('/stock/recipe-requirements',{method:'POST',signal:controller.signal,
    body:JSON.stringify({branch_id:c.branch,business_date:day,portions})});
   if(!active())return;
   const calculated=verifiedCalculation(response,c,day,portions);
   if(timedOut)setError('timeout');else if(calculated)setResult(calculated);else setError('invalid');
  }catch(e){if(active())setError(timedOut?'timeout':e instanceof ApiError?e.code:'failed')}
  finally{window.clearTimeout(timer);if(active()){setBusy(false);pending.current=null}}
 }
 const labels:Record<string,string>={
  scope:w('Ауысым күні немесе дерек көзі өзгерді. Деректерді жаңартыңыз.','Дата смены или источник изменились. Обновите данные филиала.'),
  invalid:w('Жауап таңдалған тағамдарға, филиалға немесе рецептураға сәйкес келмеді. Қайта есептеңіз.','Ответ не соответствует блюдам, филиалу или рецептам. Повторите расчёт.'),
  timeout:w('Есептеу уақыты аяқталды. Қайта көріңіз.','Время расчёта истекло. Попробуйте ещё раз.'),
 };
 const catalogMessage=catalog.status==='loading'?w('Мәзір жүктелуде…','Загружаем меню…'):catalog.status==='limit'?
  w('Мәзірде 10 000-нан астам тағам бар. Толық мәзір қолжетімсіз.','В меню больше 10 000 блюд. Полное меню недоступно.'):
  w('Филиалдың толық мәзірі расталмады.','Полное меню филиала не подтверждено.');
 const errorText=labels[error]||(stockText(c.lang)(error)!==error?stockText(c.lang)(error):
  w('Есептеу орындалмады. Қосылымды тексеріп, қайта көріңіз.','Расчёт не выполнен. Проверьте соединение и попробуйте ещё раз.'));
 return <div className="manual-recipe-form">
  <p>{w('Өз порцияларыңызды енгізіңіз. Жүйе осы күнге бекітілген рецепттердегі ингредиент мөлшерін есептейді.','Введите свои порции. Система посчитает сырьё по рецептам, действующим на эту дату.')} <strong>{date(day)} · {c.branchName||c.branch}</strong></p>
  {catalog.status!=='ready'?<p role="status">{catalogMessage} {['failed','timeout','invalid'].includes(catalog.status)&&
   <button type="button" className="text-button" onClick={catalog.retry}>{w('Мәзірді қайта жүктеу','Загрузить меню заново')}</button>}</p>:
   catalog.meals.length===0?<p role="status">{w('Мәзір бос. Алдымен тағамдарды енгізіңіз.','Меню пусто. Сначала внесите блюда.')}</p>:
   <div className="manual-recipe-controls">
    <label>{w('Тағам атауы немесе коды','Название или код блюда')}<input type="search" value={search} maxLength={160}
      onChange={e=>{setSearch(e.target.value);setPick('')}}/></label>
    <label>{w('Мәзірден тағам','Блюдо из меню')}<select aria-label={w('Мәзірден тағам','Блюдо из меню')} value={pick} onChange={e=>setPick(e.target.value)}>
     <option value="">{w('Тағамды таңдаңыз','Выберите блюдо')}</option>
     {options.map(row=><option key={row.meal_id} value={row.meal_id}>{name(row.meal_name)} · {row.meal_id}</option>)}</select></label>
    <button type="button" className="button secondary" disabled={!pick||entries.length>=200||!available.some(row=>row.meal_id===pick)}
      onClick={()=>{edit([...entries,{id:pick,portions:''}]);setPick('');setSearch('')}}>{w('Тағам қосу','Добавить блюдо')}</button>
    {matches.length>options.length&&<small>{w('Көрсетілгені 100. Іздеуді нақтылаңыз.','Показаны первые 100 блюд. Уточните поиск.')}</small>}
    {entries.length>=200&&<small>{w('Бір есепте 200 тағамға дейін.','В одном расчёте до 200 блюд.')}</small>}
   </div>}
  {entries.length>0&&<ul className="manual-recipe-entries">{entries.map(row=>{
   const title=known.has(row.id)?name(known.get(row.id)!):row.id;
   return <li key={row.id}><label><span>{title} · {row.id}</span>{w('Порция саны','Порции')}
    <input inputMode="numeric" autoComplete="off" maxLength={10} value={row.portions} aria-invalid={!!row.portions&&portion(row.portions)===null}
     aria-label={w('Порция саны','Порции')+' · '+title+' · '+row.id}
     onChange={e=>edit(entries.map(r=>r.id===row.id?{...r,portions:e.target.value}:r))}/></label>
    <button type="button" className="text-button" aria-label={w('Алып тастау','Убрать')+' · '+title+' · '+row.id}
      onClick={()=>edit(entries.filter(r=>r.id!==row.id))}>{w('Алып тастау','Убрать')}</button></li>})}</ul>}
  {entries.some(row=>row.portions&&portion(row.portions)===null)&&<small role="status">{w('Әр тағам үшін 1-ден 1 000 000 000-ға дейін бүтін порция санын енгізіңіз.','Для каждого блюда введите целое число порций от 1 до 1 000 000 000.')}</small>}
  {entries.length>0&&<button className="button" type="button" disabled={!canCalculate||busy} onClick={calculate}>
   {busy?w('Есептелуде…','Считаем…'):w('Ингредиенттерді есептеу','Рассчитать ингредиенты')}</button>}
  {error&&<p role="alert">{errorText} {error==='scope'&&<button className="text-button" onClick={()=>void c.refreshWorkspace()}>{w('Деректерді жаңарту','Обновить данные')}</button>}
   {error==='STOCK_RECIPE_NOT_ACTIVE'&&<button className="text-button" onClick={()=>c.go('/inventory?task=recipes')}>{w('Рецепттерді тексеру','Проверить рецепты')}</button>}</p>}
  {result&&catalog.status==='ready'&&<section className="manual-recipe-result" aria-live="polite">
   <h3>{w('Қажетті шикізат','Сколько сырья потребуется')}</h3>
   <p>{w('Бұл мөлшерге рецептурадағы өңдеу шығыны кіреді. Сатып алуды жоспарлау үшін қоймадағы қалдықтар мен жеткізушілердің шарттары да қажет.','Количество учитывает потери при обработке по рецепту. Для закупки дополнительно нужны остатки и условия поставщиков.')}</p>
   <table><thead><tr><th>{w('Ингредиент','Ингредиент')}</th><th>{w('Жалпы қажеттілік','Валовая потребность')}</th></tr></thead>
    <tbody>{result.ingredients.map(row=><tr key={row.id}><td>{row.label&&<>{name(row.label)} · </>}{row.id}</td><td>{row.quantity} {row.unit}</td></tr>)}</tbody></table>
   <details><summary>{w('Порциялар мен рецепт нұсқалары','Порции и версии рецептов')}</summary>
    <ul>{result.meals.map(meal=><li key={meal.id}>{name(known.get(meal.id)||meal.id)} · {meal.id} · {meal.count} {w('порция','порц.')} · {meal.version} ({w('бастап','с')} {date(meal.since)})</li>)}</ul>
   </details></section>}
 </div>;
}

export default function ManualRecipeRequirements({context:c}:{context:Context}){
 const [open,setOpen]=useState(false),dc=c.dataContext;
 if(!dc||c.workspaceBlocked||!['manager','admin'].includes(c.user.role)||!dc.operations_enabled||dc.mode!=='real_business'||
    !stockDay(dc.business_date)||dc.branch_id!==c.branch||!matchesWorkspaceSource(dc,c))return null;
 const scope=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,dc.source,dc.usage_mode,dc.business_date,c.online,c.revision,api.csrf]);
 return <section className="manual-recipe-box" data-testid="manual-recipe-requirements">
  <button className="text-button" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
   {c.lang==='kk'?'Өз порцияларыңыз бойынша шикізатты есептеу':'Посчитать сырьё по своим порциям'}</button>
  {open&&<Form key={scope} c={c} day={dc.business_date}/>}
 </section>;
}
