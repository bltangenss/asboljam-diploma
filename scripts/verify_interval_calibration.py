"""Independently audit the published interval calibration using Decimal and the original observed sales."""
import argparse
from collections import defaultdict
import csv
from datetime import date, timedelta
from decimal import Decimal, ROUND_CEILING
import gzip
import hashlib
from heapq import nlargest
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STUDY = ROOT/'artifacts/research/interval-calibration-20261204'
D = Decimal


def need(check, error):
    if not check:
        raise ValueError(error)


def read_rows(path):
    source = gzip.open if path.suffix == '.gz' else open
    with source(path, 'rt', encoding='utf-8-sig', newline='') as handle:
        return list(csv.DictReader(handle))


def close(actual, expected):
    return abs(D(actual) - expected) <= D('1e-10') * max(D(1), abs(expected))


def verify(folder):
    prereg = STUDY/'PRE_REGISTERED.json'
    protocol = json.loads(prereg.read_bytes())
    provenance = json.loads((folder/'provenance.json').read_bytes())
    need(provenance['protocol_sha256_lf'] == hashlib.sha256(prereg.read_bytes().replace(b'\r\n', b'\n')).hexdigest(), 'Protocol changed')
    runner = ROOT/'scripts/run_interval_calibration.py'
    need(provenance['runner_sha256_lf'] == hashlib.sha256(runner.read_bytes().replace(b'\r\n', b'\n')).hexdigest(), 'Study code changed')
    for name in ('observations.csv.gz', 'margins.csv', 'scores.csv'):
        need(hashlib.sha256((folder/name).read_bytes()).hexdigest() == provenance['sha256'][name], f'File hash differs: {name}')
    rows = read_rows(folder/'observations.csv.gz')
    margins, summaries = read_rows(folder/'margins.csv'), read_rows(folder/'scores.csv')
    variants = protocol['calibration']['variants']
    stats, all_margins = {}, {}
    start = date.fromisoformat(protocol['fitting']['last_day']) - timedelta(days=139)
    matched = 0
    for population, spec in protocol['populations'].items():
        input_path = ROOT/'data'/population/'daily_sales.csv'
        need(hashlib.sha256(input_path.read_bytes()).hexdigest() == spec['daily_sales_sha256'], 'Sales hash differs')
        source = [r for r in read_rows(input_path) if start.isoformat() <= r['date'] <= protocol['fitting']['last_day']]
        targets = {(r['branch_id'], r['meal_id'], r['date']): (int(r['units_sold']), r['stockout_flag'] == '1') for r in source}
        need(len(source) == len(targets) == 5040 and all(r['data_origin'] == 'SYNTHETIC' for r in source), 'Source panel differs')
        sample = [r for r in rows if r['population'] == population]
        need(len(sample) == len(targets), 'Archive count differs')
        residuals, points = defaultdict(list), []
        for r in sample:
            b, meal, day = r['branch'], r['meal'], r['day']
            sold, flag = targets.pop((b, meal, day))
            fold = 1 + (date.fromisoformat(day) - start).days // 28
            need(sold == int(r['sold']) and r['reported_stockout'] == str(flag) and r['raw_crossing'] in ('True','False')
                 and int(r['fold']) == fold, 'Target or audit flag differs')
            lo, hi = D(r['lower']), D(r['upper'])
            need(lo.is_finite() and hi.is_finite() and D(0) <= lo <= hi, 'Invalid raw endpoints')
            miss = max(D(0), lo - sold, sold - hi)
            for key in ((fold, b, meal), (fold, b, '')):
                residuals[key].append(miss)
            points.append((fold, b, meal, sold, lo, hi, flag, r['raw_crossing'] == 'True'))
        need(not targets, 'Missing observed targets')
        for (fold, branch, meal), errors in residuals.items():
            if fold == 5:
                continue
            n = len(errors)
            need(n == (28 if meal else 336), 'Calibration subgroup is incomplete')
            rank = int((D('0.8') * (n + 1)).to_integral_value(rounding=ROUND_CEILING))
            value = nlargest(n - rank + 1, errors)[-1]
            all_margins[population, fold + 1, branch, meal] = (value, n, rank)
        for fold, branch, meal, sold, lo, hi, stockout, crossing in points:
            if fold == 1:
                continue
            matched += 1
            for variant, width_adjustment in zip(variants, [D(0), all_margins[population, fold, branch, ''][0],
                                                           all_margins[population, fold, branch, meal][0]], strict=True):
                lower, upper = max(D(0), lo - width_adjustment), hi + width_adjustment
                score = upper - lower + D(10) * max(D(0), lower - sold, sold - upper)
                for scope in ['overall', 'branch/'+branch, f'fold/{fold}', f'branch/{branch}/fold/{fold}', 'stockout/'+str(int(stockout))]:
                    key = population, scope, variant
                    if key not in stats:
                        stats[key] = dict(n=0, below=0, above=0, raw_crossings=0, width=D(0), score=D(0))
                    total = stats[key]
                    total['n'] += 1
                    total['below'] += sold < lower
                    total['above'] += sold > upper
                    total['raw_crossings'] += crossing
                    total['width'] += upper - lower
                    total['score'] += score
        fit = provenance['populations'][population]['fits']
        expected_fits = {(str(b), f) for b in (1, 2, 3) for f in range(1, 6)}
        need(len(fit) == 15 and {(r['branch_id'], r['fold']) for r in fit} == expected_fits, 'Missing fit provenance')
        for entry in fit:
            first = start + timedelta(days=28*(entry['fold']-1))
            need(entry['train_end'] < first.isoformat() == entry['test_start']
                 and entry['test_end'] == (first+timedelta(days=27)).isoformat()
                 and entry['test_observations'] == 336, 'Fit window or test count differs')
    need(len(rows) == 10080 and len(margins) == len(all_margins) and len(summaries) == len(stats), 'Unexpected archived rows')
    groups = len(stats)
    for r in margins:
        key = r['population'], int(r['fold']), r['branch'], r['meal']
        value, n, rank = all_margins.pop(key)
        need(int(r['previous_fold']) == key[1]-1 and n == int(r['n']) and rank == int(r['rank'])
             and close(r['margin'], value), 'Margin or calibration rank differs')
    for r in summaries:
        total = stats.pop((r['population'], r['scope'], r['variant']))
        n = total['n']
        covered = n - total['below'] - total['above']
        need(all(int(r[k]) == total[k] for k in ('n','below','above','raw_crossings'))
             and int(r['covered']) == covered and close(r['coverage'], D(covered)/n)
             and close(r['mean_width'], total['width']/n) and close(r['mean_interval_score'], total['score']/n),
             'Published interval metrics differ')
    need(not all_margins and not stats, 'Published results incomplete')
    return dict(observed_targets=len(rows), evaluated_targets=matched, margins=len(margins), metric_groups=groups,
                fits_with_strict_earlier_dates=30, checked_against_sales=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--results', type=Path, default=STUDY/'results')
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.results), indent=2))
    except (ArithmeticError, KeyError, OSError, ValueError) as error:
        parser.exit(1, f'Verification failed: {error}\n')
