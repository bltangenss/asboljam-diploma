"""Reproduce the preregistered, past-only evaluation of observed-sales intervals."""
import argparse
from collections import defaultdict
import csv
from dataclasses import asdict, dataclass
from datetime import date, timedelta
import gzip
import hashlib
import io
import json
from math import fsum, isfinite
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
PROTOCOL = ROOT/'artifacts/research/interval-calibration-20261204/PRE_REGISTERED.json'
VARIANTS = ('raw_p10_p90', 'previous_block_branch', 'previous_block_branch_meal')


@dataclass(frozen=True)
class Observation:
    branch: str
    meal: str
    day: str
    fold: int
    sold: int
    lower: float
    upper: float
    raw_crossing: bool
    reported_stockout: bool

    def __post_init__(self):
        if (type(self.sold) is not int or self.sold < 0 or not isfinite(self.lower)
                or not isfinite(self.upper) or not 0 <= self.lower <= self.upper):
            raise ValueError('Invalid observed sales or interval endpoints')

    def residual(self):
        return max(0.0, self.lower - self.sold, self.sold - self.upper)


def past_margins(observations):
    groups = defaultdict(list)
    for row in observations:
        groups[(row.branch, '')].append(row.residual())
        groups[(row.branch, row.meal)].append(row.residual())
    margins = {}
    for key, errors in groups.items():
        rank = (4 * (len(errors) + 1) + 4) // 5
        if rank > len(errors):
            raise ValueError('Too few calibration observations for the specified rank')
        margins[key] = (sorted(errors)[rank - 1], len(errors), rank)
    return margins


def validate_panel(observations, windows, branches, meals_per_branch):
    blocks = defaultdict(list)
    for row in observations:
        blocks[row.fold].append(row)
    if set(blocks) != {w['fold'] for w in windows} or len(windows) != 5:
        raise ValueError('Expected all five blocks')
    previous_end, first_menu = None, None
    for i, window in enumerate(windows, 1):
        start = date.fromisoformat(window['test_start'])
        end = date.fromisoformat(window['test_end'])
        if (window['fold'] != i or (end - start).days != 27
                or window['fit_frozen_after'] != (start - timedelta(days=1)).isoformat()
                or previous_end and start != previous_end + timedelta(days=1)):
            raise ValueError('Expected consecutive days and a frozen earlier training prefix')
        previous_end = end
        group = blocks[i]
        menu = {(r.branch, r.meal) for r in group}
        if ({b for b, _ in menu} != set(branches)
                or any(sum(b == branch for b, _ in menu) != meals_per_branch for branch in branches)
                or first_menu is not None and menu != first_menu):
            raise ValueError('Meal or branch cohort changed between blocks')
        first_menu = menu
        expected = {(b, m, (start + timedelta(days=d)).isoformat()) for b, m in menu for d in range(28)}
        if len(group) != len(expected) or {(r.branch, r.meal, r.day) for r in group} != expected:
            raise ValueError('A test day is missing, duplicated or assigned to the wrong block')
    return blocks


def evaluate(observations, windows, branches, meals_per_branch):
    blocks = validate_panel(observations, windows, branches, meals_per_branch)
    margins, comparisons = [], defaultdict(list)
    for fold in range(2, 6):
        past = past_margins(blocks[fold - 1])
        for (branch, meal), (margin, n, rank) in sorted(past.items()):
            margins.append(dict(fold=fold, previous_fold=fold - 1, branch=branch, meal=meal,
                                n=n, rank=rank, margin=margin))
        for row in blocks[fold]:
            contexts = ('overall', 'branch/' + row.branch, f'fold/{fold}', f'branch/{row.branch}/fold/{fold}',
                        'stockout/' + str(int(row.reported_stockout)))
            for variant, margin in zip(VARIANTS, (0.0, past[row.branch, ''][0], past[row.branch, row.meal][0]), strict=True):
                lower, upper = max(0.0, row.lower - margin), row.upper + margin
                width = upper - lower
                score = width + 10 * (max(0.0, lower - row.sold) + max(0.0, row.sold - upper))
                observed = width, score, row.sold < lower, row.sold > upper, row.raw_crossing
                for group in contexts:
                    comparisons[group, variant].append(observed)
    summary = []
    for (scope, variant), values in sorted(comparisons.items()):
        widths, scores, below, above, crossing = zip(*values, strict=True)
        n = len(scores)
        covered = n - sum(below) - sum(above)
        summary.append(dict(scope=scope, variant=variant, n=n, below=sum(below), above=sum(above),
                            covered=covered, raw_crossings=sum(crossing), coverage=covered/n,
                            mean_width=fsum(widths)/n, mean_interval_score=fsum(scores)/n))
    return margins, summary


