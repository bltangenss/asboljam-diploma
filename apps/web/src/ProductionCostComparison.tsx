import {useEffect,useState} from 'react';
import {date, fmt, name, type Context, type Row} from './shared';
import {useWorkdayData} from './workdayData';
import type {AppliedSuggestion} from './ProductionSuggestion';

type Props = {
  context: Context; forecastId: string; target: string; capacity: number | null; enabled: boolean;
  predictions: Row[]; hasPortions: boolean;
  onDecisionError: (code: string) => void;
  onApply: (values: Record<string,string>, basis: AppliedSuggestion) => void;
};

const moneyText = (value: string | null) => value == null ? '—' : value + ' ₸';
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function verified(report: Row, predictions: Row[], capacity: number) {
  if (!/^[a-f0-9]{64}$/.test(report.cost_fingerprint || '')) return false;
  const expected = new Set(predictions.map(row => String(row.meal_id)));
  let total = 0;
  for (const row of report.rows) {
    if (!expected.delete(row.meal_id) || !whole(row.weighted_portions) || !whole(row.confirmed_minimum) ||
        !whole(row.balanced_portions) || row.weighted_portions < row.confirmed_minimum) return false;
    total += row.weighted_portions;
  }
  return expected.size === 0 && total <= capacity && total === report.weighted_total_portions;
}

