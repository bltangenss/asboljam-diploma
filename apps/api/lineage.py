"""Canonical row fingerprints and immutable calculation input provenance.

Decimal representation is normalized only for comparison, never in stored rows.
Freshness is derived from current data and revision history; saved computations
remain immutable. Collection selectors also detect newly added relevant rows.
"""
from collections import namedtuple
from copy import deepcopy
from decimal import Decimal, InvalidOperation
from functools import lru_cache
import hashlib
import json
import re

from sqlalchemy import Text, and_, cast, func, select

from .db import Record
from .importing import DECIMAL_FIELDS, SCHEMAS, natural_key


VERSION = 'canonical-v1'
SELECTOR_FIELDS = ('kind', 'branch_id', 'date_lte', 'snapshot_date', 'exact_keys')


def canonical_row(data):
    if not isinstance(data, dict):
        raise ValueError('A canonical operational row must be an object')
    canonical = dict(data)
    for field in DECIMAL_FIELDS & canonical.keys():
        try:
            number = Decimal(str(canonical[field]))
            if not number.is_finite():
                raise ValueError()
            if number == 0:
                value = '0'
            else:
                # Avoid context rounding and huge strings for e.g. 1e-1000000.
                sign, digits, exponent = number.as_tuple()
                digits = list(digits)
                while digits[-1] == 0:
                    digits.pop()
                    exponent += 1
                coefficient = ''.join(str(digit) for digit in digits)
                value = ('-' if sign else '') + coefficient + 'e' + str(exponent)
            canonical[field] = value
        except (InvalidOperation, ValueError):
            raise ValueError('Invalid decimal in canonical operational row') from None
    return canonical


def row_digest(data):
    payload = json.dumps(canonical_row(data), sort_keys=True, separators=(',', ':'),
                         ensure_ascii=False, allow_nan=False).encode('utf-8')
    return hashlib.sha256(payload).hexdigest()


# Selection facts of one stored row; the full JSON object is not retained.
_Row = namedtuple('_Row', 'kind branch_id date snapshot_date data_origin')


@lru_cache(maxsize=65536)
def _stored_row_facts(text):
    """Digest and selection fields of one stored JSON text.

    Content-addressed: the same stored text always yields the same canonical digest,
    so reuse across requests cannot hide a change. Any edited row has new text.
    """
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError('A canonical operational row must be an object')
    return row_digest(data), data.get('date', ''), data.get('snapshot_date'), data.get('data_origin')


def _selector_state(db, organization_id, selector):
    from .db import RecordRevision
    clause = [Record.organization_id == organization_id, Record.kind == selector['kind']]
    if 'exact_keys' in selector:
        keys = selector['exact_keys']
        # Only an explicitly chosen meal list may narrow a new manual menu.
        # Forecast/training, ingredients, receipts and all historical selectors
        # retain the complete collection semantics used when they were captured.
        if (selector['kind'] != 'meals' or not isinstance(keys, list) or not 1 <= len(keys) <= 1000 or
                any(not isinstance(key, str) or not re.fullmatch(r'\["[A-Za-z0-9_-]{1,64}"\]', key) for key in keys)
                or keys != sorted(set(keys))):
            raise ValueError('Invalid explicit menu selector')
        clause.append(Record.natural_key.in_(keys))
    if selector.get('branch_id') is not None:
        clause.append(Record.branch_id == selector['branch_id'])
    if selector.get('date_lte') is not None:
        clause.append(Record.data['date'].as_string() <= selector['date_lte'])
    if selector.get('snapshot_date') is not None:
        clause.append(Record.data['snapshot_date'].as_string() == selector['snapshot_date'])
    latest = select(func.max(RecordRevision.revision)).where(
        RecordRevision.organization_id == Record.organization_id,
        RecordRevision.kind == Record.kind,
        RecordRevision.natural_key == Record.natural_key).correlate(Record).scalar_subquery()
    # The indexed correlated lookup reads only latest metadata. Historical
    # before/after JSON and unrelated branches/future dates are never loaded.
    # Columns, not ORM objects; stored JSON text is digested once per distinct text.
    rows = db.execute(select(Record.id, Record.kind, Record.natural_key, Record.branch_id,
                             cast(Record.data, Text), RecordRevision.revision, RecordRevision.batch_id).outerjoin(
        RecordRevision, and_(RecordRevision.organization_id == Record.organization_id,
            RecordRevision.kind == Record.kind, RecordRevision.natural_key == Record.natural_key,
            RecordRevision.revision == latest)).where(and_(*clause)))
    result = {}
    for record_id, kind, key, branch_id, text, revision, batch_id in rows:
        digest, row_date, snapshot_date, data_origin = _stored_row_facts(text)
        result[(kind, key)] = {
            'row': _Row(kind, branch_id, row_date, snapshot_date, data_origin),
            'entry': {'kind': kind, 'natural_key': key,
                      'branch_id': branch_id, 'row_sha256': digest,
                      'record_id': record_id,
                      'revision': revision if revision is not None else 0,
                      'batch_id': batch_id},
        }
    return result


