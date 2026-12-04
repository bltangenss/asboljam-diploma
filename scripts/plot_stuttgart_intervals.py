"""Plot observed interval coverage from the published aggregates (optional matplotlib)."""
import argparse
from datetime import date
import json
from math import isclose
from pathlib import Path

if __package__:
    from .plot_stuttgart_external import PRODUCT_NAMES
else:
    from plot_stuttgart_external import PRODUCT_NAMES

STUDY = Path(__file__).resolve().parents[1] / 'artifacts/research/stuttgart-intervals-20261204'
METHODS = ('hgb', 'empirical_28')


def percent(row):
    n, covered = row['n'], row['covered']
    if (n <= 0 or min(covered, row['below'], row['above']) < 0 or
            covered + row['below'] + row['above'] != n or not isclose(covered / n, row['coverage'])):
        raise ValueError('Coverage and category counts disagree.')
    return 100 * covered / n


def render(results, output):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.lines import Line2D

    data = json.loads(results.read_bytes())
    groups = data['groups']
    products = data['products']
    start = date.fromisoformat(data['first_target'])
    end = date.fromisoformat(data['last_target'])
    days = (end - start).days + 1
    if set(products) != set(PRODUCT_NAMES) or len(products) != 7 or days != 56 or data['nominal_coverage'] != .8:
        raise ValueError('Unexpected evaluation categories, dates or nominal coverage.')
    ordered = sorted(products, key=lambda item: (percent(groups['product/' + item]['hgb']), item))
    rows = [(PRODUCT_NAMES[item], groups['product/' + item]) for item in ordered]
    all_dishes = groups['overall']
    for method in METHODS:
        if (any(row[method]['n'] != days for _, row in rows) or
                any(sum(row[method][key] for _, row in rows) != all_dishes[method][key]
                    for key in ('n', 'covered', 'below', 'above'))):
            raise ValueError('The overall group and the seven dish categories disagree.')
    rows.append(('Барлық тағам', all_dishes))

    ink, muted, blue, orange = '#192d3b', '#40545f', '#005b83', '#ab4b13'
    fig = plt.figure(figsize=(12.2, 7.6), dpi=160, facecolor='white')
    ax = fig.add_axes([.153, .238, .478, .475])
    nums = fig.add_axes([.659, .238, .31, .475], sharey=ax)
    fig.text(.039, .927, 'Нақты сатылым болжам аралығына қаншалықты жиі түсті?',
             fontsize=19, weight='semibold', color=ink)
    fig.text(.039, .867, f'Штутгарт  ·  {start:%d.%m.%Y} – {end:%d.%m.%Y}  ·  7 тағам санаты, әрқайсысы бойынша {days} күн',
             fontsize=12, color=muted)
    handles = [Line2D([], [], linestyle='none', marker='o', color=blue, markersize=8),
               Line2D([], [], linestyle='none', marker='D', markerfacecolor='white', markeredgecolor=orange,
                      markeredgewidth=1.8, markersize=7),
               Line2D([], [], linestyle=(0, (4, 4)), color=ink, linewidth=1.35)]
    fig.legend(handles, ['Predas (градиенттік бустинг)', 'Алдыңғы 28 күн бойынша', 'Күтілетін қамту — 80%'],
               frameon=False, loc='center left', bbox_to_anchor=(.034, .803), ncols=3,
               fontsize=10.8, columnspacing=2.2, handletextpad=.45, borderaxespad=0)
    fig.text(.039, .749, 'Тағам санаты', color=muted, fontsize=10, weight='bold')
    for x, title in ((.25, 'Predas'), (.75, 'Алдыңғы 28 күн')):
        nums.text(x, 1.075, title, transform=nums.transAxes, ha='center', color=muted, fontsize=10, weight='bold')

    positions = list(range(len(ordered))) + [len(ordered) + .57]
    ax.set_ylim(positions[-1] + .55, -.5)
    ax.set_xlim(59, 101)
    ax.set_xticks([60, 70, 80, 90, 100])
    ax.grid(axis='x', color='#d5dfe3', linewidth=.8)
    ax.set_axisbelow(True)
    ax.axvline(100 * data['nominal_coverage'], color=ink, linestyle=(0, (4, 4)), linewidth=1.35)
    ax.set_yticks(positions, [label for label, _ in rows])
    ax.tick_params(length=0, pad=9, labelsize=11, colors=ink)
    ax.get_yticklabels()[-1].set_weight('bold')
    ax.set_xlabel('Сатылым аралыққа түскен бақылаулардың үлесі, %', fontsize=11, labelpad=12, color=ink)
    ax.spines[['top', 'right', 'left']].set_visible(False)
    ax.spines['bottom'].set_color('#a2b2ba')
    nums.set_xlim(0, 1)
    nums.axis('off')
    for axis in (ax, nums):
        axis.axhline(len(ordered) - .16, linewidth=.9, color='#a4b3b9')
    for y, (_, row) in zip(positions, rows, strict=True):
        a, b = (percent(row[method]) for method in METHODS)
        ax.plot([a, b], [y, y], color='#9cabb3', lw=2, zorder=2)
        ax.scatter(a, y, s=77, color=blue, edgecolors='white', linewidth=.75, zorder=3)
        ax.scatter(b, y, s=57, marker='D', facecolor='white', edgecolors=orange, linewidth=1.8, zorder=4)
        for x, method, color in zip((.25, .75), METHODS, (blue, orange), strict=True):
            count = row[method]
            amount = f"{percent(count):.2f}".replace('.', ',')
            label = f"{count['covered']}/{count['n']}  ·  {amount}%"
            nums.text(x, y, label, ha='center', va='center', fontsize=10.7, color=color,
                      weight='bold' if y == positions[-1] else 'normal')

    fig.text(.039, .105, 'Екі әдіс бірдей 392 бақылау бойынша салыстырылды. Аралықтың төменгі шегі — p10, жоғарғы шегі — p90.',
             fontsize=10.1, color=ink)
    fig.text(.039, .066, 'Нәтиже бір мейрамханада тіркелген сатылымға қатысты. Клиенттерге жетпей қалған порциялар саны белгісіз.',
             fontsize=9.8, color=muted)
    fig.text(.039, .031, 'Дерек көзі: Fabian Taigel, Mendeley Data, 2019. DOI 10.17632/xv5kp6mxv7.1 · CC BY 4.0.',
             fontsize=8.4, color=muted)
    fig.savefig(output, facecolor='white')
    plt.close(fig)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, default=STUDY / 'results.json')
    parser.add_argument('--output', type=Path, default=STUDY / 'interval-coverage-kk.png')
    args = parser.parse_args()
    render(args.results, args.output)