export default function ProductionCostComparison({context:c, forecastId, target, capacity, enabled, predictions, hasPortions, onDecisionError, onApply}: Props) {
  const [attempt,setAttempt] = useState(0);
  const w = (kk:string,ru:string) => c.lang === 'kk' ? kk : ru;
  const params = new URLSearchParams({branch_id:c.branch,forecast_id:forecastId,capacity:String(capacity)});
  const state = useWorkdayData(c, attempt && enabled && capacity !== null ? '/production-cost-comparison?'+params : null, attempt);
  const errorCode = state.error?.code;
  useEffect(() => {
    if (enabled && errorCode) onDecisionError(errorCode);
  }, [enabled,errorCode,onDecisionError]);
  const report = state.data;
  const matches = report && report.branch_id === c.branch && report.forecast_id === forecastId && report.target_date === target &&
    report.data_origin === c.dataContext?.data_origin && report.usage_mode === c.dataContext?.usage_mode &&
    report.currency === 'KZT' && report.capacity === capacity && report.method === 'receipt_cost_minimax_v1' && Array.isArray(report.rows);
  const ready = matches && report.status === 'ready' && capacity !== null && verified(report,predictions,capacity);
  const incomplete = matches && report.status === 'incomplete_costs';
  const issueLabels:Record<string,string> = {
    missing_recipe:w('Осы күнге рецепт бекітілмеген', 'На эту дату не утверждён рецепт'),
    invalid_recipe:w('Бекітілген рецептті тексеріңіз', 'Проверьте утверждённый рецепт'),
    missing_menu_price:w('Мәзірдегі баға расталмаған', 'Цена меню не подтверждена'),
    missing_price:w('Сатып алу бағасы белгісіз', 'Закупочная цена неизвестна'),
    ambiguous_price:w('Бір құжатта бірнеше баға бар', 'В одном приходе разные цены'),
    unit_mismatch:w('Өлшем бірліктері әртүрлі', 'Единицы измерения расходятся'),
  };
  function apply() {
    if (!ready || !report || capacity === null) return;
    const values = Object.fromEntries(report.rows.map((row:Row) => [row.meal_id,String(row.weighted_portions)]));
    const minimumByMeal = Object.fromEntries(report.rows.map((row:Row) => [row.meal_id,row.confirmed_minimum]));
    onApply(values,{priority:'receipt_cost',capacity,cost_fingerprint:report.cost_fingerprint,
      confirmed_total:report.confirmed_total,minimumByMeal});
    setAttempt(0);
  }
  return <div data-testid="production-cost-comparison">
    <p>{w('Артық порция дайындалса, оған кеткен шикізат құны есепке алынады. Порция жетпесе, мәзір бағасынан шикізат құны шегеріледі. Өзге шығындар есепке кірмейді.',
      'Для лишней порции берём стоимость ингредиентов. Для недостающей — цену меню за вычетом этих ингредиентов, минимум ноль. Оплата труда, упаковка и комиссии в расчёт не входят.')}</p>
    <button type="button" className="button secondary" disabled={!enabled || capacity === null || state.loading}
      onClick={() => setAttempt(n => n+1)}>{w('Жоспарларды салыстыру', 'Сравнить варианты')}</button>
    {attempt > 0 && enabled && (state.loading ? <p role="status">{c.t('loading')}</p> :
      !ready && !incomplete ? <p role="alert" className="alert warning">{(state.error?.code && c.t('error_'+state.error.code) !== 'error_'+state.error.code)
        ? c.t('error_'+state.error.code) : w('Салыстыру мүмкін болмады. Деректерді тексеріп, қайталаңыз.', 'Не удалось сравнить планы. Проверьте данные и повторите расчёт.')}</p> :
      report && <div>
        <p>{w('Сатып алу бағаларының күні', 'Закупочные цены по дату')} · {date(report.price_as_of)}</p>
        {incomplete && <p role="alert" className="alert warning">{w('Барлық тағамның бағасы толық анықталуы керек. Төменде дерегі жетіспейтін жолдар көрсетілген.',
          'Для расчёта нужны данные по каждому блюду. Проверьте рецепты, цены меню и цены приёмки в строках ниже.')}</p>}
        {ready && <p>{w('p10–p90 шектеріндегі есептік тәуекел', 'Оценка затрат при крайних значениях p10–p90')} ·
          {' '}{w('тең басымдықпен','при равном приоритете')} {moneyText(report.balanced_objective_kzt)} ·
          {' '}{w('бағаларды ескергенде','с учётом цен')} {moneyText(report.weighted_objective_kzt)}</p>}
        <div className="table-scroll" tabIndex={0} role="region" aria-label={w('Тағам құны мен порциялары','Стоимость и порции блюд')}>
          <table><thead><tr>{[w('Тағам','Блюдо'),w('Шикізат / порция','Сырьё на порцию'),w('Тең басымдық','Равный приоритет'),w('Бағамен','С учётом цен')].map(v => <th key={v} scope="col">{v}</th>)}</tr></thead>
          <tbody>{report.rows.map((row:Row) => <tr key={row.meal_id}><th scope="row">{name(row.meal_name || row.meal_id)}
            {row.issues?.filter((code:string) => issueLabels[code]).map((code:string)=><small key={code}> · {issueLabels[code]}</small>)}</th>
            <td>{moneyText(row.ingredient_cost_kzt)}<details><summary>{w('Есептің негізі','Основание расчёта')}</summary>
              <p>{w('Мәзірдегі баға','Цена меню')} · {moneyText(row.menu_price_kzt)}<br/>{w('Шикізаттан кейінгі үлес','Цена за вычетом сырья, минимум ноль')} · {moneyText(row.underage_cost_kzt)}<br/>{w('Рецепт','Рецепт')} · {row.recipe_version || '—'}</p>
              {row.ingredients?.map((ingredient:Row) => <p key={ingredient.ingredient_id}>{name(ingredient.ingredient_name || ingredient.ingredient_id)} ·
                {' '}{ingredient.unit_cost_kzt == null ? issueLabels[ingredient.price_status] || issueLabels.missing_price : moneyText(ingredient.unit_cost_kzt)+'/'+ingredient.unit}
                {ingredient.receipt_date && <> · {date(ingredient.receipt_date)}</>}</p>)}
            </details></td><td>{fmt(row.balanced_portions)}</td><td>{fmt(row.weighted_portions)}</td></tr>)}</tbody></table>
        </div>
        {ready && <>{hasPortions && <p className="alert warning">{w('Қолдансаңыз, жобадағы порциялар ауысады.','Применение заменит порции в черновике.')}</p>}
          <button type="button" className="button secondary" onClick={apply}>{w('Жобаға қолдану','Применить в черновике')}</button></>}
      </div>)}
  </div>;
}