def _state(db, organization_id, selectors, cache=None):
    """Union of the rows matched by each selector.

    The optional cache lives for one request; it is keyed per selector so a
    forecast and the plans built on it share their sales state.
    """
    result = {}
    for selector in selectors:
        filters = {key: selector[key] for key in SELECTOR_FIELDS if key in selector}
        cache_key = (organization_id, json.dumps(filters, sort_keys=True))
        part = cache.get(cache_key) if cache is not None else None
        if part is None:
            part = _selector_state(db, organization_id, filters)
            if cache is not None:
                cache[cache_key] = part
        result.update(part)
    return result


def _selected(row, selector):
    if row.kind != selector['kind']:
        return False
    branch = selector.get('branch_id')
    if branch is not None and row.branch_id != branch:
        return False
    if selector.get('date_lte') is not None and row.date > selector['date_lte']:
        return False
    if selector.get('snapshot_date') is not None and row.snapshot_date != selector['snapshot_date']:
        return False
    return True


def capture_lineage(db, organization_id, collections, *, inherited=None, stock_dependencies=None, day_finalization=None):
    """collections contain kind/rows and the same selection filters as the snapshot.

    inherited is an earlier forecast lineage. A missing legacy forecast lineage
    is represented by callers as an incomplete parent; it cannot become verified
    just because today's procurement inputs have a complete lineage.
    """
    state = _state(db, organization_id, collections)
    result = {'version': VERSION, 'organization_id': organization_id,
              'complete': True, 'records': [], 'selectors': []}
    if inherited is not None:
        if not isinstance(inherited, dict) or inherited.get('organization_id') != organization_id or inherited.get('version') != VERSION:
            result['complete'] = False
        else:
            result['complete'] = inherited.get('complete') is True
            result['records'] = deepcopy(inherited.get('records', []))
            result['selectors'] = deepcopy(inherited.get('selectors', []))
            for field in ('day_finalization', 'day_finalizations'):
                if field in inherited:
                    result[field] = deepcopy(inherited[field])
    for collection in collections:
        kind = collection['kind']
        selector = {key: collection[key] for key in SELECTOR_FIELDS if key in collection}
        keys = []
        for row in collection['rows']:
            key = natural_key(kind, row)
            current = state.get((kind, key))
            if current is None or current['entry']['row_sha256'] != row_digest(row):
                raise ValueError('Calculation input does not match its scoped operational source')
            keys.append(key)
            result['records'].append(deepcopy(current['entry']))
        selector['natural_keys'] = sorted(keys)
        if 'exact_keys' in selector and selector['exact_keys'] != selector['natural_keys']:
            raise ValueError('A selected meal was missing from the captured menu')
        result['selectors'].append(selector)
    result['records'].sort(key=lambda entry: (entry['kind'], entry['natural_key']))
    if stock_dependencies is not None:
        result['stock_dependencies'] = deepcopy(stock_dependencies)
    real_days = {(str(row['branch_id']), row['date']) for collection in collections
                 if collection['kind'] == 'daily_sales' for row in collection['rows']
                 if row.get('data_origin') == 'REAL'}
    if real_days:
        from .day_finalization import (FinalizationError, current_finalizations,
                                      capture_finalization_dependency)
        from .data_policy import DataPolicyError
        captured = {(item['branch_id'], item['business_date']): item
                    for item in result.get('day_finalizations', [])}
        try:
            for (branch, day), evidence in current_finalizations(db, organization_id, real_days).items():
                captured[(branch, day)] = capture_finalization_dependency(db, organization_id, branch, day,
                    expected_finalization_id=evidence['id'])
        except FinalizationError as exc:
            raise DataPolicyError(exc.code, exc.message, exc.status) from None
        result['day_finalizations'] = [deepcopy(captured[key]) for key in sorted(captured)]
    if day_finalization is not None:
        if day_finalization not in result.get('day_finalizations', []):
            from .data_policy import DataPolicyError
            raise DataPolicyError('DAY_FINALIZATION_CHANGED', 'Жабылған күннің деректері өзгерді.', 409)
        result['day_finalization'] = deepcopy(day_finalization)
    return result


