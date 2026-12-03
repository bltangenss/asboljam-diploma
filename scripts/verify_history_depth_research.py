"""Independently audit paired dates, source facts, baselines and every reported statistic."""
import argparse
import ast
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
import sys

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'data/raw/daily_sales.csv'
PIN = '88f1264c92ec6789a27831b8eb83af556740e20f384c32e13c8114fe9d19b5b1'
DEPTHS = (84, 112, 168)
HGB = 'hist_gradient_boosting'
MODELS = ('seasonal_naive_7', 'rolling_mean_28', HGB)
BRANCHES = {'1', '2', '3'}
DISHES = set(map(str, range(1,13)))
QUARTERS = [date(2025,3,31), date(2025,6,30), date(2025,9,30), date(2025,12,31)]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def worker_check(source, points, protocol):
    for key in ('OMP_NUM_THREADS','MKL_NUM_THREADS','OPENBLAS_NUM_THREADS','BLIS_NUM_THREADS'):
        os.environ[key] = '1'
    sys.path.insert(0, str(ROOT))
    from threadpoolctl import threadpool_limits
    from apps.api.engine import _versions
    from apps.worker.calculation_process import calculate_snapshot

    require(protocol['runtime'] == _versions(), 'worker parity check requires the recorded runtime')
    src = (ROOT/'apps/api/engine.py').read_text(encoding='utf-8')
    lines = src.splitlines(keepends=True)
    helpers = {node.name:sha(''.join(lines[node.lineno-1:node.end_lineno]).encode())
               for node in ast.parse(src).body if isinstance(node, ast.FunctionDef)
               and node.name in {'_features','_fit_hgb','_fit_boosting'}}
    require(protocol['engine_function_sha256']==helpers, 'worker parity check requires the recorded engine functions')
    checks = []
    # Cover all three data ranges and branches; include quarter boundaries and a final calendar day.
    sample = [('1', '2025-03-31', 84), ('2', '2025-06-03', 112),
              ('3', '2025-09-30', 168), ('1', '2025-12-31', 168)]
    with threadpool_limits(limits=1):
        for branch, iso, depth in sample:
            target = date.fromisoformat(iso)
            rows = [dict(branch_id=b,meal_id=meal,date=day.isoformat(),units_sold=units,data_origin='SYNTHETIC')
                    for (b,meal,day),(units,flag) in source.items()
                    if b==branch and target-timedelta(days=depth) <= day < target]
            require(len(rows)==depth*len(DISHES), 'worker snapshot coverage')
            maximum = 0
            for model in MODELS:
                payload = dict(branch_id=branch, origin=(target-timedelta(days=1)).isoformat(), model=model)
                actual = calculate_snapshot(payload, {'sales':rows}, 'forecast')
                require({r['meal_id'] for r in actual['predictions']}==DISHES and
                        actual['model']==model and actual['target_date']==iso, 'worker result scope')
                column = f'hgb_{depth}' if model==HGB else model
                for item in actual['predictions']:
                    stored = float(points[branch,item['meal_id'],target][column])
                    difference = abs(item['point_forecast']-stored)
                    require(difference <= 1e-12, f'worker prediction mismatch: {branch}/{iso}/{depth}/{model}')
                    maximum = max(maximum, difference)
            checks.append(dict(branch_id=branch, target_date=iso, history_days=depth,
                               model_meal_points=len(DISHES)*len(MODELS), maximum_absolute_difference=maximum))
    return checks


