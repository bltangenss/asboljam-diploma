"""Daily, point-only replays on one pinned SYNTHETIC dataset; no operational writes."""
import argparse
import csv
from collections import defaultdict
from datetime import date, timedelta
import gzip
import hashlib
import inspect
import io
import json
import math
import os
from pathlib import Path
import sys
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
if __name__ == '__main__':
    sys.path.insert(0, str(ROOT))
    for name in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'BLIS_NUM_THREADS'):
        os.environ[name] = '1'

import numpy as np
from threadpoolctl import threadpool_limits
from apps.api import engine


SALES = ROOT / 'data/raw/daily_sales.csv'
SOURCE_HASH = '88f1264c92ec6789a27831b8eb83af556740e20f384c32e13c8114fe9d19b5b1'
DEPTHS = (84, 112, 168)
QUARTER_ENDS = tuple(date(2025, month, day) for month, day in [(3, 31), (6, 30), (9, 30), (12, 31)])
MODELS = ('seasonal_naive_7', 'rolling_mean_28', 'hist_gradient_boosting')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_inputs():
    if digest(SALES) != SOURCE_HASH:
        raise ValueError('This protocol requires the original canonical SYNTHETIC CSV bytes.')
    sales, audit = defaultdict(dict), {}
    with SALES.open(encoding='utf-8-sig', newline='') as handle:
        for row in csv.DictReader(handle):
            key = row['branch_id'], row['meal_id'], date.fromisoformat(row['date'])
            quantity = int(row['units_sold'])
            if (row['data_origin'] != 'SYNTHETIC' or quantity < 0 or key in audit
                    or row['stockout_flag'] not in ('0', '1')):
                raise ValueError('Expected unique, observed SYNTHETIC sales with an explicit audit flag.')
            sales[key[0]][key[1:]] = quantity
            audit[key] = int(row['stockout_flag'])
    return sales, audit


def prepare_branch(sales):
    meals = sorted({meal for meal, day in sales})
    dates = sorted({day for meal, day in sales})
    if len(dates) != (dates[-1] - dates[0]).days + 1 or len(sales) != len(meals) * len(dates):
        raise ValueError('All requested dishes must have a complete daily panel.')
    counts = np.asarray([[sales[meal, day] for day in dates] for meal in meals], dtype=float)
    features = np.full((len(meals), len(dates), len(engine.FEATURES)), np.nan)
    for category, series in enumerate(counts):
        for index in range(28, len(dates)):
            features[category, index] = engine._features(series[index-28:index], dates[index], category)
    return meals, dates, counts, features


def predict(panel, target, depth, settings=None):
    meals, dates, counts, features = panel
    index = (target - dates[0]).days
    if not depth <= index < len(dates):
        raise ValueError('The target needs a complete preceding history and a recorded actual.')
    # Keep the worker's meal-major/date-minor order. The first 28 days form lags only.
    start = index - depth + 28
    x = features[:, start:index, :].reshape(-1, len(engine.FEATURES))
    y = counts[:, start:index].reshape(-1)
    estimator, = engine._fit_boosting(x, y, point_only=True)
    if settings is not None and not settings:
        settings.update(estimator.get_params(deep=False))
    return np.maximum(estimator.predict(features[:, index, :]), 0)


def pilot(sales):
    from apps.worker.calculation_process import calculate_snapshot
    branch = sorted(sales)[0]
    target = QUARTER_ENDS[0] - timedelta(days=27)
    panel = prepare_branch(sales[branch])
    measurements = []
    for depth in DEPTHS:
        started = perf_counter()
        fitted = predict(panel, target, depth)
        seconds = perf_counter() - started
        rows = [dict(branch_id=branch, meal_id=meal, date=day.isoformat(), units_sold=units,
                     data_origin='SYNTHETIC') for (meal, day), units in sales[branch].items()
                if target - timedelta(days=depth) <= day < target]
        snapshot = {'sales': rows}
        payload = dict(model=MODELS[2], branch_id=branch, origin=(target-timedelta(days=1)).isoformat())
        outcome = calculate_snapshot(payload, snapshot, 'forecast')
        expected = {row['meal_id']: row['point_forecast'] for row in outcome['predictions']}
        maximum = max(abs(expected[meal]-point) for meal, point in zip(panel[0], fitted, strict=True))
        if set(expected) != set(panel[0]) or maximum > 1e-12:
            raise ValueError(f'Point prediction differs from worker: depth={depth}, max={maximum}')
        measurements.append(dict(history_days=depth, target=target.isoformat(), branch_id=branch,
                                 meals=len(fitted), training_rows=len(fitted)*(depth-28),
                                 point_fit_seconds=round(seconds,4), worker_max_absolute_difference=maximum))
    print(json.dumps(measurements, indent=2))


