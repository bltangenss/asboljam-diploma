"""Allocate interchangeable one-portion kitchen slots against forecast intervals."""
from fractions import Fraction
from math import isfinite


# Relative penalties per surplus or missing portion, not monetary costs.
WEIGHTS = {'balanced': (1, 1), 'avoid_shortage': (1, 3), 'avoid_surplus': (3, 1)}
MAX_PORTIONS = 10**9


def _quantile(value):
    if type(value) not in (float, int) or not isfinite(value) or not 0 <= value <= MAX_PORTIONS:
        raise ValueError('A finite, nonnegative forecast interval is required for every dish.')
    return Fraction(str(value))


def suggest_portions(predictions, capacity, priority, confirmed=None):
    """Minimize sum_i max(Co*(q_i-low_i), Cu*(high_i-q_i)) for integer q.

    For each dish every increment up to floor(the continuous optimum) earns
    exactly Cu. The next increment can earn a smaller positive improvement,
    and every subsequent increment increases loss. Allocate entire stretches
    at once so runtime scales with dishes, even for a very large kitchen limit.
    """
    if type(capacity) is not int or not 0 <= capacity <= MAX_PORTIONS or priority not in WEIGHTS:
        raise ValueError('Invalid kitchen capacity or planning priority.')
    if not isinstance(predictions, list) or not predictions or len(predictions) > 1000:
        raise ValueError('A saved menu with forecast intervals is required.')
    over, under = WEIGHTS[priority]
    confirmed = {} if confirmed is None else confirmed
    if any(type(count) is not int or not 0 <= count <= MAX_PORTIONS for count in confirmed.values()):
        raise ValueError('Invalid number of confirmed portions.')
    floors, gains = {}, {}
    for row in predictions:
        meal = row.get('meal_id')
        if not isinstance(meal, str) or not meal or meal in floors:
            raise ValueError('Expected one forecast per dish.')
        low, median, high = (_quantile(row.get(k)) for k in ('p10','p50','p90'))
        if not low <= median <= high:
            raise ValueError('Forecast quantiles must be ordered.')
        crossing = (over*low + under*high) / (over+under)
        floor = crossing.numerator // crossing.denominator
        floors[meal] = floor
        gains[meal] = under*(high-floor) - over*(floor+1-low)

    # If equally valuable slots are scarce, share in proportion to each dish's
    # floor demand. Largest remainders exhaust capacity; meal ID breaks ties.
    if confirmed.keys() - floors.keys() or sum(confirmed.values()) > capacity:
        raise ValueError('The forecast and kitchen capacity cannot cover all confirmed portions.')
    remaining = capacity - sum(confirmed.values())
    extra_floor = {meal:max(count-confirmed.get(meal,0),0) for meal,count in floors.items()}
    floor_sum = sum(extra_floor.values())
    if remaining < floor_sum:
        shares = {meal: divmod(remaining*count, floor_sum) for meal,count in extra_floor.items()}
        chosen = {meal: confirmed.get(meal,0)+share for meal,(share,_) in shares.items()}
        for meal in sorted(shares, key=lambda m: (-shares[m][1],m))[:capacity-sum(chosen.values())]:
            chosen[meal] += 1
    else:
        chosen = {meal:max(floor,confirmed.get(meal,0)) for meal,floor in floors.items()}
        positive = (meal for meal,gain in gains.items() if gain > 0 and chosen[meal]==floors[meal])
        for meal in sorted(positive, key=lambda m: (-gains[m],m))[:remaining-floor_sum]:
            chosen[meal] += 1
    rows = [dict(meal_id=meal, portions=chosen[meal], confirmed_minimum=confirmed.get(meal,0),
                 unconstrained_portions=max(confirmed.get(meal,0), floors[meal] + int(gains[meal] > 0))) for meal in sorted(chosen)]
    return dict(method='interval_minimax_v1', priority=priority, capacity=capacity,
                confirmed_total=sum(confirmed.values()),
                total_portions=sum(chosen.values()), unconstrained_total=sum(row['unconstrained_portions'] for row in rows),
                rows=rows)
