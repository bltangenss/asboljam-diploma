import {receiptNumber} from './ReceiptBasis';
import {useEffect,useState,type FormEvent} from 'react';
import {ArrowRight,Calculator,ChevronDown,Info,RefreshCw,UtensilsCrossed} from 'lucide-react';
import {type Context,type Row,date,fmt,Heading,name,shiftDate} from './shared';
import {useWorkdayData} from './workdayData';
import FoodCostTarget from './FoodCostTarget';
import MenuChannelComparison from './MenuChannelComparison';
import PublicRetailPrices from './PublicRetailPrices';
import './cost-insights.css';

const known=(value:any)=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
const money=(value:any,digits=2)=>known(value)?fmt(value,digits)+' ₸':'—';
const percent=(value:any)=>known(value)?fmt(value,2)+'%':'—';
const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&shiftDate(value,0)===value;

export default function CostInsights(c:Context){
 return <CostWorkspace key={JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch,c.dataContext?.data_origin,
  c.dataContext?.usage_mode,c.dataContext?.source])} context={c}/>;
}

function CostWorkspace({context:c}:{context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const synthetic=c.dataContext?.data_origin==='SYNTHETIC';
 const maxDay=synthetic?'2026-01-01':shiftDate(c.dataContext?.business_date,1);
 const defaultDay=synthetic?'2026-01-01':c.dataContext?.business_date||c.dataContext?.target_date||'';
 const [recipeDate,setRecipeDate]=useState(defaultDay),[draftDate,setDraftDate]=useState(defaultDay);
 const [basis,setBasis]=useState<'current_supplier_offers'|'last_receipt'>('current_supplier_offers');
 const [targetDraft,setTargetDraft]=useState(''),[targetOpen,setTargetOpen]=useState(false);
 const paid=basis==='last_receipt';
 const [revision,reload]=useState(0),[dateError,setDateError]=useState(false),[search,setSearch]=useState('');
 useEffect(()=>{if(!recipeDate&&defaultDay){setRecipeDate(defaultDay);setDraftDate(defaultDay)}},[defaultDay,recipeDate]);
 const enabled=!!c.branch&&c.dataContext?.operations_enabled===true&&['admin','manager','warehouse','analyst'].includes(c.user.role);
 const dateAllowed=validDay(recipeDate)&&!!maxDay&&recipeDate<=maxDay;
 const state=useWorkdayData(c,enabled&&dateAllowed?'/cost-insights?branch_id='+encodeURIComponent(c.branch)+'&recipe_date='+recipeDate+'&price_basis='+basis:null,revision);
 const report=state.data?.branch_id===c.branch&&state.data?.recipe_date===recipeDate&&state.data?.price_basis===basis&&Array.isArray(state.data?.meals)?state.data:null;
 function changeDate(event:FormEvent){
  event.preventDefault();
  const allowed=validDay(draftDate)&&!!maxDay&&draftDate<=maxDay;
  setDateError(!allowed);
  if(allowed){setRecipeDate(draftDate);reload(value=>value+1)}
 }
 const meals:Row[]=report?.meals||[];
 const visible=meals.filter(row=>String(name(row.meal_name||row.meal_id)).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
 const belowCost=meals.filter(row=>known(row.catalog_price_less_ingredients_kzt)&&Number(row.catalog_price_less_ingredients_kzt)<0);
 return <div className="cost-insights" data-testid="cost-insights">
  <Heading title={w('Тағамның ингредиент құны','Стоимость ингредиентов блюда')}
   sub={w('Бір порцияға кететін шикізат құны мен оның мәзір бағасындағы үлесі.','Сколько стоит сырьё на порцию и какую долю цены блюда оно занимает.')}/>
  <div className="cost-context"><span>{c.branchName||c.branch}</span><span>{w('Бір порцияға · KZT','На одну порцию · KZT')}</span></div>
  <form className="cost-date-form" onSubmit={changeDate}>
   <label>{w('Баға көзі','Источник цен')}<select value={basis} onChange={event=>setBasis(event.target.value==='last_receipt'?'last_receipt':'current_supplier_offers')}>
    <option value="current_supplier_offers">{w('Жеткізушілердің прайсы','Прайс поставщиков')}</option>
    <option value="last_receipt">{w('Қабылдау бағалары','Цены из приёмок')}</option>
   </select></label>
   <label>{w('Рецепт қолданылатын күн','Дата действия рецепта')}<input type="date" value={draftDate} max={maxDay||undefined} required onChange={event=>{setDraftDate(event.target.value);setDateError(false)}} aria-invalid={dateError}/></label>
   <button className="button secondary" type="submit" disabled={!enabled||!maxDay}><RefreshCw size={16} aria-hidden="true"/>{w('Көрсету','Показать')}</button>
   <p>{paid?w('Таңдалған күнге дейінгі және сол күнгі қабылдаулар ескеріледі.','Учитываются приёмки до выбранной даты включительно.'):w('Күн күні көрсетілген рецепт нұсқасын таңдайды. Бағалар әрқашан ағымдағы прайстан алынады.','Дата выбирает версию датированного рецепта. Цены всегда берутся из текущего прайса.')}</p>
  </form>
  {dateError&&<p role="alert" className="alert warning">{w('Күнді тексеріңіз. Соңғы рұқсат етілген күн:','Проверьте дату. Последний допустимый день:')} {date(maxDay)}.</p>}
  <aside className="cost-basis" aria-label={w('Бағалау негізі','Основание оценки')}><Info size={19} aria-hidden="true"/><div><strong>{paid?w('Соңғы тіркелген сатып алу бағасы','По последней зарегистрированной закупочной цене'):w('Жеткізуші ұсыныстары бойынша бағалау','Оценка по предложениям поставщиков')}</strong><p>{paid?w('Әр ингредиент үшін осы бөлімшеде тіркелген баға қолданылады. Мәзір бағасы анықтамалықтан алынады. Нақты жұмсалған партиялар есепке кірмейді.','Для каждого ингредиента берётся последняя известная цена приёмки этого филиала. Цена продажи взята из текущего меню. Оценка порции не учитывает, из каких партий готовили.'):w('Бағалардың қолданылу мерзімі берілмеген. Бұл төленген сатып алу құны немесе бұрынғы күннің нақты өзіндік құны емес. Қаптама, жеткізу, салық, еңбекақы және басқа шығындар есепке кірмейді.','Срок действия цен не указан. Это не стоимость оплаченных закупок и не фактическая себестоимость прошлого дня. Упаковка, доставка, налоги, зарплата и другие расходы в расчёт не входят.')}</p></div></aside>
  {!enabled||!dateAllowed?<section className="cost-empty"><UtensilsCrossed size={26} aria-hidden="true"/><h2>{w('Алдымен деректерді баптаңыз','Сначала настройте данные')}</h2><p>{w('Мекеменің дерек режимі, бөлімше және есептеу күні қажет.','Нужны режим данных заведения, филиал и допустимая дата расчёта.')}</p><button className="text-button" onClick={()=>c.go('/profile')}>{w('Мекеме профилі','Профиль заведения')}<ArrowRight size={16}/></button></section>
   :state.loading?<p role="status" className="cost-loading" aria-busy="true">{w('Рецепттер мен бағалар салыстырылуда…','Сопоставляем рецепты и цены…')}</p>
   :state.error||!report?<div className="alert warning" role="alert"><div><strong>{w('Ингредиент құнын жүктеу мүмкін болмады','Не удалось загрузить стоимость ингредиентов')}</strong><p>{w('Мәндер белгісіз болып қалады. Деректерді, күнді және қолжетімділікті тексеріңіз.','Значения остаются неизвестными. Проверьте данные, дату и доступ.')}</p><button className="text-button" onClick={()=>reload(value=>value+1)}>{c.t('retry')}</button></div></div>
   :<>
    {(report.data_origin==='SYNTHETIC'||report.usage_mode==='TEST')&&<p className="cost-demo">{report.data_origin==='SYNTHETIC'?'SYNTHETIC':'TEST'} · {w('Оқу мысалы. Нақты мекеменің шығындары емес.','Учебный пример. Это не расходы реального заведения.')}</p>}
    <dl className="cost-coverage" aria-label={w('Есептің толықтығы','Полнота расчёта')}>
     <div><dt>{w('Толық бағаланған тағамдар','Блюда с полной оценкой')}</dt><dd>{fmt(report.coverage?.costed_meals)} <span>/ {fmt(report.coverage?.meals)}</span></dd></div>
     <div><dt>{w('Рецепті жетіспейді','Не хватает рецепта')}</dt><dd>{fmt(report.coverage?.missing_recipe)}</dd></div>
     <div><dt>{w('Бағасы толық емес','Неполные цены')}</dt><dd>{fmt(report.coverage?.incomplete_prices)}</dd></div>
    </dl>
    {belowCost.length>0&&<div className="alert warning" role="status"><div><strong>{w('Ингредиент құны мәзір бағасынан жоғары','Стоимость ингредиентов выше цены в меню')}</strong><p>{w('Мына тағамдардың рецепті мен жеткізуші бағасын тексеріңіз:','Проверьте рецепты и цены поставщиков для блюд:')} {belowCost.map(row=>name(row.meal_name||row.meal_id)).join(', ')}.</p></div></div>}
    {!meals.length?<section className="cost-empty"><UtensilsCrossed size={26} aria-hidden="true"/><h2>{w('Мәзір әлі жүктелмеген','Меню ещё не загружено')}</h2><p>{w('Тағамдар, рецепттер және жеткізуші ұсыныстары болғанда бағалау пайда болады.','Оценка появится после добавления блюд, рецептов и предложений поставщиков.')}</p><button className="text-button" onClick={()=>c.go('/recipes')}>{w('Тағамдар мен рецепттер','Блюда и рецепты')}<ArrowRight size={16}/></button></section>:<>
     <FoodCostTarget key={JSON.stringify([recipeDate,basis,c.revision])} context={c} recipeDate={recipeDate} basis={basis}
      draft={targetDraft} setDraft={setTargetDraft} open={targetOpen} setOpen={setTargetOpen}/>
     <MenuChannelComparison key={recipeDate} context={c} meals={meals} recipeDate={recipeDate}/>
     <div className="cost-list-heading"><h2>{w('Тағамдарды тексеру','Проверить блюда')}</h2><label><span className="sr-only">{w('Тағамды іздеу','Поиск блюда')}</span><input type="search" placeholder={w('Тағам атауы','Название блюда')} value={search} onChange={event=>setSearch(event.target.value)}/></label></div>
     <p className="cost-list-help">{w('Құрамын және баға көзін көру үшін тағамды ашыңыз. «—» мәннің белгісіз екенін білдіреді.','Откройте блюдо, чтобы увидеть состав и источник цены. «—» означает неизвестное значение.')}</p>
     <div className="cost-meals">{visible.map(row=><MealCost paid={paid} key={JSON.stringify([basis,recipeDate,row.meal_id,row.recipe_version,row.estimated_ingredient_cost_kzt,row.catalog_price_kzt])} row={row} context={c}/>)}</div>
     {!visible.length&&<p role="status" className="cost-empty">{w('Бұл атауға сәйкес тағам табылмады.','Блюд с таким названием не найдено.')}</p>}
    </>}
    <div className="cost-next-actions"><button className="text-button" onClick={()=>c.go('/recipes')}>{w('Рецепттерді тексеру','Проверить рецепты')}<ArrowRight size={16}/></button><button className="text-button" onClick={()=>c.go(paid?'/inventory':'/suppliers')}>{paid?w('Қойманы ашу','Открыть склад'):w('Жеткізуші бағаларын тексеру','Проверить цены поставщиков')}<ArrowRight size={16}/></button></div>
   </>}
  <PublicRetailPrices lang={c.lang}/>
 </div>;
}

function MealCost({row,context:c,paid}:{row:Row;context:Context;paid:boolean}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const statuses:Record<string,string>={complete:w('Құрамы толық бағаланды','Весь состав оценён'),missing_recipe:w('Рецепт жетіспейді','Не хватает рецепта'),ambiguous_recipe:w('Рецепт нұсқасын нақтылаңыз','Уточните версию рецепта'),incomplete_prices:w('Бағалар толық емес','Цены неполные')};
 const negative=known(row.catalog_price_less_ingredients_kzt)&&Number(row.catalog_price_less_ingredients_kzt)<0;
 return <details className={'cost-meal'+(negative?' cost-meal-warning':'')} data-testid={'cost-meal-'+row.meal_id}>
  <summary><span className="cost-meal-name"><strong>{name(row.meal_name||row.meal_id)}</strong><span className={row.status==='complete'?'cost-complete':'cost-unknown'}>{statuses[row.status]||w('Белгісіз','Неизвестно')}</span></span>
   <span className="cost-meal-number"><span>{paid?w('Қабылдау бағалары бойынша','Ингредиенты по приёмкам'):w('Прайс бойынша ингредиенттер','Ингредиенты по прайсу')}</span><strong data-testid="ingredient-cost">{money(row.estimated_ingredient_cost_kzt)}</strong><small>{w('Мәзір бағасының','От цены в меню')}: {percent(row.ingredient_cost_share_pct)}</small></span>
   <span className="cost-meal-number"><span>{w('Мәзірдегі баға','Цена в меню')}</span><strong>{money(row.catalog_price_kzt)}</strong></span>
   <span className={'cost-meal-number'+(negative?' cost-negative':'')}><span>{w('Ингредиенттен кейінгі қалдық','Остаток после ингредиентов')}</span><strong data-testid="ingredient-remainder">{money(row.catalog_price_less_ingredients_kzt)}</strong><small>{w('Басқа шығындарға дейін','До других расходов')}</small></span><ChevronDown className="cost-chevron" size={17} aria-hidden="true"/>
  </summary>
  <div className="cost-meal-body">
   {row.recipe_version?<p className="cost-recipe-version">{w('Рецепт','Рецепт')}: <strong>{row.recipe_version}</strong> · {row.recipe_source==='dated_activations'?w('осы күнге бекітілген нұсқа','версия, действующая на выбранный день'):w('жүктелген анықтамалық','загруженный справочник')}</p>:<p className="cost-missing-hint">{w('Толық бағалау үшін бір анық рецепт нұсқасы қажет.','Для полной оценки нужна одна однозначная версия рецепта.')} <button className="text-button" onClick={()=>c.go('/recipes')}>{w('Рецептті тексеру','Проверить рецепт')}<ArrowRight size={14}/></button></p>}
   {row.status==='incomplete_prices'&&<p className="cost-missing-hint">{w('Белгілі құрам бөлігінің аралық сомасы','Промежуточная сумма известной части состава')}: <strong>{money(row.known_ingredient_subtotal_kzt)}</strong>. {w('Бұл толық құн емес. Бағасы не анықтамалығы жетіспейтін ингредиенттер:','Это не полная стоимость. Нет цены или справочных данных для ингредиентов:')} {(row.missing_ingredient_ids||[]).join(', ')}.</p>}
   {!!row.ingredients?.length&&<ul className="cost-ingredients">{row.ingredients.map((ingredient:Row)=><li key={ingredient.ingredient_id}>
    <div className="cost-ingredient-main"><strong>{name(ingredient.ingredient_name||ingredient.ingredient_id)}</strong><span>{money(ingredient.estimated_cost_kzt)}</span></div>
    <p>{w('Нетто','Нетто')} {fmt(ingredient.net_qty_per_portion,9)} {ingredient.unit} ÷ {w('шығым','выход')} {fmt(ingredient.yield_factor,9)} = <strong>{fmt(ingredient.gross_qty_per_portion,9)} {ingredient.unit}</strong> {w('брутто','брутто')}</p>
    {paid?(ingredient.receipt?<p><strong>{money(ingredient.receipt.unit_cost_kzt,9)} / {ingredient.unit}</strong> · {w('Қабылдау','Приёмка')} {date(ingredient.receipt.business_date)} {ingredient.receipt.supplier_name||ingredient.receipt.supplier_id||''} · {receiptNumber(ingredient.receipt)}</p>:<p className="cost-price-missing">{w('Осы күндегі қабылдаулар бойынша бір бағаны анықтауға дерек жеткіліксіз.','Недостаточно данных для единой цены по приёмкам на эту дату.')}</p>):ingredient.offer?<><p>{name(ingredient.offer.supplier_name||ingredient.offer.supplier_id)} · <strong>{money(ingredient.offer.unit_cost_kzt,9)} / {ingredient.unit}</strong></p><p className="cost-offer-details">{w('Қаптама','Упаковка')}: {fmt(ingredient.offer.pack_qty,9)} {ingredient.unit} · {money(ingredient.offer.pack_cost_kzt)}. {w('Ең аз / ең көп қаптама','Мин. / макс. упаковок')}: {fmt(ingredient.offer.min_packs)} / {fmt(ingredient.offer.max_packs)}.</p></>:<p className="cost-price-missing">{w('Қолжетімді баға жоқ. Сол күні жеткізілетін, қаптамасы қолжетімді ұсыныс қажет.','Нет подходящей цены. Нужно предложение с доставкой в тот же день и доступными упаковками.')}</p>}
   </li>)}</ul>}
   {!!row.ingredients?.length&&<p className="cost-method-note">{paid?w('Құнға рецепт бойынша бір порцияға кететін шикізат кіреді.','Сумма учитывает расход сырья по рецепту на одну порцию.'):w('Сол күні жеткізілетін қолжетімді ұсыныстардың ең төмен бірлік бағасы алынды. Бұл теориялық жұмсалым құны: қаптамаға дөңгелектеу, ең аз тапсырыс, бюджет және қойма сыйымдылығы мұнда есептелмейді.','Выбрана минимальная цена единицы среди доступных предложений с доставкой в тот же день. Это стоимость теоретического расхода: округление до упаковок, минимальный заказ, бюджет и вместимость склада здесь не рассчитываются.')}</p>}
   {known(row.estimated_ingredient_cost_kzt)&&<ScenarioCalculator row={row} context={c}/>}
  </div>
 </details>;
}

function scenarioNumber(value:string,max=1_000_000_000_000){
 const normalized=value.trim().replace(',','.');
 if(!/^\d+(\.\d{1,9})?$/.test(normalized))return null;
 const result=Number(normalized);
 return Number.isFinite(result)&&result<=max?result:null;
}

function ScenarioCalculator({row,context:c}:{row:Row;context:Context}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [price,setPrice]=useState(String(row.catalog_price_kzt)),[packaging,setPackaging]=useState(''),[fee,setFee]=useState('');
 const proposed=scenarioNumber(price),pack=scenarioNumber(packaging),commission=scenarioNumber(fee,100);
 const ready=proposed!==null&&pack!==null&&commission!==null;
 const remaining=ready?proposed-Number(row.estimated_ingredient_cost_kzt)-pack-proposed*commission/100:null;
 const invalid=(price!==''&&proposed===null)||(packaging!==''&&pack===null)||(fee!==''&&commission===null);
 return <details className="cost-scenario" data-testid="cost-scenario"><summary><Calculator size={17} aria-hidden="true"/>{w('Баға мен жеткізу сценарийін тексеру','Проверить сценарий цены и доставки')}</summary><div>
  <p>{w('Өз болжамдарыңызды енгізіңіз. Есеп тек осы бетте орындалады; мәзір мен тапсырыс өзгермейді.','Введите свои допущения. Расчёт выполняется только на этой странице; меню и заказы не меняются.')}</p>
  <div className="cost-scenario-inputs"><label>{w('Сценарийдегі сату бағасы, ₸','Цена продажи в сценарии, ₸')}<input inputMode="decimal" value={price} onChange={event=>setPrice(event.target.value)} aria-invalid={price!==''&&proposed===null}/></label>
   <label>{w('Бір порцияның қаптамасы, ₸','Упаковка на порцию, ₸')}<input inputMode="decimal" value={packaging} onChange={event=>setPackaging(event.target.value)} placeholder="0" aria-invalid={packaging!==''&&pack===null}/></label>
   <label>{w('Сату бағасынан комиссия, %','Комиссия от цены продажи, %')}<input inputMode="decimal" value={fee} onChange={event=>setFee(event.target.value)} placeholder="0" aria-invalid={fee!==''&&commission===null}/></label></div>
  <p className="cost-scenario-helper">{w('Шығын жоқ болса, 0 енгізіңіз. Бос өріс — белгісіз мән. Комиссия: 0–100%.','Если расхода нет, введите 0. Пустое поле — неизвестное значение. Комиссия: 0–100%.')}</p>
  {invalid&&<p role="alert" className="cost-price-missing">{w('Теріс емес сандарды енгізіңіз; комиссия 100%-дан аспауы керек.','Введите неотрицательные числа; комиссия не должна превышать 100%.')}</p>}
  <div className={'cost-scenario-result'+(known(remaining)&&Number(remaining)<0?' cost-negative':'')} aria-live="polite"><span>{w('Ингредиент, қаптама және комиссиядан кейін','После ингредиентов, упаковки и комиссии')}</span><strong data-testid="scenario-remainder">{money(remaining)}</strong><small>{w('Бұл таза пайда емес. Салық, еңбекақы, жалдау және басқа шығындар есептелмеген.','Это не чистая прибыль. Налоги, зарплата, аренда и другие расходы не учтены.')}</small></div>
 </div></details>;
}
