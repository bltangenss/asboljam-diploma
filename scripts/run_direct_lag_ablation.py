"""Run the preregistered 2x2 direct-lag experiment on exact historical sales and frozen forecast cases."""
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

ROOT = Path(__file__).resolve().parents[1]
if __name__ == '__main__':
    sys.path.insert(0, str(ROOT))
    for variable in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'BLIS_NUM_THREADS'):
        os.environ[variable] = '1'

import numpy as np
from threadpoolctl import threadpool_limits
from scripts import run_history_depth_research as history

DESIGN = ROOT / 'artifacts/research/direct-lag-ablation-20261204/PRE_REGISTERED.json'
PARITY = {('1', '2025-03-04'), ('3', '2025-12-31')}


def frozen_inputs(design):
    folder = ROOT / design['baseline_bundle']
    if history.digest(folder / 'protocol.json') != design['baseline_protocol_sha256']:
        raise ValueError('Unexpected baseline protocol')
    baseline = json.loads((folder / 'protocol.json').read_bytes())
    raw = gzip.decompress((folder / 'paired_points.csv.gz').read_bytes())
    if hashlib.sha256(raw).hexdigest() != design['baseline_points_uncompressed_sha256']:
        raise ValueError('Unexpected frozen point matrix')
    if baseline['runtime'] != history.engine._versions() or baseline['features'] != design['features']:
        raise ValueError('Full point parity requires the preregistered runtime and features')
    code = {fn.__name__: hashlib.sha256(inspect.getsource(fn).encode()).hexdigest() for fn in
            (history.engine._features, history.engine._fit_hgb, history.engine._fit_boosting)}
    if code != baseline['engine_function_sha256'] or baseline['source_sha256'] != design['source_sha256']:
        raise ValueError('Historical feature, fit code or data pin changed')
    frozen = {}
    for row in csv.DictReader(io.StringIO(raw.decode('utf-8'))):
        key = row['branch_id'], row['meal_id'], row['target_date']
        if key in frozen:
            raise ValueError('Duplicate baseline case')
        frozen[key] = row
    return frozen, baseline


def daily_matrix(panel, target, design):
    """Same meal-major order, 28-day warmup and strict past window in each factorial cell."""
    _, dates, counts, features = panel
    index = (target - dates[0]).days
    depth = design['history_days']
    if not depth <= index < len(dates):
        raise ValueError('Insufficient prior history')
    start = index - depth + design['warmup_days']
    x = features[:, start:index, :].reshape(-1, features.shape[2])
    y = counts[:, start:index].reshape(-1)
    return x, y, features[:, index, :]


def predict(matrix, design, variant, params):
    x, y, target = matrix
    features = design['features']
    removed = set(design['removed_columns'][variant])
    keep = [i for i, name in enumerate(features) if name not in removed]
    if features != history.engine.FEATURES or not removed <= {'lag_1', 'lag_7'} or keep[:3] != [0, 1, 2]:
        raise ValueError('Unexpected feature design or categorical column positions')
    model, = history.engine._fit_boosting(x[:, keep], y, point_only=True)
    if model.get_params(deep=False) != params:
        raise ValueError('HGB settings diverged from frozen full model')
    result = np.maximum(model.predict(target[:, keep]), 0)
    if not np.isfinite(result).all():
        raise ValueError('Invalid point prediction')
    return result


def summarize(rows, variants):
    grouped = defaultdict(list)
    for row in rows:
        for key in [('all', 'all'), ('quarter', row['quarter']), ('meal_id', row['meal_id'])]:
            grouped[key].append(row)
    summary = []
    for (scope, group), cases in sorted(grouped.items()):
        n, total = len(cases), sum(row['units_sold'] for row in cases)
        metrics = {}
        for v in variants:
            errors = [float(c[v]) - c['units_sold'] for c in cases]
            absolute = math.fsum(map(abs, errors))
            metrics[v] = dict(wape=100 * absolute / total if total else None,
                              mae=absolute / n, bias=math.fsum(errors) / n,
                              below=sum(e < 0 for e in errors), equal=sum(e == 0 for e in errors),
                              above=sum(e > 0 for e in errors))
        interaction = (metrics['without_both']['wape'] - metrics['without_lag_1']['wape']
                       - metrics['without_lag_7']['wape'] + metrics['full']['wape']) if total else None
        for v, result in metrics.items():
            def formatted(value):
                return '' if value is None else f'{value:.9f}'
            summary.append(dict(scope=scope, group_id=group, variant=v, cases=n, actual_units=total,
                wape_pct=formatted(result['wape']), delta_wape_pp=formatted(result['wape']-metrics['full']['wape'] if total else None),
                mae_units=formatted(result['mae']), bias_units=formatted(result['bias']), below=result['below'],
                equal=result['equal'], above=result['above'], interaction_wape_pp=formatted(interaction) if v=='without_both' else ''))
    return summary


