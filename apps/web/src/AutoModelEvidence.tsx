import {type Lang, type Row, date, fmt} from './shared';

type Props = {result: Row; lang: Lang; label: (model: string, lang: Lang) => string};

export default function AutoModelEvidence({result, lang, label}: Props) {
  const evidence = result.metadata?.auto_selection;
  if (evidence?.requested_model !== 'auto_history' || evidence.selected_model !== result.model ||
      !['selected', 'fallback'].includes(evidence.status)) return null;
  const w = (kk: string, ru: string) => lang === 'kk' ? kk : ru;
  const selected = evidence.status === 'selected';
  const heldOut = result.selected_model_metrics?.mae;
  return <section className="panel" aria-label={w('Әдісті автоматты таңдау', 'Автоматический выбор метода')}>
    <h3>{w('Бұл әдіс қалай таңдалды', 'Почему выбран этот метод')}</h3>
    <p><strong>{label(result.model, lang)}</strong> · {selected
      ? (evidence.reason === 'all_zero_validation_history'
        ? w('Салыстыру кезеңінде сатылым нөл болды. Ең қарапайым әдіс таңдалды.', 'На периоде сравнения продажи были нулевыми. Выбран самый простой метод.')
        : evidence.reason === 'tie_simpler_model'
          ? w('Бірнеше әдістің қатесі бірдей. Солардың ішінен ең қарапайымы таңдалды.', 'Несколько методов дали одинаковую ошибку. Из них выбран самый простой.')
          : w('Салыстыру кезеңінде порция бойынша орташа қатесі ең аз болды.', 'На периоде выбора у этого метода была наименьшая средняя ошибка в порциях.'))
      : w('Барлық тағамға екі бөлек тексеру кезеңін құруға тарих жетпеді. Тарих бойынша оқытылатын HGB қолданылды.',
        'Истории всех блюд не хватило на два отдельных периода проверки. Использована модель HGB на истории продаж.')}</p>
    {!selected && <p>{w('Ең қысқа тарих, күн', 'Самая короткая история, дней')} · {fmt(evidence.shortest_history_days)} / {fmt(evidence.required_days_per_meal)}</p>}
    {evidence.evaluation_start && evidence.evaluation_end && <p>
      {w('Кейінгі кезеңдегі орташа қате', 'Средняя ошибка на следующем периоде')} · {date(evidence.evaluation_start)} – {date(evidence.evaluation_end)} · <strong>{fmt(heldOut, 2)} {w('порция', 'порц.')}</strong>
    </p>}
    {selected && Array.isArray(evidence.scores) && evidence.scores.length > 0 && <details>
      <summary>{w('Салыстыру нәтижелері', 'Посмотреть сравнение методов')}</summary>
      <p>{date(evidence.validation_start)} – {date(evidence.validation_end)} · {w('тағам және күн бойынша бақылаулар', 'наблюдений по блюдам и дням')} · {fmt(evidence.validation_observations)}</p>
      <ul>{evidence.scores.map((row: Row) => <li key={row.model}>{label(row.model, lang)} · {fmt(row.mae, 2)} {w('порция', 'порц.')}</li>)}</ul>
    </details>}
  </section>;
}
