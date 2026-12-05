"""Close one business day of a branch: entered facts, their completeness, one transaction.

A draft keeps exactly what a person entered: an empty value stays unknown and zero stays a
confirmed zero. Closing writes the day's daily_sales through the regular import preview and
commit (same parser, reference checks, revisions and audit) in the same transaction as the
closure status, so a day is never marked closed without its sales and identical facts never
add up twice. Different stored values are a conflict that needs an explicit correction reason.
"""
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
import csv
import hashlib
import io
import json
import re
from typing import Annotated, Literal, get_args

from fastapi import Depends, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import String, cast, select, update
from sqlalchemy.exc import IntegrityError

from .data_policy import DEMO_TARGET, DataPolicyError, business_clock, policy_context
from .db import DayClosure, DayFinalization, Forecast, Idempotency, ProductionPlan, Record, User, WorkingPlanSelection, now
from .import_service import ImportProblem, commit_import, preview_import
from .importing import SCHEMAS, parse_csv, rows_for
from .lineage import row_digest
from .production import forecast_context
from .working_plan import selected_freshness
from .day_finalization import (FinalizationError, current_finalization, finish_finalization,
                               make_day_close_import_permit, prepare_finalization, revoke_finalization, sales_digest)

TIME = re.compile(r'([01]\d|2[0-3]):[0-5]\d')
SALE_FIELDS = ('units_sold', 'available_portions', 'stockout_flag', 'promo', 'price_kzt')
Count = Annotated[int, Field(strict=True, ge=0, le=1_000_000_000)]
Flag = Literal[0, 1]
KITCHEN_COUNTS = ('opening_portions', 'prepared_portions', 'leftover_portions',
                  'waste_portions', 'staff_portions', 'other_out_portions')
