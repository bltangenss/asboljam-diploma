"""Delete whole evaluation blocks from the published SYNTHETIC paired forecasts, without refitting."""
import argparse
import csv
from dataclasses import dataclass, field
from datetime import date, timedelta
from fractions import Fraction
import gzip
import io
from pathlib import Path
import sys

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import verify_history_depth_research as original

BUNDLE = original.ROOT / 'artifacts/research/history-depth-20261204'
REPORT_PATH = 'artifacts/research/history-depth-sensitivity-20261204/REPORT_RU.md'
PUBLISHED_PROTOCOL = '9370536e4035420f7f0550a1736368466213863286b8485adf2637caedeb7f9c'
MODELS = ('hgb_168', 'hgb_84', 'rolling_mean_28')
CHALLENGER, *COMPARATORS = MODELS
ONE_DAY = timedelta(days=1)


@dataclass
class Totals:
    cases: int = 0
    actual: int = 0
    absolute: dict = field(default_factory=lambda: {model: Fraction(0) for model in MODELS})

    def wape(self, model):
        return 100 * self.absolute[model] / self.actual if self.actual else None

    def delta(self, comparator):
        if not self.actual:
            return None
        return self.wape(CHALLENGER) - self.wape(comparator)


def daily_panel(rows, days, pairs):
    """Each daily score contains the same exact branch/dish observations for all three models."""
    grouped = {day: Totals() for day in days}
    seen = set()
    for row in rows:
        day = date.fromisoformat(row['target_date'])
        pair = (row['branch_id'], row['meal_id'])
        key = (day, pair)
        if day not in grouped or pair not in pairs or key in seen:
            raise ValueError('unexpected or duplicate paired observation')
        seen.add(key)
        actual = int(row['units_sold'])
        if actual < 0:
            raise ValueError('negative observed sales')
        group = grouped[day]
        group.cases += 1
        group.actual += actual
        for model in MODELS:
            point = Fraction(row[model])
            if point < 0:
                raise ValueError('negative forecast')
            group.absolute[model] += abs(point - actual)
    if any(group.cases != len(pairs) for group in grouped.values()):
        raise ValueError('incomplete daily branch/dish panel')
    return grouped


def score(day_totals):
    combined = Totals()
    for daily in day_totals:
        combined.cases += daily.cases
        combined.actual += daily.actual
        for model in MODELS:
            combined.absolute[model] += daily.absolute[model]
    return combined


def deletion_scores(panel, quarter_ends):
    runs = []
    for length in (7, 28):
        for end in quarter_ends:
            first = end - 27 * ONE_DAY
            for offset in range(0, 28, length):
                start = first + offset * ONE_DAY
                last = start + (length - 1) * ONE_DAY
                remaining = (v for day, v in panel.items() if not start <= day <= last)
                runs.append((length, start, last, score(remaining)))
    return runs


def delta_range(full, remaining, comparator):
    reference = full.delta(comparator)
    deltas = [result.delta(comparator) for result in remaining]
    known = [delta for delta in deltas if delta is not None]
    return (min(known, default=None), max(known, default=None),
            sum(d * reference < 0 for d in known) if reference else None,
            sum(d == 0 for d in known), len(deltas) - len(known))


def shown(value):
    if value is None:
        return '—'
    millionths, remainder = divmod(abs(value.numerator) * 1_000_000, value.denominator)
    if 2 * remainder >= value.denominator:
        millionths += 1
    whole, decimals = divmod(millionths, 1_000_000)
    sign = '-' if value < 0 and millionths else ''
    return f'{sign}{whole},{decimals:06}'