def run(output):
    if output.exists():
        raise ValueError('Use a new output directory')
    design = json.loads(DESIGN.read_bytes())
    frozen, previous = frozen_inputs(design)
    sales, audit = history.load_inputs()
    variants = list(design['removed_columns'])
    new_variants = [v for v in variants if v != 'full']
    cases, checks = [], []
    for branch in design['branches']:
        panel = history.prepare_branch(sales[branch])
        meals, dates, counts, _ = panel
        if set(meals) != set(design['meal_ids_per_branch']):
            raise ValueError('Unexpected meal panel')
        for quarter, iso_end in enumerate(design['quarter_ends'], 1):
            end = date.fromisoformat(iso_end)
            for offset in reversed(range(design['target_days_per_quarter'])):
                target = end - timedelta(days=offset)
                iso = target.isoformat()
                matrix = daily_matrix(panel, target, design)
                predictions = {v: predict(matrix, design, v, previous['hgb_parameters']) for v in new_variants}
                if (branch, iso) in PARITY:
                    full = predict(matrix, design, 'full', previous['hgb_parameters'])
                    maximum = max(abs(float(value) - float(frozen[branch, meal, iso]['hgb_168']))
                                  for meal, value in zip(meals, full, strict=True))
                    if maximum > 1e-12:
                        raise ValueError('Full model no longer reproduces frozen points')
                    checks.append({'branch_id':branch, 'target_date':iso, 'max_absolute_difference':maximum})
                for i, meal in enumerate(meals):
                    ref = frozen.pop((branch, meal, iso))
                    units = int(counts[i, (target - dates[0]).days])
                    if (units != int(ref['units_sold']) or audit[branch, meal, target] != int(ref['reported_stockout'])
                            or ref['quarter'] != f'2025-Q{quarter}'):
                        raise ValueError('Date, observed sales or audit status differs from the frozen case')
                    cases.append(dict(branch_id=branch, meal_id=meal, target_date=iso, quarter=ref['quarter'],
                        units_sold=units, reported_stockout=ref['reported_stockout'], full=ref['hgb_168'],
                        **{v: float(values[i]) for v, values in predictions.items()}))
            print(f'Finished branch {branch} quarter {quarter}', flush=True)
    if frozen or len(cases) != design['expected_cases'] or sum(c['units_sold'] for c in cases) != design['expected_observed_portions']:
        raise ValueError('Incomplete paired coverage')
    raw = history.write_csv(cases)
    output.mkdir(parents=True, exist_ok=False)
    with (output/'paired_points.csv.gz').open('wb') as file:
        with gzip.GzipFile(fileobj=file, filename='', mode='wb', mtime=0, compresslevel=9) as stream:
            stream.write(raw)
    (output/'summary.csv').write_bytes(history.write_csv(summarize(cases, variants)))
    provenance = dict(design_sha256=history.digest(DESIGN), runtime=previous['runtime'],
        baseline_sha256=design['baseline_points_uncompressed_sha256'], source_sha256=design['source_sha256'],
        daily_fits=len(cases)//len(design['meal_ids_per_branch'])*len(new_variants),
        full_model_spot_checks=checks, uncompressed_points_sha256=hashlib.sha256(raw).hexdigest(),
        outputs={f: history.digest(output/f) for f in ('paired_points.csv.gz','summary.csv')})
    (output/'provenance.json').write_bytes((json.dumps(provenance, indent=2)+'\n').encode())


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--output', type=Path, required=True, help='new directory for computed evidence')
    with threadpool_limits(limits=1):
        run(cli.parse_args().output)
