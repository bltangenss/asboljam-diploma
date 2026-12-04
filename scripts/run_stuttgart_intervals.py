"""Reproduce the preregistered uncertainty study on public restaurant sales in Stuttgart."""
from __future__ import annotations

import argparse
import ast
import csv
import hashlib
import importlib.metadata
import io
import json
import math
import platform
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.prepare_stuttgart_external import CACHE, PRODUCTS, RAW_SHA, TARGET_SHA
from scripts.run_stuttgart_external import EXPECTED_RUNTIME, TRAIN_START, days_between, read_targets


START, END = date(2015, 6, 7), date(2015, 8, 1)
DAY = timedelta(days=1)
DIRECTORY = ROOT / 'artifacts/research/stuttgart-intervals-20261204'
LOCAL = ROOT / '.cache/stuttgart-intervals-20261204'
PROTOCOL = DIRECTORY / 'PREREGISTRATION_RU.md'
PROTOCOL_SHA = '6b41239850bbc9774d42eb2155e84b06a24ac27a950891a2cb342278d95d5c0a'
PROTOCOL_COMMIT = 'f382c52d4e86c62c99122dd5a655ac7d386c204b'
FUNCTIONS = {
    '_features': '301b651bd895cfa3b0246d7c4a5fd673b1fc2e75111942b3f3553e7ca4320e9b',
    '_fit_hgb': '3e26009f804b8fc835ee39efb3ccd0f9ba828fbccce1f090db1911ed198d632d',
    '_fit_boosting': '7c691cf40b48a1d491dc1e720c7f95b636ab8627daf46ff13aa9d3fb6089794d',
    '_boost_predictions': '1656f99e6be138e6e2ba921c667e5954b105e35df1ff05e60c8117daa4eda233',
}
QUANTILES = ('p10', 'p50', 'p90')
FIELDS = ('date', 'product_id', 'actual', 'raw_p10', 'raw_p50', 'raw_p90', 'raw_crossing',
          *QUANTILES, 'empirical_p10', 'empirical_p50', 'empirical_p90')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_protocol(commit):
    content = PROTOCOL.read_text(encoding='utf8').encode('utf8')
    if not PROTOCOL_COMMIT or commit != PROTOCOL_COMMIT or sha(content) != PROTOCOL_SHA:
        raise ValueError('Published preregistration commit and file hash required')
    source = (ROOT/'apps/api/engine.py').read_text(encoding='utf8')
    hashes = {item.name: sha(ast.get_source_segment(source, item).encode('utf8'))
              for item in ast.parse(source).body if isinstance(item, ast.FunctionDef) and item.name in FUNCTIONS}
    if hashes != FUNCTIONS:
        raise ValueError('The production functions differ from preregistration')
    runtime = {'python': platform.python_version(), **{
        package: importlib.metadata.version(package) for package in EXPECTED_RUNTIME if package != 'python'}}
    if runtime != EXPECTED_RUNTIME:
        raise ValueError(f'Use the preregistered versions: {EXPECTED_RUNTIME}, found {runtime}')
    return runtime


def empirical28(values):
    if len(values) != 28:
        raise ValueError('Expected exactly 28 preceding observations')
    ordered = sorted(values)
    return ordered[2], ordered[13], ordered[25]


def forecast_prefix(history, target, *, fit=None):
    import numpy as np
    from threadpoolctl import threadpool_limits
    from apps.api.engine import SEED, _boost_predictions, _features, _fit_boosting

    dates = list(days_between(TRAIN_START, target - DAY))
    if SEED != 42 or len(dates) < 29 or [day for day, _ in history] != dates:
        raise ValueError('Expected an uninterrupted past prefix through T-1 and registered seed')
    if any(set(values) != set(PRODUCTS) or any(type(n) is not int or n < 0 for n in values.values())
           for _, values in history):
        raise ValueError('Expected observations for all seven products on each history date')
    x, y, future, empirical = [], [], [], []
    for category, product in enumerate(PRODUCTS):
        units = np.array([values[product] for _, values in history], dtype=float)
        for i in range(28, len(units)):
            x.append(_features(units[:i], dates[i], category))
            y.append(units[i])
        future.append(_features(units, target, category))
        empirical.append(empirical28(units[-28:]))
    future = np.asarray(future)
    with threadpool_limits(limits=1):
        estimators = (fit or _fit_boosting)(np.asarray(x), np.asarray(y), point_only=False)
        _, corrected, crossing = _boost_predictions(estimators, future)
        raw = np.column_stack([model.predict(future) for model in estimators[1:]])
    if (raw.shape != (7, 3) or not np.isfinite(raw).all()
            or not np.array_equal(crossing, np.any(np.diff(raw, axis=1) < 0, axis=1))
            or not np.array_equal(corrected, np.sort(np.maximum(raw, 0), axis=1))):
        raise ValueError('Raw and production-corrected quantiles disagree')
    rows = {}
    for i, product in enumerate(PRODUCTS):
        rows[product] = {**{'raw_'+q: float(raw[i, j]) for j, q in enumerate(QUANTILES)},
                         'raw_crossing': int(crossing[i]),
                         **{q: float(corrected[i, j]) for j, q in enumerate(QUANTILES)},
                         **{'empirical_'+q: int(empirical[i][j]) for j, q in enumerate(QUANTILES)}}
    return rows


