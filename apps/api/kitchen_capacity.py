"""Allocate interchangeable one-portion kitchen slots against forecast intervals."""
from fractions import Fraction
from math import isfinite
from collections import defaultdict


# Relative penalties per surplus or missing portion, not monetary costs.
WEIGHTS = {'balanced': (1, 1), 'avoid_shortage': (1, 3), 'avoid_surplus': (3, 1)}
MAX_PORTIONS = 10**9


def _quantile(value):
    if type(value) not in (float, int) or not isfinite(value) or not 0 <= value <= MAX_PORTIONS:
        raise ValueError('A finite, nonnegative forecast interval is required for every dish.')
    return Fraction(str(value))


def suggest_portions(predictions, capacity, priority, confirmed=None):
    if priority not in WEIGHTS:
        raise ValueError('Invalid kitchen capacity or planning priority.')
    result = _allocate(predictions, capacity, lambda meal: WEIGHTS[priority], confirmed)
    return dict(method='interval_minimax_v1', priority=priority, **result)


def weighted_portions(predictions, capacity, weights, confirmed):
    """Use one exact rational surplus/shortage pair per dish."""
    if set(weights) != {row.get('meal_id') for row in predictions}:
        raise ValueError('Every dish must have a confirmed cost pair.')
    return _allocate(predictions, capacity, weights.__getitem__, confirmed)


def interval_objective(prediction, portions, over, under):
    return max(over * (portions - _quantile(prediction['p10'])),
               under * (_quantile(prediction['p90']) - portions), Fraction(0))


def _allocate(predictions, capacity, weights_for, confirmed):
    """Allocate highest marginal decreases of the separable convex integer objective.

    Each dish has at most two positive-gain segments: a run of equal increments
    before its continuous optimum and possibly one fractional-boundary increment.
    """
    if type(capacity) is not int or not 0 <= capacity <= MAX_PORTIONS:
        raise ValueError('Invalid kitchen capacity.')
    if not isinstance(predictions, list) or not predictions or len(predictions) > 1000:
        raise ValueError('A saved menu with forecast intervals is required.')
    confirmed = {} if confirmed is None else confirmed
    if any(type(count) is not int or not 0 <= count <= MAX_PORTIONS for count in confirmed.values()):
        raise ValueError('Invalid number of confirmed portions.')
    unconstrained, groups = {}, defaultdict(dict)
    for row in predictions:
        meal = row.get('meal_id')
        if not isinstance(meal, str) or not meal or meal in unconstrained:
            raise ValueError('Expected one forecast per dish.')
        low, median, high = (_quantile(row.get(k)) for k in ('p10','p50','p90'))
        if not low <= median <= high:
            raise ValueError('Forecast quantiles must be ordered.')
        over, under = weights_for(meal)
        if over < 0 or under < 0:
            raise ValueError('Cost weights must be nonnegative.')
        minimum = confirmed.get(meal, 0)
        # No shortage contribution: the booked floor already minimizes positive loss.
        if not under:
            unconstrained[meal] = minimum
            continue
        crossing = (over*low + under*high) / (over+under)
        floor = crossing.numerator // crossing.denominator
        gain = under*(high-floor) - over*(floor+1-low)
        if floor > minimum:
            groups[under][meal] = floor-minimum
        if gain > 0 and floor >= minimum:
            groups[gain][meal] = groups[gain].get(meal,0)+1
        unconstrained[meal] = max(minimum, floor + int(gain > 0))

    if confirmed.keys() - unconstrained.keys() or sum(confirmed.values()) > capacity:
        raise ValueError('The forecast and kitchen capacity cannot cover all confirmed portions.')
    remaining = capacity - sum(confirmed.values())
    chosen = {meal:confirmed.get(meal,0) for meal in unconstrained}
    for gain in sorted(groups, reverse=True):
        if not remaining:
            break
        demand = groups[gain]
        size = sum(demand.values())
        available = min(remaining, size)
        shares = {meal: divmod(available*count, size) for meal,count in demand.items()}
        for meal, (share, _) in shares.items():
            chosen[meal] += share
        left = available - sum(share for share,_ in shares.values())
        for meal in sorted(shares,key=lambda m:(-shares[m][1],m))[:left]:
            chosen[meal] += 1
        remaining -= available
    rows = [dict(meal_id=meal, portions=chosen[meal], confirmed_minimum=confirmed.get(meal,0),
                 unconstrained_portions=unconstrained[meal]) for meal in sorted(chosen)]
    return dict(capacity=capacity,
                confirmed_total=sum(confirmed.values()),
                total_portions=sum(chosen.values()), unconstrained_total=sum(row['unconstrained_portions'] for row in rows),
                rows=rows)
