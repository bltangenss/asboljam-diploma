import {useEffect,useMemo,useState} from 'react';
import {api,name,type Context,type Row} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {catalogId} from './manualImport';

type Meal={meal_id:string;meal_name:string};
type Status='ready'|'loading'|'limit'|'invalid'|'failed'|'timeout'|'offline'|'unavailable';
type Result={scope:string;status:Status;meals:Meal[]};
type Catalog={status:Status;meals:Meal[];retry:()=>void};
const PAGE=200,MAX_MEALS=10000,CHOICES=100;
const EMPTY:Meal[]=[];

async function readCatalog(c:Context,signal:AbortSignal):Promise<{status:'ready'|'limit'|'invalid';meals:Meal[]}>{
 const dc=c.dataContext!,meals:Meal[]=[],ids=new Set<string>();
 const invalid={status:'invalid' as const,meals:EMPTY};
 let total:number|undefined;
 for(;;){
  const params=new URLSearchParams({branch_id:c.branch,limit:String(PAGE),cursor:String(meals.length)});
  const page=await api.request<Row>('/meals?'+params,{signal});
  if(!page||page.data_origin!==dc.data_origin||page.usage_mode!==dc.usage_mode||!Array.isArray(page.items)||
    !Number.isSafeInteger(page.total)||page.total<0||total!==undefined&&page.total!==total||page.items.length>PAGE||
    'branch_id' in page&&page.branch_id!==c.branch||'organization_id' in page&&page.organization_id!==c.user.organization_id||
    'source' in page&&!matchesWorkspaceSource(page,c))return invalid;
  total=page.total;
  if(page.total>MAX_MEALS)return {status:'limit',meals:EMPTY};
  for(const row of page.items){
   if(!row||typeof row.meal_id!=='string'||!catalogId.test(row.meal_id)||ids.has(row.meal_id)||
     typeof row.meal_name!=='string'||!row.meal_name.trim()||row.data_origin!==dc.data_origin||
     row.branch_id!=null&&row.branch_id!==c.branch||row.organization_id!=null&&row.organization_id!==c.user.organization_id)return invalid;
   ids.add(row.meal_id);meals.push({meal_id:row.meal_id,meal_name:row.meal_name});
  }
  if(meals.length>page.total)return invalid;
  if(page.next_cursor===null){if(meals.length!==page.total)return invalid;break}
  if(page.items.length!==PAGE||meals.length>=page.total||page.next_cursor!==String(meals.length))return invalid;
 }
 // The collection response exposes origin/mode. Confirm the registered REAL source again after the last page.
 if(dc.data_origin==='REAL'){
  const current=await api.request<Row>('/settings?'+new URLSearchParams({branch_id:c.branch}),{signal});
  if(current?.organization?.id!==c.user.organization_id||current.data_context?.branch_id!==c.branch||
     !matchesWorkspaceSource(current.data_context,c))return invalid;
 }
 return {status:'ready',meals};
}

export function useSalesMealCatalog(c:Context):Catalog{
 const dc=c.dataContext,session=api.csrf;
 const allowed=Boolean(['admin','manager','analyst'].includes(c.user?.role)&&c.user?.id&&c.user?.organization_id&&
  dc?.branch_id===c.branch&&catalogId.test(c.branch)&&matchesWorkspaceSource(dc,c)&&session);
 const [attempt,setAttempt]=useState(0),[result,setResult]=useState<Result|null>(null);
 const scope=JSON.stringify([c.user?.organization_id,c.user?.id,c.user?.role,c.branch,dc?.branch_id,dc?.source,dc?.mode,dc?.data_origin,dc?.usage_mode,
  c.revision,c.online,session,attempt]);
 useEffect(()=>{
  if(!allowed||!c.online)return;
  const controller=new AbortController();let active=true,timedOut=false;
  const timer=window.setTimeout(()=>{timedOut=true;controller.abort()},30000);
  const current=()=>active&&session===api.csrf;
  void readCatalog(c,controller.signal).then(value=>{
   if(current())setResult(timedOut?{scope,status:'timeout',meals:EMPTY}:{scope,...value});
  }).catch(()=>{if(current())setResult({scope,status:timedOut?'timeout':'failed',meals:EMPTY})})
   .finally(()=>window.clearTimeout(timer));
  return()=>{active=false;window.clearTimeout(timer);controller.abort()};
 },[scope,allowed]);
 const checked=allowed&&c.online&&result?.scope===scope?result:null;
 return {meals:checked?.meals??EMPTY,status:!allowed?'unavailable':!c.online?'offline':checked?.status??'loading',
  retry:()=>setAttempt(value=>value+1)};
}

