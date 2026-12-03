"""Independent, stdlib-only check; does not import the evaluation implementation."""
import csv
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
from pathlib import Path

import argparse

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--bundle', type=Path, required=True)
parser.add_argument('--predictions', type=Path, help='Original forecast CSV; required only for replay bundles')
parser.add_argument('--compare-fresh', type=Path, help='Optional independently fitted bundle on overlapping dates')
parser.add_argument('--sales', type=Path, default=ROOT/'data/raw/daily_sales.csv')
parser.add_argument('--report', type=Path, required=True)
args = parser.parse_args()
if not __debug__:
    raise RuntimeError('run the independent audit without -O; assertions must remain enabled')
if args.report.exists():
    raise ValueError('report already exists; previous audit is preserved')
FULL = args.bundle
prediction_path = args.predictions or FULL/'forecast_predictions.csv'
FRESH = args.compare_fresh


def read(path):
    with path.open(encoding='utf-8-sig', newline='') as handle:
        return list(csv.DictReader(handle))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def key(row):
    return row['branch_id'], row['meal_id'], row['date']


def q(value):
    return int(Decimal(str(value)).to_integral_value(rounding=ROUND_HALF_UP))


def quantities(models):
    hgb = models['hist_gradient_boosting']
    return {'seasonal_naive_7': q(models['seasonal_naive_7']['point']),
            'rolling_mean_28': q(models['rolling_mean_28']['point']),
            'hgb_point': q(hgb['point']), **{'hgb_' + p: q(hgb[p]) for p in ('p10', 'p50', 'p90')}}


provenance = json.loads((FULL / 'provenance.json').read_text(encoding='utf-8'))
for name, expected in provenance['outputs'].items():
    assert Path(name).name == name, 'output hash keys must be filenames'
    assert digest(FULL / name) == expected, name
assert digest(args.sales) == provenance['sales_sha256']
expected_prediction_hash = (provenance['prior_or_fresh_forecasting'].get('source_hashes', {}).get('predictions.csv')
                            or provenance['outputs']['forecast_predictions.csv'])
assert digest(prediction_path) == expected_prediction_hash
prior_rows = [r for r in read(prediction_path) if r['variant'] == 'full']
groups = defaultdict(dict)
for row in prior_rows:
    assert row['model'] not in groups[key(row)]
    groups[key(row)][row['model']] = row
plans = {k: quantities(v) for k, v in groups.items()}
actual = {k: int(Decimal(v['rolling_mean_28']['actual'])) for k, v in groups.items()}
folds = {k: int(v['rolling_mean_28']['fold']) for k, v in groups.items()}
audit = {key(r): r for r in read(args.sales)}
scenarios = {s['name']: (Decimal(s['overage_kzt']), Decimal(s['underage_kzt'])) for s in provenance['scenarios']}

selection_rows = read(FULL / 'policy_selections.csv')
selection = {(r['scenario'], r['branch_id'], int(r['fold'])): r for r in selection_rows}
priority = ['rolling_mean_28', 'seasonal_naive_7', 'hgb_point', 'hgb_p50', 'hgb_p10', 'hgb_p90']
for (scenario, branch, fold), row in selection.items():
    past = [k for k in groups if k[0] == branch and folds[k] < fold]
    overage, underage = scenarios[scenario]
    losses = {p: sum(overage * max(plans[k][p] - actual[k], 0)
                    + underage * max(actual[k] - plans[k][p], 0) for k in past) for p in priority}
    assert row['selected_policy'] == (min(priority, key=lambda p: losses[p]) if past else 'rolling_mean_28')
    assert int(row['prior_cases']) == len(past)
    assert row['selection_end'] == max((k[2] for k in past), default='')
    assert not row['selection_end'] or row['selection_end'] < row['test_start']

rows = read(FULL / 'decisions.csv')
seen = set()
aggregates = defaultdict(lambda: [0, 0, 0, 0, Decimal(0)])
for scenario in scenarios:
    for policy in priority + ['past_only_selector']:
        for cohort in ('all_observed_sales', 'no_reported_stockout', 'reported_stockout'):
            aggregates[(scenario, policy, cohort)]  # Empty cohorts remain explicit.
for r in rows:
    k = key(r)
    identity = r['scenario'], k, r['policy']
    assert identity not in seen
    seen.add(identity)
    y, planned = int(r['observed_sales']), int(r['planned'])
    assert y == actual[k] == int(Decimal(audit[k]['units_sold']))
    assert int(r['fold']) == folds[k] > 1
    assert r['reported_stockout'] == str(audit[k]['stockout_flag'] == '1')
    source = (selection[(r['scenario'], k[0], folds[k])]['selected_policy']
              if r['policy'] == 'past_only_selector' else r['policy'])
    assert r['source_policy'] == source and planned == plans[k][source]
    over, under = max(planned-y, 0), max(y-planned, 0)
    assert (int(r['over_observed']), int(r['under_observed']), int(r['absolute_error'])) == (over, under, over+under)
    co, cu = scenarios[r['scenario']]
    loss = co*over + cu*under
    assert Decimal(r['scenario_loss_kzt']) == loss
    assert r['latent_loss_upper_bound_kzt'] == ''
    if r['reported_stockout'] == 'True':
        assert Decimal(r['latent_loss_lower_bound_kzt']) == cu*under
    else:
        assert r['latent_loss_lower_bound_kzt'] == ''
    for cohort in ('all_observed_sales', 'reported_stockout' if r['reported_stockout'] == 'True' else 'no_reported_stockout'):
        value = aggregates[(r['scenario'], r['policy'], cohort)]
        for i, addition in enumerate((1, y, over, under, loss)):
            value[i] += addition
