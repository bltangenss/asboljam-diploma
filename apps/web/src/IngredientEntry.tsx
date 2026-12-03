import {useLayoutEffect,useRef,useState} from 'react';
import {importDecimal,type ManualImportProps} from './manualImport';

type Unit='kg'|'L';
type Measures={price:string;capacity:string};
type Entry={key:string;id:string;name:string;unit:Unit|'';days:string;percent:string;measures:Record<Unit,Measures>};
const blank=():Entry=>({key:crypto.randomUUID(),id:'',name:'',unit:'',days:'',percent:'',
 measures:{kg:{price:'',capacity:''},L:{price:'',capacity:''}}});
const header='ingredient_id,ingredient_name,unit,reference_cost_kzt,shelf_life_days,yield_factor,storage_capacity,data_origin';
const allowedId=/^[A-Za-z0-9_-]{1,64}$/;

function shelfDays(value:string){
 const digits=value.trim().replace(/^0+(?=\d)/,'');
 return /^\d{1,10}$/.test(digits)&&(digits.length<10||digits<='1000000000')?digits:null;
}
function yieldFactor(value:string){
 const percent=importDecimal(value.trim());
 if(percent===null)return null;
 const [whole,fraction='']=percent.split('.');
 const tail=fraction.replace(/0+$/,'');
 if(tail.length>7)return null;
 // 1/10,000,000 of a percentage point is one billionth of the ingredient yield.
 const billionths=BigInt(whole)*10000000n+BigInt(tail.padEnd(7,'0'));
 if(billionths<=0n||billionths>1000000000n)return null;
 return billionths===1000000000n?'1':'0.'+String(billionths).padStart(9,'0').replace(/0+$/,'');
}
function check(row:Entry){
 const amounts=row.unit?row.measures[row.unit]:null;
 return {id:allowedId.test(row.id.trim()),name:!!row.name.trim()&&Array.from(row.name.trim()).length<=255,
  price:amounts&&importDecimal(amounts.price.trim()),capacity:amounts&&importDecimal(amounts.capacity.trim()),
  days:shelfDays(row.days),factor:yieldFactor(row.percent)};
}

