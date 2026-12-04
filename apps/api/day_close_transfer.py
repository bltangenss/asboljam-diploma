"""Explicit sales-file prefill of a human-completed day draft, never a sales import.

One aggregate row per known meal, one selected day and branch. Preview is transient.
Apply fills only unknown units/optional unit price through the normal draft CAS;
availability, flags, opening status and kitchen measurements remain untouched.
"""
from copy import deepcopy
import csv
from datetime import date
from decimal import Decimal, InvalidOperation
import hashlib
import json
import re
from typing import Annotated, Literal
import uuid

from fastapi import Depends, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from scripts import adapt_pos_csv as adapter
from scripts import pos_headers
from .data_policy import ensure_rows, policy_context
from .day_close import (DayCloseError, DraftInput, _menu, day_close_view_document,
                        day_policy, save_draft_record)
from .db import Audit, DayClosure, Idempotency
from .pos_import import check_mapping, inspect_text
from .pos_file_transport import FileInput, receive


VERSION = 'day-close-transfer-v1'
FIELDS = {'meal_id', 'units_sold', 'price_kzt', 'date', 'branch_id', 'data_origin'}
MAX_ROWS = 1000
MAX_ERRORS = 100
Column = Annotated[str, Field(min_length=1, max_length=128)]


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class TransferMapping(Strict):
    columns: dict[str, Column] = Field(max_length=6)
    date_format: Literal['%Y-%m-%d', '%d.%m.%Y', '%d/%m/%Y'] = '%Y-%m-%d'
    decimal_separator: Literal['.', ','] = '.'
    ignored_columns: list[Column] = Field(default_factory=list, max_length=64)


class TransferSource(Strict):
    source_id: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,64}$')
    mapping_version: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,64}$')
    declared_original_sha256: str | None = Field(default=None, pattern=r'^[a-fA-F0-9]{64}$')


class TransferPreviewInput(FileInput):
    branch_id: str = Field(min_length=1, max_length=64)
    business_date: date
    expected_version: int = Field(strict=True, ge=0)
    delimiter: Literal[',', ';', '\t'] = ','
    mapping: TransferMapping
    declared_data_origin: Literal['REAL', 'SYNTHETIC']
    declared_sales_unit: Literal['portion']
    declared_currency: Literal['KZT']
    source: TransferSource
    acknowledge_file_scope: bool = Field(strict=True)


class TransferApplyInput(TransferPreviewInput):
    proposal_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    acknowledge_draft_only: bool = Field(strict=True)


class TransferError(DayCloseError):
    pass


def _reject(code, message, status=422, details=None):
    raise TransferError(code, message, status, details)