def service_day_freshness(db, organization_id, lineage, *, state=None, validation_cache=None):
    """Check finality of every finalized REAL day read by the calculation.

    Closing or reopening an earlier training day is relevant even when the origin
    itself is a different day. Historical lineage that did not know a subsequently
    introduced declaration cannot silently acquire it retroactively.
    """
    from .day_finalization import current_finalizations, finalization_freshness
    if not isinstance(lineage, dict) or lineage.get('organization_id') != organization_id:
        return 'unknown'
    try:
        if state is None:
            state = _state(db, organization_id, lineage['selectors'])
        scoped = {(item['row'].branch_id, item['row'].date) for (kind, _), item in state.items()
                  if kind == 'daily_sales' and item['row'].data_origin == 'REAL'}
        captured = lineage.get('day_finalizations', [])
        if not isinstance(captured, list):
            return 'unknown'
        expected = {}
        for dependency in captured:
            key = (dependency['branch_id'], dependency['business_date'])
            if key in expected or key not in scoped:
                return 'unknown'
            expected[key] = dependency
        if 'day_finalization' in lineage and lineage['day_finalization'] not in captured:
            return 'unknown'
        current = current_finalizations(db, organization_id, scoped) if scoped else {}
        if set(current) != set(expected):
            return 'changed'
        for key, dependency in expected.items():
            if current[key]['id'] != dependency['id'] or current[key].get('revoked_at') is not None:
                return 'changed'
            # List views share this caller-owned cache only within one request.
            # Keys include the whole immutable assertion, not just its ID, so a
            # mismatched saved assertion cannot borrow another result's validation.
            # Worker and mutation callers omit the cache and always revalidate.
            cache_key = ('service-day-validation', db, organization_id,
                json.dumps(dependency, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False))
            freshness = validation_cache.get(cache_key) if validation_cache is not None else None
            if freshness is None:
                freshness = finalization_freshness(db, organization_id, dependency)
                if validation_cache is not None:
                    validation_cache[cache_key] = freshness
            if freshness != 'unchanged':
                return freshness
        return 'unchanged'
    except (KeyError, TypeError, ValueError):
        return 'unknown'


