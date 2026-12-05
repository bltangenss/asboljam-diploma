import {date,name,type Context,type Row} from './shared';
import {validCookingDay} from './cookingBoard';

const single=(value:unknown)=>typeof value==='string'?value.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,' ').replace(/\s+/g,' ').trim():'';
const count=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=1e9;
const clock=(t:unknown):t is string=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);

function closedAt(value:unknown,zone:unknown,lang:string){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)||!Number.isFinite(Date.parse(value)))return '';
 const instant=new Date(value);
 try{
  if(typeof zone==='string'&&zone)return instant.toLocaleString(lang==='kk'?'kk-KZ':'ru-RU',{timeZone:zone})+' ('+zone+')';
 }catch{/* A legacy branch may lack a valid IANA zone. The UTC instant remains exact. */}
 return instant.toISOString()+' (UTC)';
}

export function dayCloseHandoffText(data:Row,c:Context,day:string):string|null{
 if(data.status!=='closed'||data.branch_id!==c.branch||!validCookingDay(day)||data.business_date!==day||
    !Number.isSafeInteger(data.version)||data.version<1||!['SYNTHETIC','REAL'].includes(data.data_origin)||
    !c.dataContext||c.dataContext.branch_id!==c.branch||c.dataContext.data_origin!==data.data_origin)return null;
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const unknown=w('белгісіз','неизвестно');
 const source=data.data_origin,seal=data.finalization;
 const savedMode=source==='REAL'&&seal?.active===true&&seal.revoked_at===null&&seal.organization_id===c.user.organization_id&&seal.branch_id===c.branch&&
  seal.business_date===day&&seal.closure_version===data.version&&seal.source_context?.data_origin===source&&
  ['PILOT','TEST'].includes(seal.source_context.usage_mode)?seal.source_context.usage_mode:null;
 const title=single(c.branchName),branch=single(c.branch);
 const lines=[w('Ауысымды тапсыру','Передача смены')+' · '+w('Жабу нұсқасы','Версия закрытия')+' · '+data.version,
  [title&&title!==branch?title+' ['+branch+']':branch,date(day)].join(' · ')];
 const record=[w('Деректер көзі','Источник данных')+' · '+source,
  (savedMode?w('Жабу кезіндегі режим','Режим при закрытии'):w('Жұмыс кеңістігінің ағымдағы режимі','Текущий режим рабочего пространства'))+
   ' · '+(savedMode||single(c.dataContext.usage_mode)||unknown)];
 if(source==='SYNTHETIC')lines.push(w('Демонстрациялық деректер.','Демонстрационные данные.'));
 if(savedMode==='TEST')lines.push(w('Ауысым сынақ режимінде жабылды.','Смена закрыта в тестовом режиме.'));
 if(source==='REAL'&&!savedMode)lines.push(w('Ауысым жабылған кездегі режим расталмаған.','Режим данных на момент закрытия не подтверждён.'));
 const author=single(data.closed_by),instant=closedAt(data.closed_at,savedMode?seal.timezone:null,c.lang);
 if(author)record.push(w('Ауысымды жапқан қызметкер','Смену закрыл(а)')+' · '+author);
 if(instant)record.push(w('Жабылған уақыты','Время закрытия')+' · '+instant);
 const finish=()=>[...lines,'',...record].join('\n');
 if(data.is_open===0)lines.push(w('Мекеме бұл күні жұмыс істемеді.','В этот день заведение не работало.'));
 const worked=data.is_open===1&&data.menu_basis==='closure_lines';
 const off=data.is_open===0&&data.menu_basis==='closure_zero_sales';
 const archiveWarning=w('Мұрағаттағы мәзір мен тағамдар бойынша сатылым расталмаған.','Состав меню и продажи по блюдам в архиве не подтверждены.');
 if((!worked&&!off)||!Array.isArray(data.meals)||!data.meals.length||
    !data.meals.every((meal:Row)=>meal&&typeof meal.meal_id==='string'&&single(meal.meal_id))||
    new Set(data.meals.map((meal:Row)=>meal.meal_id)).size!==data.meals.length){
  lines.push(archiveWarning);return finish();
 }
 const rows=data.meals as Row[];
 if(off&&!rows.every(meal=>{
  const r=meal.recorded;
  return r?.meal_id===meal.meal_id&&r.date===day&&r.branch_id===c.branch&&r.data_origin===source&&r.is_open===0&&r.units_sold===0&&
   r.stockout_flag===0&&r.available_portions===0&&r.promo===0;
 })){lines.push(archiveWarning);return finish()}
 lines.push('',w('Тағамдар бойынша жабу деректері, порция','Факты закрытия по блюдам, порций'));
 record.push(w('Кодтар жабылған күннен, атаулар ағымдағы мәзірден алынған.','Коды сохранены при закрытии. Названия взяты из текущего меню.'));
 const val=(n:unknown)=>count(n)?String(n):unknown;
 let hasStockout=false;
 for(const meal of rows){
  const code=single(meal.meal_id),label=single(name(meal.meal_name));
  const dish=label&&label!==code?label+' ['+code+']':'['+code+']';
  const entry=meal.entry;
  if(off){lines.push(dish+' · '+w('сатылды 0','продано 0'));continue}
  if(!entry||entry.meal_id!==meal.meal_id||!['sold','not_offered'].includes(entry.state)){
   lines.push(dish+' · '+w('тағам бойынша деректер расталмаған','сведения по блюду не подтверждены'));continue;
  }
  if(entry.state==='not_offered'){lines.push(dish+' · '+w('ұсынылмады','не предлагалось'));continue}
  lines.push(dish+' · '+w('сатылды','продано')+' '+val(entry.units_sold));
  const kitchen=entry.kitchen;
  if(kitchen){
   lines.push('  '+[w('дайындалды','приготовлено')+' '+val(kitchen.prepared_portions),
    w('күн соңында қалды','остаток на конец')+' '+val(kitchen.leftover_portions),
    w('есептен шығарылды','списано')+' '+val(kitchen.waste_portions)].join(' · '));
  }else{
   lines.push('  '+w('Дайындалғаны, қалдығы және есептен шығарылғаны өлшенбеген.','Приготовление, остаток и списание не измеряли.'));
  }
  if(entry.stockout_flag===1){
   hasStockout=true;
   const times=[w('Тағам бітті','Закончилось')+' · '+(clock(entry.stockout_time)?entry.stockout_time:w('уақыты белгісіз','время неизвестно'))];
   if(clock(entry.replenished_time))times.push(w('толықтырылды','пополнили')+' '+entry.replenished_time);
   times.push(w('сұралғанымен берілмеді','запросили, но не выдали')+' · '+(count(entry.unserved_portions)?String(entry.unserved_portions):w('саналмаған','не считали')));
   lines.push('  '+times.join(' · '));
  }else if(entry.stockout_flag!==0)lines.push('  '+w('Тағамның біткені белгісіз.','Неизвестно, заканчивалось ли блюдо.'));
 }
 if(hasStockout)lines.push('',w('Берілмеген порциялар — қызметкерлер тіркеген сұраулар ғана.','Невыданные порции учитывают только запросы, которые зарегистрировали сотрудники.'));
 return finish();
}