export default function IngredientEntry({c,disabled,confirmed,onControl,onInvalidate,onPreview,onNew}:ManualImportProps){
 const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
 const [rows,setRows]=useState<Entry[]>(()=>[blank()]);
 const dirty=useRef(false),focusKey=useRef('');
 useLayoutEffect(()=>{
  onControl({dirty:()=>dirty.current,saved:()=>{dirty.current=false},
   discard:()=>{dirty.current=false;focusKey.current='';setRows([blank()])}});
  return ()=>onControl({dirty:()=>false,saved:()=>{},discard:()=>{}});
 },[onControl]);
 useLayoutEffect(()=>{
  if(focusKey.current)document.getElementById('ingredient-code-'+focusKey.current)?.focus();
  focusKey.current='';
 },[rows]);
 function change(next:Entry[]){
  dirty.current=true;onInvalidate();setRows(next);
 }
 function edit(row:Entry,changes:Partial<Entry>){
  change(rows.map(item=>item.key===row.key?{...item,...changes}:item));
 }
 function amount(row:Entry,field:keyof Measures,value:string){
  if(row.unit)edit(row,{measures:{...row.measures,[row.unit]:{...row.measures[row.unit],[field]:value}}});
 }
 function add(){
  const next=blank();focusKey.current=next.key;change([...rows,next]);
 }
 function remove(index:number){
  const remaining=rows.filter((_,i)=>i!==index);
  focusKey.current=remaining[Math.min(index,remaining.length-1)].key;change(remaining);
 }
 const dc=c.dataContext,origin=dc?.data_origin,source=dc?.source;
 const allowed=c.user?.role==='admin'&&dc?.operations_enabled===true&&dc.branch_id===c.branch&&
  (origin==='SYNTHETIC'&&dc.usage_mode==='DEMO'&&source===null||
  origin==='REAL'&&source?.branch_id===c.branch&&!!source.source_id&&!!source.mapping_version&&
  (dc.usage_mode==='TEST'&&source.purpose==='test_fixture'||dc.usage_mode==='PILOT'&&source.purpose==='pilot'));
 const checked=rows.map(check);
 const ids=rows.map(row=>row.id.trim()).filter(Boolean);
 const duplicate=ids.length!==new Set(ids).size;
 const valid=!duplicate&&checked.every(v=>v.id&&v.name&&v.price!==null&&v.capacity!==null&&v.days!==null&&v.factor!==null);
 function preview(){
  if(!valid||!allowed||!origin||!c.online||disabled||confirmed)return;
  const lines=rows.map((row,index)=>{
   const values=checked[index],name='"'+row.name.trim().replaceAll('"','""')+'"';
   return [row.id.trim(),name,row.unit,values.price,values.days,values.factor,values.capacity,origin].join(',');
  });
  void onPreview([header,...lines].join('\n')+'\n');
 }
 if(c.user?.role!=='admin')return null;
 if(confirmed)return <button className="button secondary" type="button" disabled={disabled||!allowed} onClick={onNew}>{w('Тағы ингредиент қосу','Добавить ещё ингредиенты')}</button>;
 return <section className="menu-entry" aria-label={w('Ингредиенттерді қолмен енгізу','Ручной ввод ингредиентов')}>
  <p>{w('Ингредиенттер анықтамалығы ұйымның барлық бөлімшесіне ортақ. Қойма қалдығы мен жеткізушіден қабылданған баға бөлек енгізіледі.',
   'Справочник ингредиентов общий для филиалов организации. Остатки и цены из накладных вносятся отдельно.')}</p>
  <p className="muted">{w('Бағаны 1 кг немесе 1 л үшін көрсетіңіз. Сыйымдылық — сатып алуды жоспарлағанда осы ингредиентті сақтауға болатын ең көп мөлшер.',
   'Укажите цену за 1 кг или 1 л. Вместимость показывает, сколько этого ингредиента поместится на хранение при планировании закупки.')}</p>
  {!allowed&&<p role="status">{w('Таңдалған бөлімшенің дерек көзі расталғанда енгізу қолжетімді болады.',
   'Ввод станет доступен, когда подтвердится источник данных выбранного филиала.')}</p>}
  {rows.map((row,index)=>{
   const values=checked[index],measure=row.unit?row.measures[row.unit]:null;
   const unit=row.unit==='kg'?'кг':row.unit==='L'?'л':'';
   return <fieldset className="menu-entry-row" key={row.key} disabled={disabled||!allowed}>
    <legend>{w('Ингредиент','Ингредиент')} {index+1}</legend>
    <div className="menu-entry-fields">
     <label>{w('Ингредиент коды','Код ингредиента')}<input id={'ingredient-code-'+row.key} value={row.id} maxLength={64}
      aria-invalid={Boolean(row.id.trim())&&!values.id} autoComplete="off" onChange={e=>edit(row,{id:e.target.value})}/></label>
     <label>{w('Ингредиент атауы','Название ингредиента')}<input value={row.name} maxLength={510} autoComplete="off" aria-invalid={Boolean(row.name.trim())&&!values.name}
      onChange={e=>edit(row,{name:e.target.value})}/></label>
     <label>{w('Есеп бірлігі','Единица учёта')}<select aria-label={w('Есеп бірлігі','Единица учёта')} value={row.unit} onChange={e=>edit(row,{unit:e.target.value as Unit|''})}>
      <option value="">{w('Таңдаңыз','Выберите единицу')}</option><option value="kg">{w('Килограмм (кг)','Килограмм (кг)')}</option>
      <option value="L">{w('Литр (л)','Литр (л)')}</option></select></label>
     <label>{w('Бірлікке анықтамалық баға, ₸','Справочная цена за единицу, ₸')}<input inputMode="decimal" autoComplete="off" maxLength={32}
      value={measure?.price??''} disabled={!row.unit} aria-invalid={Boolean(measure?.price)&&values.price===null}
      onChange={e=>amount(row,'price',e.target.value)}/></label>
     <label>{w('Сақтау мерзімі, күн','Срок хранения, дней')}<input value={row.days} inputMode="numeric" autoComplete="off" maxLength={32}
      aria-invalid={Boolean(row.days)&&values.days===null} onChange={e=>edit(row,{days:e.target.value})}/></label>
     <label>{w('Өңдеуден кейінгі шығым, %','Выход после обработки, %')}<input inputMode="decimal" autoComplete="off" maxLength={32}
      aria-describedby={'ingredient-yield-'+row.key} aria-invalid={Boolean(row.percent)&&values.factor===null} value={row.percent}
      onChange={e=>edit(row,{percent:e.target.value})}/></label>
     <label>{w('Сақтау сыйымдылығы','Вместимость хранения')}{unit?' ('+unit+')':''}<input inputMode="decimal" autoComplete="off" maxLength={32}
      value={measure?.capacity??''} disabled={!row.unit} aria-invalid={Boolean(measure?.capacity)&&values.capacity===null}
      onChange={e=>amount(row,'capacity',e.target.value)}/></label>
    </div>
    <p id={'ingredient-yield-'+row.key} className="muted">{w('Мысалы, 1 кг шикізаттан тазалаудан соң 850 г қалса, 85 деп енгізіңіз. Рецептте тазартылған мөлшер көрсетіледі.',
     'Если из 1 кг сырья после очистки остаётся 850 г, введите 85. В рецепте указывают количество после обработки.')}</p>
    {row.id.trim()&&!values.id&&<p role="status">{w('Кодқа тек латын әріптері, цифрлар, дефис пен төменгі сызық жарайды.',
     'Для кода подходят латинские буквы, цифры, дефис и нижнее подчёркивание.')}</p>}
    {row.name.trim()&&!values.name&&<p role="status">{w('Атау 255 таңбадан аспауы керек.','Название должно содержать до 255 символов.')}</p>}
    {row.percent&&values.factor===null&&<p role="status">{w('Шығым нөлден жоғары және 100%-дан аспауы керек. Үтірден кейін 7 таңбаға дейін енгізіңіз.',
     'Выход должен быть больше нуля и не больше 100%. Допустимо до 7 знаков после запятой.')}</p>}
    {row.days&&values.days===null&&<p role="status">{w('Сақтау мерзімін 0 мен 1 000 000 000 аралығындағы бүтін күнмен енгізіңіз.',
     'Укажите целое число дней от 0 до 1 000 000 000.')}</p>}
    {((measure?.price&&values.price===null)||(measure?.capacity&&values.capacity===null))&&<p role="status">{w(
     'Баға мен сыйымдылық 0 мен 1 000 000 000 000 аралығында болуы керек. Үтірден кейін 9 таңбаға дейін енгізіңіз.',
     'Цена и вместимость допустимы от 0 до 1 000 000 000 000, до 9 знаков после запятой.')}</p>}
    {rows.length>1&&<button className="text-button" type="button" onClick={()=>remove(index)}>{w('Жолды алып тастау','Убрать строку')}</button>}
   </fieldset>;
  })}
  {duplicate&&<p role="alert" className="alert warning">{w('Әр ингредиенттің коды әртүрлі болуы керек.','У каждого ингредиента должен быть свой код.')}</p>}
  {dirty.current&&!valid&&!duplicate&&<p className="muted">{w('Тексеру үшін әр ингредиенттің барлық өрісін толтырыңыз.','Для проверки заполните все поля каждого ингредиента.')}</p>}
  <div className="import-actions">
   <button className="button secondary" disabled={disabled||!allowed} type="button" onClick={add}>{w('Ингредиент қосу','Добавить ингредиент')}</button>
   <button className="button primary" type="button" disabled={!valid||disabled||!allowed||!c.online} onClick={preview}>{w('Ингредиенттерді тексеру','Проверить ингредиенты')}</button>
  </div>
 </section>;
}
