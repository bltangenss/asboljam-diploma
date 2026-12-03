"""Evaluate planning decisions under explicit asymmetric costs, without business claims.

Fresh mode computes frozen-fit rolling temporal tests using the existing engine.
Reuse mode validates an existing research bundle instead of refitting old models.
Both modes read only SYNTHETIC operational sales; no oracle is opened. Stockout
flags are joined AFTER forecasting and used only for audit/evaluation strata.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import csv
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import platform
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
from threadpoolctl import threadpool_limits
from apps.api import engine
from apps.api.decision_evaluation import (ADAPTIVE_POLICY, POLICIES, CostScenario,
    DecisionCase, measured_portions, money_text, number, portions, prequential_decisions, validate_cases)


SCENARIOS = (
    CostScenario('overage_9_to_1', '900', '100'),
    CostScenario('overage_3_to_1', '750', '250'),
    CostScenario('balanced', '500', '500'),
    CostScenario('underage_3_to_1', '250', '750'),
    CostScenario('underage_9_to_1', '100', '900'),
)
COHORTS = ('all_observed_sales', 'no_reported_stockout', 'reported_stockout')


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read_csv(path):
    with Path(path).open(encoding='utf-8-sig', newline='') as handle:
        return list(csv.DictReader(handle))


def dump_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')


def dump_csv(path, rows):
    with Path(path).open('w', encoding='utf-8-sig', newline='') as handle:
        if rows:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader(); writer.writerows(rows)


def load_sales(path):
    source = read_csv(path)
    if not source or any(row.get('data_origin') != 'SYNTHETIC' for row in source):
        raise ValueError('decision research requires exclusively explicit SYNTHETIC rows')
    audit = {}
    for row in source:
        key = row['branch_id'], row['meal_id'], row['date']
        if key in audit:
            raise ValueError('duplicate sales target')
        if date.fromisoformat(row['date']).isoformat() != row['date']:
            raise ValueError('sales date must be ISO')
        if row.get('stockout_flag') not in ('0', '1'):
            raise ValueError('stockout status must be explicit 0/1; missing is unknown')
        audit[key] = (measured_portions(row['units_sold']), row['stockout_flag'] == '1')
    # Audit-only fields and generator/oracle parameters never reach the model.
    model_sales = [{k: row[k] for k in ('branch_id', 'meal_id', 'date', 'units_sold', 'data_origin')} for row in source]
    return model_sales, audit


def compute_predictions(sales, origin, folds=5, window=28, branches=None):
    if type(folds) is not int or folds < 2 or type(window) is not int or window < 7:
        raise ValueError('use at least two windows of at least seven days')
    end = date.fromisoformat(origin)
    branches = branches or sorted({r['branch_id'] for r in sales})
    available = {r['branch_id'] for r in sales}
    if not branches or set(branches) - available or len(set(branches)) != len(branches):
        raise ValueError('requested branches must exist and be unique')
    windows = [dict(fold=i + 1,
        test_start=(end - timedelta(days=(folds-i)*window-1)).isoformat(),
        test_end=(end - timedelta(days=(folds-i-1)*window)).isoformat(),
        fit_frozen_after=(end - timedelta(days=(folds-i)*window)).isoformat()) for i in range(folds)]
    predictions, fits = [], []
    for branch in branches:
        for period in windows:
            start, stop = date.fromisoformat(period['test_start']), date.fromisoformat(period['test_end'])
            history = engine._normalize_sales(sales, branch, stop)
            series = engine._series(history, stop)
            train_x, train_y, test_x, targets, identities, train_dates = [], [], [], [], [], []
            naive, rolling = [], []
            for category, (meal, (days, values)) in enumerate(sorted(series.items())):
                if (start-days[0]).days < 56:
                    raise ValueError('each meal needs at least 56 days before the first test')
                for index in range(28, len(days)):
                    day = days[index]
                    features = engine._features(values[:index], day, category)
                    if day < start:
                        train_x.append(features); train_y.append(values[index]); train_dates.append(day)
                    else:
                        test_x.append(features); targets.append(values[index]); identities.append((day.isoformat(), meal))
                        naive.append(values[index-7]); rolling.append(float(np.mean(values[index-28:index])))
            if len(targets) != window*len(series) or max(train_dates) >= start:
                raise ValueError('incomplete or contaminated temporal test')
            with threadpool_limits(limits=1):
                fitted = engine._fit_boosting(np.asarray(train_x), np.asarray(train_y))
                point, quantiles, crossing = engine._boost_predictions(fitted, np.asarray(test_x))
            fits.append(dict(branch_id=branch, **period, train_start=min(train_dates).isoformat(),
                train_end=max(train_dates).isoformat(), training_observations=len(train_y), test_observations=len(targets)))
            for model, values in zip(engine.HISTORY_MODELS, (naive, rolling, point)):
                for i, (target, meal) in enumerate(identities):
                    boosted = model == 'hist_gradient_boosting'
                    predictions.append(dict(branch_id=branch, fold=period['fold'], model=model, variant='full',
                        date=target, meal_id=meal, actual=float(targets[i]), point=float(values[i]),
                        p10=float(quantiles[i,0]) if boosted else None,
                        p50=float(quantiles[i,1]) if boosted else None,
                        p90=float(quantiles[i,2]) if boosted else None,
                        raw_crossing=bool(crossing[i]) if boosted else None))
    return predictions, dict(windows=windows, fits=fits, branches=branches,
        features=engine.FEATURES, runtime_versions=engine._versions(), model_seed=engine.SEED,
        evaluation='frozen fit per window; strict past lags; one-step observed-sales target')


def reuse_predictions(folder, manifest_path, sales_path):
    folder, manifest_path = Path(folder), Path(manifest_path)
    provenance = json.loads((folder/'provenance.json').read_text(encoding='utf-8'))
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    # The trusted prior manifest establishes byte identity, not business validity.
    checked = {}
    for filename in ('predictions.csv', 'provenance.json'):
        suffix = folder.name + '/' + filename
        entries = [digest for name, digest in manifest.items()
                   if name.replace('\\','/') == suffix or name.replace('\\','/').endswith('/'+suffix)]
        actual = sha(folder/filename)
        if len(entries) != 1 or actual != entries[0]:
            raise ValueError('cached research file differs from its manifest')
        checked[filename] = actual
    if (provenance.get('data_origin') != 'SYNTHETIC'
        or provenance.get('target') != 'observed units_sold'
        or provenance.get('input_files',{}).get('daily_sales.csv',{}).get('sha256') != sha(sales_path)
        or provenance.get('engine_sha256') != sha(ROOT/'apps/api/engine.py')):
        raise ValueError('cached research origin, target, input hash, or engine does not match')
    predictions = [r for r in read_csv(folder/'predictions.csv') if r.get('variant') == 'full']
    return predictions, dict(windows=provenance['windows'], source='verified_cached_predictions',
        source_hashes=checked, prior_manifest_sha256=sha(manifest_path),
        prior_runtime_versions=provenance['runtime_versions'], model_seed=provenance['model_seed'],
        prior_script_sha256=provenance['script_sha256'], features=provenance['features']['full'])


def build_cases(predictions, audit, windows):
    periods = {}
    for row in windows:
        fold = int(row['fold'])
        start, end = date.fromisoformat(row['test_start']), date.fromisoformat(row['test_end'])
        if fold in periods or start > end or date.fromisoformat(row['fit_frozen_after']) >= start:
            raise ValueError('invalid or overlapping temporal metadata')
        periods[fold] = (start.isoformat(), end.isoformat())
    grouped = defaultdict(dict)
    for row in predictions:
        model = row['model']; fold = int(row['fold'])
        if model not in engine.HISTORY_MODELS:
            raise ValueError('unexpected forecast model')
        key = str(row['branch_id']), str(row['meal_id']), row['date']
        if fold not in periods or not periods[fold][0] <= key[2] <= periods[fold][1]:
            raise ValueError('prediction is outside its declared test period')
        if key not in audit or measured_portions(row['actual']) != audit[key][0]:
            raise ValueError('prediction actual differs from operational observed sales')
        if model in grouped[(fold, key)]:
            raise ValueError('duplicate model target')
        grouped[(fold, key)][model] = row
    cases = []
    for (fold, key), models in sorted(grouped.items()):
        if set(models) != set(engine.HISTORY_MODELS):
            raise ValueError('all models must have the same test targets')
        hgb = models['hist_gradient_boosting']
        for model in engine.HISTORY_MODELS[:2]:
            if any(models[model].get(q) not in ('', None) for q in ('p10', 'p50', 'p90')):
                raise ValueError('baseline quantiles must remain null')
        raw = [number(hgb[q], q) for q in ('p10','p50','p90')]
        if raw != sorted(raw):
            raise ValueError('saved corrected quantiles are not ordered')
        plans = {p: portions(models[p]['point']) for p in engine.HISTORY_MODELS[:2]}
        plans.update(hgb_point=portions(hgb['point']), **{f'hgb_{q}':portions(hgb[q]) for q in ('p10','p50','p90')})
        cases.append(DecisionCase(*key, fold, *audit[key], plans))
    by_fold = validate_cases(cases)
    if set(by_fold) != set(periods):
        raise ValueError('a declared test fold is missing')
    # Every observed meal-day in the declared branch/period must be compared.
    branches = {c.branch_id for c in cases}
    expected = {(b,m,d) for b,m,d in audit if b in branches and any(start<=d<=end for start,end in periods.values())}
    actual = {(c.branch_id,c.meal_id,c.target_date) for c in cases}
    if expected != actual:
        raise ValueError('test coverage is incomplete; common missing targets are not silently dropped')
    return cases


def in_cohort(row, cohort):
    return (cohort == 'all_observed_sales'
        or cohort == 'reported_stockout' and row['reported_stockout']
        or cohort == 'no_reported_stockout' and not row['reported_stockout'])


def forecast_diagnostics(predictions):
    """Evaluate original, unrounded forecasts on the common scored folds only.

    Interval coverage is distinct from point accuracy and from decision costs.
    The raw crossing flag must survive correction; unknown is not a false flag.
    """
    groups = defaultdict(list)
    for row in predictions:
        if int(row['fold']) > 1:
            groups[row['model']].append(row)
    result = []
    for model, rows in sorted(groups.items()):
        actual = np.asarray([float(number(r['actual'], 'actual')) for r in rows])
        point = np.asarray([float(number(r['point'], 'point')) for r in rows])
        boosted = model == 'hist_gradient_boosting'
        coverage = width = crossing_rate = None
        if boosted:
            flags = []
            for row in rows:
                flag = row.get('raw_crossing')
                if type(flag) is bool:
                    flags.append(flag)
                elif type(flag) is str and flag in ('True', 'False'):
                    flags.append(flag == 'True')
                else:
                    raise ValueError('raw quantile crossing must be explicitly recorded')
            lower = np.asarray([float(number(r['p10'], 'p10')) for r in rows])
            upper = np.asarray([float(number(r['p90'], 'p90')) for r in rows])
            coverage = float(np.mean((lower <= actual) & (actual <= upper)))
            width = float(np.mean(upper - lower))
            crossing_rate = float(np.mean(flags))
        error = point - actual
        result.append(dict(model=model, n_cases=len(rows),
            test_start=min(r['date'] for r in rows), test_end=max(r['date'] for r in rows),
            mae=float(np.mean(np.abs(error))), rmse=float(np.sqrt(np.mean(error**2))),
            wape=float(np.sum(np.abs(error))/actual.sum()) if actual.sum() else None,
            nominal_coverage=.8 if boosted else None, empirical_coverage=coverage,
            mean_interval_width=width, raw_crossing_rate=crossing_rate,
            quantity_basis='original_unrounded_forecast', excludes_warmup=True))
    return result


def summary_rows(rows):
    groups = defaultdict(list)
    for row in rows:
        groups[(row['scenario'],row['policy'])].append(row)
    result = []
    for (scenario,policy), group in sorted(groups.items()):
        for cohort in COHORTS:
            sample = [r for r in group if in_cohort(r,cohort)]
            total = sum((Decimal(r['scenario_loss_kzt']) for r in sample),Decimal(0))
            sales = sum(r['observed_sales'] for r in sample)
            result.append(dict(scenario=scenario,policy=policy,cohort=cohort,n_cases=len(sample),
                observed_sales=sales,over_observed_portions=sum(r['over_observed'] for r in sample),
                under_observed_portions=sum(r['under_observed'] for r in sample),
                mae=sum(r['absolute_error'] for r in sample)/len(sample) if sample else None,
                wape=sum(r['absolute_error'] for r in sample)/sales if sales else None,
                scenario_loss_kzt=money_text(total),
                mean_scenario_loss_kzt=float(total/len(sample)) if sample else None,
                measured_enterprise_savings_kzt=None))
    return result


def paired_intervals(rows, replicates=1000, block=7, seed=42):
    """Paired circular date blocks, within each fold; all branches/meals together.

    Conditional exploratory uncertainty on saved predictions. This is neither
    uncertainty from refitting models nor a causal estimate of enterprise savings.
    """
    if replicates < 100 or block < 1:
        raise ValueError('bootstrap requires at least 100 replicates and a positive block size')
    dates = defaultdict(set)
    grouped = defaultdict(list)
    for row in rows:
        dates[row['fold']].add(row['date'])
        grouped[(row['scenario'],row['policy'])].append(row)
    ordered = [(fold,day) for fold,days in sorted(dates.items()) for day in sorted(days)]
    positions = {key:i for i,key in enumerate(ordered)}
    rng = np.random.default_rng(seed)
    blocks = []
    offset = 0
    for fold, days in sorted(dates.items()):
        count = len(days)
        if block > count:
            raise ValueError('bootstrap block cannot exceed a test window')
        starts = rng.integers(0,count,size=(replicates,int(np.ceil(count/block))))
        local = (starts[:,:,None]+np.arange(block)[None,None,:])%count
        blocks.append(local.reshape(replicates,-1)[:,:count]+offset)
        offset += count
    indices = np.concatenate(blocks,axis=1)
    vectors = {}
    for (scenario,policy), group in grouped.items():
        for cohort in COHORTS:
            losses = np.zeros(len(ordered)); counts = np.zeros(len(ordered),dtype=int)
            for row in group:
                if in_cohort(row,cohort):
                    j = positions[(row['fold'],row['date'])]
                    losses[j] += float(row['scenario_loss_kzt']);counts[j] += 1
            vectors[(scenario,policy,cohort)] = losses,counts
    output=[]
    for (scenario,policy,cohort),(losses,counts) in sorted(vectors.items()):
        if policy == 'rolling_mean_28':continue
        baseline,baseline_n = vectors[(scenario,'rolling_mean_28',cohort)]
        if not np.array_equal(counts,baseline_n):raise ValueError('unpaired policy comparison')
        sample_n=counts[indices].sum(axis=1);valid=sample_n>0
        diffs=baseline-losses
        values=diffs[indices].sum(axis=1)[valid]/sample_n[valid]
        bounds=np.quantile(values,[.025,.975]) if len(values) else (None,None)
        output.append(dict(scenario=scenario,policy=policy,baseline='rolling_mean_28',cohort=cohort,
            n_cases=int(counts.sum()),delta_kzt_per_case=float(diffs.sum()/counts.sum()) if counts.sum() else None,
            ci95_low=float(bounds[0]) if bounds[0] is not None else None,
            ci95_high=float(bounds[1]) if bounds[1] is not None else None,
            replicates=replicates,valid_replicates=len(values),block_days=block,seed=seed,
            sign='positive_means_lower_scenario_loss_than_baseline',
            causal_savings=False))
    return output


def run(sales_path, output, *, reuse=None, manifest=None, origin='2025-12-31', folds=5,
        window=28, branches=None, replicates=1000):
    output = Path(output)
    if output.exists():raise ValueError('output must be a new directory; existing research is preserved')
    sales,audit = load_sales(sales_path)
    if reuse:
        if not manifest:raise ValueError('reuse requires the prior manifest')
        if branches:raise ValueError('cached comparison uses the complete cached cohort')
        predictions,provenance = reuse_predictions(reuse,manifest,sales_path)
    else:
        predictions,provenance = compute_predictions(sales,origin,folds,window,branches)
    cases = build_cases(predictions,audit,provenance['windows'])
    rows,selections=[],[]
    for scenario in SCENARIOS:
        new_rows,new_selections=prequential_decisions(cases,scenario)
        rows.extend(new_rows);selections.extend(new_selections)
    summaries=summary_rows(rows)
    diagnostics=forecast_diagnostics(predictions)
    intervals=paired_intervals(rows,replicates)
    evidence=dict(data_origin='SYNTHETIC',mode='DECISION_REPLAY',
        created_at_utc=datetime.now(timezone.utc).isoformat(),forecast_target='observed units_sold',
        decisions_are_hypothetical=True,measured_enterprise_savings=False,
        model_training='REUSED_VERIFIED_PRIOR_RESULTS' if reuse else 'FRESH_TEMPORAL_FITS',
        sales_sha256=sha(sales_path),engine_sha256=sha(ROOT/'apps/api/engine.py'),
        script_sha256=sha(__file__),evaluation_module_sha256=sha(ROOT/'apps/api/decision_evaluation.py'),
        prior_or_fresh_forecasting=provenance,python_version=platform.python_version(),numpy_version=np.__version__,
        unique_targets=len(cases),warmup_targets=sum(c.fold==1 for c in cases),
        scored_unique_targets=sum(c.fold>1 for c in cases),
        scored_stockout_targets=sum(c.fold>1 and c.stockout for c in cases),
        decision_rows=len(rows),selection_events=len(selections),
        policy_candidates=list(POLICIES),adaptive_policy=ADAPTIVE_POLICY,
        rounding='whole_portions_half_up_before_comparison',
        scenarios=[dict(name=s.name,overage_kzt=money_text(s.overage_kzt),underage_kzt=money_text(s.underage_kzt),
            theoretical_quantile=float(s.quantile_level),cost_basis='EXPLICIT_HYPOTHETICAL_SCENARIO') for s in SCENARIOS],
        model_fields=['branch_id','meal_id','date','units_sold'],audit_only_fields=['stockout_flag'],
        forbidden_inputs_read=[],bootstrap=dict(seed=42,replicates=replicates,block_days=7,
            method='paired circular date blocks within fold; all meals/branches on each sampled date retained'),
        limitations=['no real business data or measured savings',
            'reported no-stockout is not proof of unconstrained demand',
            'over_observed portions are not measured waste; under_observed portions are not measured lost sales',
            'scenario costs are not historical ingredient prices or actual net profit',
            'censored lower bounds are per policy, not bounds on the difference between policies',
            'calibration fold is excluded from all compared policies; selector uses prior folds only',
            'one-step forecasts use prior observed sales; not a 28-day-ahead plan',
            'no recipe, inventory, capacity or purchasing feasibility enforced in this experiment',
            'intervals are exploratory, conditional on forecasts, with no multiple-comparison correction'])
    output.mkdir(parents=True,exist_ok=False)
    dump_csv(output/'decisions.csv',rows);dump_csv(output/'summary.csv',summaries)
    dump_csv(output/'policy_selections.csv',selections);dump_csv(output/'paired_intervals.csv',intervals)
    dump_csv(output/'forecast_diagnostics.csv',diagnostics)
    if not reuse:dump_csv(output/'forecast_predictions.csv',predictions)
    report=['# Predas: стоимость ошибок планирования','',
        '**SYNTHETIC. Сценарная оценка решений; не экономия предприятия.**','',
        f"Целей: {evidence['unique_targets']}; калибровка: {evidence['warmup_targets']}; честный общий тест: {evidence['scored_unique_targets']}.",
        f"Дней блюда с отмеченным stockout в тесте: {evidence['scored_stockout_targets']}.",
        'Исходный прогноз сохранён. Порции округлены half-up; выбор политики для окна сделан только по предыдущим окнам.','',
        '| Сценарий | Политика | N | Сценарная стоимость, KZT | MAE, порции |',
        '|---|---|---:|---:|---:|']
    for row in summaries:
        if row['cohort']=='all_observed_sales':
            report.append(f"| {row['scenario']} | {row['policy']} | {row['n_cases']} | {row['scenario_loss_kzt']} | {row['mae']:.4f} |")
    report += ['', '## Качество исходного прогноза', '',
        'Тот же тест без первого окна; прогнозы до округления порций. Интервал p10–p90 имеет номинальное покрытие 80%, а не «90% точности».', '',
        '| Модель | WAPE | Эмпирическое покрытие | Пересечения до исправления |',
        '|---|---:|---:|---:|']
    def percent(value):
        return '—' if value is None else f'{value:.2%}'
    for row in diagnostics:
        report.append(f"| {row['model']} | {percent(row['wape'])} | {percent(row['empirical_coverage'])} | {percent(row['raw_crossing_rate'])} |")
    report+=['','## Ограничения','']+['- '+t for t in evidence['limitations']]
    report+=['','## Воспроизводимость','',
        'provenance.json содержит хеши входов/кода, сведения об обучении и сценарные коэффициенты. summary.csv разделяет все наблюдения, дни без отмеченного stockout и дни stockout.',
        'paired_intervals.csv: положительная разность означает меньшую сценарную стоимость, чем rolling_mean_28. Это условный исследовательский интервал, а не доверительный интервал реальной экономии.',
        'Методологическое основание: https://arxiv.org/abs/0912.0902 — критерий оценки должен соответствовать решению.', '']
    (output/'REPORT_RU.md').write_text('\n'.join(report),encoding='utf-8')
    evidence['outputs'] = {p.name: sha(p) for p in sorted(output.iterdir()) if p.is_file()}
    dump_json(output/'provenance.json',evidence)
    return evidence


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--sales',type=Path,default=ROOT/'data/raw/daily_sales.csv')
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--reuse',type=Path);p.add_argument('--manifest',type=Path)
    p.add_argument('--origin',default='2025-12-31');p.add_argument('--folds',type=int,default=5)
    p.add_argument('--window',type=int,default=28);p.add_argument('--branch',action='append')
    p.add_argument('--bootstrap-replicates',type=int,default=1000)
    args=p.parse_args()
    result=run(args.sales,args.output,reuse=args.reuse,manifest=args.manifest,origin=args.origin,
        folds=args.folds,window=args.window,branches=args.branch,replicates=args.bootstrap_replicates)
    print(json.dumps({k:result[k] for k in ('data_origin','model_training','unique_targets','warmup_targets',
        'scored_unique_targets','scored_stockout_targets','decision_rows','selection_events')},indent=2))


if __name__=='__main__':main()