def input_freshness(db, organization_id, lineage, *, state_cache=None):
    """Return unchanged, changed or unknown without changing any persisted result."""
    if (db is None or not isinstance(lineage, dict) or lineage.get('version') != VERSION
            or lineage.get('organization_id') != organization_id
            or lineage.get('complete') is not True
            or not isinstance(lineage.get('records'), list)
            or not isinstance(lineage.get('selectors'), list)
            or not lineage['selectors']):
        return 'unknown'
    try:
        records, selectors = lineage['records'], lineage['selectors']
        kinds = {entry['kind'] for entry in records} | {selector['kind'] for selector in selectors}
        if not kinds <= SCHEMAS.keys():
            return 'unknown'
        expected = {}
        for entry in records:
            key = (entry['kind'], entry['natural_key'])
            if key in expected or not isinstance(entry['revision'], int) or entry['revision'] < 0:
                return 'unknown'
            expected[key] = entry
        covered = set()
        for selector in selectors:
            if not isinstance(selector['natural_keys'], list):
                return 'unknown'
            if 'exact_keys' in selector and selector['exact_keys'] != selector['natural_keys']:
                return 'unknown'
            covered.update((selector['kind'], key) for key in selector['natural_keys'])
        if covered != set(expected):
            return 'unknown'
        state = _state(db, organization_id, selectors, state_cache)
        for selector in selectors:
            chosen = set(selector['exact_keys']) if 'exact_keys' in selector else None
            actual_keys = sorted(key for (kind, key), item in state.items()
                                 if (chosen is None or key in chosen) and _selected(item['row'], selector))
            if actual_keys != selector['natural_keys']:
                return 'changed'
        for key, entry in expected.items():
            current = state.get(key)
            if current is None or any(current['entry'].get(field) != entry.get(field) for field in (
                    'row_sha256', 'revision', 'batch_id', 'record_id', 'branch_id')):
                return 'changed'
    except (KeyError, TypeError, ValueError):
        return 'unknown'
    finality = service_day_freshness(db, organization_id, lineage, state=state, validation_cache=state_cache)
    if finality != 'unchanged':
        return finality
    from .stock_dependencies import dependency_freshness, legacy_dependencies_present
    if 'stock_dependencies' in lineage:
        return dependency_freshness(db, organization_id, lineage['stock_dependencies'])
    # Baseline snapshot evidence is also canonical lineage, but must not recurse
    # into a check of its own journal. Only procurement lineage includes a sales
    # selector inherited from a forecast as well as the target stock selector.
    if any(selector.get('kind') == 'daily_sales' for selector in selectors):
        if legacy_dependencies_present(db, organization_id, selectors):
            return 'changed'
    return 'unchanged'


def input_provenance(organization_id, lineage):
    """Compact public evidence; full row hashes remain in the immutable result."""
    if (not isinstance(lineage, dict) or lineage.get('organization_id') != organization_id
            or lineage.get('version') != VERSION or not isinstance(lineage.get('records'), list)):
        return None
    try:
        kinds = {}
        for entry in lineage['records']:
            kind = entry['kind']
            if kind not in SCHEMAS:
                return None
            item = kinds.setdefault(kind, {'kind': kind, 'record_count': 0,
                                         'legacy_record_count': 0, 'batches': {}})
            item['record_count'] += 1
            batch_id = entry['batch_id']
            if batch_id is None:
                item['legacy_record_count'] += 1
            else:
                batch = item['batches'].setdefault(batch_id, {'batch_id': batch_id,
                    'record_count': 0, 'href': '/api/v1/imports/' + batch_id})
                batch['record_count'] += 1
        entries = []
        for kind in sorted(kinds):
            item = kinds[kind]
            item['batches'] = [item['batches'][key] for key in sorted(item['batches'])]
            entries.append(item)
        digest = hashlib.sha256(json.dumps(lineage, sort_keys=True, separators=(',', ':'),
                                          ensure_ascii=False, allow_nan=False).encode('utf-8')).hexdigest()
        return {'version': VERSION, 'sha256': digest, 'complete': lineage.get('complete') is True,
                'record_count': len(lineage['records']),
                'legacy_record_count': sum(item['legacy_record_count'] for item in entries),
                'kinds': entries}
    except (KeyError, TypeError, ValueError):
        return None
