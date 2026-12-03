"""Audit frozen observations and research metrics independently; optionally refit two days from raw sales."""
import argparse
from collections import defaultdict
import csv
from datetime import date, timedelta
from decimal import Decimal
import gzip
import hashlib
import io
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STUDY = ROOT / 'artifacts/research/direct-lag-ablation-20261204'
DESIGN_DIGEST = '38a8586f2c18b383961ce5cb755913b7a5b9a66ec124155419a02eea633c4feb'
VARIANTS = ('full', 'without_lag_1', 'without_lag_7', 'without_both')
REMOVE = ((), (3,), (4,), (3, 4))
TOLERANCE = Decimal('0.00000000051')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def input_panel(design):
    source = (ROOT / design['source']).read_bytes()
    require(sha(source) == design['source_sha256'], 'source hash mismatch')
    actual = {}
    for row in csv.DictReader(io.StringIO(source.decode('utf-8-sig'))):
        key = row['branch_id'], row['meal_id'], date.fromisoformat(row['date'])
        require(key not in actual and row['data_origin'] == 'SYNTHETIC', 'unexpected source duplicate or origin')
        actual[key] = (int(row['units_sold']), row['stockout_flag'])
    return actual


def check_metric(value, reference, field):
    if reference is None:
        require(value == '', 'expected undefined ' + field)
    else:
        number = Decimal(value)
        require(number.is_finite() and abs(number-reference) <= TOLERANCE, 'metric mismatch: ' + field)


def audit(folder, *, refit=False):
    design_bytes = (STUDY/'PRE_REGISTERED.json').read_bytes()
    require(sha(design_bytes) == DESIGN_DIGEST, 'preregistered protocol changed')
    design = json.loads(design_bytes)
    actual = input_panel(design)
    old = ROOT / design['baseline_bundle']
    baseline_doc = (old/'protocol.json').read_bytes()
    require(sha(baseline_doc) == design['baseline_protocol_sha256'], 'baseline protocol mismatch')
    baseline = json.loads(baseline_doc)
    old_points = gzip.decompress((old/'paired_points.csv.gz').read_bytes())
    require(sha(old_points) == design['baseline_points_uncompressed_sha256'], 'baseline matrix hash')
    frozen = {(r['branch_id'],r['meal_id'],date.fromisoformat(r['target_date'])):r for r in
              csv.DictReader(io.StringIO(old_points.decode('utf-8')))}
    provenance = json.loads((folder/'provenance.json').read_bytes())
    require(provenance['design_sha256'] == DESIGN_DIGEST and provenance['source_sha256'] == design['source_sha256']
            and provenance['baseline_sha256'] == sha(old_points) and provenance['runtime'] == baseline['runtime']
            and provenance['daily_fits'] == design['expected_new_fits'] == 1008, 'wrong provenance')
    files = {name:(folder/name).read_bytes() for name in ('paired_points.csv.gz', 'summary.csv')}
    require(provenance['outputs'] == {k:sha(v) for k,v in files.items()}, 'output hash mismatch')
    raw = gzip.decompress(files['paired_points.csv.gz'])
    require(sha(raw) == provenance['uncompressed_points_sha256'], 'point matrix hash mismatch')
    dates = {date.fromisoformat(end)-timedelta(days=offset): f'2025-Q{q}' for q,end in enumerate(design['quarter_ends'], 1)
             for offset in range(design['target_days_per_quarter'])}
    expected = {(b,m,d) for b in design['branches'] for m in design['meal_ids_per_branch'] for d in dates}
    points = {}
    # Each independent accumulator is [count, observed, under sum, over sum, below count, equal count, above count].
    stats = defaultdict(lambda:[0, 0, Decimal(0), Decimal(0), 0, 0, 0])
    for row in csv.DictReader(io.StringIO(raw.decode('utf-8'))):
        b, m, day = row['branch_id'],row['meal_id'],date.fromisoformat(row['target_date'])
        key = b,m,day
        require(key in expected and key not in points and row['quarter'] == dates[day], 'case coverage or quarter mismatch')
        source_units, flag = actual[key]
        require(row['units_sold'] == str(source_units) == frozen[key]['units_sold']
                and row['reported_stockout'] == flag == frozen[key]['reported_stockout']
                and row['full'] == frozen[key]['hgb_168'], 'frozen observations or full point mismatch')
        predictions = {v:Decimal(row[v]) for v in VARIANTS}
        points[key] = predictions
        for variant, point in predictions.items():
            require(point.is_finite() and point >= 0, 'invalid point value')
            for scope, group in [('all','all'), ('quarter',dates[day]), ('meal_id',m)]:
                s = stats[scope,group,variant]
                s[0] += 1
                s[1] += source_units
                s[2] += max(source_units-point, 0)
                s[3] += max(point-source_units, 0)
                s[4] += int(point < source_units)
                s[5] += int(point == source_units)
                s[6] += int(point > source_units)
    require(set(points) == expected == set(frozen) and len(points) == 4032, 'incomplete paired set')
    require(stats['all','all','full'][1] == design['expected_observed_portions'], 'denominator mismatch')
    wape = {k:(100*(s[2]+s[3])/s[1] if s[1] else None) for k,s in stats.items()}
    visited = set()
    for row in csv.DictReader(io.StringIO(files['summary.csv'].decode('utf-8'))):
        group = (row['scope'],row['group_id'])
        variant = row['variant']
        k = (*group,variant)
        require(k in stats and k not in visited, 'unexpected summary key')
        visited.add(k)
        n, y, under, over, below, equal, above = stats[k]
        require([int(row[f]) for f in ('cases','actual_units','below','equal','above')] ==
                [n,y,below,equal,above], 'summary counts mismatch')
        interaction = None
        if y and variant == 'without_both':
            f,l1,l7,both = [wape[*group,v] for v in VARIANTS]
            interaction = both-l1-l7+f
        for field, target in [('wape_pct',wape[k]), ('delta_wape_pp',wape[k]-wape[*group,'full'] if y else None),
                              ('mae_units',(over+under)/n), ('bias_units',(over-under)/n), ('interaction_wape_pp',interaction)]:
            check_metric(row[field], target, field)
    require(visited == set(stats), 'missing summary row')
    spot = {('1','2025-03-04'), ('3','2025-12-31')}
    logged = provenance['full_model_spot_checks']
    require(len(logged) == len(spot) and {(s['branch_id'],s['target_date']) for s in logged} == spot
            and all(0 <= s['max_absolute_difference'] <= 1e-12 for s in logged), 'baseline parity evidence')
    report = dict(status='passed', cases=len(points), observed_portions=stats['all','all','full'][1], summary_rows=len(visited),
                  metric_cells=len(visited)*5, uncompressed_points_sha256=sha(raw))
    if refit:
        report['independent_refits'] = independent_refits(actual, points, baseline, spot)
    return report