def audit(folder, with_worker):
    protocol = json.loads((folder/'protocol.json').read_bytes())
    require(sha(SOURCE.read_bytes()) == PIN == protocol['source_sha256'], 'source hash')
    require(protocol['data_origin']=='SYNTHETIC' and protocol['target']=='observed units_sold', 'target/origin')
    require(protocol['source']=='data/raw/daily_sales.csv' and protocol['history_days']==list(DEPTHS)
            and set(protocol['branches'])==BRANCHES and protocol['days_per_target_window']==28
            and protocol['quarter_ends']==[d.isoformat() for d in QUARTERS]
            and protocol['hgb_seed']==42 and protocol['threads']==1 and protocol['feature_warmup_days']==28
            and protocol['models']==list(MODELS) and protocol['audit_after_forecasting']==['stockout_flag'],
            'research protocol')
    require(protocol['meals_by_branch']=={b:sorted(DISHES) for b in BRANCHES}, 'meal support')
    require(protocol['features']==['meal_category','day_of_week','month','lag_1','lag_7','lag_14','lag_28',
                                  'rolling_mean_7','rolling_mean_28','rolling_std_7','rolling_std_28'], 'feature allowlist')
    required_params = dict(learning_rate=.08, max_iter=70, max_leaf_nodes=15, min_samples_leaf=15,
                           random_state=42, early_stopping=False, loss='squared_error', categorical_features=[0,1,2])
    require(all(protocol['hgb_parameters'].get(k)==v for k,v in required_params.items()), 'point training settings')
    for name in ('paired_points.csv.gz', 'summary.csv'):
        require(protocol['outputs'][name] == sha((folder/name).read_bytes()), f'output hash: {name}')
    raw_points = gzip.decompress((folder/'paired_points.csv.gz').read_bytes())
    require(sha(raw_points)==protocol['uncompressed_points_sha256'], 'uncompressed prediction hash')

    source = {}
    with SOURCE.open(encoding='utf-8-sig', newline='') as file:
        for row in csv.DictReader(file):
            key = row['branch_id'], row['meal_id'], date.fromisoformat(row['date'])
            require(row['data_origin']=='SYNTHETIC' and key not in source, 'source provenance or duplicate')
            source[key] = int(row['units_sold']), int(row['stockout_flag'])
    require(len(source)==3*12*731, 'canonical panel size')
    source_days = {day for b,m,day in source}
    require((min(source_days).isoformat(),max(source_days).isoformat(),len(source_days)) ==
            (protocol['source_first_day'],protocol['source_last_day'],731), 'canonical calendar')
    require(all((b,m,day) in source for b in BRANCHES for m in DISHES for day in source_days),
            'continuous coverage per meal and branch')
    dates = {end-timedelta(days=lag):f'2025-Q{i}' for i,end in enumerate(QUARTERS,1) for lag in range(28)}
    expected = {(b,m,d) for b in BRANCHES for m in DISHES for d in dates}
    # Each accumulator holds case count, actual units, absolute error and signed error.
    accumulated = defaultdict(lambda:[0,0,Decimal(0),Decimal(0)])
    points = {}
    for row in csv.DictReader(io.StringIO(raw_points.decode('utf-8'))):
        b, m, day = row['branch_id'], row['meal_id'], date.fromisoformat(row['target_date'])
        key = b,m,day
        require(key in expected and key not in points and row['quarter']==dates[day], 'unpaired or repeated point')
        points[key] = row
        actual, flag = source[key]
        require((int(row['units_sold']),int(row['reported_stockout']))==(actual,flag), 'actual or stockout flag')
        baseline7 = source[b,m,day-timedelta(days=7)][0]
        mean28 = sum(source[b,m,day-timedelta(days=d)][0] for d in range(1,29)) / 28
        require(Decimal(row['seasonal_naive_7'])==baseline7 and float(row['rolling_mean_28'])==mean28,
                'strict-past baseline')
        for depth in DEPTHS:
            for model in MODELS:
                value = Decimal(row[f'hgb_{depth}' if model==HGB else model])
                require(value.is_finite() and value >= 0, 'invalid point value')
                error = value - actual
                for scope,group in [('all','all'),('branch',b),('quarter',dates[day]),
                                    ('branch_quarter',b+'/'+dates[day]),('reported_stockout',str(flag))]:
                    store = accumulated[scope,group,model,depth]
                    store[0] += 1
                    store[1] += actual
                    store[2] += abs(error)
                    store[3] += error
    require(set(points)==expected and len(points)==protocol['cases']==4032, 'complete common test coverage')
    require(protocol['daily_hgb_fits']==len(BRANCHES)*len(dates)*len(DEPTHS), 'expected daily refit count')
    checked = set()
    with (folder/'summary.csv').open(encoding='utf-8',newline='') as file:
        for row in csv.DictReader(file):
            key = row['scope'],row['group_id'],row['model'],int(row['history_days'])
            require(key in accumulated and key not in checked, 'unknown or duplicate aggregate')
            checked.add(key)
            n, actual, absolute, signed = accumulated[key]
            require((n,actual)==(int(row['cases']),int(row['actual_units'])), 'group denominator')
            for field, reference in [('mae_units',absolute/n),('bias_units',signed/n),
                                     ('wape_pct',absolute*100/actual if actual else None)]:
                observed = Decimal(row[field]) if row[field] else None
                valid = observed is None if reference is None else (
                    observed is not None and abs(observed-reference) <= Decimal('0.00000000051'))
                require(valid, f'metric mismatch: {key}/{field}')
    require(checked==set(accumulated), 'missing aggregate')
    result = dict(status='passed', unique_branch_meal_targets=len(points), summary_rows=len(checked),
                  verified_metric_cells=3*len(checked), prediction_matrix_sha256=sha(raw_points),
                  source_rows=len(source), daily_hgb_fits_by_design=protocol['daily_hgb_fits'])
    if with_worker:
        result['worker_parity'] = worker_check(source, points, protocol)
    return result


if __name__=='__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('bundle', type=Path)
    cli.add_argument('--worker-check', action='store_true', help='retrain the worker on four frozen historical samples')
    cli.add_argument('--report', type=Path, help='also create a new verification JSON file')
    args = cli.parse_args()
    report = json.dumps(audit(args.bundle,args.worker_check), indent=2, allow_nan=False)+'\n'
    if args.report:
        with args.report.open('x', encoding='utf-8', newline='\n') as handle:
            handle.write(report)
    print(report,end='')
