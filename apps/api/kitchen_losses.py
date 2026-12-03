"""Read-only measured cooked-portion losses from explicitly closed business days.

This report never treats unsold portions as waste, estimates missing measurements,
values portions using selling prices, or posts ingredient stock. It is a report on
the latest closed facts; closing audit events retain earlier kitchen snapshots.
"""
from datetime import date, timedelta

from fastapi import Depends, Query
from pydantic import ValidationError
from sqlalchemy import select

from .data_policy import DataPolicyError, policy_context
from .day_close import (DayCloseError, KITCHEN_COUNTS, KitchenEntry, _menu, _sales_on,
                        day_policy, kitchen_completeness)
from .day_finalization import (FinalizationError, capture_finalization_dependency,
                               current_finalization)
from .db import DayClosure
from .forecast_review import _fact_status


def kitchen_report_snapshot(get_db):
    """Pin the data view before authentication and all report queries share the session."""
    def read_snapshot(db=Depends(get_db)):
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db
    return read_snapshot


TOTAL_FIELDS = (*KITCHEN_COUNTS[:2], 'sold_portions', *KITCHEN_COUNTS[2:])
MAX_REPORT_DAYS = 93


def _empty_totals():
    return {key: 0 for key in TOTAL_FIELDS}


def _add(totals, measured):
    for key in TOTAL_FIELDS:
        totals[key] += measured[key]


def _rate(totals):
    # No denominator means unknown, including a measured day with zero sales.
    return round(100 * totals['waste_portions'] / totals['sold_portions'], 2) if totals and totals['sold_portions'] else None


def _sorted_reasons(counts):
    return sorted(counts.values(), key=lambda row: (-row['portions'], row['code']))


