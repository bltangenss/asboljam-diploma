"""Render the interval coverage and score comparison (optional matplotlib)."""
import argparse
import csv
from pathlib import Path


def plot(results, output):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FuncFormatter

    with (results/'scores.csv').open(encoding='utf-8', newline='') as stream:
        overall = {(r['population'], r['variant']): r for r in csv.DictReader(stream) if r['scope'] == 'overall'}
    variants = ['raw_p10_p90', 'previous_block_branch', 'previous_block_branch_meal']
    labels = ['Исходный p10–p90', 'Поправка по филиалу', 'Поправка по блюду']
    colors = ['#655f5a', '#206882', '#a25c2e']
    fig, axes = plt.subplots(2, 2, figsize=(10, 4.8), dpi=170, sharey=True)
    for row, (population, name) in enumerate([('raw', 'Исходное меню'), ('kz', 'Казахстанское меню')]):
        coverage, score = axes[row]
        base_score = float(overall[population, variants[0]]['mean_interval_score'])
        for y, (variant, color) in enumerate(zip(variants, colors, strict=True)):
            value = overall[population, variant]
            percentage = float(value['coverage'])*100
            difference = float(value['mean_interval_score'])-base_score
            coverage.scatter(percentage, y, color=color, s=40, zorder=3)
            coverage.annotate(f'{percentage:.1f}%'.replace('.', ','), (percentage,y),
                              xytext=(6,0), textcoords='offset points', va='center', fontsize=9)
            score.plot([0,difference],[y,y],color=color,linewidth=2)
            score.scatter(difference,y,color=color,s=40,zorder=3)
            score.annotate(f'{difference:+.3f}'.replace('.', ',') if difference else '0',
                           (difference,y), xytext=(-6 if difference < 0 else 6, 0), textcoords='offset points',
                           ha='right' if difference < 0 else 'left', va='center', fontsize=9)
        coverage.set_title(name, loc='left',fontsize=11,fontweight='bold')
        coverage.axvline(80, color='#797774', linestyle='--', linewidth=1)
        score.axvline(0, color='#797774', linewidth=1)
        coverage.set_xlim(74.5,87.5)
        score.set_xlim(-.20,.86)
        coverage.set_yticks([0,1,2], labels)
        coverage.set_ylim(2.55,-.6)
        for axis in (coverage,score):
            axis.grid(axis='x',alpha=.16)
            axis.spines[['top','right','left']].set_visible(False)
            axis.tick_params(axis='both',length=0,labelsize=9)
            axis.xaxis.set_major_formatter(FuncFormatter(lambda x,_: f'{x:g}'.replace('.',',')))
    axes[1,0].set_xlabel('Фактическое покрытие, % (номинал 80%)')
    axes[1,1].set_xlabel('Изменение интервального балла¹')
    fig.suptitle('Границы прогноза продаж по 4 032 наблюдениям в каждом меню', fontsize=14, fontweight='bold')
    fig.text(.02,.015,'¹ Относительно исходного p10–p90. Отрицательное значение означает улучшение. Данные SYNTHETIC.', fontsize=9)
    fig.tight_layout(rect=(0,.055,1,.96), h_pad=1.4,w_pad=2)
    fig.savefig(output,facecolor='white')
    plt.close(fig)


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]/'artifacts/research/interval-calibration-20261204'
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, default=root/'results')
    parser.add_argument('--output', type=Path, default=root/'interval-comparison.png')
    args = parser.parse_args()
    plot(args.results, args.output)