WasteReason = Literal['overproduction', 'expired', 'quality', 'preparation_error', 'other']
WASTE_REASONS = get_args(WasteReason)
PositivePortions = Annotated[int, Field(strict=True, ge=1, le=1_000_000_000)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class WasteAllocation(_Strict):
    """A draft allocation of cooked portions. A closed row needs a reason and a positive count."""

    reason: WasteReason | None = None
    portions: PositivePortions | None = None
    note: str | None = Field(default=None, max_length=500)


class KitchenEntry(_Strict):
    """Measured cooked portions, separate from ingredient stock and model inputs.

    All quantities remain optional in a draft. An absent entry means unmeasured,
    while six explicit zeroes represent a measured zero-flow day for this meal.
    A breakdown allocates the separately measured waste total across unique reasons.
    The single-reason fields remain available for meals with one recorded cause.
    """
    opening_portions: Count | None = None
    prepared_portions: Count | None = None
    leftover_portions: Count | None = None
    waste_portions: Count | None = None
    staff_portions: Count | None = None
    other_out_portions: Count | None = None
    waste_reason: WasteReason | None = None
    waste_note: str | None = Field(default=None, max_length=500)
    other_out_reason: str | None = Field(default=None, max_length=500)
    # Omission at every nesting level preserves legacy draft, POS proposal and finalization hashes.
    waste_breakdown: list[WasteAllocation] | None = Field(
        default=None, max_length=len(WASTE_REASONS), exclude_if=lambda value: value is None)

    @model_validator(mode='after')
    def validate_reason_sources(self):
        if self.waste_breakdown is not None:
            if self.waste_reason is not None or (self.waste_note or '').strip():
                raise ValueError('Use either a single waste reason or a portion breakdown.')
            reasons = [row.reason for row in self.waste_breakdown if row.reason is not None]
            if len(reasons) != len(set(reasons)):
                raise ValueError('List each waste reason once.')
        return self


class Line(_Strict):
    meal_id: str = Field(min_length=1, max_length=64)
    state: Literal['sold', 'not_offered'] | None = None
    units_sold: Count | None = None
    available_portions: Count | None = None
    stockout_flag: Flag | None = None
    # Count only requested portions still unserved when service ended. POS does not infer this value.
    unserved_portions: Count | None = Field(default=None, exclude_if=lambda value: value is None)
    stockout_time: str | None = Field(default=None, max_length=5)
    replenished_time: str | None = Field(default=None, max_length=5)
    promo: Flag | None = None
    price_kzt: str | None = Field(default=None, max_length=32)
    kitchen: KitchenEntry | None = None


class DraftInput(_Strict):
    branch_id: str = Field(min_length=1, max_length=64)
    business_date: date
    expected_version: int = Field(ge=0)
    is_open: Flag | None = None
    lines: list[Line] = Field(default_factory=list, max_length=1000)


class ServiceEndDeclaration(_Strict):
    acknowledge_service_finished: bool = Field(strict=True)
    reason: str = Field(min_length=3, max_length=1000)


class CloseInput(_Strict):
    branch_id: str = Field(min_length=1, max_length=64)
    business_date: date
    expected_version: int = Field(ge=1)
    correction_reason: str | None = Field(default=None, max_length=1000)
    service_end: ServiceEndDeclaration | None = None


class ReopenInput(_Strict):
    branch_id: str = Field(min_length=1, max_length=64)
    business_date: date
    expected_version: int = Field(ge=1)
    reason: str = Field(min_length=3, max_length=1000)


class DayCloseError(ValueError):
    def __init__(self, code, message, status=422, details=None):
        self.code, self.message, self.status, self.details = code, message, status, details
        super().__init__(message)


def day_policy(db, organization_id, closed=frozenset()):
    """Which business dates may be edited and closed. SYNTHETIC days stay on the fixed scenario."""
    try:
        context = policy_context(db, organization_id)
    except DataPolicyError as exc:
        raise DayCloseError(exc.code, exc.message, 403) from exc
    if context['data_origin'] == 'SYNTHETIC':
        last = date.fromisoformat(DEMO_TARGET)
        return {'data_origin': 'SYNTHETIC', 'editable_until': last, 'closable_until': last, 'default': last}
    if context['data_origin'] == 'REAL':
        today = business_clock(context)[1]
        yesterday = today - timedelta(days=1)
        # Calendar closure remains yesterday. Today's separate service-end
        # declaration is checked at close and does not relax public CSV imports.
        return {'data_origin': 'REAL', 'editable_until': today, 'closable_until': yesterday,
                'default': yesterday if yesterday.isoformat() not in closed else today}
    raise DayCloseError('TENANT_DATA_POLICY_REQUIRED', 'Деректер режимі қолжетімсіз.', 403)


def _menu(db, organization_id):
    return sorted(rows_for(db, organization_id, 'meals'), key=lambda row: str(row['meal_id']))


def _sales_on(db, organization_id, branch_id, day):
    prefix = json.dumps([day, str(branch_id)], separators=(',', ':'))[:-1] + ','
    rows = db.scalars(select(Record).where(Record.organization_id == organization_id, Record.kind == 'daily_sales',
                                           Record.branch_id == str(branch_id), Record.natural_key.startswith(prefix)))
    return {str(r.data['meal_id']): r for r in rows if r.data.get('date') == day and str(r.data.get('branch_id')) == str(branch_id)}


def _check_lines(lines, menu_ids, is_open=None):
    seen, problems = set(), []
    for line in lines:
        if line.meal_id not in menu_ids:
            problems.append({'meal_id': line.meal_id, 'code': 'MEAL_UNKNOWN'})
        if line.meal_id in seen:
            problems.append({'meal_id': line.meal_id, 'code': 'MEAL_DUPLICATE'})
        seen.add(line.meal_id)
        if line.kitchen is not None and (line.state != 'sold' or is_open != 1):
            problems.append({'meal_id': line.meal_id, 'code': 'KITCHEN_REQUIRES_OFFERED_DAY'})
        if line.unserved_portions is not None and (line.state != 'sold' or is_open != 1 or line.stockout_flag != 1):
            problems.append({'meal_id': line.meal_id, 'code': 'UNSERVED_REQUIRES_STOCKOUT', 'field': 'unserved_portions'})
        values = [getattr(line, field) for field in SALE_FIELDS] + [line.stockout_time, line.replenished_time]
        if line.state == 'not_offered' and any(value is not None for value in values):
            problems.append({'meal_id': line.meal_id, 'code': 'NOT_OFFERED_WITH_VALUES'})
        for field in ('stockout_time', 'replenished_time'):
            value = getattr(line, field)
            if value is not None and not TIME.fullmatch(value):
                problems.append({'meal_id': line.meal_id, 'code': 'TIME_INVALID', 'field': field})
        if (line.stockout_time or line.replenished_time) and line.stockout_flag != 1:
            problems.append({'meal_id': line.meal_id, 'code': 'TIME_WITHOUT_STOCKOUT'})
        if line.price_kzt is not None:
            try:
                price = Decimal(line.price_kzt)
                if not price.is_finite() or price < 0 or price > Decimal('1000000000000') or price != price.quantize(Decimal('0.000000001')):
                    raise InvalidOperation
            except InvalidOperation:
                problems.append({'meal_id': line.meal_id, 'code': 'PRICE_INVALID', 'field': 'price_kzt'})
    if problems:
        raise DayCloseError('DAY_LINES_INVALID', 'Кейбір тағам жолдары жарамсыз.', 422, problems)


def kitchen_completeness(line):
    """Return missing fields and invalid conditions without imputing any quantities."""
    kitchen = line.get('kitchen')
    if kitchen is None:
        return [], []
    missing = ['kitchen.' + key for key in KITCHEN_COUNTS if kitchen.get(key) is None]
    invalid = []
    waste, other = kitchen.get('waste_portions'), kitchen.get('other_out_portions')
    reason, note = kitchen.get('waste_reason'), (kitchen.get('waste_note') or '').strip()
    other_reason = (kitchen.get('other_out_reason') or '').strip()
    breakdown = kitchen.get('waste_breakdown')
    if breakdown is not None:
        try:
            parts = KitchenEntry.model_validate(kitchen).waste_breakdown
        except ValidationError:
            return missing, [{'code': 'KITCHEN_WASTE_BREAKDOWN_INVALID'}]
        if waste == 0 and parts:
            invalid.append({'code': 'KITCHEN_REASON_WITHOUT_WASTE'})
        elif waste is not None and waste > 0 and not parts:
            missing.append('kitchen.waste_breakdown')
        for index, part in enumerate(parts):
            path = f'kitchen.waste_breakdown.{index}'
            if part.reason is None:
                missing.append(path + '.reason')
            if part.portions is None:
                missing.append(path + '.portions')
            if part.reason == 'other' and len((part.note or '').strip()) < 3:
                missing.append(path + '.note')
        if waste and parts and all(part.portions is not None for part in parts):
            assigned = sum(part.portions for part in parts)
            if assigned != waste:
                invalid.append({'code': 'KITCHEN_WASTE_BREAKDOWN_TOTAL', 'waste_portions': waste,
                                'allocated_portions': assigned})
    elif waste is not None and waste > 0:
        if not reason:
            missing.append('kitchen.waste_reason')
        elif reason == 'other' and len(note) < 3:
            missing.append('kitchen.waste_note')
    elif waste == 0 and (reason is not None or note):
        invalid.append({'code': 'KITCHEN_REASON_WITHOUT_WASTE'})
    if other is not None and other > 0 and len(other_reason) < 3:
        missing.append('kitchen.other_out_reason')
    elif other == 0 and other_reason:
        invalid.append({'code': 'KITCHEN_REASON_WITHOUT_OTHER_OUT'})
    if all(kitchen.get(key) is not None for key in KITCHEN_COUNTS) and line.get('units_sold') is not None:
        incoming = kitchen['opening_portions'] + kitchen['prepared_portions']
        outgoing = line['units_sold'] + sum(kitchen[key] for key in
            ('leftover_portions', 'waste_portions', 'staff_portions', 'other_out_portions'))
        if incoming != outgoing:
            invalid.append({'code': 'KITCHEN_BALANCE_MISMATCH', 'incoming_portions': incoming,
                            'outgoing_portions': outgoing, 'difference_portions': incoming - outgoing})
    return missing, invalid


def completeness(closure, menu):
    """What is still missing before the day can be recorded; nothing is guessed."""
    names = {str(row['meal_id']): row.get('meal_name') for row in menu}
    if closure is None or closure.is_open is None:
        return {'complete': False, 'is_open_known': False, 'missing': [], 'unmarked': sorted(names), 'invalid': [],
                'counts': {'meals': len(names), 'sold': 0, 'not_offered': 0, 'unmarked': len(names)}}
    if closure.is_open == 0:
        invalid = [{'meal_id': line['meal_id'], 'meal_name': names.get(line['meal_id']),
                    'code': 'KITCHEN_REQUIRES_OFFERED_DAY'} for line in closure.lines if line.get('kitchen') is not None]
        return {'complete': not invalid, 'is_open_known': True, 'missing': [], 'unmarked': [], 'invalid': invalid,
                'counts': {'meals': len(names), 'sold': 0, 'not_offered': 0, 'unmarked': 0}}
    lines = {line['meal_id']: line for line in closure.lines}
    missing, unmarked, invalid, sold, offered = [], [], [], 0, 0
    for meal_id, name in names.items():
        line = lines.get(meal_id) or {}
        if line.get('state') == 'not_offered':
            offered += 1
            if line.get('kitchen') is not None:
                invalid.append({'meal_id': meal_id, 'meal_name': name, 'code': 'KITCHEN_REQUIRES_OFFERED_DAY'})
        elif line.get('state') == 'sold':
            sold += 1
            fields = [field for field in SALE_FIELDS if line.get(field) is None]
            kitchen_missing, kitchen_invalid = kitchen_completeness(line)
            fields.extend(kitchen_missing)
            invalid.extend({'meal_id': meal_id, 'meal_name': name, **issue} for issue in kitchen_invalid)
            if fields:
                missing.append({'meal_id': meal_id, 'meal_name': name, 'fields': fields})
            if line.get('units_sold') is not None and line.get('available_portions') is not None and line['units_sold'] > line['available_portions']:
                invalid.append({'meal_id': meal_id, 'meal_name': name, 'code': 'SALES_EXCEED_AVAILABLE'})
        else:
            unmarked.append(meal_id)
    return {'complete': not missing and not unmarked and not invalid, 'is_open_known': True, 'missing': missing,
            'unmarked': unmarked, 'invalid': invalid,
            'counts': {'meals': len(names), 'sold': sold, 'not_offered': offered, 'unmarked': len(unmarked)}}


def sales_rows(closure, menu, data_origin):
    """daily_sales rows of a complete closure. A closed day keeps the dataset convention: zero sales,
    nothing available, no stockout or promotion, the menu price."""
    day, branch = closure.business_date, closure.branch_id
    if closure.is_open == 0:
        return [{'date': day, 'branch_id': branch, 'meal_id': str(row['meal_id']), 'units_sold': 0, 'available_portions': 0,
                 'stockout_flag': 0, 'is_open': 0, 'promo': 0, 'price_kzt': row['base_price_kzt'], 'data_origin': data_origin}
                for row in menu]
    return [{'date': day, 'branch_id': branch, 'meal_id': line['meal_id'], 'units_sold': line['units_sold'],
             'available_portions': line['available_portions'], 'stockout_flag': line['stockout_flag'], 'is_open': 1,
             'promo': line['promo'], 'price_kzt': line['price_kzt'], 'data_origin': data_origin}
            for line in sorted(closure.lines, key=lambda item: item['meal_id']) if line.get('state') == 'sold']


def csv_text(rows):
    output = io.StringIO(newline='')
    writer = csv.DictWriter(output, fieldnames=SCHEMAS['daily_sales'].split(), lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()


def _digest(payload):
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str, ensure_ascii=False).encode()).hexdigest()