def write_rows(path, rows):
    def write(stream):
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
    if path.suffix == '.gz':
        with path.open('xb') as raw, gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as compressed:
            with io.TextIOWrapper(compressed, encoding='utf-8', newline='') as text:
                write(text)
    else:
        with path.open('x', encoding='utf-8', newline='') as stream:
            write(stream)


def hash_file(path, *, source=False):
    data = path.read_bytes()
    return hashlib.sha256(data.replace(b'\r\n', b'\n') if source else data).hexdigest()


def run(output):
    sys.path.insert(0, str(ROOT))
    from scripts.run_decision_research import compute_predictions, load_sales
    protocol = json.loads(PROTOCOL.read_bytes())
    fit = protocol['fitting']
    for name, key in [('apps/api/engine.py', 'engine_sha256_git'), ('scripts/run_decision_research.py', 'runner_sha256_git')]:
        if hash_file(ROOT/name, source=True) != fit[key]:
            raise ValueError(f'Reproduce this frozen study with the specified source for {name}')
    provenance = {'protocol_commit': 'e0f03bed0d109f67ef1bca6a4acb97ec6bb95ba2',
                  'protocol_sha256_lf': hash_file(PROTOCOL, source=True),
                  'runner_sha256_lf': hash_file(Path(__file__), source=True), 'populations': {}}
    archives, all_margins, all_scores = [], [], []
    for population, definition in protocol['populations'].items():
        path = ROOT/'data'/population/'daily_sales.csv'
        if hash_file(path) != definition['daily_sales_sha256']:
            raise ValueError(f'{population}: unexpected input bytes')
        sales, audit = load_sales(path)
        predicted, context = compute_predictions(sales, fit['last_day'], fit['blocks'], fit['block_days'], fit['branches'])
        observations = []
        for row in predicted:
            if row['model'] == 'hist_gradient_boosting':
                sold, stockout = audit[row['branch_id'], row['meal_id'], row['date']]
                if sold != row['actual']:
                    raise ValueError('Forecast target differs from observed sales')
                observations.append(Observation(row['branch_id'], row['meal_id'], row['date'], row['fold'], sold,
                                                row['p10'], row['p90'], row['raw_crossing'], stockout))
        observations.sort(key=lambda r: (r.fold, r.day, r.branch, r.meal))
        margins, scores = evaluate(observations, context['windows'], fit['branches'], fit['meals_per_branch'])
        archives.extend(dict(population=population, **asdict(r)) for r in observations)
        all_margins.extend(dict(population=population, **r) for r in margins)
        all_scores.extend(dict(population=population, **r) for r in scores)
        provenance['populations'][population] = dict(data_sha256=hash_file(path), **context)
        print(f'{population}: {len(observations)} frozen intervals including the calibration-only block', flush=True)
    write_rows(output/'observations.csv.gz', archives)
    write_rows(output/'margins.csv', all_margins)
    write_rows(output/'scores.csv', all_scores)
    provenance['sha256'] = {name: hash_file(output/name) for name in ('observations.csv.gz', 'margins.csv', 'scores.csv')}
    (output/'provenance.json').write_text(json.dumps(provenance, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True, help='New directory for reproducible study results')
    target = parser.parse_args().output.resolve()
    if target.exists():
        parser.error('Choose a new output directory')
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent) as scratch:
        finished = Path(scratch)/'results'
        finished.mkdir()
        run(finished)
        finished.rename(target)
