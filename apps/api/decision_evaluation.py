"""Decision-focused research metrics, separate from operational sales forecasting.

Costs are explicit scenario inputs, never inferred from today's supplier quotes.
Observed-sales deviations are not measured waste, lost demand, or business savings.
No database writes, supplier orders, model fits, or automatic plan approvals occur.
"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from fractions import Fraction
from typing import Mapping


POLICIES = ('seasonal_naive_7', 'rolling_mean_28', 'hgb_point', 'hgb_p10', 'hgb_p50', 'hgb_p90')
ADAPTIVE_POLICY = 'past_only_selector'
MAX_PORTIONS = 1_000_000_000


def number(value, name):
    if isinstance(value, bool) or not isinstance(value, (str, int, float, Decimal)):
        raise ValueError(f'{name} must be a finite nonnegative number')
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError(f'{name} must be a finite nonnegative number') from None
    if not result.is_finite() or result < 0 or result > MAX_PORTIONS:
        raise ValueError(f'{name} must be finite and between 0 and {MAX_PORTIONS}')
    return result


def portions(value):
    """Explicit half-up conversion; Python's banker's rounding is not used."""
    return int(number(value, 'planned portions').to_integral_value(rounding=ROUND_HALF_UP))


def measured_portions(value):
    result = number(value, 'observed sales')
    if result != result.to_integral_value():
        raise ValueError('observed sales must be an integer')
    return int(result)


def money_text(value):
    # Inputs are capped and limited to two decimals; all loss sums are exact.
    return format(Decimal(value).quantize(Decimal('0.01')), 'f')


@dataclass(frozen=True)
class CostScenario:
    name: str
    overage_kzt: Decimal
    underage_kzt: Decimal

    def __post_init__(self):
        if not isinstance(self.name, str) or not self.name or len(self.name) > 64:
            raise ValueError('scenario requires a short name')
        for field in ('overage_kzt', 'underage_kzt'):
            supplied = getattr(self, field)
            if isinstance(supplied, float):
                raise ValueError('money must be a decimal string, integer, or Decimal')
            value = number(supplied, field)
            if value <= 0 or value != value.quantize(Decimal('0.01')):
                raise ValueError('scenario unit costs must be positive with at most 2 decimals')
            object.__setattr__(self, field, value)

    @property
    def quantile_level(self):
        """The theoretical optimum requires a full, correct demand distribution."""
        return Fraction(self.underage_kzt) / Fraction(self.underage_kzt + self.overage_kzt)


@dataclass(frozen=True)
class DecisionCase:
    branch_id: str
    meal_id: str
    target_date: str
    fold: int
    actual: int
    stockout: bool
    plans: Mapping[str, int]

    def __post_init__(self):
        if not all(isinstance(v, str) and v for v in (self.branch_id, self.meal_id)):
            raise ValueError('source IDs must be nonempty strings')
        if date.fromisoformat(self.target_date).isoformat() != self.target_date:
            raise ValueError('target date must use ISO format')
        if type(self.fold) is not int or self.fold < 1:
            raise ValueError('fold must be a positive integer')
        if type(self.stockout) is not bool:
            raise ValueError('stockout must be explicitly true or false')
        if type(self.actual) is not int or not 0 <= self.actual <= MAX_PORTIONS:
            raise ValueError('actual must be a bounded nonnegative integer')
        if set(self.plans) != set(POLICIES):
            raise ValueError('all six policies must cover every compared case')
        if any(type(v) is not int or not 0 <= v <= MAX_PORTIONS for v in self.plans.values()):
            raise ValueError('policy quantities must be bounded nonnegative integers')
        if not self.plans['hgb_p10'] <= self.plans['hgb_p50'] <= self.plans['hgb_p90']:
            raise ValueError('corrected quantiles must be ordered')


def observed_sales_loss(planned, observed, scenario):
    """Asymmetric deviation cost on the observed-sales target, not actual profit."""
    planned, observed = measured_portions(planned), measured_portions(observed)
    return (scenario.overage_kzt * max(planned - observed, 0)
            + scenario.underage_kzt * max(observed - planned, 0))


def stockout_loss_bounds(planned, observed, scenario):
    """If unknown demand D >= observed sales, minimize L(q,D) over that set.

    Upper loss is unbounded without a justified upper demand bound. A plan above
    censored sales can still meet unobserved demand: calling it waste is invalid.
    """
    planned, observed = measured_portions(planned), measured_portions(observed)
    lower = scenario.underage_kzt * max(observed - planned, 0)
    return {'lower_kzt': money_text(lower), 'upper_kzt': None,
            'assumption': 'latent_demand_at_least_observed_sales',
            'interpretation': 'individual_policy_bound_not_a_savings_bound'}


def validate_cases(cases):
    if not cases:
        raise ValueError('comparison requires cases')
    keys, by_fold = set(), {}
    for case in cases:
        key = case.branch_id, case.meal_id, case.target_date
        if key in keys:
            raise ValueError('duplicate target: comparisons must use unique meal-days')
        keys.add(key)
        by_fold.setdefault(case.fold, []).append(case)
    folds = sorted(by_fold)
    if len(folds) < 2 or folds != list(range(1, len(folds) + 1)):
        raise ValueError('at least two consecutive folds are required; fold 1 is warmup')
    for previous, current in zip(folds, folds[1:]):
        if max(c.target_date for c in by_fold[previous]) >= min(c.target_date for c in by_fold[current]):
            raise ValueError('folds must not overlap and must be ordered in time')
    return by_fold


def choose_past_policy(past, scenario):
    """Fixed candidate menu; no current/future actuals or in-test model tuning."""
    if not past:
        return 'rolling_mean_28'
    costs = {p: sum((observed_sales_loss(c.plans[p], c.actual, scenario) for c in past), Decimal(0))
             for p in POLICIES}
    # Deterministic tie-break, favouring the predefined baseline before complexity.
    priority = ('rolling_mean_28', 'seasonal_naive_7', 'hgb_point', 'hgb_p50', 'hgb_p10', 'hgb_p90')
    return min(priority, key=lambda p: costs[p])


def prequential_decisions(cases, scenario):
    """Select per branch on *completed earlier folds*, then score a fresh fold.

    Fold 1 is only calibration for the selector and is excluded for every policy.
    Returned evidence records which dates were visible at each selection.
    """
    folds = validate_cases(cases)
    history, rows, selections = {}, [], []
    for fold, current in sorted(folds.items()):
        for branch in sorted({c.branch_id for c in current}):
            branch_cases = sorted((c for c in current if c.branch_id == branch),
                                  key=lambda c: (c.target_date, c.meal_id))
            past = history.get(branch, [])
            selected = choose_past_policy(past, scenario)
            trained_until = max((c.target_date for c in past), default=None)
            if trained_until is not None and trained_until >= branch_cases[0].target_date:
                raise ValueError('policy selection crossed the test boundary')
            if fold > 1:
                selections.append(dict(scenario=scenario.name, branch_id=branch, fold=fold,
                    selected_policy=selected, selection_end=trained_until, prior_cases=len(past),
                    test_start=branch_cases[0].target_date, test_end=branch_cases[-1].target_date))
                for case in branch_cases:
                    for policy in (*POLICIES, ADAPTIVE_POLICY):
                        source = selected if policy == ADAPTIVE_POLICY else policy
                        planned = case.plans[source]
                        delta = planned - case.actual
                        rows.append(dict(scenario=scenario.name, branch_id=case.branch_id,
                            meal_id=case.meal_id, date=case.target_date, fold=fold, policy=policy,
                            source_policy=source, planned=planned, observed_sales=case.actual,
                            reported_stockout=case.stockout, over_observed=max(delta, 0),
                            under_observed=max(-delta, 0), absolute_error=abs(delta),
                            scenario_loss_kzt=money_text(observed_sales_loss(planned, case.actual, scenario)),
                            latent_loss_lower_bound_kzt=(stockout_loss_bounds(planned, case.actual, scenario)['lower_kzt']
                                                        if case.stockout else None),
                            latent_loss_upper_bound_kzt=None))
            history.setdefault(branch, []).extend(branch_cases)
    return rows, selections
