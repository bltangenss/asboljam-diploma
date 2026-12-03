"""Replay the frozen one-day HGB quantities against the tracked synthetic sales."""
import argparse
import csv
from datetime import date, timedelta
import hashlib
import io
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from apps.api.decision_evaluation import measured_portions, portions
from apps.api.portion_replay import HOLDOUT_DAYS, WEIGHTS, evaluate_cases


PROVENANCE = ROOT / 'artifacts/research/decision-cost-20261201/provenance.json'
SALES = ROOT / 'data/raw/daily_sales.csv'
PROJECTION = ROOT / 'artifacts/research/portion-adjustment-20261204/holdout_points.csv'
PROJECTION_SHA256 = '54fe9baeb6a99cc3d620d9f013306909c4b51d380a926afe93dfab032966ccc2'
FIELDS = ['fold', 'branch_id', 'meal_id', *(f'day_{i:02d}' for i in range(1,HOLDOUT_DAYS+1))]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def windows_and_hashes():
    provenance = json.loads(PROVENANCE.read_text(encoding='utf8'))
    prior = provenance['prior_or_fresh_forecasting']
    if provenance['data_origin'] != 'SYNTHETIC' or sha(SALES) != provenance['sales_sha256']:
        raise ValueError('Sales differ from the published synthetic experiment')
    windows = {}
    for w in prior['windows']:
        if w['fold'] == 1:
            continue  # Same initial calibration window excluded for every variant.
        start = date.fromisoformat(w['test_start'])
        dates = [(start+timedelta(days=i)).isoformat() for i in range(HOLDOUT_DAYS)]
        if dates[-1] != w['test_end'] or w['fit_frozen_after'] >= dates[0]:
            raise ValueError('Invalid test window')
        windows[w['fold']] = dates
    return windows, provenance['sales_sha256'], prior['source_hashes']['predictions.csv']


def archive_projection(path, windows, expected_sha):
    """Only a matrix with the original independently published digest can be extracted."""
    if sha(path) != expected_sha:
        raise ValueError('Prediction matrix differs from the archived experiment')
    groups = {}
    with path.open(encoding='utf-8-sig',newline='') as f:
        for row in csv.DictReader(f):
            fold = int(row['fold'])
            if row['model'] != 'hist_gradient_boosting' or row['variant'] != 'full' or fold not in windows:
                continue
            key = (fold, row['branch_id'], row['meal_id'])
            values = groups.setdefault(key,{})
            if row['date'] in values or row['date'] not in windows[fold]:
                raise ValueError('Duplicate or out-of-window prediction')
            values[row['date']] = portions(row['point'])
    out = io.StringIO(newline='')
    writer = csv.writer(out,lineterminator='\n')
    writer.writerow(FIELDS)
    for (fold,branch,meal),values in sorted(groups.items()):
        writer.writerow([fold,branch,meal,*(values[d] for d in windows[fold])])
    return out.getvalue()


def audit(path, windows):
    by_date = {d:fold for fold,days in windows.items() for d in days}
    if len(by_date) != sum(map(len, windows.values())):
        raise ValueError('Overlapping folds')
    facts = {}
    with SALES.open(encoding='utf-8-sig',newline='') as f:
        for row in csv.DictReader(f):
            if row['date'] not in by_date:
                continue
            key = (row['branch_id'],row['meal_id'],row['date'])
            if key in facts or row['data_origin'] != 'SYNTHETIC' or row['stockout_flag'] not in ('0','1'):
                raise ValueError('Wrong origin, duplicate or unverified audit flag')
            facts[key] = (measured_portions(row['units_sold']), int(row['stockout_flag']))
    groups = {fold:[] for fold in windows}
    with path.open(encoding='utf-8-sig',newline='') as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != FIELDS:
            raise ValueError('Unexpected projection schema')
        for row in reader:
            fold = int(row['fold'])
            if None in row or fold not in windows:
                raise ValueError('Malformed projection record')
            for field,day in zip(FIELDS[3:], windows[fold], strict=True):
                key = (row['branch_id'],row['meal_id'],day)
                if key not in facts:
                    raise ValueError('Duplicate or unmatched prediction')
                observed,flag = facts.pop(key)
                groups[fold].append([measured_portions(row[field]),observed,flag])
    if facts:
        raise ValueError('Forecast and observation keys differ')
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify-archive',type=Path,help='Optional SHA-verified complete predictions.csv')
    parser.add_argument('--write-projection',type=Path,help='Extract to a new CSV; requires --verify-archive')
    args = parser.parse_args()
    windows,sales_sha,matrix_sha = windows_and_hashes()
    if args.write_projection and not args.verify_archive:
        parser.error('--write-projection requires --verify-archive')
    path = args.write_projection or PROJECTION
    if args.verify_archive:
        expected = archive_projection(args.verify_archive,windows,matrix_sha)
        if args.write_projection:
            path.parent.mkdir(parents=True,exist_ok=True)
            with path.open('x', encoding='utf8',newline='') as stream:
                stream.write(expected)
        elif expected != path.read_text(encoding='utf8'):
            raise ValueError('Checked-in projection differs from the archived matrix')
    if sha(path) != PROJECTION_SHA256:
        raise ValueError('Projection differs from the published frozen points')
    folds = audit(path,windows)
    scores = []
    for fold,rows in [*folds.items(),('all',[row for fold_rows in folds.values() for row in fold_rows])]:
        for delta in (-3,0,3):
            for under,over in WEIGHTS:
                scores.append(dict(fold=fold, delta=delta, underage_weight=under, overage_weight=over,
                                   cohorts=evaluate_cases(rows,delta,under,over)))
    print(json.dumps(dict(origin='SYNTHETIC',target='observed_units_sold',method='fixed_holdout_portion_offset_v1',
                          sales_sha256=sales_sha,original_matrix_sha256=matrix_sha,projection_sha256=sha(path),
                          windows=windows,scores=scores), ensure_ascii=False))


if __name__ == '__main__':
    main()