def _hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def _parse(data, menu, document):
    header = inspect_text(document, data.delimiter, _reject)
    columns = data.mapping.columns
    ignored = data.mapping.ignored_columns
    check_mapping(header, columns, _reject)
    if (not {'meal_id', 'units_sold'} <= set(columns) or set(columns) - FIELDS
            or len(set(columns.values())) != len(columns) or len(set(ignored)) != len(ignored)
            or set(ignored) & set(columns.values())
            or set(header['headers']) != set(columns.values()) | set(ignored)):
        _reject('POS_MAPPING_INVALID', 'Бағандарды бір рет сәйкестендіріңіз немесе артық бағандарды анық белгілеңіз.')
    mapping = {**data.mapping.model_dump(), 'declared_data_origin': data.declared_data_origin}
    report = {'kind': 'day_close_sales_transfer', 'branch_id': data.branch_id,
              'business_date': data.business_date.isoformat(), 'expected_version': data.expected_version,
              'valid': False, 'can_apply': False, 'proposal_sha256': None,
              'received_text_sha256': document.text_sha256, **document.file_evidence(),
              'mapping_sha256': _hash({'version': VERSION, 'delimiter': data.delimiter, 'mapping': mapping}),
              'counts': {'rows_seen': 0, 'rows_checked': 0, 'matched_meals': 0,
                         'filled_fields': 0, 'unchanged_fields': 0},
              'scan_complete': False, 'errors': [], 'conflicts': [], 'preview': [],
              'draft_only': True, 'operational_writes': False}
    rows, seen = [], set()
    def error(number, field, code):
        if len(report['errors']) < MAX_ERRORS:
            report['errors'].append({'row_number': number, 'field': field, 'code': code})
    stream, header_row = adapter.pos_table(document.text.removeprefix('\ufeff'), data.delimiter)
    reader = csv.DictReader(stream, delimiter=data.delimiter, strict=True)
    try:
        for number, values in enumerate(reader, header_row + 1):
            report['counts']['rows_seen'] += 1
            if report['counts']['rows_seen'] > MAX_ROWS:
                error(number, 'file', 'TOO_MANY_ROWS'); break
            report['counts']['rows_checked'] += 1
            before = len(report['errors'])
            if None in values or any(value is None for value in values.values()):
                error(number, 'row', 'COLUMN_COUNT_MISMATCH')
                if len(report['errors']) >= MAX_ERRORS:
                    break
                continue
            if any(adapter.PII_VALUE.search(value) for value in values.values()):
                error(number, 'row', 'POSSIBLE_PERSONAL_DATA')
                if len(report['errors']) >= MAX_ERRORS:
                    break
                continue
            row = {'price_kzt': None}
            # Units supplied in an export remain binding, even if the column was
            # explicitly left out of the draft mapping. Never convert quantities.
            for column, meaning in header['unit_columns'].items():
                value = pos_headers.normalized(values[column])
                if value and value not in pos_headers.UNIT_VALUES[meaning]:
                    code = 'SALES_UNIT_MISMATCH' if meaning == 'sales_unit' else 'CURRENCY_MISMATCH'
                    error(number, meaning, code)
            for field, column in columns.items():
                value = values[column].strip()
                if field == 'price_kzt' and not value:
                    continue
                try:
                    parsed = adapter._value(field, value, mapping)
                    if field == 'price_kzt':
                        quantity = Decimal(parsed)
                        if len(parsed) > 32 or quantity != quantity.quantize(Decimal('0.000000001')):
                            raise ValueError('INVALID_DECIMAL')
                    row[field] = int(parsed) if field == 'units_sold' else parsed
                except (ValueError, InvalidOperation) as exc:
                    code = str(exc)
                    if not re.fullmatch(r'[A-Z_]+', code):
                        code = 'INVALID_DATE' if field == 'date' else 'INVALID_VALUE'
                    error(number, field, code)
            if len(report['errors']) == before:
                if row['meal_id'] not in menu:
                    error(number, 'meal_id', 'MEAL_UNKNOWN')
                if row['meal_id'] in seen:
                    error(number, 'meal_id', 'DUPLICATE_KEY')
                seen.add(row['meal_id'])
                if row.get('date', data.business_date.isoformat()) != data.business_date.isoformat():
                    error(number, 'date', 'DATE_SCOPE_MISMATCH')
                if row.get('branch_id', data.branch_id) != data.branch_id:
                    error(number, 'branch_id', 'BRANCH_SCOPE_MISMATCH')
            if len(report['errors']) == before:
                rows.append(row)
            if len(report['errors']) >= MAX_ERRORS:
                break
        else:
            report['scan_complete'] = True
    except (csv.Error, UnicodeError):
        error(report['counts']['rows_seen'] + header_row + 1, 'file', 'CSV_INVALID')
    if not report['counts']['rows_seen']:
        error(header_row, 'file', 'NO_ROWS')
    report['valid'] = not report['errors'] and report['scan_complete']
    return (rows if report['valid'] else []), report


def draft_state(db, user, data, context):
    policy = day_policy(db, user.organization_id)
    if data.business_date > policy['editable_until']:
        _reject('BUSINESS_DATE_IN_FUTURE', 'Бұл күн әлі келген жоқ.')
    closure = db.get(DayClosure, (user.organization_id, data.branch_id, data.business_date.isoformat()), populate_existing=True)
    if closure and closure.status == 'closed':
        _reject('DAY_CLOSED', 'Жабылған күнді алдымен себебін көрсетіп қайта ашыңыз.', 409)
    version = closure.version if closure else 0
    if version != data.expected_version:
        _reject('STALE_VERSION', 'Жоба өзгерген. Сақталған нұсқаны жаңартып тексеріңіз.', 409)
    if closure and closure.data_origin != context['data_origin']:
        _reject('DATA_ORIGIN_MISMATCH', 'Жобаның дерек режимі өзгерген.', 409)
    menu = {str(row['meal_id']): row for row in _menu(db, user.organization_id)}
    ensure_rows(context, list(menu.values()))
    return closure, version, menu


