# Predas: стоимость ошибок планирования

**SYNTHETIC. Сценарная оценка решений; не экономия предприятия.**

Целей: 5040; калибровка: 1008; честный общий тест: 4032.
Дней блюда с отмеченным stockout в тесте: 665.
Исходный прогноз сохранён. Порции округлены half-up; выбор политики для окна сделан только по предыдущим окнам.

| Сценарий | Политика | N | Сценарная стоимость, KZT | MAE, порции |
|---|---|---:|---:|---:|
| balanced | hgb_p10 | 4032 | 29620500.00 | 14.6927 |
| balanced | hgb_p50 | 4032 | 17121000.00 | 8.4926 |
| balanced | hgb_p90 | 4032 | 25958500.00 | 12.8762 |
| balanced | hgb_point | 4032 | 17016500.00 | 8.4407 |
| balanced | past_only_selector | 4032 | 17070000.00 | 8.4673 |
| balanced | rolling_mean_28 | 4032 | 17964000.00 | 8.9107 |
| balanced | seasonal_naive_7 | 4032 | 23371500.00 | 11.5930 |
| overage_3_to_1 | hgb_p10 | 4032 | 15809750.00 | 14.6927 |
| overage_3_to_1 | hgb_p50 | 4032 | 15943500.00 | 8.4926 |
| overage_3_to_1 | hgb_p90 | 4032 | 37354750.00 | 12.8762 |
| overage_3_to_1 | hgb_point | 4032 | 16137750.00 | 8.4407 |
| overage_3_to_1 | past_only_selector | 4032 | 15809750.00 | 14.6927 |
| overage_3_to_1 | rolling_mean_28 | 4032 | 17150000.00 | 8.9107 |
| overage_3_to_1 | seasonal_naive_7 | 4032 | 22998750.00 | 11.5930 |
| overage_9_to_1 | hgb_p10 | 4032 | 7523300.00 | 14.6927 |
| overage_9_to_1 | hgb_p50 | 4032 | 15237000.00 | 8.4926 |
| overage_9_to_1 | hgb_p90 | 4032 | 44192500.00 | 12.8762 |
| overage_9_to_1 | hgb_point | 4032 | 15610500.00 | 8.4407 |
| overage_9_to_1 | past_only_selector | 4032 | 7523300.00 | 14.6927 |
| overage_9_to_1 | rolling_mean_28 | 4032 | 16661600.00 | 8.9107 |
| overage_9_to_1 | seasonal_naive_7 | 4032 | 22775100.00 | 11.5930 |
| underage_3_to_1 | hgb_p10 | 4032 | 43431250.00 | 14.6927 |
| underage_3_to_1 | hgb_p50 | 4032 | 18298500.00 | 8.4926 |
| underage_3_to_1 | hgb_p90 | 4032 | 14562250.00 | 12.8762 |
| underage_3_to_1 | hgb_point | 4032 | 17895250.00 | 8.4407 |
| underage_3_to_1 | past_only_selector | 4032 | 14562250.00 | 12.8762 |
| underage_3_to_1 | rolling_mean_28 | 4032 | 18778000.00 | 8.9107 |
| underage_3_to_1 | seasonal_naive_7 | 4032 | 23744250.00 | 11.5930 |
| underage_9_to_1 | hgb_p10 | 4032 | 51717700.00 | 14.6927 |
| underage_9_to_1 | hgb_p50 | 4032 | 19005000.00 | 8.4926 |
| underage_9_to_1 | hgb_p90 | 4032 | 7724500.00 | 12.8762 |
| underage_9_to_1 | hgb_point | 4032 | 18422500.00 | 8.4407 |
| underage_9_to_1 | past_only_selector | 4032 | 7724500.00 | 12.8762 |
| underage_9_to_1 | rolling_mean_28 | 4032 | 19266400.00 | 8.9107 |
| underage_9_to_1 | seasonal_naive_7 | 4032 | 23967900.00 | 11.5930 |

## Качество исходного прогноза

Тот же тест без первого окна; прогнозы до округления порций. Интервал p10–p90 имеет номинальное покрытие 80%, а не «90% точности».

| Модель | WAPE | Эмпирическое покрытие | Пересечения до исправления |
|---|---:|---:|---:|
| hist_gradient_boosting | 25.05% | 76.81% | 0.00% |
| rolling_mean_28 | 26.44% | — | — |
| seasonal_naive_7 | 34.40% | — | — |

## Ограничения

- no real business data or measured savings
- reported no-stockout is not proof of unconstrained demand
- over_observed portions are not measured waste; under_observed portions are not measured lost sales
- scenario costs are not historical ingredient prices or actual net profit
- censored lower bounds are per policy, not bounds on the difference between policies
- calibration fold is excluded from all compared policies; selector uses prior folds only
- one-step forecasts use prior observed sales; not a 28-day-ahead plan
- no recipe, inventory, capacity or purchasing feasibility enforced in this experiment
- intervals are exploratory, conditional on forecasts, with no multiple-comparison correction

## Воспроизводимость

provenance.json содержит хеши входов/кода, сведения об обучении и сценарные коэффициенты. summary.csv разделяет все наблюдения, дни без отмеченного stockout и дни stockout.
paired_intervals.csv: положительная разность означает меньшую сценарную стоимость, чем rolling_mean_28. Это условный исследовательский интервал, а не доверительный интервал реальной экономии.
Методологическое основание: https://arxiv.org/abs/0912.0902 — критерий оценки должен соответствовать решению.
