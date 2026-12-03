"""Check how the fixed Stuttgart comparison changes when any whole test week is omitted."""
import argparse
import csv
from datetime import date, timedelta
from decimal import Decimal
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.verify_stuttgart_external import CACHE, METHODS, STUDY, verify


def score(rows):
    actual = sum(int(row['actual']) for row in rows)
    absolute = {method: sum(abs(Decimal(row[method]) - int(row['actual'])) for row in rows)
                for method in METHODS}
    def percent(value):
        return format(value * 100 / actual, '.6f') if actual else None
    return {
        'observations': len(rows), 'actual': actual,
        'wape_percent': {method: percent(error) for method, error in absolute.items()},
        'boosting_gain_pp': {base: percent(absolute[base] - absolute[METHODS[2]]) for base in METHODS[:2]},
    }


def by_week(rows):
    days = sorted({date.fromisoformat(row['date']) for row in rows})
    if len(days) < 14 or len(days) % 7 or (days[-1] - days[0]).days + 1 != len(days):
        raise ValueError('Expected consecutive complete seven-day evaluation blocks')
    blocks = [[] for _ in range(len(days) // 7)]
    for row in rows:
        day = date.fromisoformat(row['date'])
        blocks[(day - days[0]).days // 7].append(row)
    weeks = []
    for i, block in enumerate(blocks):
        start = days[i * 7]
        retained = [row for j, other in enumerate(blocks) if j != i for row in other]
        weeks.append({'from': start.isoformat(), 'through': (start + timedelta(days=6)).isoformat(),
                      'this_week': score(block), 'remaining_after_omission': score(retained)})
    return {'all_weeks': score(rows), 'weeks': weeks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, default=CACHE)
    parser.add_argument('--check', action='store_true', help='Check the published aggregate report')
    args = parser.parse_args()
    receipt = verify(args.directory)
    with (args.directory / 'predictions.csv').open(encoding='utf-8', newline='') as stream:
        report = by_week(list(csv.DictReader(stream)))
    report['predictions_sha256'] = receipt['predictions_sha256']
    content = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.check:
        if json.loads((STUDY / 'week-sensitivity.json').read_bytes()) != report:
            sys.exit('Published aggregate results differ')
        print('Verified eight complete weeks and eight leave-one-week-out comparisons.')
    else:
        print(content, end='')


if __name__ == '__main__':
    main()
