"""Find the lowest same-day pack cost that covers a saved plan's requirements."""
from collections import defaultdict
from decimal import Decimal
from fractions import Fraction
from math import ceil, floor, gcd, lcm


# Bounds on enumerated transitions, independent of supplier-supplied pack limits.
PER_INGREDIENT_STEPS = 30_000
PER_PLAN_STEPS = 200_000


def _text(amount):
    """Render an exact finite decimal, including fractions of a tenge."""
    denominator, places = amount.denominator, 0
    while denominator != 1:
        factor = gcd(denominator, 10)
        if factor == 1:
            raise ValueError('Expected a finite decimal amount')
        denominator //= factor
        places += 1
    ticks = amount.numerator * 10**places // amount.denominator
    if places == 0:
        return str(ticks)
    digits = str(ticks).zfill(places + 1)
    return digits[:-places] + '.' + digits[-places:]


def _cover(options, required, headroom, tolerance, allowance):
    """Return a minimum-cost witness or an explicit reason it could not be produced."""
    if headroom + tolerance < required - tolerance:
        return None, 'receiving_capacity', 0
    if not options:
        return None, 'no_same_day_offer', 0
    quantities = [Fraction(offer['pack_qty']) for _, offer in options]
    denominator = lcm(*(q.denominator for q in quantities))
    integers = [int(q * denominator) for q in quantities]
    step = Fraction(gcd(*integers), denominator)
    needed = ceil((required - tolerance) / step)
    room = floor((headroom + tolerance) / step)
    available = 0
    packs = []
    for (index, offer), qty in zip(options, quantities, strict=True):
        size = int(qty / step)
        available += size * offer['max_packs']
        low = max(1, offer['min_packs'])
        high = min(offer['max_packs'], room // size)
        if low <= high:
            packs.append((index, size, low, high, qty * Fraction(offer['unit_cost_kzt'])))
    if available < needed:
        return None, 'offer_limits', 0
    if not packs or room < needed:
        return None, 'pack_capacity', 0
    if sum(size * high for _, size, _, high, _ in packs) < needed:
        return None, 'pack_capacity', 0
    if len(packs) == 1:
        index, size, low, high, _ = packs[0]
        count = max(low, (needed + size - 1) // size)
        return ([(index, count)], None, 0) if count <= high else (None, 'pack_capacity', 0)

    # With nonnegative prices there is an optimal solution from which no pack can
    # be removed. Removal releases one pack, or the whole MOQ at an offer's floor.
    maximum = min(room, needed - 1 + max(size * low for _, size, low, _, _ in packs))
    states = {0: (Fraction(0), ())}
    steps = 0
    for index, size, low, high, cost in packs:
        following = states.copy()
        for quantity, (spent, chosen) in states.items():
            last = min(high, (maximum - quantity) // size)
            transitions = max(0, last - low + 1)
            if steps + transitions > allowance:
                return None, 'search_limit', steps
            steps += transitions
            for count in range(low, last + 1):
                new_quantity = quantity + size * count
                new_cost = spent + cost * count
                previous = following.get(new_quantity)
                if previous is None or new_cost < previous[0]:
                    following[new_quantity] = (new_cost, chosen + ((index, count),))
        states = following
    covered = (q for q in states if q >= needed)
    best = min(covered, key=lambda q: (states[q][0], q), default=None)
    return (states[best][1], None, steps) if best is not None else (None, 'pack_capacity', steps)


def budget_recovery(offers, requirements, budget, tolerance, validate):
    """Ingredients have independent receiving limits; the common budget is varied."""
    by_ingredient = defaultdict(list)
    for index, offer in enumerate(offers):
        by_ingredient[offer['ingredient_id']].append((index, offer))
    counts = [0] * len(offers)
    issues = []
    remaining_steps = PER_PLAN_STEPS
    limits = Fraction(tolerance)
    for row in requirements:
        required = Fraction(row['required_purchase'])
        if required <= limits:
            continue
        room = Fraction(row['storage_capacity']) - Fraction(row['usable_stock'])
        choices, problem, used = _cover(by_ingredient[row['ingredient_id']], required, room, limits,
                                        min(PER_INGREDIENT_STEPS, remaining_steps))
        remaining_steps -= used
        if problem:
            issues.append(dict(ingredient_id=row['ingredient_id'], unit=row['unit'], reason=problem))
        else:
            for index, count in choices:
                counts[index] = count
    result = dict(method='minimum_pack_budget_v1', currency='KZT', quantity_tolerance=str(tolerance),
                  original_budget_kzt=_text(Fraction(budget)), minimum_purchase_cost_kzt=None, budget_to_enter_kzt=None,
                  extra_budget_kzt=None, orders=[], issues=issues)
    if issues:
        proven = any(issue['reason'] != 'search_limit' for issue in issues)
        return dict(result, status='physical_limit' if proven else 'search_incomplete')
    total = Fraction(0)
    received = defaultdict(Fraction)
    orders = []
    for count, offer in zip(counts, offers, strict=True):
        if count:
            qty = count * Fraction(offer['pack_qty'])
            cost = qty * Fraction(offer['unit_cost_kzt'])
            total += cost
            received[offer['ingredient_id']] += qty
            orders.append(dict(supplier_id=offer['supplier_id'], ingredient_id=offer['ingredient_id'],
                               packs=count, purchased_qty=_text(qty), line_cost_kzt=_text(cost)))
    cents = ceil(total * 100)
    proposed = Fraction(cents, 100)
    budget_text = f'{cents//100}.{cents%100:02d}'
    valid, _ = validate(counts, offers, requirements, Decimal(budget_text))
    if not valid or any(Fraction(row['required_purchase'])-received[row['ingredient_id']] > limits for row in requirements):
        return dict(result, status='verification_failed')
    return dict(result, status='covered', orders=orders, minimum_purchase_cost_kzt=_text(total),
                budget_to_enter_kzt=budget_text, extra_budget_kzt=_text(max(Fraction(0), proposed-Fraction(budget))))