def proposal(db, user, data, context, document=None):
    closure, version, menu = draft_state(db, user, data, context)
    if document is None:
        document = receive(data, _reject, data.source.declared_original_sha256)
    rows, report = _parse(data, menu, document)
    if document.file_sha256 is not None:
        report['original_hash_verified'] = data.source.declared_original_sha256 is not None
    report.update(data_origin=context['data_origin'], usage_mode=context['usage_mode'])
    merged = {line['meal_id']: deepcopy(line) for line in closure.lines} if closure else {}
    for row in rows:
        meal = row['meal_id']
        line = merged.setdefault(meal, {'meal_id': meal})
        filled = []
        if closure and closure.is_open == 0 or line.get('state') == 'not_offered':
            report['conflicts'].append({'meal_id': meal, 'field': 'state', 'code': 'DAY_STATE_CONFLICT',
                'current': 'closed' if closure and closure.is_open == 0 else 'not_offered', 'incoming': 'sales_file'})
        for field in ('units_sold', 'price_kzt'):
            incoming = row.get(field)
            if incoming is None:
                continue
            current = line.get(field)
            if current is None:
                line[field] = incoming; filled.append(field)
                report['counts']['filled_fields'] += 1
            elif (Decimal(str(current)) == Decimal(str(incoming)) if field == 'price_kzt' else current == incoming):
                report['counts']['unchanged_fields'] += 1
            else:
                report['conflicts'].append({'meal_id': meal, 'field': field, 'code': 'KNOWN_VALUE_CONFLICT',
                                            'current': current, 'incoming': incoming})
        report['preview'].append({'meal_id': meal, 'meal_name': menu[meal].get('meal_name'),
            'units_sold': row['units_sold'], 'price_kzt': row.get('price_kzt'), 'filled_fields': filled})
    report['counts']['matched_meals'] = len(rows)
    report['can_apply'] = bool(report['valid'] and not report['conflicts'] and report['counts']['filled_fields'])
    if len(merged) > MAX_ROWS:
        _reject('TRANSFER_DRAFT_LIMIT', 'Бір күннің жобасында 1000 тағамнан артық болмауы керек.')
    draft = DraftInput(branch_id=data.branch_id, business_date=data.business_date, expected_version=version,
        is_open=closure.is_open if closure else None, lines=[merged[key] for key in sorted(merged)])
    if report['valid']:
        report['proposal_sha256'] = _hash({'version': VERSION, 'organization_id': user.organization_id,
            'actor_id': user.id, 'branch_id': data.branch_id, 'business_date': data.business_date.isoformat(),
            'expected_version': version, 'source_context': context, 'source': data.source.model_dump(exclude_none=True),
            'received_text_sha256': report['received_text_sha256'], 'mapping_sha256': report['mapping_sha256'],
            'draft': draft.model_dump(mode='json'), 'preview': report['preview'], 'conflicts': report['conflicts'],
            **document.file_evidence()})
    return report, draft


def transfer_receipt(db, user, key, digest):
    old = db.scalar(select(Idempotency).where(Idempotency.organization_id == user.organization_id,
        Idempotency.actor_id == user.id, Idempotency.key == key))
    if old and old.payload_hash != digest:
        _reject('IDEMPOTENCY_CONFLICT', 'Кілт басқа сұрауға қолданылған.', 409)
    return deepcopy(old.response) if old else None

def commit_prefill(db, user, data, context, report, draft, idempotency_key, digest, *, action, extra=None):
    policy = save_draft_record(db, user, draft)
    transfer = {key: report[key] for key in ('proposal_sha256', 'received_text_sha256', 'mapping_sha256')}
    if 'received_file_sha256' in report:
        transfer.update(received_file_sha256=report['received_file_sha256'], received_file_encoding=report['received_file_encoding'],
                        original_hash_verified=report['original_hash_verified'])
    transfer.update(extra or {})
    transfer.update(matched_meals=report['counts']['matched_meals'], filled_fields=report['counts']['filled_fields'], draft_only=True)
    db.add(Audit(id=uuid.uuid4().hex, organization_id=user.organization_id, actor_id=user.id, branch_id=data.branch_id,
        action=action, entity_id=data.branch_id + ':' + data.business_date.isoformat(),
        details={**transfer, 'business_date': data.business_date.isoformat(), 'version': data.expected_version + 1,
                 'data_origin': context['data_origin'], 'usage_mode': context['usage_mode']}))
    db.flush(); db.expire_all()
    result = {**day_close_view_document(db, user, data.branch_id, data.business_date, policy), 'transfer': transfer}
    db.add(Idempotency(id=uuid.uuid4().hex, organization_id=user.organization_id, actor_id=user.id,
        key=idempotency_key, payload_hash=digest, response=result))
    db.commit()
    return result


