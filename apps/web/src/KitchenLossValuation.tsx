import {wasteReasons} from './KitchenWasteBreakdown';
import {useState} from 'react';
import {type Context, type Row, date, fmt, name} from './shared';
import {useWorkdayData} from './workdayData';

const cash = (value: string | null) => value == null ? '—' : value + ' ₸';
const quantity = (value: string) => value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;

export default function KitchenLossValuation({context: c, report}: {context: Context; report: Row}) {
  const [opened, setOpened] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const w = (kk: string, ru: string) => c.lang === 'kk' ? kk : ru;
  const params = new URLSearchParams({branch_id: c.branch, date_from: report.date_from, date_to: report.date_to});
  const state = useWorkdayData(c, opened ? '/kitchen-loss-valuation?' + params : null, attempt);
  const data = state.data;
  const matching = data && data.branch_id === c.branch && data.date_from === report.date_from &&
    data.date_to === report.date_to && data.data_origin === report.data_origin &&
    data.usage_mode === report.usage_mode && data.currency === 'KZT' && data.summary && Array.isArray(data.items);
  const reasons: Record<string, string> = {
    complete: w('Барлық баға бар', 'Все цены известны'),
    partial: w('Бағалар толық емес', 'Известна часть цен'),
    unpriced: w('Сатып алу бағасы белгісіз', 'Нет закупочных цен'),
    missing_recipe: w('Сол күнге рецепт жоқ', 'Нет рецепта на дату списания'),
    invalid_recipe: w('Рецептті тексеріңіз', 'Проверьте рецепт'),
  };
  return <section className="kitchen-loss-section" aria-label={w('Шикізат құны', 'Стоимость сырья')}>
    <h2>{w('Есептен шығарылған тағамның шикізаты', 'Сколько стоило сырьё в списанных блюдах')}</h2>
    <p>{w('Есепке өлшенген порциялар, сол күнгі рецепт және қабылдау құжаттарындағы бағалар кіреді. Өткен күннің құжаты түзетілсе, сома қайта есептеледі.',
      'Берём измеренные порции, рецепт на день списания и цены приходов по эту дату включительно. Если документ за прошлый день исправят, сумма пересчитается.')}</p>
    <button className="button secondary" type="button" aria-expanded={opened} onClick={() => setOpened(!opened)}>
      {opened ? w('Есепті жасыру', 'Скрыть оценку') : w('Құнын есептеу', 'Рассчитать стоимость')}
    </button>
    {opened && (state.loading ? <p role="status">{c.t('loading')}</p> : !matching || state.error ?
      <p role="alert">{w('Құны жүктелмеді.', 'Оценка стоимости не загрузилась.')} <button type="button" className="text-button" onClick={() => setAttempt(n => n + 1)}>{c.t('retry')}</button></p> :
      <div>
        <p><strong>{w('Тіркелген есептен шығарудың құны', 'Стоимость сырья по зарегистрированным списаниям')} · {cash(data.summary.estimated_total_kzt)}</strong></p>
        {data.summary.estimated_total_kzt == null && <p role="status" className="alert warning">
          {w('Толық соманы есептеуге дерек жетіспейді.', 'Для полной суммы не хватает данных.')}
        </p>}
        <p>{w('Толық бағаланған порциялар', 'Порции с полной оценкой')} · {fmt(data.summary.fully_valued_portions)} / {fmt(data.summary.observed_waste_portions)} · {cash(data.summary.fully_valued_cost_kzt)}</p>
        {data.summary.partially_valued_portions > 0 && <p>{w('Ішінара бағаланған порциялар', 'Порции с частичной оценкой')} · {fmt(data.summary.partially_valued_portions)} · {w('белгілі ингредиенттер', 'известные ингредиенты')} {cash(data.summary.partial_known_cost_kzt)}</p>}
        {data.summary.unvalued_portions > 0 && <p>{w('Құны белгісіз порциялар', 'Порции без оценки')} · {fmt(data.summary.unvalued_portions)}</p>}
        {!!data.items.length && <div className="kitchen-table-wrap"><table className="kitchen-table"><thead><tr>
          {[w('Күн / тағам', 'Дата и блюдо'), w('Порция', 'Порции'), w('Толық құны', 'Полная стоимость'), w('Деректер', 'Основание')].map(label => <th key={label} scope="col">{label}</th>)}
        </tr></thead><tbody>{data.items.map((item: Row) => <tr key={item.business_date + '/' + item.meal_id}>
          <td>{name(item.meal_name || item.meal_id)}<small>{date(item.business_date)}</small></td>
          <td>{fmt(item.waste_portions)}{Array.isArray(item.waste_breakdown)&&item.waste_breakdown.length>0&&<ul>{item.waste_breakdown.map((part:Row)=><li key={part.reason}>{wasteReasons[part.reason]?.[c.lang==='kk'?0:1]||part.reason} · {fmt(part.portions)}</li>)}</ul>}</td><td>{cash(item.estimated_cost_kzt)}{item.status === 'partial' && <small>{w('Белгілі бөлігі', 'Известная часть')} · {cash(item.known_cost_kzt)}</small>}</td>
          <td>{reasons[item.status] || w('Деректерді тексеріңіз', 'Проверьте данные')}{item.recipe_version && <small>{w('Рецепт', 'Рецепт')} · {item.recipe_version}</small>}
            {!!item.ingredients?.length && <details><summary>{w('Құрамы мен бағалары', 'Состав и цены')}</summary>
              <ul>{item.ingredients.map((line: Row) => <li key={line.ingredient_id}>
                {name(line.ingredient_name || line.ingredient_id)} · {quantity(line.gross_quantity)} {line.unit} · {line.unit_cost_kzt == null
                  ? w('Сатып алу бағасы белгісіз', 'Закупочная цена неизвестна')
                  : line.unit_cost_kzt + ' ₸/' + line.unit}
                {line.receipt_date && <small>{w('Қабылдау күні', 'Дата приёмки')} · {date(line.receipt_date)}</small>}
              </li>)}</ul>
            </details>}
          </td>
        </tr>)}</tbody></table></div>}
      </div>)}
  </section>;
}
