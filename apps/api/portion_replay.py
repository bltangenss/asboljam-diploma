"""Freeze and replay the selected forecast on its identified historical meal-days."""
from datetime import date, timedelta
import math
import re

from .decision_evaluation import MAX_PORTIONS, measured_portions, portions
from .stock import fingerprint


METHOD = 'fixed_holdout_portion_offset_v1'
HOLDOUT_DAYS = 28
MAX_MEALS = 255
WEIGHTS = ((1, 1), (3, 1), (1, 3))


def evidence_scope(result):
    meta = result['metadata']
    start, end = date.fromisoformat(meta['test_start']), date.fromisoformat(meta['test_end'])
    if (meta['test_days'] != HOLDOUT_DAYS or (end - start).days + 1 != HOLDOUT_DAYS or
            end.isoformat() != result['origin'] or (end + timedelta(days=1)).isoformat() != result['target_date'] or
            not re.fullmatch('[0-9a-f]{64}', meta['data_hash'])):
        raise ValueError('Invalid test period or data hash')
    return dict(method=METHOD, model=result['model'], branch_id=result['branch_id'],
                origin=result['origin'], target_date=result['target_date'], data_hash=meta['data_hash'],
                test_start=start.isoformat(), test_end=end.isoformat(), context_sha256=fingerprint(result.get('execution_context')))


def stockout(value):
    if type(value) in (int, bool) and value in (0, 1):
        return int(value)
    if isinstance(value, str) and value in ('0', '1'):
        return int(value)
    return None


def capture_evidence(held, sales, result):
    """Match actual original matrix dates and categories to the snapshot, after fitting.

    Point forecasts come exclusively from the selected model's test matrix. The
    separately read stockout flags describe those dates and never enter its inputs.
    """
    try:
        scope = evidence_scope(result)
        points = held.predictions[result['model']][0]
        meals = held.meals
        dates = [(date.fromisoformat(scope['test_start']) + timedelta(days=n)).isoformat()
                 for n in range(HOLDOUT_DAYS)]
        targets = {p['meal_id']: portions(p['point_forecast']) for p in result['predictions']}
        if (not 1 <= len(meals) <= MAX_MEALS or len(set(meals)) != len(meals)
                or set(meals) != set(targets) or len(result['predictions']) != len(targets)
                or len(held.dates) != len(meals) * HOLDOUT_DAYS):
            raise ValueError('Mismatched holdout keys')
        # Only holdout dates for the current branch and its exact dish IDs are read.
        audit = {}
        for row in sales:
            if str(row['branch_id']) != scope['branch_id']:
                continue
            meal, day = str(row['meal_id']), str(row['date'])
            if meal not in targets or not scope['test_start'] <= day <= scope['test_end']:
                continue
            key = meal, day
            if key in audit:
                raise ValueError('Duplicate meal/date in forecast snapshot')
            audit[key] = (measured_portions(row['units_sold']), stockout(row.get('stockout_flag')))
        cases = {meal: {} for meal in meals}
        for category, day, y, prediction in zip(held.categories, held.dates, held.observed, points, strict=True):
            if not math.isfinite(category) or category != int(category) or not 0 <= int(category) < len(meals):
                raise ValueError('Invalid matrix category')
            meal = meals[int(category)]
            observed, flag = audit[meal, day]
            if day in cases[meal] or measured_portions(float(y)) != observed:
                raise ValueError('Conflicting matrix date or quantity')
            cases[meal][day] = [portions(float(prediction)), observed, flag]
        if len(audit) != len(held.dates):
            raise ValueError('Missing or unexpected reported case')
        records = {meal: [targets[meal], [cases[meal][d] for d in dates]] for meal in meals}
        doc = dict(scope=scope, meals=records)
        return doc, dict(version=1, status='ready', reason=None, test_days=HOLDOUT_DAYS, meal_count=len(meals),
                         observations=len(held.dates), evidence_sha256=fingerprint(doc))
    except (ValueError, TypeError, KeyError, IndexError, OverflowError):
        # Historical diagnostics cannot cancel an otherwise valid point forecast.
        return None, dict(version=1, status='unavailable', reason='evidence_invalid', test_days=None,
                          meal_count=None, observations=None, evidence_sha256=None)


def score_cases(rows, delta, underage_weight, overage_weight):
    under = over = below = equal = above = 0
    for base, observed, _ in rows:
        quantity = max(0, base + delta)
        difference = observed - quantity
        under += max(0, difference)
        over += max(0, -difference)
        below += difference > 0
        equal += difference == 0
        above += difference < 0
    return dict(under_portions=under, over_portions=over, below_days=below, equal_days=equal,
                above_days=above, score=under * underage_weight + over * overage_weight)


def evaluate_cases(rows, delta, underage_weight, overage_weight):
    groups = {'all':rows, 'no_stockout':[], 'stockout':[], 'unknown':[]}
    for row in rows:
        groups[{0:'no_stockout', 1:'stockout', None:'unknown'}[row[2]]].append(row)
    return [dict(cohort=name, observations=len(selected),
                 baseline=score_cases(selected, 0, underage_weight, overage_weight) if selected else None,
                 adjusted=score_cases(selected, delta, underage_weight, overage_weight) if selected else None)
            for name, selected in groups.items()]


def verify_rows(rows):
    return (isinstance(rows, list) and len(rows) == HOLDOUT_DAYS and
            all(isinstance(row, list) and len(row) == 3 and
                all(type(v) is int and 0 <= v <= MAX_PORTIONS for v in row[:2]) and
                (row[2] is None or type(row[2]) is int and row[2] in (0, 1)) for row in rows))