def _draft_payload(data, *, request=False):
    # Preserve pre-extension request hashes and responses for retried legacy commands.
    # Optional kitchen=None has exactly the same semantics as an omitted measurement.
    payload = data.model_dump(mode='json')
    for line, original in zip(payload['lines'], data.lines):
        if line['kitchen'] is None:
            del line['kitchen']
        # Old clients omit the field. An explicit null clears a previous observation.
        # These requests must not replay each other using the same idempotency key.
        if request and 'unserved_portions' in original.model_fields_set and original.unserved_portions is None:
            line['unserved_portions'] = None
    return payload


def save_draft_record(db, user, data):
    """Validate and stage the normal draft CAS. Caller owns receipt, audit and transaction."""
    policy = day_policy(db, user.organization_id)
    if data.business_date > policy['editable_until']:
        raise DayCloseError('BUSINESS_DATE_IN_FUTURE', 'Бұл күн әлі келген жоқ.', 422)
    _check_lines(data.lines, {str(row['meal_id']) for row in _menu(db, user.organization_id)}, data.is_open)
    day, lines = data.business_date.isoformat(), _draft_payload(data)['lines']
    key = (user.organization_id, data.branch_id, day)
    if data.expected_version == 0:
        db.add(DayClosure(organization_id=user.organization_id, branch_id=data.branch_id, business_date=day,
                          status='draft', version=1, is_open=data.is_open, lines=lines, data_origin=policy['data_origin'],
                          created_by=user.id, updated_by=user.id, batch_ids=[]))
        db.flush()
    else:
        keep_counts = {line.meal_id for line in data.lines if line.state == 'sold' and line.stockout_flag == 1
                       and 'unserved_portions' not in line.model_fields_set}
        if data.is_open == 1 and keep_counts:
            previous = db.get(DayClosure, key)
            if previous and previous.version == data.expected_version:
                observed = {line['meal_id']: line['unserved_portions'] for line in previous.lines
                            if line['meal_id'] in keep_counts and line.get('unserved_portions') is not None}
                for line in lines:
                    if line['meal_id'] in observed:
                        line['unserved_portions'] = observed[line['meal_id']]
        changed = db.execute(update(DayClosure).where(
            DayClosure.organization_id == key[0], DayClosure.branch_id == key[1], DayClosure.business_date == key[2],
            DayClosure.version == data.expected_version, DayClosure.status == 'draft').values(
            version=data.expected_version + 1, is_open=data.is_open, lines=lines, updated_by=user.id, updated_at=now())).rowcount
        if not changed:
            stored = db.get(DayClosure, key, populate_existing=True)
            if stored is not None and stored.status == 'closed':
                raise DayCloseError('DAY_CLOSED', 'Күн жабылған. Өзгерту үшін алдымен себебін көрсетіп қайта ашыңыз.', 409)
            raise DayCloseError('STALE_VERSION', 'Жобаны басқа пайдаланушы өзгерткен. Жаңартып, қайта тексеріңіз.', 409)
    return policy


