"""Comparable service days for a manager evaluating an explicit portion count."""
from datetime import timedelta

from .importing import natural_key
from .lineage import VERSION, row_digest


def natural_number(value):
    if type(value) is int:
        return value if 0 <= value <= 1_000_000_000 else None
    if isinstance(value, str) and len(value) <= 10 and value.isascii() and value.isdigit():
        number = int(value)
        return number if number <= 1_000_000_000 else None
    return None


def weekday_comparisons(sales, lineage, organization_id, branch_id, target, meals):
    """Verify availability and stockouts against saved full-row digests.

    The model's data hash only covers sold counts. An older forecast without
    row-level evidence can still show its forecast independently of this view.
    """
    if (not isinstance(lineage, dict) or lineage.get('version') != VERSION
            or lineage.get('organization_id') != organization_id or lineage.get('complete') is not True
            or not isinstance(lineage.get('records'), list)):
        return {}
    days = [(target - timedelta(weeks=week)).isoformat() for week in range(1, 9)]
    dates = set(days)
    # The stored lineage can span years. Keep at most eight keys per dish here.
    keys = {natural_key('daily_sales', {'meal_id': meal, 'branch_id': branch_id, 'date': day})
            for meal in meals for day in days}
    evidence = {entry.get('natural_key'): entry.get('row_sha256') for entry in lineage['records']
                if isinstance(entry, dict) and entry.get('kind') == 'daily_sales'
                and entry.get('branch_id') == branch_id and entry.get('natural_key') in keys}
    result = {meal: {} for meal in meals}
    for row in sales:
        meal, day = row.get('meal_id'), row.get('date')
        if row.get('branch_id') != branch_id or meal not in result or day not in dates:
            continue
        try:
            if evidence.get(natural_key('daily_sales', row)) != row_digest(row):
                continue
        except (KeyError, TypeError, ValueError):
            continue
        opened = natural_number(row.get('is_open'))
        offered = natural_number(row.get('available_portions'))
        sold = natural_number(row.get('units_sold'))
        stockout = natural_number(row.get('stockout_flag'))
        if sold == 0 and offered == 0 and stockout == 0 and opened in (0, 1):
            result[meal][day] = {'status': 'not_offered', 'units_sold': None, 'stockout_flag': None}
        elif opened == 1 and offered and sold is not None and sold <= offered and stockout in (0, 1):
            result[meal][day] = {'status': 'observed', 'units_sold': sold, 'stockout_flag': stockout}
    missing = {'status': 'no_evidence', 'units_sold': None, 'stockout_flag': None}
    return {meal: [dict(date=day, **observations.get(day, missing)) for day in days]
            for meal, observations in result.items()}
