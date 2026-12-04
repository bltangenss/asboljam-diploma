"""Check the archived aggregates against local prediction rows and the frozen observed sales."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import sys
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation, localcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.prepare_stuttgart_external import CACHE, PRODUCTS, RAW_SHA, TARGET_SHA
from scripts.run_stuttgart_external import EXPECTED_RUNTIME, read_targets
from scripts.run_stuttgart_intervals import DIRECTORY, FUNCTIONS, LOCAL, PROTOCOL, PROTOCOL_COMMIT, PROTOCOL_SHA

FIRST, LAST = date(2015, 6, 7), date(2015, 8, 1)
FIELDS = ('date', 'product_id', 'actual', 'raw_p10', 'raw_p50', 'raw_p90', 'raw_crossing',
          'p10', 'p50', 'p90', 'empirical_p10', 'empirical_p50', 'empirical_p90')


def independent_groups(data, observed):
    """Reconstruct ranks from previous observed sales, corrections and all scores using decimal arithmetic."""
    reader = csv.DictReader(io.StringIO(data.decode('utf8')))
    if tuple(reader.fieldnames or ()) != FIELDS:
        raise ValueError('Unexpected or duplicated matrix columns')
    groups = {}
    with localcontext() as ctx:
        ctx.prec = 48
        for index in range(56*7):
            row = next(reader, None)
            day = FIRST + timedelta(days=index//7)
            product = PRODUCTS[index%7]
            if row is None or row['date'] != day.isoformat() or row['product_id'] != product:
                raise ValueError('Missing, repeated or misaligned target/product')
            if row['actual'] != str(observed[day][product]):
                raise ValueError('Observed target differs from the original extract')
            try:
                q = {key:Decimal(row[key]) for key in FIELDS if key not in ('date','product_id')}
                if None in row or any(not value.is_finite() for value in q.values()):
                    raise ValueError('Nonfinite or extra matrix data')
                raw = [q['raw_'+k] for k in ('p10','p50','p90')]
                triplet = [q[k] for k in ('p10','p50','p90')]
                crossing = int(raw[0]>raw[1] or raw[1]>raw[2])
                if row['raw_crossing'] != str(crossing) or triplet != sorted(max(Decimal(0), x) for x in raw):
                    raise ValueError('Recorded raw crossing or quantile correction differs')
                history = sorted(observed[day-timedelta(days=k)][product] for k in range(1,29))
                ranks = [history[k-1] for k in (3,14,26)]
                if [q[k] for k in ('empirical_p10','empirical_p50','empirical_p90')] != ranks:
                    raise ValueError('Comparator uses incorrect past observations or ranks')
            except (TypeError, InvalidOperation) as error:
                raise ValueError('Invalid matrix value') from error
            start_of_week = FIRST+timedelta(days=7*(index//49))
            for key in ('overall','product/'+product,'week/'+start_of_week.isoformat()):
                acc = groups.setdefault(key, {})
                for label, lower, upper, crossed in [('hgb',triplet[0],triplet[2],crossing),
                                                     ('empirical_28',Decimal(ranks[0]),Decimal(ranks[2]),0)]:
                    vals = acc.setdefault(label, dict(n=0,covered=0,below=0,above=0,raw_crossings=0,
                                                      width=Decimal(0),score=Decimal(0)))
                    actual = q['actual']
                    distance = lower-actual if actual<lower else actual-upper if actual>upper else 0
                    vals['n'] += 1
                    vals['covered'] += lower<=actual<=upper
                    vals['below'] += actual<lower
                    vals['above'] += actual>upper
                    vals['width'] += upper-lower
                    vals['score'] += upper-lower+10*distance
                    vals['raw_crossings'] += crossed
        if next(reader, None) is not None:
            raise ValueError('Extra target/product rows')
        for acc in groups.values():
            for vals in acc.values():
                n = vals['n']
                cov = Decimal(vals['covered'])/n
                vals.update(coverage=cov,coverage_gap_pp=100*(cov-Decimal('0.8')),
                            raw_crossing_rate=Decimal(vals['raw_crossings'])/n,
                            mean_width=vals.pop('width')/n, mean_interval_score=vals.pop('score')/n)
            acc['mean_score_difference_hgb_minus_empirical'] = (acc['hgb']['mean_interval_score']
                                                                - acc['empirical_28']['mean_interval_score'])
    return groups


def compare(expected, reported):
    if isinstance(expected, dict):
        if not isinstance(reported, dict) or expected.keys() != reported.keys():
            raise ValueError('Mismatch in aggregate groups or dimensions')
        for key in expected:
            compare(expected[key], reported[key])
    elif isinstance(expected, Decimal):
        if type(reported) not in (int,float) or not math.isclose(float(expected),reported,rel_tol=2e-12,abs_tol=1e-10):
            raise ValueError('Aggregate differs from the independent decimal recomputation')
    elif type(expected) is not type(reported) or expected != reported:
        raise ValueError('Incorrect aggregate count')


def verify(result, data, observed):
    protocol_hash = hashlib.sha256(PROTOCOL.read_text(encoding='utf8').encode()).hexdigest()
    meta = dict(study='stuttgart-intervals-20261204',protocol_commit=PROTOCOL_COMMIT,protocol_sha256=PROTOCOL_SHA,
        dataset_doi='10.17632/xv5kp6mxv7.1',original_sha256=RAW_SHA,targets_sha256=TARGET_SHA,
        matrix_sha256=hashlib.sha256(data).hexdigest(),engine_functions_sha256=FUNCTIONS,runtime=EXPECTED_RUNTIME,
        products=list(PRODUCTS),history_start='2015-01-01',first_target=FIRST.isoformat(),last_target=LAST.isoformat(),
        refits=56,fitted_estimators=224,first_training_rows=903,last_training_rows=1288,seed=42,threads=1,
        nominal_coverage=0.8,interval_score_alpha=0.2,quantities='observed portions sold')
    execution = result.get('execution_platform')
    if (not isinstance(execution,dict) or set(execution)!={'system','machine'}
            or any(not isinstance(v,str) or not v.strip() for v in execution.values())):
        raise ValueError('Missing execution platform')
    if protocol_hash!=PROTOCOL_SHA or {key:value for key,value in result.items() if key not in ('groups','execution_platform')}!=meta:
        raise ValueError('Published provenance, matrix digest, calendar or estimation protocol differ')
    compare(independent_groups(data, observed), result.get('groups'))


def check_first_product_forecast(data, observed):
    from apps.api.engine import forecast

    branch = 'external-stuttgart'
    history_start = date(2015,1,1)
    origin = FIRST-timedelta(days=1)
    prior_dates = (history_start+timedelta(days=i) for i in range((FIRST-history_start).days))
    input_rows = [dict(date=day.isoformat(),branch_id=branch,meal_id=product,units_sold=observed[day][product])
                  for day in prior_dates for product in PRODUCTS]
    first = {row['product_id']:row for row in csv.DictReader(io.StringIO(data.decode('utf8'))) if row['date']==FIRST.isoformat()}
    product_run = forecast(input_rows,branch,origin.isoformat(),'hist_gradient_boosting')
    predictions = product_run['predictions']
    if (len(input_rows)!=1099 or product_run['target_date']!=FIRST.isoformat()
            or [r['meal_id'] for r in predictions]!=list(PRODUCTS) or set(first)!=set(PRODUCTS)
            or product_run['metadata']['final_fit_start']!='2015-01-29'
            or product_run['metadata']['final_fit_end']!=origin.isoformat()):
        raise ValueError('Production entry point used a different meal set or training calendar')
    for row in predictions:
        stored = first[row['meal_id']]
        if any(row[q]!=float(stored[q]) for q in ('p10','p50','p90')):
            raise ValueError('Study quantiles differ from production entry point')
    expected_rate = sum(int(r['raw_crossing']) for r in first.values())/len(first)
    if product_run['metadata']['prediction_raw_crossing_rate']!=expected_rate:
        raise ValueError('Production entry point reported a different first-day raw crossing rate')
    return dict(input_rows=len(input_rows),history_through=origin.isoformat(),target=FIRST.isoformat(),
                exact_matching_quantiles=21,raw_crossing_count=sum(int(r['raw_crossing']) for r in first.values()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--matrix',type=Path, default=LOCAL/'daily_intervals.csv')
    parser.add_argument('--targets',type=Path, default=CACHE/'targets.csv')
    parser.add_argument('--results',type=Path, default=DIRECTORY/'results.json')
    parser.add_argument('--product-first-day',action='store_true',
                        help='Additionally fit the normal production forecast entry point for the first day')
    args = parser.parse_args()
    matrix, observed = args.matrix.read_bytes(), read_targets(args.targets)
    verify(json.loads(args.results.read_bytes()),matrix,observed)
    print('Verified 392 paired targets, two methods and all 16 groups from past sales, raw forecasts and aggregates.')
    if args.product_first_day:
        print(json.dumps(check_first_product_forecast(matrix,observed)))


if __name__ == '__main__':
    main()
