"""Integer portions with exact material feasibility and a bounded secondary search."""
from fractions import Fraction
from math import gcd, lcm


MAX_MEALS = 40
MAX_INGREDIENTS = 120
MAX_RECIPE_ROWS = 700


def allocate(requested, minimum, stocks, recipes, *, work_limit=140_000):
    """Inputs are parallel integer vectors and ingredient × meal rational coefficients."""
    n = len(requested)
    edges = sum(sum(bool(x) for x in row) for row in recipes)
    if n > MAX_MEALS or len(stocks) > MAX_INGREDIENTS or edges > MAX_RECIPE_ROWS:
        raise OverflowError('Calculation size limit')
    # Each resource gets its own exact integer scale. An integer left-hand side
    # can be compared with the floor of the right-hand side, without tolerance.
    resources = []
    for stock, row in zip(stocks, recipes, strict=True):
        scale = lcm(*(v.denominator for v in row))
        if scale.bit_length() > 1024:
            raise OverflowError('Unsupported precision')
        weights = [int(v*scale) for v in row]
        divisor = gcd(*weights) or 1
        weights = [weight//divisor for weight in weights]
        limit = int(stock*scale//divisor)
        terms = sorted(((i,w) for i,w in enumerate(weights) if w),key=lambda pair:(pair[1],pair[0]))
        resources.append((limit,terms))

    def residual(q):
        return [limit-sum(q[i]*w for i,w in terms) for limit,terms in resources]

    def fits(q):
        return all(left>=0 for left in residual(q))

    if not fits(minimum):
        return None
    extra = [r-m for r,m in zip(requested,minimum,strict=True)]
    if min(extra)<0:
        raise ValueError('Reserved portions exceed the source plan')
    if fits(requested):
        return list(requested), (Fraction(1) if any(extra) else None), True
    # All attainable ratios have denominator at most D, so different ratios
    # are at least 1/D² apart. Bisection isolates the exact best threshold.
    ticks = 1 << (2*max(extra).bit_length()+1)
    def floor_for(tick):
        return [m+(tick*r+ticks-1)//ticks for m,r in zip(minimum,extra)]
    lo,hi = 0,ticks
    while hi-lo>1:
        middle=(hi+lo)//2
        if fits(floor_for(middle)):
            lo=middle
        else:
            hi=middle
    base = floor_for(lo)
    share = min(Fraction(b-m,r) for b,m,r in zip(base,minimum,extra) if r)
    strict = [m+int(share*r)+1 if r else m for m,r in zip(minimum,extra)]
    if all(q<=target for q,target in zip(strict,requested)) and fits(strict):
        raise ValueError('Max-min certificate failed')

    by_meal = [[] for _ in requested]
    for j,(_,terms) in enumerate(resources):
        for i,w in terms:
            by_meal[i].append((j,w))
    best,best_total = base[:],sum(base)
    pending = [(base,list(requested))]
    nodes = max(1,min(2000,work_limit//max(edges+n,1)))
    for _ in range(nodes):
        if not pending:
            break
        low,high=pending.pop()
        free=residual(low)
        if any(v<0 for v in free):
            continue
        room=[min([h-q]+[free[j]//w for j,w in by_meal[i]]) for i,(q,h) in enumerate(zip(low,high))]
        potential=sum(room)
        # Relax all resources except one at a time. With equal value per
        # portion the cheapest items first give an exact single-resource bound.
        bound=potential
        for left,(_,terms) in zip(free,resources):
            possible=potential-sum(room[i] for i,w in terms)
            for i,w in terms:
                add=min(room[i],left//w)
                left-=w*add
                possible+=add
            bound=min(bound,possible)
        if sum(low)+bound<=best_total:
            continue
        q=low[:]
        # Use the smallest fraction of the tightest resource first. This is
        # only a candidate; limits and the optimum certificate are separate.
        order=sorted((i for i,v in enumerate(room) if v),
            key=lambda i:(max(Fraction(w,free[j]) for j,w in by_meal[i]),i))
        for i in order:
            count=min([room[i]]+[free[j]//w for j,w in by_meal[i]])
            q[i]+=count
            for j,w in by_meal[i]:
                free[j]-=count*w
        if sum(q)>best_total:
            best,best_total=q,sum(q)
        if sum(low)+bound<=best_total:
            continue
        i=max(range(n),key=lambda k:room[k])
        mid=low[i]+room[i]//2
        high_a=high[:];high_a[i]=mid
        low_b=low[:];low_b[i]=mid+1
        pending.extend(((low,high_a),(low_b,high)))
    if not fits(best) or any(not m<=x<=r for m,x,r in zip(minimum,best,requested)):
        raise ValueError('Integer allocation failed independent feasibility check')
    return best,share,not pending
