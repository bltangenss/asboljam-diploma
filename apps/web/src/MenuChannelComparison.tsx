import {receiptNumber} from './ReceiptBasis';
import {useState, type FormEvent} from 'react';
import {ChevronDown, Store} from 'lucide-react';
import {date, name, type Context, type Row} from './shared';
import {useWorkdayData} from './workdayData';
import './menu-channel.css';

const channels = ['hall','delivery'] as const;
const fields = [
 ['price_kzt','Сату бағасы, ₸','Цена продажи, ₸'],
 ['commission_pct','Осы бағадан комиссия, %','Комиссия от этой цены, %'],
 ['packaging_kzt','Порцияның қаптамасы, ₸','Упаковка порции, ₸'],
 ['fixed_kzt','Порцияға басқа тұрақты төлем, ₸','Другие фиксированные сборы за порцию, ₸'],
] as const;
const moneyPattern = '[0-9]{1,12}([.,][0-9]{1,2})?';
const ratePattern = '[0-9]{1,3}([.,][0-9]{1,4})?';
const money = (value: string|null) => value == null ? '—' : value + ' ₸';

export default function MenuChannelComparison({context:c, meals, recipeDate}:{context:Context;meals:Row[];recipeDate:string}) {
 const w = (kk:string,ru:string) => c.lang === 'kk' ? kk : ru;
 const [mealId, setMeal] = useState(meals[0]?.meal_id || '');
 const [terms, setTerms] = useState<Record<string,string>>({target_remainder_kzt:'0'});
 const [submitted, setSubmitted] = useState('');
 const [attempt, refresh] = useState(0);
 const channelName = (ch:string) => ch === 'hall' ? w('Зал','Зал') : w('Жеткізу','Доставка');
 const clean = (value:string) => value.replace(',', '.');
 const query = new URLSearchParams({branch_id:c.branch, recipe_date:recipeDate, meal_id:mealId});
 for (const [k,v] of Object.entries(terms)) query.set(k,clean(v));
 const current = query.toString();
 const state = useWorkdayData(c, submitted && submitted === current ? '/menu-channel-comparison?'+submitted : null, attempt);
 const report = state.data;
 function change(key:string, value:string) {
  setTerms(old => ({...old,[key]:value}));
  setSubmitted('');
 }
 function submit(e:FormEvent) {
  e.preventDefault();
  setSubmitted(current);
  refresh(n=>n+1);
 }
 const missingLabel = (status:string) => ({
  missing_price:w('Қабылдау бағасы жоқ','Нет цены приёмки'),
  ambiguous_price:w('Бір құжатта бағалар әртүрлі','Разные цены в одном документе'),
  unit_mismatch:w('Өлшем бірліктері сәйкес емес','Различаются единицы измерения'),
 }[status] || '—');
 const receiptLabel = (basis:string) => basis==='external_invoice'?w('Накладная','Накладная'):basis==='internal_market_record'?w('Ішкі сатып алу жазбасы','Внутренняя запись о закупке'):w('Қабылдау','Приёмка');
 const remainderText = (r:Row) => {
  if(r.remainder_kzt==='0.00'&&r.remainder_sign==='negative') return w('Теріс, бір тиыннан аз','Минус, меньше тиына');
  if(r.remainder_kzt==='0.00'&&r.remainder_sign==='positive') return w('Оң, бір тиыннан аз','Плюс, меньше тиына');
  return money(r.remainder_kzt);
 };
 return <details className="menu-channels" data-testid="menu-channels">
  <summary><Store size={20} aria-hidden="true"/><strong>{w('Зал мен жеткізу бағасын салыстыру','Сравнить цену в зале и доставке')}</strong><ChevronDown size={17} aria-hidden="true"/></summary>
  <div className="menu-channel-body">
   <p>{w('Таңдалған күнгі бекітілген рецепт пен осы филиалдың соңғы қабылдау бағасы қолданылады. Өзіңіздің шарттарыңызды енгізіңіз.','Сырьё оценивается по утверждённому рецепту на выбранную дату и последним ценам приёмки филиала. Введите свои условия продажи.')}</p>
   <form onSubmit={submit}>
    <div className="menu-channel-choice">
     <label>{w('Салыстырылатын тағам','Блюдо для сравнения')}<select value={mealId} onChange={e=>{setMeal(e.target.value);setSubmitted('')}}>{meals.map(m=><option key={m.meal_id} value={m.meal_id}>{name(m.meal_name||m.meal_id)}</option>)}</select></label>
     <label>{w('Порциядан қалаған ең аз қалдық, ₸','Желаемый минимальный остаток с порции, ₸')}<input required inputMode="decimal" pattern={moneyPattern} value={terms.target_remainder_kzt} onChange={e=>change('target_remainder_kzt',e.target.value)}/></label>
    </div>
    <div className="menu-channel-pair">{channels.map(ch=><fieldset key={ch} data-testid={'terms-'+ch}><legend>{channelName(ch)}</legend>{fields.map(([field,kk,ru])=>{
     const key=ch+'_'+field;
     const rate=field==='commission_pct';
     return <label key={field}>{w(kk,ru)}<input required inputMode="decimal" pattern={rate?ratePattern:moneyPattern} value={terms[key]||''}
      onChange={e=>{
       const value=e.currentTarget.value;
       e.currentTarget.setCustomValidity(rate && Number(clean(value))>100 ? w('Ең көбі 100%.','Максимум 100%.') : '');
       change(key,value);
      }}/></label>;
    })}</fieldset>)}</div>
    <p className="menu-channel-note">{w('Шығын болмаса, 0 енгізіңіз. Комиссия бір порцияның көрсетілген сату бағасынан алынады. Шартыңызда басқа есептеу негізі немесе бөлек дөңгелектеу болса, осы салыстыру қолданылмайды.','При отсутствии расхода введите 0. Комиссия считается от указанной цены одной порции. Если договор задаёт другую базу или отдельное округление комиссии, это сравнение неприменимо.')}</p>
    <button className="button secondary" type="submit">{w('Екі арнаны салыстыру','Сравнить два канала')}</button>
   </form>
   {state.loading&&<p role="status">{w('Есептелуде…','Идёт расчёт…')}</p>}
   {state.error&&<p role="alert" className="alert warning">{w('Есептеу мүмкін болмады. Күн мен шарттарды тексеріп, қайталап көріңіз.','Не удалось рассчитать. Проверьте дату и условия и повторите.')}</p>}
   {report&&<section className="menu-channel-results" aria-live="polite" data-testid="channel-results">
    <h3>{name(report.meal_name)} · {date(report.recipe_date)}</h3>
    {report.cost_status!=='complete'&&<p className="alert warning">{report.cost_status==='missing_recipe'?w('Осы күнге бекітілген рецепт жоқ.','На эту дату нет утверждённого рецепта.'):report.cost_status==='invalid_recipe'?w('Рецепт нұсқасын тексеру қажет.','Требуется проверить сохранённую версию рецепта.'):w('Кейбір ингредиенттің қабылдау бағасы анықталмады.','Для части ингредиентов цена приёмки неизвестна.')} {w('Толық қалдық пен шекті баға белгісіз.','Полный остаток и порог цены неизвестны.')}</p>}
    <div className="menu-channel-pair">{(report.channels as Row[]).map(r=><article key={r.channel} data-testid={'result-'+r.channel}>
     <h4>{channelName(r.channel)}</h4>
     <dl>
      <div><dt>{w('Сату бағасы','Цена продажи')}</dt><dd>{money(r.price_kzt)}</dd></div>
      <div><dt>{w('Рецепттегі шикізат','Сырьё по рецепту')}</dt><dd>{money(report.ingredient_cost_kzt)}</dd></div>
      <div><dt>{w('Комиссия','Комиссия')} ({r.commission_pct}%)</dt><dd>{money(r.commission_kzt)}</dd></div>
      <div><dt>{w('Қаптама','Упаковка')}</dt><dd>{money(r.packaging_kzt)}</dd></div>
      <div><dt>{w('Басқа төлемдер','Другие сборы')}</dt><dd>{money(r.other_fixed_kzt)}</dd></div>
      <div className="menu-channel-total"><dt>{w('Порциядан қалғаны','Остаток с порции')}</dt><dd data-testid="channel-remainder">{remainderText(r)}</dd></div>
      <div><dt>{w('Мақсатқа жететін ең төмен баға','Минимальная цена для цели')}</dt><dd data-testid="channel-threshold">{r.threshold_status==='unattainable'?w('Мүмкін емес','Недостижима'):money(r.minimum_price_kzt)}</dd></div>
     </dl>
     {r.meets_target!==null&&<p>{r.meets_target?w('Көрсетілген бағамен мақсат орындалады.','При указанной цене цель достигнута.'):w('Көрсетілген баға мақсатқа жетпейді.','Указанной цены недостаточно для цели.')}</p>}
     {r.below_minimum_meets_target===false&&<small>{w('Бір тиын төмен бағамен мақсат орындалмайды','При цене на один тиын ниже цель не достигается')} ({money(r.below_minimum_price_kzt)}).</small>}
     {r.threshold_status==='unattainable'&&<small>{w('100% комиссияда бағаны көтеру қалдықты өзгертпейді.','При комиссии 100% повышение цены не меняет остаток.')}</small>}
    </article>)}</div>
    <p className="menu-channel-note">{w('Қалдық еңбек, салық және тұрақты шығындарға дейін көрсетілген. Жолдар тиынға дейін дөңгелектелген, шек бастапқы дәл мәндерден есептеледі.','Остаток указан до оплаты труда, налогов и постоянных расходов. Строки округлены до тиына, порог рассчитан по точным исходным значениям.')}</p>
    <details className="menu-channel-proof"><summary>{w('Рецепт пен қабылдау құжаттары','Рецепт и документы приёмки')}</summary>
     <p>{w('Рецепт нұсқасы','Версия рецепта')} {report.recipe_version||'—'} · {w('Қолданылатын күні','Действует с')} {report.recipe_effective_date?date(report.recipe_effective_date):'—'} · {w('Бағалар алынған күн','Цены по состоянию на')} {date(report.price_as_of)}</p>
     {(report.ingredients as Row[]).map(item=><p key={item.ingredient_id}><strong>{name(item.ingredient_name||item.ingredient_id)}</strong> · {item.gross_quantity.replace(/\.?0+$/,'')} {item.unit} · {item.price_status==='known'?<>{money(item.unit_cost_kzt)}/{item.unit} · {date(item.receipt_date)} · {receiptLabel(item.receipt_basis)} {receiptNumber(item)||item.receipt_id}</>:missingLabel(item.price_status)}</p>)}
     {report.cost_status==='incomplete_prices'&&<p>{w('Бағасы белгілі құрамның аралық сомасы','Промежуточная сумма ингредиентов с известной ценой')} {money(report.known_ingredient_subtotal_kzt)}</p>}
     <button className="text-button" onClick={()=>c.go(report.cost_status==='missing_recipe'||report.cost_status==='invalid_recipe'?'/recipes':'/inventory')}>{report.cost_status==='missing_recipe'||report.cost_status==='invalid_recipe'?w('Рецепттерді ашу','Открыть рецепты'):w('Қойманы ашу','Открыть склад')}</button>
    </details>
   </section>}
  </div>
 </details>;
}