def build_report(bundle):
    # This immutable external pin prevents a modified matrix accompanied by a rewritten manifest.
    if original.sha((bundle / 'protocol.json').read_bytes()) != PUBLISHED_PROTOCOL:
        raise ValueError('expected the published b30b113 protocol')
    audit = original.audit(bundle, with_worker=False)
    raw = gzip.decompress((bundle / 'paired_points.csv.gz').read_bytes())
    if original.sha(raw) != audit['prediction_matrix_sha256']:
        raise ValueError('prediction matrix changed after verification')
    days = {end - d * ONE_DAY for end in original.QUARTERS for d in range(28)}
    pairs = {(b, m) for b in original.BRANCHES for m in original.DISHES}
    panel = daily_panel(csv.DictReader(io.StringIO(raw.decode('utf-8'))), days, pairs)
    full = score(panel.values())
    runs = deletion_scores(panel, original.QUARTERS)
    both_lower = sum(result.actual > 0 and all(result.delta(rival) < 0 for rival in COMPARATORS)
                     for _, _, _, result in runs)
    lines = [
        '# Устойчивость разницы WAPE при исключении контрольных дат',
        '',
        f'На всей выборке из {full.cases} пар «филиал × блюдо × дата» наблюдалось {full.actual} проданных порций. '
        f'WAPE составила {shown(full.wape("hgb_168"))}% для HGB с историей 168 дней, '
        f'{shown(full.wape("hgb_84"))}% для HGB с историей 84 дня и '
        f'{shown(full.wape("rolling_mean_28"))}% для среднего за предыдущие 28 дней.',
        '',
        f'После исключения одного блока ошибка HGB-168 оставалась ниже ошибки обоих методов сравнения '
        f'в {both_lower} из {len(runs)} проверок.',
        '',
        'Разница Δ измеряется в процентных пунктах. Из WAPE модели HGB-168 вычитается WAPE метода сравнения. '
        'Отрицательная Δ означает меньшую ошибку HGB-168 на оставшихся наблюдениях. '
        'У каждой модели WAPE равна 100 × сумма абсолютных ошибок / сумма фактических продаж этих же наблюдений.',
        '',
        '| Метод сравнения | Полная Δ, п. п. | Исключается | Минимальная Δ | Максимальная Δ | Смены знака | Нулевая Δ | Без знаменателя |',
        '|---|---:|---|---:|---:|---:|---:|---:|',
    ]
    for comparator in COMPARATORS:
        for length in (7, 28):
            remaining = [item[3] for item in runs if item[0] == length]
            low, high, flips, ties, unavailable = delta_range(full, remaining, comparator)
            omit = '7 дней (16 вариантов)' if length == 7 else '28 дней (4 варианта)'
            lines.append(f'| {comparator} | {shown(full.delta(comparator))} | {omit} | {shown(low)} | '
                         f'{shown(high)} | {flips if flips is not None else "—"} | {ties} | {unavailable} |')
    lines += [
        '',
        'Каждый 28-дневный контрольный период завершается в конце календарного квартала 2025 года. '
        'Четыре непересекающихся семидневных блока отсчитаны от первого дня каждого периода. '
        'При исключении даты из оценки одновременно удаляются все три филиала и 12 блюд каждого филиала. '
        'Обучающие окна и ранее полученные прогнозы сохраняются. Смена знака означает строго противоположное '
        'направление относительно полной выборки. Равенства и знак проверены до округления.',
        '',
        '| Дней исключено | Первая дата | Последняя дата | Осталось пар | Осталось проданных порций | Δ к HGB-84, п. п. | Δ к среднему, п. п. |',
        '|---:|---|---|---:|---:|---:|---:|',
    ]
    for length, first, last, result in runs:
        lines.append(f'| {length} | {first} | {last} | {result.cases} | {result.actual} | '
                     f'{shown(result.delta("hgb_84"))} | {shown(result.delta("rolling_mean_28"))} |')
    lines += [
        '',
        'Результат описывает чувствительность к исключению каждого из перечисленных блоков на одной '
        'синтетической панели. Удаляемые блоки разделяют целые дни, а оставшиеся выборки перекрываются. '
        'Для оценки на действующем предприятии нужны его закрытые продажи и отдельные контрольные даты.',
        '',
        '## Воспроизведение',
        '',
        'Команда выполняется из корня репозитория. Она проверяет канонические продажи, протокол и матрицу '
        'из коммита `b30b113`, пересчитывает таблицы из сохранённых точечных прогнозов и сверяет текст отчёта.',
        '',
        '```text',
        f'python scripts/history_depth_block_sensitivity.py --check {REPORT_PATH}',
        '```',
        '',
        '| Входные данные | SHA-256 |',
        '|---|---|',
        f'| Канонические продажи | `{original.PIN}` |',
        f'| Протокол эксперимента | `{PUBLISHED_PROTOCOL}` |',
        f'| Распакованная матрица | `{audit["prediction_matrix_sha256"]}` |',
    ]
    return '\n'.join(lines) + '\n'


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--bundle', type=Path, default=BUNDLE)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument('--output', type=Path, help='create a new UTF-8 Markdown file')
    mode.add_argument('--check', type=Path, help='compare recomputed evidence with the published report')
    args = cli.parse_args()
    document = build_report(args.bundle)
    if args.output:
        with args.output.open('x', encoding='utf-8', newline='\n') as output:
            output.write(document)
    elif args.check:
        if args.check.read_text(encoding='utf-8') != document:
            cli.exit(1, 'Sensitivity report mismatch.\n')
        print('PASS: 16 weekly and 4 complete-window deletions match.')
    else:
        sys.stdout.buffer.write(document.encode('utf-8'))