def independent_refits(actual, points, baseline, spot):
    # Build each matrix directly from scoped dates of raw observations; do not call the production feature helper.
    for env in ('OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','BLIS_NUM_THREADS'):
        os.environ[env] = '1'
    import numpy as np
    from sklearn.ensemble import HistGradientBoostingRegressor
    from threadpoolctl import threadpool_limits
    checks = []
    with threadpool_limits(limits=1):
        for branch, iso in sorted(spot):
            target = date.fromisoformat(iso)
            labels = sorted({m for b,m,d in points if b == branch and d == target})
            training, y, tomorrow = [], [], []
            for category, meal in enumerate(labels):
                past = np.asarray([actual[branch,meal,target-timedelta(days=i)][0] for i in range(168,0,-1)], dtype=float)
                for i in range(28,169):
                    day = target-timedelta(days=168-i)
                    week, month = past[i-7:i], past[i-28:i]
                    values = [category, day.weekday(), day.month, past[i-1], past[i-7], past[i-14], past[i-28],
                              week.mean(), month.mean(), week.std(), month.std()]
                    if i == 168:
                        tomorrow.append(values)
                    else:
                        training.append(values)
                        y.append(past[i])
            for variant, hide in zip(VARIANTS,REMOVE,strict=True):
                model = HistGradientBoostingRegressor(**baseline['hgb_parameters'])
                model.fit(np.delete(training,hide,axis=1), np.asarray(y))
                predicted = np.maximum(0,model.predict(np.delete(tomorrow,hide,axis=1)))
                max_difference = max(abs(float(points[branch,m,target][variant])-v) for m,v in zip(labels,predicted,strict=True))
                require(max_difference <= 1e-12, f'independent refit mismatch {branch}/{iso}/{variant}')
                checks.append(dict(branch_id=branch,target_date=iso,variant=variant,max_absolute_difference=float(max_difference)))
    return checks


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('--refit', action='store_true', help='independently rebuild all four models at two preregistered dates')
    parser.add_argument('--report', type=Path, help='optionally create a new verification JSON')
    args = parser.parse_args()
    report = json.dumps(audit(args.bundle,refit=args.refit), indent=2)+'\n'
    if args.report:
        with args.report.open('x',encoding='utf-8',newline='\n') as handle:
            handle.write(report)
    print(report, end='')