def _receipt_zero_sales(db, closure):
    """Pre-seal and demo days keep the exact close response, including unchanged sales."""
    doc = Idempotency.response
    receipts = db.execute(select(doc['meals'], doc['recorded_counts']).where(
        Idempotency.organization_id == closure.organization_id, Idempotency.actor_id == closure.closed_by,
        doc['branch_id'].as_string() == closure.branch_id, doc['business_date'].as_string() == closure.business_date,
        cast(doc['version'], String) == str(closure.version), doc['status'].as_string() == 'closed',
        cast(doc['is_open'], String) == '0', doc['data_origin'].as_string() == closure.data_origin,
        doc['recorded_counts']['inserted'].as_string().is_not(None)).limit(2)).all()
    if len(receipts) != 1:
        return None
    meals, counts = receipts[0]
    if not isinstance(meals, list) or not isinstance(counts, dict):
        return None
    quantities = [counts.get(field) for field in ('inserted', 'updated', 'unchanged')]
    if any(type(n) is not int or n < 0 for n in quantities) or sum(quantities) != len(meals):
        return None
    rows = []
    for item in meals:
        row = item.get('recorded') if isinstance(item, dict) else None
        if not isinstance(row, dict) or row.get('meal_id') != item.get('meal_id'):
            return None
        rows.append(row)
    return rows