def kitchen_loss_report(db, organization_id, branch_id, date_from, date_to, *, on_measured_waste=None):
    """Aggregate only validated, balanced measurements with matching recorded sales.

    Authorization belongs to the API route; service queries additionally restrict
    every lookup to the supplied organization and branch. Dates are inclusive.
    """
    count = (date_to - date_from).days + 1
    if count < 1 or count > MAX_REPORT_DAYS:
        raise DayCloseError('KITCHEN_REPORT_RANGE', 'Кезең 1–93 күн болуы керек.', 422)
    context = policy_context(db, organization_id)
    policy = day_policy(db, organization_id)
    if date_to > policy['editable_until']:
        raise DayCloseError('BUSINESS_DATE_IN_FUTURE', 'Бұл күн әлі келген жоқ.', 422)
    names = {str(row['meal_id']): row.get('meal_name') for row in _menu(db, organization_id)}
    closures = {row.business_date: row for row in db.scalars(select(DayClosure).where(
        DayClosure.organization_id == organization_id, DayClosure.branch_id == branch_id,
        DayClosure.business_date >= date_from.isoformat(), DayClosure.business_date <= date_to.isoformat()))}
    coverage = {'calendar_days': count, 'closed_days': 0, 'draft_days': 0, 'missing_days': 0,
                'closed_without_service_days': 0, 'offered_meal_days': 0, 'measured_meal_days': 0,
                'unmeasured_meal_days': 0, 'excluded_meal_days': 0}
    totals, meals, reasons, days, issues = _empty_totals(), {}, {}, [], []

    def meal_result(meal_id):
        if meal_id not in meals:
            meals[meal_id] = {'meal_id': meal_id, 'meal_name': names.get(meal_id),
                'meal_name_source': 'current_menu' if names.get(meal_id) is not None else 'unavailable',
                'measured_days': 0, 'unmeasured_days': 0, 'excluded_days': 0, 'totals': _empty_totals()}
        return meals[meal_id]

    for offset in range(count):
        day = (date_from + timedelta(days=offset)).isoformat()
        closure = closures.get(day)
        day_result = {'business_date': day, 'status': closure.status if closure else 'missing',
            'is_open': closure.is_open if closure else None, 'version': closure.version if closure else None,
            'measured_meals': 0, 'unmeasured_meals': 0, 'excluded_meals': 0, 'totals': _empty_totals()}
        days.append(day_result)
        if closure is None:
            coverage['missing_days'] += 1
            continue
        if closure.status != 'closed':
            coverage['draft_days'] += 1
            continue
        coverage['closed_days'] += 1
        if closure.is_open == 0:
            coverage['closed_without_service_days'] += 1
            continue
        finalization_problem = None
        if context['data_origin'] == 'REAL':
            evidence = current_finalization(db, organization_id, branch_id, day)
            if evidence is not None:
                try:
                    capture_finalization_dependency(db, organization_id, branch_id, day,
                                                    expected_finalization_id=evidence['id'])
                except FinalizationError:
                    # A correction followed by restoring the old values must not
                    # revive revoked evidence. Legacy closures without a seal
                    # retain the existing sales comparison below.
                    finalization_problem = 'KITCHEN_FINALIZATION_INVALID'
        recorded = _sales_on(db, organization_id, branch_id, day)
        day_reasons = {}
        has_breakdown = False
        for line in closure.lines:
            if line.get('state') != 'sold':
                continue
            meal_id = str(line['meal_id'])
            meal = meal_result(meal_id)
            coverage['offered_meal_days'] += 1
            kitchen = line.get('kitchen')
            if kitchen is None:
                coverage['unmeasured_meal_days'] += 1
                day_result['unmeasured_meals'] += 1
                meal['unmeasured_days'] += 1
                continue
            problem = None
            if closure.data_origin != context['data_origin']:
                problem = 'DATA_ORIGIN_MISMATCH'
            elif finalization_problem:
                problem = finalization_problem
            elif recorded.get(meal_id) is not None and recorded[meal_id].data.get('data_origin') != context['data_origin']:
                problem = 'DATA_ORIGIN_MISMATCH'
            elif _fact_status(closure, line, recorded.get(meal_id)) != 'closed':
                problem = 'KITCHEN_SALES_CHANGED'
            else:
                try:
                    KitchenEntry.model_validate(kitchen)
                    missing, invalid = kitchen_completeness(line)
                    if missing or invalid:
                        problem = 'KITCHEN_MEASUREMENT_INCOMPLETE'
                except (ValidationError, TypeError, ValueError):
                    problem = 'KITCHEN_MEASUREMENT_INVALID'
            if problem:
                coverage['excluded_meal_days'] += 1
                day_result['excluded_meals'] += 1
                meal['excluded_days'] += 1
                issues.append({'business_date': day, 'meal_id': meal_id, 'code': problem})
                continue
            measured = {key: kitchen[key] for key in KITCHEN_COUNTS}
            measured['sold_portions'] = line['units_sold']
            _add(totals, measured);_add(meal['totals'], measured);_add(day_result['totals'], measured)
            coverage['measured_meal_days'] += 1
            day_result['measured_meals'] += 1
            meal['measured_days'] += 1
            allocations = kitchen.get('waste_breakdown')
            if allocations is not None:
                has_breakdown = True
            if measured['waste_portions']:
                if allocations is not None:
                    parts = [{'reason': row['reason'], 'portions': row['portions']} for row in allocations]
                else:
                    parts = [{'reason': kitchen['waste_reason'], 'portions': measured['waste_portions']}]
                if on_measured_waste is not None:
                    on_measured_waste(dict(business_date=day, meal_id=meal_id, meal_name=names.get(meal_id),
                                           waste_portions=measured['waste_portions'], closure_version=closure.version,
                                           waste_reason=parts[0]['reason'] if len(parts) == 1 else 'multiple',
                                           **({'waste_breakdown': parts} if allocations is not None else {})))
                for part in parts:
                    code = part['reason']
                    entry = day_reasons.setdefault(code, {'code': code, 'portions': 0, 'meal_days': 0})
                    entry['portions'] += part['portions']
                    entry['meal_days'] += 1
        for code, row in day_reasons.items():
            entry = reasons.setdefault(code, {'code': code, 'portions': 0, 'meal_days': 0})
            entry['portions'] += row['portions']
            entry['meal_days'] += row['meal_days']
        if has_breakdown:
            day_result['reasons'] = _sorted_reasons(day_reasons)
    for meal in meals.values():
        if not meal['measured_days']:
            meal['totals'] = None
        meal['waste_per_100_sold'] = _rate(meal['totals'])
    for day_result in days:
        if not day_result['measured_meals']:
            day_result['totals'] = None
        day_result['waste_per_100_sold'] = _rate(day_result['totals'])
    if not coverage['measured_meal_days']:
        totals = None
    return {'branch_id': branch_id, 'date_from': date_from.isoformat(), 'date_to': date_to.isoformat(),
        'data_origin': context['data_origin'], 'usage_mode': context['usage_mode'], 'coverage': coverage,
        'totals': totals, 'waste_per_100_sold': _rate(totals),
        'reasons': _sorted_reasons(reasons),
        'meals': sorted(meals.values(), key=lambda row: (-(row['totals'] or {}).get('waste_portions', -1), row['meal_id'])),
        'days': days, 'issues': issues[:100], 'issue_count': len(issues),
        'quantity_unit': 'cooked_portion', 'stock_posted': False,
        'measurement_basis': 'latest_closed_measured_lines_matching_recorded_sales'}


def register_kitchen_loss_routes(app, *, current, get_db, roles, branch_access, fail):
    @app.get('/api/v1/kitchen-losses')
    def kitchen_losses(branch_id: str, date_from: date | None = Query(None), date_to: date | None = Query(None),
                       db=Depends(kitchen_report_snapshot(get_db)), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst');branch_access(db, user, branch_id)
        try:
            policy = day_policy(db, user.organization_id)
            end = date_to or policy['default']
            if (date_to is None and policy['data_origin'] == 'REAL'
                    and current_finalization(db, user.organization_id, branch_id, policy['editable_until']) is not None):
                # Keep today's declaration visible even after reopen/revocation;
                # the report then shows the draft or excluded measurements.
                end = policy['editable_until']
            try:
                start = date_from or end - timedelta(days=6)
            except OverflowError:
                raise DayCloseError('KITCHEN_REPORT_RANGE', 'Кезең 1–93 күн болуы керек.', 422) from None
            return kitchen_loss_report(db, user.organization_id, branch_id, start, end)
        except (DayCloseError, DataPolicyError) as exc:
            fail(exc.code, exc.message, exc.status)
