import {ArrowRight,ClipboardCheck} from 'lucide-react';
import {type Context,Button,date,fmt} from './shared';
import {type FirstHistoryReadiness} from './WorkdayTasks';
import './first-week-actions.css';

/** Immediate, observed operations; forecast eligibility stays with the API. */
export default function FirstWeekActions({context:c,history}:{context:Context;history:FirstHistoryReadiness}){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const today=c.dataContext!.business_date!;
 const todayCount=c.dataContext!.inventory_dates.includes(today);
 const openStock=()=>{
  if(todayCount){c.setInventoryDate(today);c.go('/expiry-actions')}
  else c.go('/imports?kind=inventory_lots');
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
   <li><button className="text-button" onClick={()=>c.go('/kitchen-losses')}>{w('Асүйдегі шығынды қарау','Посмотреть потери на кухне')}<ArrowRight size={15}/></button><p>{w('Күн жабылып, асүй есебі толтырылғанда. Белгісіз шығын нөл болып көрсетілмейді.','После закрытия дня с заполненным учётом кухни. Неизвестные потери не считаются нулевыми.')}</p></li>
   <li><button className="text-button" onClick={()=>c.go('/cost-insights')}>{w('Рецепт құнын тексеру','Проверить стоимость рецептов')}<ArrowRight size={15}/></button><p>{w('Рецепттер мен жеткізуші бағалары қажет. Бұл — ингредиент құнының бағасы, толық пайда емес.','Нужны рецептуры и цены поставщиков. Это оценка стоимости ингредиентов, а не полной прибыли.')}</p></li>
   <li><button className="text-button" onClick={openStock}>{todayCount?w('Алдымен нені пайдалану керек','Что использовать первым'):w('Бүгін саналған қорды қосу','Добавить сегодняшний пересчёт')}<ArrowRight size={15}/></button><p>{todayCount?w(`${date(today)} күнгі нақты саналған қор бойынша мерзімдерді тексеріңіз.`,`Проверьте сроки по фактически посчитанному срезу на ${date(today)}.`):w(`${date(today)} күнгі нақты қорды санап, файлды жүктеңіз. Басқа күнгі қалдық бүгінгі қорды алмастырмайды.`,`Посчитайте и загрузите фактические остатки на ${date(today)}. Остатки за другой день не заменяют сегодняшний пересчёт.`)}</p></li>
  </ul>
  <p className="first-week-history">{w(`Болжам үшін әр тағам бойынша қатарынан кемінде ${fmt(history.requiredDays)} толық күн қажет. Тарихы дайын тағамдар: ${fmt(history.readyMeals)} / ${fmt(history.totalMeals)}. Асүй есебі, рецепт құны мен жарамдылық мерзімдерін бұған дейін де тексеруге болады.`,`Для прогноза нужно не менее ${fmt(history.requiredDays)} полных дней подряд по каждому блюду. Блюд с готовой историей: ${fmt(history.readyMeals)} из ${fmt(history.totalMeals)}. Учёт кухни, стоимость рецептов и сроки можно проверять раньше.`)}</p>
 </section>;
}