def register_day_close_transfer_routes(app, *, current, get_db, roles, branch_access, fail):
    def problem(exc):
        detail = {'code': exc.code, 'message': exc.message}
        if exc.details is not None:
            detail['details'] = exc.details
        raise HTTPException(exc.status, detail)

    def authorize(db, user, data):
        roles(user, 'admin', 'manager'); branch_access(db, user, data.branch_id)
        context = policy_context(db, user.organization_id)
        if context['data_origin'] is None:
            _reject('TENANT_DATA_POLICY_REQUIRED', 'Деректер режимі қолжетімсіз.', 403)
        if context['source'] and context['source']['branch_id'] != data.branch_id:
            _reject('SOURCE_BRANCH_MISMATCH', 'Дерек көзінің бөлімшесі сәйкес емес.', 403)
        if data.declared_data_origin != context['data_origin']:
            _reject('POS_ORIGIN_MISMATCH', 'Файлдың шығу тегін тексеріңіз.')
        if context['source'] and any(getattr(data.source, key) != context['source'][key] for key in ('source_id', 'mapping_version')):
            _reject('SOURCE_PROFILE_MISMATCH', 'Тіркелген дерек көзін таңдаңыз.')
        if data.acknowledge_file_scope is not True:
            _reject('TRANSFER_CONFIRM_REQUIRED', 'Файлдың таңдалған күн мен бөлімшеге тиесілі екенін растаңыз.')
        return context

    @app.post('/api/v1/day-close/transfer/preview')
    def preview(data: TransferPreviewInput, user=Depends(current), db=Depends(get_db)):
        try:
            context = authorize(db, user, data)
            report, _ = proposal(db, user, data, context)
            return report
        except DayCloseError as exc:
            problem(exc)

    @app.post('/api/v1/day-close/transfer/apply')
    def apply(data: TransferApplyInput, idempotency_key: str | None = Header(None), user=Depends(current), db=Depends(get_db)):
        try:
            context = authorize(db, user, data)
            if not idempotency_key or len(idempotency_key) > 128 or not idempotency_key.strip():
                _reject('IDEMPOTENCY_REQUIRED', 'Idempotency-Key тақырыбы қажет.')
            if data.acknowledge_draft_only is not True:
                _reject('TRANSFER_CONFIRM_REQUIRED', 'Бұл тек толықтырылатын жоба екенін растаңыз.')
            document = receive(data, _reject, data.source.declared_original_sha256)
            request = data.model_dump(mode='json', exclude={'csv_text','file_base64'})
            request['source'] = data.source.model_dump(exclude_none=True)
            digest = _hash({'action': VERSION, 'request': request, 'received_text_sha256': document.text_sha256,
                            **document.file_evidence()})
            old = transfer_receipt(db, user, idempotency_key, digest)
            if old is not None:
                return old
            report, draft = proposal(db, user, data, context, document)
            if not report['valid']:
                _reject('TRANSFER_INVALID', 'Файл қателерін түзетіңіз. Ешбір жол көшірілген жоқ.', details=report)
            if report['conflicts']:
                _reject('TRANSFER_CONFLICT', 'Белгілі мәндермен қайшылық бар. Жобаны қолмен тексеріңіз.', 409, report)
            if not report['can_apply']:
                _reject('TRANSFER_NO_CHANGES', 'Бұл мәндер жобада бұрыннан бар.', 409)
            if data.proposal_sha256 != report['proposal_sha256']:
                _reject('TRANSFER_PREVIEW_CHANGED', 'Файл, сәйкестік не жоба өзгерген. Қайта тексеріңіз.', 409)
            return commit_prefill(db, user, data, context, report, draft, idempotency_key, digest,
                                  action='day_close.sales_file_prefilled')
        except DayCloseError as exc:
            db.rollback(); problem(exc)
        except IntegrityError:
            db.rollback()
            try:
                old = transfer_receipt(db, user, idempotency_key, digest)
                if old is not None:
                    return old
            except DayCloseError as exc:
                problem(exc)
            fail('STALE_VERSION', 'Жоба өзгерген. Қайта тексеріңіз.', 409)