def write_csv(rows):
    buffer = io.StringIO(newline='')
    writer = csv.DictWriter(buffer, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue().encode('utf-8')


def summarize(points):
    groups = defaultdict(list)
    for row in points:
        for group in [('all','all'), ('branch',row['branch_id']), ('quarter',row['quarter']),
                      ('branch_quarter',row['branch_id']+'/'+row['quarter']),
                      ('reported_stockout',str(row['reported_stockout']))]:
            groups[group].append(row)
    result = []
    for (scope, group), selected in sorted(groups.items()):
        actual = sum(row['units_sold'] for row in selected)
        for depth in DEPTHS:
            for model in MODELS:
                column = f'hgb_{depth}' if model == MODELS[2] else model
                errors = [row[column] - row['units_sold'] for row in selected]
                absolute = math.fsum(map(abs, errors))
                result.append(dict(scope=scope, group_id=group, model=model, history_days=depth, cases=len(errors),
                                   actual_units=actual, wape_pct=f'{absolute * 100 / actual:.9f}' if actual else '',
                                   mae_units=f'{absolute / len(errors):.9f}',
                                   bias_units=f'{math.fsum(errors) / len(errors):.9f}'))
    return result


def run(sales, audit, out):
    if out.exists():
        raise ValueError('Choose a new output directory to preserve any existing bundle.')
    points, settings = [], {}
    for branch in sorted(sales):
        panel = prepare_branch(sales[branch])
        meals, dates, counts, _ = panel
        for quarter, end in enumerate(QUARTER_ENDS, start=1):
            for offset in range(28):
                target = end - timedelta(days=27-offset)
                index = (target - dates[0]).days
                forecasts = {depth: predict(panel, target, depth, settings) for depth in DEPTHS}
                for category, meal in enumerate(meals):
                    series = counts[category]
                    row = dict(branch_id=branch, meal_id=meal, target_date=target.isoformat(), quarter=f'2025-Q{quarter}',
                               units_sold=int(series[index]), reported_stockout=audit[branch,meal,target],
                               seasonal_naive_7=int(series[index-7]),
                               rolling_mean_28=float(np.mean(series[index-28:index])))
                    row.update({f'hgb_{depth}':float(values[category]) for depth, values in forecasts.items()})
                    points.append(row)
            print(f'Finished branch {branch}, 2025-Q{quarter}', flush=True)
    out.mkdir(parents=True, exist_ok=False)
    point_bytes = write_csv(points)
    with (out/'paired_points.csv.gz').open('wb') as file:
        with gzip.GzipFile(fileobj=file, filename='', mode='wb', mtime=0, compresslevel=9) as compressed:
            compressed.write(point_bytes)
    (out/'summary.csv').write_bytes(write_csv(summarize(points)))
    provenance = dict(protocol='history-depth-daily-point-v1', source='data/raw/daily_sales.csv',
                      source_sha256=SOURCE_HASH, data_origin='SYNTHETIC',
                      source_first_day='2024-01-01', source_last_day='2025-12-31', branches=sorted(sales),
                      meals_by_branch={b:sorted({meal for meal,_ in data}) for b,data in sorted(sales.items())},
                      history_days=DEPTHS, quarter_ends=[d.isoformat() for d in QUARTER_ENDS],
                      days_per_target_window=28, cases=len(points), daily_hgb_fits=len(sales)*4*28*len(DEPTHS),
                      models=MODELS, target='observed units_sold', audit_after_forecasting=['stockout_flag'],
                      features=engine.FEATURES, feature_warmup_days=28, hgb_seed=engine.SEED, threads=1,
                      hgb_parameters=settings,
                      engine_function_sha256={fn.__name__:hashlib.sha256(inspect.getsource(fn).encode()).hexdigest()
                                              for fn in (engine._features, engine._fit_hgb, engine._fit_boosting)},
                      runtime=engine._versions(), uncompressed_points_sha256=hashlib.sha256(point_bytes).hexdigest(),
                      outputs={name:digest(out/name) for name in ('paired_points.csv.gz','summary.csv')})
    (out/'protocol.json').write_bytes((json.dumps(provenance, ensure_ascii=False, indent=2)+'\n').encode())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--pilot', action='store_true', help='time three fits and compare them with the actual worker')
    action.add_argument('--output-dir', type=Path, help='write a complete replay into a new directory')
    args = parser.parse_args()
    dataset, audit_flags = load_inputs()
    with threadpool_limits(limits=1):
        if args.pilot:
            pilot(dataset)
        else:
            run(dataset, audit_flags, args.output_dir)
