import {ArrowRight,FileInput,History,Package,PenLine,TrendingUp} from 'lucide-react';
import {type Context,date,Heading} from './shared';
import {manualCatalogAllowed} from './manualImport';

export default function DataWorkspace(c:Context){
 const kk=c.lang==='kk',copy=(kz:string,ru:string)=>kk?kz:ru;
 const writable=c.dataContext?.operations_enabled===true;
 const sales=writable&&['admin','manager'].includes(c.user.role),stock=writable&&['admin','manager','warehouse'].includes(c.user.role);
 const catalogEntry=manualCatalogAllowed(c);
 const tasks=[
  {title:copy('Мәзірге тағам қосу','Добавить блюда в меню'),text:copy('Кассадағы кодты, атауды және бағаны қолмен енгізіңіз.','Введите код, название и цену каждого блюда без файла.'),icon:PenLine,path:'/imports?kind=meals&entry=menu',allowed:writable&&c.user.role==='admin'},
  {title:copy('Асүйдегі шығынды тексеру','Проверить потери на кухне'),text:copy('Есептен шығару себептері, тағамдар және есепке алынбаған күндер.','Причины списаний, блюда и дни без измерений.'),icon:History,path:'/kitchen-losses',allowed:['admin','manager','analyst'].includes(c.user.role)},
  {title:copy('Рецепт құнын тексеру','Проверить стоимость рецептов'),text:copy('Ағымдағы жеткізуші бағалары бойынша ингредиенттер және баға сценарийі.','Ингредиенты по текущим предложениям поставщиков и сценарий цены.'),icon:TrendingUp,path:'/cost-insights',allowed:true},
  {title:copy('Сатылымды қосу','Добавить продажи'),text:copy('Әр тағам бойынша күнделікті сатылым. Болжам үшін кемінде 84 үздіксіз күн қажет.','Продажи по блюдам за каждый день. Для прогноза нужны минимум 84 дня подряд.'),icon:FileInput,path:'/imports?kind=daily_sales',allowed:sales},
  {title:copy('Саналған қалдықты қосу','Добавить посчитанные остатки'),text:copy('Жоспардың нақты күніне барлық қажетті ингредиенттер мен партиялар. Жоқ жол нөл емес.','Все нужные ингредиенты и партии на точную дату плана. Отсутствующая строка — не ноль.'),icon:Package,path:'/imports?kind=inventory_lots',allowed:stock},
  {title:copy('Деректерді түзету','Исправить данные'),text:c.user.role==='warehouse'?copy('Саналған қалдықты түзетіп, себебін көрсетіңіз.','Исправьте запись пересчёта остатков и укажите причину.'):copy('Сатылым, күнтізбе немесе қалдықтағы бар жазбаны себебін көрсетіп түзетіңіз.','Исправьте существующие продажи, календарь или остатки с указанием причины.'),icon:PenLine,path:'/imports?kind='+(sales?'daily_sales':'inventory_lots')+'&mode=correction',allowed:sales||stock},
 ];
 return <div className="data-workspace"><Heading title={copy('Деректерді қосу','Добавить данные')} sub={copy('Сатылым мен қойма — болжам мен сатып алудың негізі','Продажи и склад — основа прогноза и закупки')}/>
  <div className="data-workspace-context"><strong>{c.branchName||c.branch}</strong><span>{copy('Сатылым тарихы','История продаж')}: {date(c.dataContext?.history_start)} — {date(c.dataContext?.history_end)}</span><span>{copy('Таңдалған қор кесіндісі','Выбранный срез остатков')}: {date(c.inventoryDate)}</span></div>
  <section aria-labelledby="data-task-heading"><h2 id="data-task-heading">{copy('Не істеу керек?','Что нужно сделать?')}</h2><div className="data-task-list">{tasks.filter(task=>task.allowed).map(({title,text,icon:Icon,path})=><a className="data-task" key={path} href={path} onClick={event=>{event.preventDefault();c.go(path)}}><Icon size={24}/><span><strong>{title}</strong><span>{text}</span></span><ArrowRight size={20}/></a>)}</div>{!sales&&!stock&&<p className="alert info">{copy('Сіз деректерді қарай аласыз. Импорт пен түзетулерді рұқсаты бар қызметкер орындайды.','Вам доступен просмотр данных. Импорт и исправления выполняет сотрудник с соответствующими правами.')}</p>}</section>
  {c.user.role!=='warehouse'&&<>
  <section className="data-quality-note"><h2>{copy('Деректер жеткілікті ме?','Достаточно ли данных?')}</h2><p>{copy('Күндер аралығының болуы толықтықты дәлелдемейді. Болжам әр тағамның үздіксіз тарихын, ал сатып алу рецепттер мен нақты күннің қалдығын тексереді. Табылған мәселе есептеу экранында көрсетіледі.','Наличие диапазона дат ещё не подтверждает полноту. Прогноз проверяет непрерывную историю каждого блюда, закупка — рецепты и остатки на нужную дату. Обнаруженные проблемы показываются на экране расчёта.')}</p><button className="button secondary" onClick={()=>c.go('/forecasts')}>{copy('Күн жоспарына өту','Перейти к плану дня')}<ArrowRight size={16}/></button></section>
  <div className="data-review-links"><a href="/sales" onClick={event=>{event.preventDefault();c.go('/sales')}}><TrendingUp size={20}/><span><strong>{copy('Сатылымды тексеру','Проверить продажи')}</strong><span>{copy('Күндер, тағамдар және тарихтағы бос орындар','Дни, блюда и пробелы в истории')}</span></span><ArrowRight size={18}/></a><a href="/reports" onClick={event=>{event.preventDefault();c.go('/reports')}}><History size={20}/><span><strong>{copy('Болжам нәтижелерін талдау','Разобрать результаты прогнозов')}</strong><span>{copy('Өткен кезеңдегі қате және әдістерді салыстыру','Ошибка на прошлом периоде и сравнение методов')}</span></span><ArrowRight size={18}/></a></div>
  </>}
  <details className="data-reference-help"><summary>{copy('Анықтамалықтар және алғашқы жүктеу','Справочники и первая загрузка')}</summary>
   <p>{c.user.role==='warehouse'?copy('CSV бөлімінен қалдықтар үлгісін және қойма жүктемелерінің тарихын табасыз.','В разделе CSV доступны шаблон остатков и история складских загрузок.'):copy('Алдымен бөлімшелер, тағамдар және ингредиенттер, содан кейін рецепттер мен жеткізушілер ұсыныстары жүктеледі. Барлық тоғыз CSV схемасы, үлгілері және импорт тарихы CSV бөлімінде сақталған.','Сначала загружаются филиалы, блюда и ингредиенты, затем рецепты и предложения поставщиков. Все девять схем CSV, шаблоны и история загрузок доступны в разделе CSV.')}</p>
   <div className="import-actions">{catalogEntry&&<><a className="button secondary" href="/imports?kind=ingredients&entry=ingredients"
    onClick={event=>{event.preventDefault();c.go('/imports?kind=ingredients&entry=ingredients')}}>
    {copy('Ингредиенттерді қолмен қосу','Добавить ингредиенты вручную')}<ArrowRight size={16}/></a>
    <a className="button secondary" href="/imports?kind=suppliers&entry=suppliers" onClick={event=>{event.preventDefault();c.go('/imports?kind=suppliers&entry=suppliers')}}>
     {copy('Жеткізуші қосу','Добавить поставщика')}<ArrowRight size={16}/></a>
    <a className="button secondary" href="/imports?kind=supplier_offers&entry=supplier-offers" onClick={event=>{event.preventDefault();c.go('/imports?kind=supplier_offers&entry=supplier-offers')}}>
     {copy('Жеткізуші ұсынысын қосу','Добавить предложение поставщика')}<ArrowRight size={16}/></a></>}
    <button className="text-button" onClick={()=>c.go('/imports')}>{copy('CSV үлгілері мен тарихын ашу','Открыть шаблоны CSV и историю')}<ArrowRight size={16}/></button>
   </div>
  </details>
 </div>;
}