def _closed_zero_sales(db, closure, finalization, closing_sales):
    # At the instant of closing, parsed facts are locked in the same transaction;
    # later reads use precisely that version's seal or transaction receipt.
    if closing_sales is not None:
        rows = closing_sales
    elif finalization:
        if finalization['closure_version'] != closure.version:
            return None
        rows = db.scalar(select(DayFinalization.sealed_sales).where(
            DayFinalization.id == finalization['id'], DayFinalization.organization_id == closure.organization_id,
            DayFinalization.branch_id == closure.branch_id, DayFinalization.business_date == closure.business_date))
        try:
            if not isinstance(rows, list) or sales_digest(rows) != finalization['sales_sha256']:
                return None
        except (TypeError, KeyError, ValueError):
            return None
    else:
        rows = _receipt_zero_sales(db, closure)
    if rows is None:
        return None
    confirmed = {}
    for row in rows:
        meal_id = row.get('meal_id')
        if (not isinstance(meal_id, str) or not meal_id or meal_id in confirmed
                or row.get('branch_id') != closure.branch_id or row.get('date') != closure.business_date
                or row.get('data_origin') != closure.data_origin
                or any(type(row.get(key)) is not int or row[key] != 0
                       for key in ('is_open', 'units_sold', 'available_portions', 'stockout_flag', 'promo'))):
            return None
        confirmed[meal_id] = row
    return confirmed


def _working_plan_reference(db, organization_id, branch_id, target_date):
    """Read the current explicit choice in the caller's snapshot. No choice implies no quantity."""
    reference = dict(selection_id=None, selection_version=None, production_plan_id=None, plan_name=None,
                     freshness='unknown', reason='no_working_plan')
    choice = db.scalar(select(WorkingPlanSelection).filter_by(
        organization_id=organization_id, branch_id=branch_id, target_date=target_date
    ).order_by(WorkingPlanSelection.version.desc()).limit(1))
    if choice is None:
        return reference, {}
    reference.update(selection_id=choice.id, selection_version=choice.version, reason='plan_unverified')
    documents = db.execute(select(ProductionPlan, Forecast).join(Forecast, Forecast.id == ProductionPlan.forecast_id).where(
        ProductionPlan.id == choice.production_plan_id, Forecast.id == choice.forecast_id,
        ProductionPlan.organization_id == organization_id, Forecast.organization_id == organization_id,
        ProductionPlan.branch_id == branch_id, Forecast.branch_id == branch_id, ProductionPlan.target_date == target_date
    )).one_or_none()
    if documents is None:
        return reference, {}
    plan, forecast = documents
    try:
        context = forecast_context(db, organization_id, forecast)
        if (forecast.result.get('execution_context') != context or plan.document.get('execution_context') != context
                or any(plan.document.get(key) != context[key] or getattr(choice, key) != context[key]
                       for key in ('data_origin', 'usage_mode'))):
            return reference, {}
        freshness = selected_freshness(db, organization_id, branch_id, target_date,
                                       {'forecast_id': forecast.id, 'production_plan_id': plan.id})
    except (HTTPException, DataPolicyError, ValueError, TypeError, KeyError, AttributeError):
        # A broken selection must never prevent entering or viewing actual sales.
        return reference, {}
    if freshness == 'unknown':
        return reference, {}
    reference.update(production_plan_id=plan.id, plan_name=plan.document.get('name'), freshness=freshness,
                     reason='plan_changed' if freshness == 'changed' else None)
    quantities = {row['meal_id']: row['portions'] for row in plan.document['portions']} if freshness == 'unchanged' else {}
    return reference, quantities