const messages:Record<Exclude<Status,'ready'>,[string,string]>={
 loading:['Толық мәзір жүктелуде…','Загружаем полное меню…'],
 invalid:['Мәзір беттері немесе дерек көзі сәйкес келмеді.','Страницы меню или источник данных не совпали.'],
 limit:['Мәзірде 10 000-нан астам тағам бар. Толық тізімді көрсету мүмкін емес.','В меню больше 10 000 блюд. Полный список недоступен.'],
 failed:['Мәзірді жүктеу мүмкін болмады. Байланысты тексеріңіз.','Не удалось загрузить меню. Проверьте соединение.'],
 timeout:['Мәзірді жүктеу уақыты аяқталды.','Время загрузки меню истекло.'],
 offline:['Мәзірді жаңарту үшін желіге қосылыңыз.','Подключитесь к сети, чтобы загрузить меню.'],
 unavailable:['Таңдалған бөлімшенің мәзірі қолжетімсіз.','Меню выбранного филиала недоступно.'],
};
export default function SalesMealFilter({context:c,catalog,selected,onSelect}:{context:Context;catalog:Catalog;selected:string;onSelect:(id:string)=>void}){
 const kk=c.lang==='kk',ready=catalog.status==='ready';
 const [search,setSearch]=useState('');
 const sorted=useMemo(()=>{
  const compare=new Intl.Collator(c.lang).compare;
  return [...catalog.meals].sort((a,b)=>compare(a.meal_name,b.meal_name)||compare(a.meal_id,b.meal_id));
 },[catalog.meals,c.lang]);
 const needle=search.trim().toLocaleLowerCase(),matches=needle?sorted.filter(r=>r.meal_id.toLocaleLowerCase().includes(needle)||
  name(r.meal_name).toLocaleLowerCase().includes(needle)||r.meal_name.toLocaleLowerCase().includes(needle)):sorted;
 const chosen=selected?sorted.find(r=>r.meal_id===selected):undefined;
 const options=matches.slice(0,CHOICES),pin=!!selected&&!options.some(r=>r.meal_id===selected);
 if(pin&&options.length===CHOICES)options.pop();
 const title=(meal:Meal)=>name(meal.meal_name)+' · '+meal.meal_id;
 return <div className="grow sales-meal-filter" data-testid="sales-meal-filter">
  <label>{kk?'Тағам атауы немесе коды':'Название или код блюда'}
   <input type="search" maxLength={160} disabled={!ready||!sorted.length} value={search} onChange={e=>setSearch(e.target.value)}/></label>
  <label>{c.t('meal')}<select aria-label={c.t('meal')} value={selected} onChange={e=>onSelect(e.target.value)}
   disabled={!ready&&!selected}>
   <option value="">{c.t('viewAll')}</option>
   {pin&&<option value={selected}>{chosen?title(chosen):'ID: '+selected}</option>}
   {options.map(meal=><option key={meal.meal_id} value={meal.meal_id}>{title(meal)}</option>)}
  </select></label>
  {catalog.status==='ready'?<small role="status">{!sorted.length?(kk?'Мәзірде тағамдар жоқ.':'В меню пока нет блюд.'):
   !matches.length?(kk?'Іздеу бойынша тағам табылмады.':'По поиску блюд не найдено.'):
   matches.length>options.length?(kk?`Табылғаны: ${matches.length}. Көрсетілгені: ${options.length}. Іздеуді нақтылаңыз.`:
   `Найдено блюд: ${matches.length}. Показано: ${options.length}. Уточните поиск.`):null}
   {selected&&!chosen&&' '+(kk?'Таңдалған код осы мәзірде жоқ. Сүзгі сақталды.':'Выбранного кода нет в этом меню. Фильтр сохранён.')}</small>:
   <small role="status">{messages[catalog.status][kk?0:1]} {selected&&(kk?'Таңдалған код бойынша сүзгі сақталды.':'Фильтр по выбранному коду сохранён.')}
    {['invalid','failed','timeout'].includes(catalog.status)&&<button className="text-button" onClick={catalog.retry} type="button">{kk?'Мәзірді қайта жүктеу':'Загрузить меню заново'}</button>}</small>}
 </div>;
}
