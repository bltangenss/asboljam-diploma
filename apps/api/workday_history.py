"""Exact calendar coverage for Today without transferring individual sales observations."""

from calendar import monthrange
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import String, case, cast, func, select

from .db import Record
from .engine import MIN_HISTORY_DAYS


@dataclass
class ObservedCalendar:
    first: date | None = None
    last: date | None = None
    first_missing: date | None = None
    observed: int = 0
    continuous: int = 0

    def add(self, month, mask):
        # Dates arrive in month order. Each bit describes a distinct calendar day,
        # so repeated observations on the same day cannot increase coverage.
        first_day = (mask & -mask).bit_length()
        last_day = mask.bit_length()
        start = month.replace(day=first_day)
        end = month.replace(day=last_day)
        # Restrict missing bits to the span between the first and last observation.
        within = ((1 << last_day) - (1 << (first_day - 1))) & ~mask
        adjacent = self.last is not None and (start - self.last).days == 1
        if self.first is None:
            self.first = start
        if self.first_missing is None:
            if self.last is not None and not adjacent:
                self.first_missing = self.last + timedelta(days=1)
            elif within:
                self.first_missing = month.replace(day=(within & -within).bit_length())
        if within:
            self.continuous = last_day - within.bit_length()
        else:
            self.continuous = (self.continuous if adjacent else 0) + last_day - first_day + 1
        self.observed += mask.bit_count()
        self.last = end

    def report(self, meal, origin):
        span = (origin - self.first).days + 1
        ended = self.last < origin
        missing = self.first_missing or (self.last + timedelta(days=1) if ended else None)
        if ended:
            status = 'ended'
        elif missing:
            status = 'gap'
        elif span < MIN_HISTORY_DAYS:
            status = 'too_short'
        else:
            status = 'ready'
        return {
            'meal_id': meal,
            'first_date': self.first.isoformat(),
            'last_date': self.last.isoformat(),
            'observed_days': self.observed,
            'missing_days': span - self.observed,
            'first_missing_date': missing.isoformat() if missing else None,
            'continuous_days_through_origin': 0 if ended else self.continuous,
            'status': status,
        }


def monthly_sales(db, organization_id, branch_id, origin):
    day = Record.data['date'].as_string()
    month = func.substr(day, 1, 7)
    meal = cast(Record.data['meal_id'].as_string(), String)
    # A finite mapping avoids database-specific casts of arbitrary legacy strings.
    # The sum of DISTINCT powers of two is a set union, bounded by 2**31-1.
    bit = case({f'{n:02d}': 1 << (n - 1) for n in range(1, 32)}, value=func.substr(day, 9, 2), else_=0)
    query = (
        select(meal, month, func.sum(bit.distinct()))
        .where(
            Record.organization_id == organization_id,
            Record.kind == 'daily_sales',
            Record.branch_id == branch_id,
            cast(Record.data['branch_id'].as_string(), String) == str(branch_id),
            func.length(day) == 10,
            func.substr(day, 5, 1) == '-',
            func.substr(day, 8, 1) == '-',
            day <= origin,
        )
        .group_by(meal, month)
        .order_by(month)
    )
    return db.execute(query.execution_options(yield_per=256))


def history_for_workday(db, organization_id, branch_id, origin):
    origin_day = date.fromisoformat(origin)
    meals = {}
    for meal, year_month, bits in monthly_sales(db, organization_id, branch_id, origin):
        try:
            month = date.fromisoformat(year_month + '-01')
            if month.isoformat()[:7] != year_month:
                continue
        except (TypeError, ValueError):
            continue
        last_day = monthrange(month.year, month.month)[1]
        mask = int(bits) & ((1 << last_day) - 1)
        if not mask:
            continue
        key = str(meal)
        if key not in meals:
            meals[key] = ObservedCalendar()
        meals[key].add(month, mask)
    rows = [meals[meal].report(meal, origin_day) for meal in sorted(meals)]
    return {
        'origin': origin,
        'required_days': MIN_HISTORY_DAYS,
        'ready_meals': sum(r['status'] == 'ready' for r in rows),
        'meals': rows,
    }