def day_close_view_document(db, user, branch_id, day, policy, *, closing_sales=None):
    text = day.isoformat()
    closure = db.get(DayClosure, (user.organization_id, branch_id, text))
    menu = _menu(db, user.organization_id)
    lines = {line['meal_id']: line for line in closure.lines} if closure else {}
    finalization = current_finalization(db, user.organization_id, branch_id, text) if policy['data_origin'] == 'REAL' else None
    menu_basis = 'current_catalog'
    if closure and closure.status == 'closed' and closure.is_open == 0:
        signed = _closed_zero_sales(db, closure, finalization, closing_sales)
        recorded = signed or {}
        menu_basis = 'closure_zero_sales' if signed is not None else 'unavailable'
        meal_ids = recorded
    else:
        recorded = {mid: item.data for mid, item in _sales_on(db, user.organization_id, branch_id, text).items()}
        if closure and closure.status == 'closed':
            menu_basis = 'closure_lines' if lines and closure.is_open == 1 else 'unavailable'
            meal_ids = lines if menu_basis == 'closure_lines' else {}
    if menu_basis != 'current_catalog':
        current_catalog = {str(row['meal_id']): row for row in menu}
        menu = [current_catalog.get(mid, {'meal_id': mid}) for mid in sorted(meal_ids)]
    state = completeness(closure, menu)
    if menu_basis == 'unavailable':
        state['complete'] = False
        state['counts']['meals'] = None
        if closure.is_open != 0:
            state['counts'] = {key: None for key in state['counts']}
    previous = (_sales_on(db, user.organization_id, branch_id, (day - timedelta(days=1)).isoformat())
                if day > date.min else {})
    plan_reference, planned = _working_plan_reference(db, user.organization_id, branch_id, text)
    people = {u.id: u.email for u in db.scalars(select(User).where(User.organization_id == user.organization_id))}
    meals = []
    for row in menu:
        meal_id = str(row['meal_id'])
        meals.append({'meal_id': meal_id, 'meal_name': row.get('meal_name'), 'base_price_kzt': row.get('base_price_kzt'),
                      'entry': lines.get(meal_id), 'recorded': recorded.get(meal_id),
                      # Reference only: never copied into today's facts.
                      'reference': {'previous_day_units_sold': previous[meal_id].data.get('units_sold') if meal_id in previous else None,
                                    'planned_portions': planned.get(meal_id)}})
    if finalization:
        # Keep the operator's source authorization reference internal.
        finalization['source_context']['source'].pop('authorization_reference', None)
    return {'branch_id': branch_id, 'business_date': text, 'default_date': policy['default'].isoformat(),
            'data_origin': policy['data_origin'], 'closable': day <= policy['editable_until'],
            'supports_finalization': policy['data_origin'] == 'REAL',
            'service_end_required': policy['data_origin'] == 'REAL' and day > policy['closable_until'],
            'finalization': finalization,
            'status': closure.status if closure else 'none', 'version': closure.version if closure else 0,
            'is_open': closure.is_open if closure else None, 'meals': meals, 'menu_basis': menu_basis,
            'completeness': state, 'production_plan_id': plan_reference['production_plan_id'], 'plan_reference': plan_reference,
            'updated_by': people.get(closure.updated_by) if closure else None, 'updated_at': closure.updated_at if closure else None,
            'closed_by': people.get(closure.closed_by) if closure and closure.closed_by else None,
            'closed_at': closure.closed_at if closure else None, 'reason': closure.reason if closure else None,
            'batch_ids': closure.batch_ids if closure else []}