def predict_at(observed, target, predict=forecast_prefix):
    return predict([(day, observed[day]) for day in days_between(TRAIN_START, target-DAY)], target)


def evaluate(observed, predict=forecast_prefix):
    result = []
    for target in days_between(START, END):
        predictions = predict_at(observed, target, predict)
        for product in PRODUCTS:
            result.append(dict(date=target.isoformat(), product_id=product, actual=observed[target][product],
                               **predictions[product]))
    return result


def group_metrics(rows, prefix):
    widths, scores = [], []
    below = above = crossings = 0
    for row in rows:
        lower, upper, actual = row[prefix+'p10'], row[prefix+'p90'], row['actual']
        width = upper-lower
        widths.append(width)
        scores.append(width + 10 * max(lower-actual, 0) + 10 * max(actual-upper, 0))
        below += actual < lower
        above += actual > upper
        crossings += 0 if prefix else row['raw_crossing']
    n = len(rows)
    covered = n-below-above
    return dict(n=n, covered=covered, below=below, above=above, coverage=covered/n,
                coverage_gap_pp=100*(covered/n-0.8), raw_crossings=crossings, raw_crossing_rate=crossings/n,
                mean_width=math.fsum(widths)/n, mean_interval_score=math.fsum(scores)/n)


def summarize(rows):
    expected = [(day.isoformat(), product) for day in days_between(START, END) for product in PRODUCTS]
    if [(row['date'], row['product_id']) for row in rows] != expected:
        raise ValueError('Missing, duplicated or reordered paired cases')
    groups = [('overall', rows)]
    groups.extend(('product/'+p, [row for row in rows if row['product_id'] == p]) for p in PRODUCTS)
    for week in range(8):
        first = START + week*7*DAY
        groups.append(('week/'+first.isoformat(), [row for row in rows if first.isoformat() <= row['date']
                                                   <= (first+6*DAY).isoformat()]))
    output = {}
    for label, batch in groups:
        hgb, empirical = group_metrics(batch, ''), group_metrics(batch, 'empirical_')
        output[label] = dict(hgb=hgb, empirical_28=empirical,
            mean_score_difference_hgb_minus_empirical=hgb['mean_interval_score']-empirical['mean_interval_score'])
    return output


def matrix_bytes(rows):
    stream = io.StringIO(newline='')
    writer = csv.DictWriter(stream, fieldnames=FIELDS, lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    return stream.getvalue().encode('utf8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol-commit', required=True)
    parser.add_argument('--targets', type=Path, default=CACHE/'targets.csv')
    parser.add_argument('--output-dir', type=Path, default=LOCAL)
    args = parser.parse_args()
    runtime = check_protocol(args.protocol_commit)
    rows = evaluate(read_targets(args.targets))
    data = matrix_bytes(rows)
    report = dict(study='stuttgart-intervals-20261204', protocol_commit=PROTOCOL_COMMIT, protocol_sha256=PROTOCOL_SHA,
        dataset_doi='10.17632/xv5kp6mxv7.1', original_sha256=RAW_SHA, targets_sha256=TARGET_SHA,
        matrix_sha256=sha(data), engine_functions_sha256=FUNCTIONS, runtime=runtime,
        execution_platform={'system':platform.system(),'machine':platform.machine()}, seed=42, threads=1,
        products=PRODUCTS, history_start=TRAIN_START.isoformat(), first_target=START.isoformat(), last_target=END.isoformat(),
        refits=56, fitted_estimators=224, first_training_rows=903, last_training_rows=1288,
        nominal_coverage=0.8, interval_score_alpha=0.2, quantities='observed portions sold', groups=summarize(rows))
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir/'daily_intervals.csv').write_bytes(data)
    (args.output_dir/'results.json').write_bytes((json.dumps(report, indent=2, allow_nan=False)+'\n').encode('utf8'))
    print(json.dumps(report['groups']['overall']))


if __name__ == '__main__':
    main()
