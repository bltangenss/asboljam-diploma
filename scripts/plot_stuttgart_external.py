"""Make the Kazakh thesis figure from the published aggregate metrics (optional matplotlib)."""
import argparse
import json
from pathlib import Path

STUDY = Path(__file__).resolve().parents[1] / 'artifacts/research/stuttgart-external-20261204'
PRODUCT_NAMES = {
    'CALAMARI': 'Кальмар', 'FISCH': 'Балық', 'GARNELEN': 'Асшаян',
    'HAEHNCHEN': 'Тауық еті', 'KOEFTE': 'Көфте', 'LAMM': 'Қой еті', 'STEAK': 'Стейк',
}


def render(results, output):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    data = json.loads(results.read_bytes())
    models = ['hist_gradient_boosting', 'rolling_mean_28', 'seasonal_naive_7']
    ink, blue, amber, grey = '#222b35', '#115b78', '#a24c1a', '#65717e'
    fig, (overall, meals) = plt.subplots(1, 2, figsize=(11.8, 5.5), dpi=160,
                                         gridspec_kw={'width_ratios': [1, 1.4]})
    fig.subplots_adjust(left=.19, right=.97, top=.77, bottom=.21, wspace=.64)
    fig.text(.035, .935, 'Мейрамханадағы келесі күннің сатылымын болжау',
             fontsize=18, fontweight='semibold', color=ink)
    fig.text(.035, .87, 'Штутгарт  ·  7 тағам  ·  56 күн  ·  2015 жылғы 13 қыркүйек – 7 қараша',
             fontsize=10.5, color=grey)
    overall.set_title('Барлық тағам бойынша', loc='left', fontweight='bold', pad=16, color=ink)
    for i, (model, color) in enumerate(zip(models, [blue, amber, grey], strict=True)):
        value = data['overall'][model]['wape'] * 100
        overall.barh(i, value, height=.39, color=color, zorder=2)
        overall.text(value + 1, i, f'{value:.2f}%'.replace('.', ','), va='center', fontsize=10, color=ink)
    overall.set_yticks(range(3), ['Predas бустингі', '28 күндік орташа', 'Бір апта бұрын'])
    overall.set_xlim(0, 43)
    overall.set_xticks([0, 10, 20, 30, 40])
    overall.set_xlabel('Жиынтық қате (WAPE), %', labelpad=11)
    meals.set_title('Әр тағам бойынша', loc='left', fontweight='bold', pad=16, color=ink)
    ordered = sorted(PRODUCT_NAMES, key=lambda dish: data['mae_by_product'][dish]['rolling_mean_28'], reverse=True)
    for i, dish in enumerate(ordered):
        row = data['mae_by_product'][dish]
        left, right = row['hist_gradient_boosting'], row['rolling_mean_28']
        meals.plot([left, right], [i, i], color='#9aa5a9', lw=1.6, zorder=2)
        meals.scatter(left, i, s=50, color=blue, marker='o', zorder=3, label='Predas' if i == 0 else None)
        meals.scatter(right, i, s=38, color=amber, marker='D', zorder=3, label='28 күндік орташа' if i == 0 else None)
    meals.set_yticks(range(len(ordered)), [PRODUCT_NAMES[dish] for dish in ordered])
    meals.set_xlim(0, 10)
    meals.set_xlabel('Орташа абсолюттік қате (MAE), порция', labelpad=11)
    meals.legend(loc='upper right', bbox_to_anchor=(1, 1.16), frameon=False, ncols=2,
                 handletextpad=.1, columnspacing=.7, fontsize=8.5)
    for axis in (overall, meals):
        axis.invert_yaxis()
        axis.spines[['left', 'right', 'top']].set_visible(False)
        axis.spines['bottom'].set_color('#abb5b9')
        axis.tick_params(axis='both', length=0, pad=5, labelsize=10)
        axis.grid(axis='x', color='#e0e5e6', lw=.7)
        axis.set_axisbelow(True)
    fig.text(.035, .093, 'Екі графикте де аз мән дәлірек болжамды білдіреді. Салыстыру барлық әдіске ортақ 392 бақылауға негізделген.',
             fontsize=9.5, color=ink)
    fig.text(.035, .043, 'Деректер: Fabian Taigel, Mendeley Data, 2019. DOI 10.17632/xv5kp6mxv7.1, CC BY 4.0. Есептеу: Predas.',
             fontsize=8.5, color=grey)
    fig.savefig(output, facecolor='white')
    plt.close(fig)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, default=STUDY / 'results.json')
    parser.add_argument('--output', type=Path, default=STUDY / 'forecast-errors-kk.png')
    args = parser.parse_args()
    render(args.results, args.output)
