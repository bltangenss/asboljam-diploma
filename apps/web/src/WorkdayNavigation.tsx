import {Database,House,Package,ShoppingBasket,TrendingUp,UserRound} from 'lucide-react';
import {useRef} from 'react';
import type {Context,Lang} from './shared';
import {canOpenSection} from './roleNavigation';
import './workday-ui.css';

// Routes remain stable; five plain sections follow a manager's day: today, forecast,
// stock, purchase and the data behind them. The establishment profile holds the rest.
export const workdaySections=[
 {key:'dashboard',label:['Бүгін','Сегодня'],icon:House,routes:['dashboard','day-close','cooking']},
 {key:'forecasts',label:['Болжам','Прогноз'],icon:TrendingUp,routes:['forecasts','meal-reservations','recipes','workload']},
 {key:'inventory',label:['Қойма','Склад'],icon:Package,routes:['inventory','expiry-actions']},
 {key:'procurement',label:['Сатып алу','Закупки'],icon:ShoppingBasket,routes:['procurement','suppliers']},
 {key:'data',label:['Деректер','Данные'],icon:Database,routes:['data','sales','imports','reports','kitchen-losses','cost-insights']},
];
export const managementSection={key:'settings',label:['Профиль','Профиль'],icon:UserRound,routes:['profile','settings','audit']};
export function sectionGroup(section:string,role?:string){
 if(role==='warehouse'&&section==='workload')return workdaySections.find(group=>group.key==='inventory');
 if(role==='warehouse'&&section==='meal-reservations')return workdaySections.find(group=>group.key==='dashboard');
 return [...workdaySections,managementSection].find(group=>group.routes.includes(section));
}
export function sectionLabel(section:string,lang:Lang){const group=sectionGroup(section);return group?.label[lang==='kk'?0:1];}

export function SectionNavigation({context:c,section}:{context:Context;section:string}){
 const kk=c.lang==='kk',group=sectionGroup(section,c.user.role);
 const scope=JSON.stringify([c.user.organization_id,c.user.id,c.user.role,c.branch]);
 const saved=useRef<{scope:string;routes:Record<string,string>}>({scope,routes:{}});
 if(saved.current.scope!==scope)saved.current={scope,routes:{}};
 if(['forecasts','procurement'].includes(section))saved.current.routes[section]=c.route;
 const queue:[string,string,string][]=['admin','manager','warehouse','analyst'].includes(c.user.role)?[['cooking','Дайындау кезегі','Очередь готовки']]:[];
 const links:Record<string,[string,string,string][]>= {
  dashboard:[['dashboard','Бүгін','Сегодня'],...queue,['day-close','Ауысымды жабу','Закрытие смены'],...(c.user.role==='warehouse'?[['meal-reservations','Банкеттер мен тапсырыстар','Банкеты и заказы'] as [string,string,string]]:[])],
  inventory:[['inventory','Қалдықтар мен қозғалыстар','Остатки и движения'],['expiry-actions','Алдымен қолдану','Использовать в первую очередь'],...queue,...(c.user.role==='warehouse'?[['workload','Ауысым парақтары','Листы смены'] as [string,string,string]]:[])],
  forecasts:[['forecasts','Болжам және дайындау','Прогноз и приготовление'],...queue,['workload','Ауысым парақтары','Листы смены'],['meal-reservations','Банкеттер мен тапсырыстар','Банкеты и заказы'],['recipes','Тағамдар мен рецепттер','Блюда и рецепты']],
  procurement:[['procurement','Сатып алу жоспары','План закупки'],['suppliers','Жеткізушілер және бағалар','Поставщики и цены']],
  data:[['data','Деректерді қосу','Добавить данные'],['sales','Сатылым','Продажи'],['kitchen-losses','Асүйдегі шығын','Потери на кухне'],['cost-insights','Рецепт құны','Стоимость рецептов'],['imports','CSV және түзетулер','CSV и исправления'],['reports','Болжам дәлдігі','Точность прогноза']],
  settings:[['profile','Мекеме профилі','Профиль заведения'],['audit','Әрекеттер журналы','Журнал действий']],
 };
 const children=group&&links[group.key]?.filter(([route])=>canOpenSection(c.user.role,route));
 if(!children?.length||!canOpenSection(c.user.role,section))return null;
 const current=section==='settings'?'profile':section;
 return <nav className="section-navigation" aria-label={kk?'Бөлім ішіндегі навигация':'Навигация раздела'}>{children.map(([route,kz,ru])=>{const destination=saved.current.routes[route]||'/'+route;return <a key={route} href={destination} aria-current={current===route?'page':undefined} onClick={event=>{if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();c.go(destination)}}}>{kk?kz:ru}</a>})}</nav>;
}
