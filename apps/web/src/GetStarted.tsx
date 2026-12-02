import {useState} from 'react';
import {Check,FileUp,MapPin,Sparkles} from 'lucide-react';
import {type Context,type Row,api,Button,items,useData} from './shared';

// An empty cabinet: try the product on demo data in one click, or bring your own files.
export function cabinetIsEmpty(c:Context){
 return Boolean(c.dataContext&&c.dataContext.operations_enabled&&!c.dataContext.history_start&&!(c.dataContext.inventory_dates||[]).length);
}

export default function GetStarted(c:Context){
 const kk=c.lang==='kk',copy=(kz:string,ru:string)=>kk?kz:ru;
 const[busy,setBusy]=useState(false),[error,setError]=useState<any>(null);
 const synthetic=c.dataContext?.data_origin==='SYNTHETIC',admin=c.user.role==='admin';
 const canDemo=synthetic&&admin&&c.workspace?.onboarding.can_load_demo===true;
 const started=synthetic&&admin&&c.workspace?.onboarding.can_load_demo===false;
 const title=c.branchName||c.organization?.name||'';
 // Demo calendar and sunset are built for the branch city, so a branch without one picks it first.
 const profiles=useData(canDemo?'/branch-profiles':null,c.revision);
 const hasCity=items(profiles.data).some((row:Row)=>String(row.branch_id)===String(c.branch)&&row.city);
 async function loadDemo(){
  setBusy(true);setError(null);
  try{await api.request('/demo-data',{method:'POST',body:JSON.stringify({branch_id:c.branch})});await c.refreshWorkspace()}
  catch(problem){
   setError(problem);
   if((problem as {code?:string}).code==='DEMO_DATA_NOT_EMPTY')await c.refreshWorkspace();
  }finally{setBusy(false)}
 }
 const message=(problem:any)=>c.t('error_'+problem.code)!=='error_'+problem.code?c.t('error_'+problem.code):problem.message;
 return <section className="get-started" aria-labelledby="get-started-title" data-testid="get-started">
  <div className="get-started-head"><h1 id="get-started-title">{title?copy(`Қош келдіңіз, ${title}!`,`Добро пожаловать, ${title}!`):copy('Қош келдіңіз!','Добро пожаловать!')}</h1>
   <p>{copy('Predas ертең әр тағамнан қанша сатылатынын болжайды және не сатып алу керегін есептейді. Бастау үшін сатылым мен мәзір қажет.','Predas прогнозирует, сколько каждого блюда продастся завтра, и считает, что закупить. Чтобы начать, нужны продажи и меню.')}</p></div>
  <ol className="get-started-steps" aria-label={copy('Жұмыс тәртібі','Порядок работы')}><li><b>1</b>{copy('Деректер','Данные')}</li><li><b>2</b>{copy('Болжам','Прогноз')}</li><li><b>3</b>{copy('Сатып алу','Закупка')}</li></ol>
  {error&&<div className="alert danger" role="alert">{message(error)}</div>}
  <div className="get-started-options">
   {canDemo&&<div className="get-started-option is-recommended">
    <span className="get-started-tag">{copy('Бір минутта','За одну минуту')}</span><Sparkles size={26} aria-hidden="true"/>
    <h2>{copy('Демо-деректермен көру','Попробовать на демо-данных')}</h2>
    <p>{copy('Қазақстандық мәзір, рецепттер, қойма және 31.12.2025 дейінгі екі жылдық сатылым жүктеледі. Бірінші жоспар күні — 01.01.2026. Мерекелер мен күн бату таңдалған қалаға сәйкес келеді.','Загрузим казахстанское меню, рецепты, склад и два года продаж по 31.12.2025. Дата первого плана — 01.01.2026. Праздники и время заката учитывают выбранный город.')}</p>
    <ul><li><Check size={15} aria-hidden="true"/>{copy('Жүктегеннен кейін «Бүгін» бетінен болжамды іске қосыңыз, содан соң сатып алуды есептеңіз.','После загрузки откройте расчёт прогноза на экране «Сегодня», затем рассчитайте закупку.')}</li><li><Check size={15} aria-hidden="true"/>{copy('Барлық жол SYNTHETIC деп белгіленеді','Все строки помечены как SYNTHETIC')}</li></ul>
    {profiles.error?<><p className="get-started-note">{copy('Бөлімшенің қаласын тексеру мүмкін болмады.','Не удалось проверить город филиала.')}</p><Button secondary onClick={c.refresh}>{c.t('retry')}</Button></>
     :profiles.loading||hasCity?<Button disabled={busy||!c.online||profiles.loading} onClick={loadDemo}>{busy?<><span className="spinner"/>{copy('Жүктелуде…','Загружаем…')}</>:<><Sparkles size={16}/>{copy('Демо-деректерді жүктеу','Загрузить демо-данные')}</>}</Button>
     :<><p className="get-started-note">{copy('Демо мерекелер мен күн батуды қалаңыз бойынша есептейді. Алдымен профильде бөлімшенің қаласын таңдаңыз.','Демо считает праздники и закат для вашего города. Сначала выберите город филиала в профиле.')}</p><Button secondary onClick={()=>c.go('/profile')}><MapPin size={16}/>{copy('Қаланы таңдау','Выбрать город')}</Button></>}
   </div>}
   <div className="get-started-option">
    <FileUp size={26} aria-hidden="true"/>
    <h2>{started?copy('Деректерді толықтырыңыз','Продолжите заполнение кабинета'):copy('Оқу деректерін жүктеу','Загрузить учебные данные')}</h2>
    {started&&<p>{copy('Кабинетте деректер бар. Басталған мәзір мен тарихты импорт арқылы толықтырыңыз.','В кабинете уже есть данные. Через импорт можно дополнить меню, продажи и остатки.')}</p>}
    {synthetic&&!admin&&<p>{copy('Демо мәзірді әкімші бос кабинетке жүктей алады.','Демо-меню в пустой кабинет может загрузить администратор.')}</p>}
    <p>{copy('Мәзір, рецепттер, сатылым және қойма — дайын CSV үлгілері бойынша. Әр файл сақталмас бұрын тексеріледі.','Меню, рецепты, продажи и склад — по готовым шаблонам CSV. Каждый файл проверяется до сохранения.')}</p>
    <ul><li><Check size={15} aria-hidden="true"/>{copy('Болжамға әр тағам бойынша қатарынан кемінде 84 күндік сатылым қажет.','Для прогноза нужны минимум 84 дня подряд по каждому блюду.')}</li><li><Check size={15} aria-hidden="true"/>{copy('Бұл кабинет тек SYNTHETIC деп белгіленген жасанды деректерге арналған.','Для этого кабинета используйте искусственные данные с меткой SYNTHETIC.')}</li></ul>
    <Button secondary onClick={()=>c.go('/imports')}><FileUp size={16}/>{started?copy('Жүктеуді жалғастыру','Продолжить загрузку'):copy('Оқу файлын таңдау','Выбрать учебный файл')}</Button>
   </div>
  </div>
  {synthetic&&<details className="get-started-option"><summary>{copy('Өз бөлімшемді қалай қосамын?','Как подключить данные своей точки?')}</summary>
   <p>{copy('Операторға бөлімше кодын, уақыт белдеуін және сатылым дерегінің қайдан алынатынын беріңіз. Оператор бөлек бос кабинет ашып, рұқсат етілген дерек көзін және оның пішімін тіркейді.','Передайте оператору код филиала, часовой пояс и название источника продаж. Оператор создаст отдельный пустой кабинет, зарегистрирует согласованный источник и версию формата.')}</p>
   <p>{copy('Сол кабинетте әкімші филиалды қосып, мәзірді жүктейді. Содан кейін басқарушы ауысымның нақты сатылымын енгізе алады. Дерек көзіне қосылуды тіркеу үшін оператор нақты деректі пайдалану рұқсатын көрсетеді.','В новом кабинете администратор добавляет филиал и меню. Затем управляющий может заносить фактические продажи при закрытии смены. Для работы с данными предприятия оператор указывает основание использования источника.')}</p>
  </details>}
 </section>;
}