def register_day_close_routes(app, *, current, get_db, roles, branch_access, fail, audit):
    def problem(exc):
        detail = {'code': exc.code, 'message': exc.message}
        if exc.details is not None:
            detail['details'] = exc.details
        raise HTTPException(exc.status, detail)

    def receipt(db, user, key, digest):
        old = db.scalar(select(Idempotency).where(Idempotency.organization_id == user.organization_id,
                                                  Idempotency.actor_id == user.id, Idempotency.key == key))
        if old and old.payload_hash != digest:
            fail('IDEMPOTENCY_CONFLICT', 'Кілт басқа сұрауға қолданылған.', 409)
        return old.response if old else None

    def require_key(key):
        if not key or len(key) > 128:
            fail('IDEMPOTENCY_REQUIRED', 'Idempotency-Key тақырыбы қажет.', 422)

    def closed_dates(db, user, branch_id):
        return {row.business_date for row in db.scalars(select(DayClosure).where(
            DayClosure.organization_id == user.organization_id, DayClosure.branch_id == branch_id,
            DayClosure.status == 'closed'))}

    def check_day(policy, day, *, closing=False):
        if day > policy['editable_until']:
            raise DayCloseError('BUSINESS_DATE_IN_FUTURE', 'Бұл күн әлі келген жоқ.', 422)
        if closing and day > policy['closable_until'] and policy['data_origin'] != 'REAL':
            raise DayCloseError('BUSINESS_DATE_NOT_CLOSED', 'Күн аяқталғаннан кейін ғана жабылады. Әзірге жоба ретінде сақтаңыз.', 409)

    view = day_close_view_document
    from .kitchen_losses import kitchen_report_snapshot
    read_snapshot = kitchen_report_snapshot(get_db)

    @app.get('/api/v1/day-close')
    def day_close_view(branch_id: str, business_date: date | None = Query(None), db=Depends(read_snapshot), user=Depends(current)):
        roles(user, 'admin', 'manager', 'analyst');branch_access(db, user, branch_id)
        try:
            policy = day_policy(db, user.organization_id, closed_dates(db, user, branch_id))
            day = business_date or policy['default']
            check_day(policy, day)
        except DayCloseError as exc:
            problem(exc)
        return view(db, user, branch_id, day, policy)

    @app.put('/api/v1/day-close')
    def save_draft(data: DraftInput, idempotency_key: str | None = Header(None), user=Depends(current), db=Depends(get_db)):
        roles(user, 'admin', 'manager');branch_access(db, user, data.branch_id);require_key(idempotency_key)
        payload = _draft_payload(data, request=True)
        digest = _digest({'action': 'draft', **payload})
        replay = receipt(db, user, idempotency_key, digest)
        if replay is not None:
            return replay
        try:
            policy = save_draft_record(db, user, data)
            db.expire_all()
            result = view(db, user, data.branch_id, data.business_date, policy)
            db.add(Idempotency(id=hashlib.sha256((idempotency_key + user.id).encode()).hexdigest()[:32] + digest[:32],
                               organization_id=user.organization_id, actor_id=user.id, key=idempotency_key,
                               payload_hash=digest, response=result))
            db.commit()
            return result
        except DayCloseError as exc:
            db.rollback()
            problem(exc)
        except IntegrityError:
            db.rollback()
            replay = receipt(db, user, idempotency_key, digest)
            if replay is not None:
                return replay
            fail('STALE_VERSION', 'Жобаны басқа пайдаланушы өзгерткен. Жаңартып, қайта тексеріңіз.', 409)

    @app.post('/api/v1/day-close/close')
    def close_day(data: CloseInput, idempotency_key: str | None = Header(None), user=Depends(current), db=Depends(get_db)):
        roles(user, 'admin', 'manager');branch_access(db, user, data.branch_id);require_key(idempotency_key)
        reason = data.correction_reason.strip() if data.correction_reason else None
        if reason is not None and len(reason) < 3:
            fail('CORRECTION_REASON_REQUIRED', 'Түзету себебі кемінде 3 таңба болуы керек.', 422)
        close_payload = data.model_dump(mode='json')
        if close_payload['service_end'] is None:
            del close_payload['service_end']  # Preserve pre-extension close request hashes.
        digest = _digest({'action': 'close', **close_payload})
        replay = receipt(db, user, idempotency_key, digest)
        if replay is not None:
            return replay
        day = data.business_date.isoformat()
        key = (user.organization_id, data.branch_id, day)
        try:
            policy = day_policy(db, user.organization_id)
            check_day(policy, data.business_date, closing=True)
            closure = db.get(DayClosure, key)
            if closure is None or closure.version != data.expected_version:
                raise DayCloseError('STALE_VERSION', 'Жоба өзгерген. Жаңартып, қайта тексеріңіз.', 409)
            if closure.status != 'draft':
                raise DayCloseError('DAY_CLOSED', 'Күн бұрын жабылған.', 409)
            if closure.data_origin != policy['data_origin']:
                raise DayCloseError('DATA_ORIGIN_MISMATCH', 'Жобаның дерек режимі өзгерген.', 409)
            menu = _menu(db, user.organization_id)
            state = completeness(closure, menu)
            if not state['complete']:
                raise DayCloseError('DAY_INCOMPLETE', 'Күнді жабу үшін деректер толық емес.', 422, state)
            rows = sales_rows(closure, menu, policy['data_origin'])
            parsed, errors = parse_csv('daily_sales', csv_text(rows), expected_origin=policy['data_origin'])
            if errors:
                raise DayCloseError('DAY_ROWS_INVALID', 'Сатылым жолдары тексеруден өтпеді.', 422, errors[:50])
            prepared = None
            if policy['data_origin'] == 'REAL':
                prepared = prepare_finalization(db, user, closure, canonical_rows=parsed,
                    service_end=data.service_end.model_dump() if data.service_end is not None else None)
            elif data.service_end is not None:
                raise DayCloseError('SERVICE_END_INVALID', 'Бұл растау тек REAL режиміне арналған.', 422)
            recorded = _sales_on(db, user.organization_id, data.branch_id, day)
            fresh = [row for row in parsed if row['meal_id'] not in recorded]
            changed = [row for row in parsed if row['meal_id'] in recorded and row_digest(recorded[row['meal_id']].data) != row_digest(row)]
            unchanged = len(parsed) - len(fresh) - len(changed)
            listed = {row['meal_id'] for row in parsed}
            orphaned = sorted(meal_id for meal_id in recorded if meal_id not in listed)
            if orphaned:
                raise DayCloseError('RECORDED_SALES_NOT_LISTED', 'Бұл күнге сақталған сатылымы бар тағам «ұсынылмады» деп белгіленген.', 409,
                                    [{'meal_id': meal_id, 'recorded': recorded[meal_id].data} for meal_id in orphaned])
            if changed and not reason:
                raise DayCloseError('DAY_CONFLICT', 'Бұл күнге басқа мәндер сақталған. Түзету себебін көрсетіңіз.', 409,
                                    [{'meal_id': row['meal_id'], 'recorded': recorded[row['meal_id']].data, 'entered': row} for row in changed])
            if policy['data_origin'] == 'REAL':
                context = policy_context(db, user.organization_id)
                source = {**{field: context['source'][field] for field in ('source_id', 'mapping_version')}, 'channel': 'day_close'}
            else:
                source = {'source_id': 'manual_day_close', 'mapping_version': 'day-close-v1', 'channel': 'day_close'}
            batches, counts = [], {'inserted': len(fresh), 'updated': len(changed), 'unchanged': unchanged}
            for mode, part in (('append', fresh), ('correction', changed)):
                if not part:
                    continue
                permit = make_day_close_import_permit(prepared, mode=mode, canonical_rows=part) if prepared else None
                preview = preview_import(db, user, kind='daily_sales', csv_text=csv_text(part), mode=mode,
                                         reason=reason if mode == 'correction' else None, source=source, _day_close_permit=permit)
                if preview['errors']:
                    raise DayCloseError('DAY_ROWS_INVALID', 'Сатылым жолдары тексеруден өтпеді.', 422, preview['errors'][:50])
                commit_import(db, user, preview['id'], 'day-close:' + hashlib.sha256((idempotency_key + mode).encode()).hexdigest()[:48],
                              _day_close_permit=permit)
                batches.append(preview['id'])
            moved = db.execute(update(DayClosure).where(
                DayClosure.organization_id == key[0], DayClosure.branch_id == key[1], DayClosure.business_date == key[2],
                DayClosure.version == data.expected_version, DayClosure.status == 'draft').values(
                status='closed', version=data.expected_version + 1, closed_by=user.id, closed_at=now(),
                updated_by=user.id, updated_at=now(), batch_ids=batches, reason=reason)).rowcount
            if not moved:
                raise DayCloseError('STALE_VERSION', 'Жоба өзгерген. Жаңартып, қайта тексеріңіз.', 409)
            if prepared:
                finish_finalization(db, user, prepared)
            audit(db, user, 'day_close.closed', f'{data.branch_id}:{day}', data.branch_id,
                  {'business_date': day, 'version': data.expected_version + 1, 'is_open': closure.is_open, **counts,
                   'not_offered': state['counts']['not_offered'], 'batch_ids': batches, 'reason': reason,
                   'kitchen': [{'meal_id': line['meal_id'], 'meal_name': next((row.get('meal_name') for row in menu
                                     if str(row['meal_id']) == line['meal_id']), None),
                                'units_sold': line['units_sold'], **line['kitchen']}
                               for line in closure.lines if line.get('kitchen') is not None]})
            db.flush();db.expire_all()
            result = {**view(db, user, data.branch_id, data.business_date, policy, closing_sales=parsed), 'recorded_counts': counts}
            from .forecast_review import capture_day_snapshot
            capture_day_snapshot(db, user.organization_id, data.branch_id, day)
            db.add(Idempotency(id=hashlib.sha256((idempotency_key + user.id).encode()).hexdigest()[:32] + digest[:32],
                               organization_id=user.organization_id, actor_id=user.id, key=idempotency_key,
                               payload_hash=digest, response=result))
            db.commit()
            return result
        except (DayCloseError, FinalizationError) as exc:
            db.rollback()
            problem(exc)
        except ImportProblem as exc:
            db.rollback()
            fail(exc.code, exc.message, exc.status)
        except IntegrityError:
            db.rollback()
            replay = receipt(db, user, idempotency_key, digest)
            if replay is not None:
                return replay
            fail('CONCURRENT_CLOSE', 'Күнді бір уақытта басқа пайдаланушы жапты. Жаңартып көріңіз.', 409)

    @app.post('/api/v1/day-close/reopen')
    def reopen_day(data: ReopenInput, idempotency_key: str | None = Header(None), user=Depends(current), db=Depends(get_db)):
        roles(user, 'admin', 'manager');branch_access(db, user, data.branch_id);require_key(idempotency_key)
        reason = data.reason.strip()
        if len(reason) < 3:
            fail('REOPEN_REASON_REQUIRED', 'Қайта ашу себебі кемінде 3 таңба болуы керек.', 422)
        digest = _digest({'action': 'reopen', **data.model_dump(mode='json')})
        replay = receipt(db, user, idempotency_key, digest)
        if replay is not None:
            return replay
        day = data.business_date.isoformat()
        try:
            policy = day_policy(db, user.organization_id)
        except DayCloseError as exc:
            problem(exc)
        from .forecast_review import capture_day_snapshot
        # Preserve the previously closed comparison before an explicit correction.
        # The snapshot shares the reopen transaction and cannot survive its rollback.
        capture_day_snapshot(db, user.organization_id, data.branch_id, day)
        moved = db.execute(update(DayClosure).where(
            DayClosure.organization_id == user.organization_id, DayClosure.branch_id == data.branch_id,
            DayClosure.business_date == day, DayClosure.version == data.expected_version, DayClosure.status == 'closed').values(
            status='draft', version=data.expected_version + 1, updated_by=user.id, updated_at=now(), reason=reason)).rowcount
        if not moved:
            db.rollback()
            fail('STALE_VERSION', 'Күн өзгерген немесе жабылмаған. Жаңартып көріңіз.', 409)
        revoke_finalization(db, user.organization_id, data.branch_id, day, actor_id=user.id, reason=reason)
        audit(db, user, 'day_close.reopened', f'{data.branch_id}:{day}', data.branch_id,
              {'business_date': day, 'version': data.expected_version + 1, 'reason': reason})
        db.flush();db.expire_all()
        result = view(db, user, data.branch_id, data.business_date, policy)
        db.add(Idempotency(id=hashlib.sha256((idempotency_key + user.id).encode()).hexdigest()[:32] + digest[:32],
                           organization_id=user.organization_id, actor_id=user.id, key=idempotency_key,
                           payload_hash=digest, response=result))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            replay = receipt(db, user, idempotency_key, digest)
            if replay is not None:
                return replay
            fail('STALE_VERSION', 'Күн өзгерген. Жаңартып көріңіз.', 409)
        return result
