import {ArrowRight,ClipboardCheck} from 'lucide-react';
import {type Context,Button,date,fmt,shiftDate} from './shared';
import {type FirstHistoryReadiness} from './WorkdayTasks';
import {manualTarget} from './manualProcurementBasis';
import './first-week-actions.css';

/** Immediate, observed operations; forecast eligibility stays with the API. */
export default function FirstWeekActions({context:c,history}:{context:Context;history:FirstHistoryReadiness}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const today=c.dataContext!.business_date!;
 const todayCount=c.dataContext!.inventory_dates.includes(today);
 const source=c.dataContext?.source;
 const countReady=c.dataContext?.branch_id===c.branch&&shiftDate(today,0)===today&&source?.branch_id===c.branch&&!!source.source_id&&!!source.mapping_version;
 const manualReady=manualTarget(c)===today&&['admin','manager'].includes(c.user.role);
 const openStock=()=>{
  if(todayCount){c.setInventoryDate(today);c.go('/expiry-actions')}
  else if(countReady)c.go('/imports?kind=inventory_lots&entry=count');
 };
 return <section className="first-week-actions" data-testid="first-week-actions" aria-labelledby="first-week-title">
  <div className="first-week-focus">
   <div><span className="eyebrow">{w('АЛҒАШҚЫ АУЫСЫМНАН БАСТАП','С ПЕРВОЙ СМЕНЫ')} · {date(today)}</span>
    <h2 id="first-week-title">{w('Бүгінгі ауысымды есепке алыңыз','Начните с сегодняшней смены')}</h2>
    <p>{w('Нақты сатылымды қолмен енгізіңіз немесе кассаның CSV файлын көшіріңіз. Дайындалған, қалған және есептен шығарылған порцияларды тексеріп, ауысым аяқталғанда күнді жабыңыз.','Внесите фактические продажи вручную или перенесите CSV из кассы. Проверьте приготовленные порции, остаток и списание; закройте день после окончания смены.')}</p>
   </div>
   <Button onClick={()=>c.go('/day-close?date='+encodeURIComponent(today))}><ClipboardCheck size={18}/>{w('Бүгінгі ауысымды енгізу','Учесть сегодняшнюю смену')}<ArrowRight size={16}/></Button>
  </div>
  <ul className="first-week-tools">
   <li><button className="text-button" disabled={!manualReady} onClick={()=>c.go('/procurement?basis=manual&branch_id='+encodeURIComponent(c.branch))}>{w('Өз порцияларыңыз бойынша сатып алу','Закупка по своим порциям')}<ArrowRight size={15}/></button><p>{manualReady?w('Сатылым тарихын күтудің қажеті жоқ. Бүгінгі порцияларды таңдаңыз; рецепттер, саналған қор, жеткізуші ұсыныстары және бюджет қажет. Сатып алуды өзіңіз бекітесіз.','Можно до накопления истории продаж. Выберите порции на сегодня; нужны рецептуры, посчитанный склад, предложения поставщиков и бюджет. Закупку утверждаете вы.'):w('Күн, бөлімше және дерек көзі әлі расталмаған.','Дата, филиал и источник данных ещё не подтверждены.')}</p></li>
   <li><button className="text-button" onClick={()=>c.go('/kitchen-losses')}>{w('Асүйдегі шығынды қарау','Посмотреть потери на кухне')}<ArrowRight size={15}/></button><p>{w('Күн жабылып, асүй есебі толтырылғанда. Белгісіз шығын нөл болып көрсетілмейді.','После закрытия дня с заполненным учётом кухни. Неизвестные потери не считаются нулевыми.')}</p></li>
   <li><button className="text-button" onClick={()=>c.go('/cost-insights')}>{w('Рецепт құнын тексеру','Проверить стоимость рецептов')}<ArrowRight size={15}/></button><p>{w('Рецепттер мен жеткізуші бағалары қажет. Бұл — ингредиент құнының бағасы, толық пайда емес.','Нужны рецептуры и цены поставщиков. Это оценка стоимости ингредиентов, а не полной прибыли.')}</p></li>
   <li><button className="text-button" disabled={!todayCount&&!countReady} onClick={openStock}>{todayCount?w('Алдымен нені пайдалану керек','Что использовать первым'):w('Күн басындағы қалдықты енгізу','Внести остатки на начало дня')}<ArrowRight size={15}/></button><p>{todayCount?w(`${date(today)} күнгі нақты саналған қор бойынша мерзімдерді тексеріңіз.`,`Проверьте сроки по фактически посчитанному срезу на ${date(today)}.`):!countReady?w('Күн мен дерек көзі әлі расталмаған.','Дата и источник данных ещё не подтверждены.'):w(`${date(today)} күнінің басындағы нақты саналған қорды енгізіңіз. Күндізгі қалдық немесе басқа күннің кесіндісі оны алмастырмайды.`,`Внесите фактически посчитанные остатки на начало ${date(today)}. Дневной остаток или срез за другую дату его не заменяет.`)}</p></li>
  </ul>
  <p className="first-week-history">{w(`Болжам үшін әр тағам бойынша қатарынан кемінде ${fmt(history.requiredDays)} толық күн қажет. Тарихы дайын тағамдар: ${fmt(history.readyMeals)} / ${fmt(history.totalMeals)}. Асүй есебі, рецепт құны мен жарамдылық мерзімдерін бұған дейін де тексеруге болады.`,`Для прогноза нужно не менее ${fmt(history.requiredDays)} полных дней подряд по каждому блюду. Блюд с готовой историей: ${fmt(history.readyMeals)} из ${fmt(history.totalMeals)}. Учёт кухни, стоимость рецептов и сроки можно проверять раньше.`)}</p>
 </section>;
}