expected = {(s, k, p) for s in scenarios for k in groups if folds[k] > 1
            for p in priority + ['past_only_selector']}
assert seen == expected

summary = read(FULL / 'summary.csv')
assert len(summary) == len(aggregates)
assert {(r['scenario'], r['policy'], r['cohort']) for r in summary} == set(aggregates)
for r in summary:
    n, y, over, under, loss = aggregates[(r['scenario'], r['policy'], r['cohort'])]
    assert (int(r['n_cases']), int(r['observed_sales']), int(r['over_observed_portions']), int(r['under_observed_portions'])) == (n, y, over, under)
    assert Decimal(r['scenario_loss_kzt']) == loss
    assert (abs(float(r['mae']) - (over+under)/n) < 1e-12) if n else r['mae'] == ''
    assert (abs(float(r['wape']) - (over+under)/y) < 1e-12) if y else r['wape'] == ''
    assert r['measured_enterprise_savings_kzt'] == ''
interval_rows = read(FULL / 'paired_intervals.csv')
for r in interval_rows:
    n, _, _, _, loss = aggregates[(r['scenario'], r['policy'], r['cohort'])]
    base = aggregates[(r['scenario'], 'rolling_mean_28', r['cohort'])]
    assert n == base[0] == int(r['n_cases'])
    if n:
        assert abs(float(r['delta_kzt_per_case']) - float((base[-1]-loss)/n)) < 1e-9
        assert float(r['ci95_low']) <= float(r['ci95_high'])
    else:
        assert r['delta_kzt_per_case'] == r['ci95_low'] == r['ci95_high'] == ''
    assert r['causal_savings'] == 'False'

diagnostics = read(FULL / 'forecast_diagnostics.csv')
for r in diagnostics:
    sample = [v[r['model']] for k, v in groups.items() if folds[k] > 1]
    assert len(sample) == int(r['n_cases'])
    if r['model'] == 'hist_gradient_boosting':
        coverage = sum(float(p['p10']) <= float(p['actual']) <= float(p['p90']) for p in sample)/len(sample)
        assert float(r['nominal_coverage']) == .8
        assert abs(float(r['empirical_coverage']) - coverage) < 1e-12
    else:
        assert r['nominal_coverage'] == r['empirical_coverage'] == ''

reference = {(key(r), r['model']): r for r in prior_rows}
fresh = read(FRESH / 'forecast_predictions.csv') if FRESH else []
compared, maximum = 0, 0.
for r in fresh:
    old = reference[(key(r), r['model'])]
    for field in ('actual', 'point', 'p10', 'p50', 'p90'):
        if r[field] == '':
            assert old[field] == ''
        else:
            delta = abs(float(r[field])-float(old[field]))
            maximum = max(maximum, delta)
            assert delta < 1e-10, (key(r), r['model'], field, delta)
            compared += 1
    assert r['raw_crossing'] == old['raw_crossing']

result = dict(status='PASS', script_sha256=digest(Path(__file__)),
    audit_imports_evaluation_implementation=False,
    checked_decision_rows=len(rows), checked_summary_rows=len(summary),
    checked_past_only_selection_events=len(selection_rows),
    checked_interval_point_estimates=len(interval_rows), interval_resampling_independently_repeated=False,
    fresh_forecast_rows_compared=len(fresh), fresh_numeric_fields_compared=compared,
    maximum_fresh_vs_prior_absolute_difference=maximum if fresh else None,
    original_bundle_provenance_sha256=digest(FULL/'provenance.json'),
    limitations=['Numerical equivalence is not proof of real business validity.',
                 'Bootstrap percentile limits are not independently recomputed in this audit.'])
args.report.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
print(json.dumps(result, indent=2))
print('\nHGB diagnostics:', next(r for r in diagnostics if r['model']=='hist_gradient_boosting'))
for scenario in scenarios:
    for cohort in ('all_observed_sales', 'no_reported_stockout', 'reported_stockout'):
        base = aggregates[(scenario, 'rolling_mean_28', cohort)]
        selector = aggregates[(scenario, 'past_only_selector', cohort)]
        print(scenario, cohort, 'relative_loss_reduction_pct', round(float((base[-1]-selector[-1])/base[-1]*100), 4) if base[-1] else None)
