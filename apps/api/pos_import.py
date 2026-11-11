"""Explicit POS column mapping into the existing atomic import preview/commit.

The v1 offline adapter remains the authority for values and transformations. This
route never invents availability, stockouts, unit prices or missing days. A preview
stores only the normal canonical batch plus transformation evidence in the existing
ImportEvidence.source JSON; it never writes operational sales itself.
"""
import csv
import hashlib
import io
import json
from typing import Annotated, Literal

from fastapi import Depends
from pydantic import BaseModel, ConfigDict, Field

from scripts import adapt_pos_csv as adapter
from .data_policy import policy_context
from .db import ImportBatch, ImportEvidence
from .import_service import batch_view, preview_import


SourceId = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')]
ColumnName = Annotated[str, Field(min_length=1, max_length=128)]
KIND = 'daily_sales'
FIELDS = adapter.SCHEMAS[KIND]


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class InspectInput(Strict):
    branch_id: SourceId
    csv_text: str = Field(max_length=adapter.MAX_BYTES)
    delimiter: Literal[',', ';', '\t'] = ','


class PosMapping(Strict):
    mapping_version: Literal['1'] = '1'
    columns: dict[str, ColumnName] = Field(max_length=10)
    date_format: Literal['%Y-%m-%d', '%d.%m.%Y', '%d/%m/%Y'] = '%Y-%m-%d'
    decimal_separator: Literal['.', ','] = '.'


class PosSource(Strict):
    source_id: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,64}$')
    mapping_version: str = Field(pattern=r'^[A-Za-z0-9_.:-]{1,64}$')
    declared_original_sha256: str | None = Field(default=None, pattern=r'^[a-fA-F0-9]{64}$')


class PreviewInput(InspectInput):
    mapping: PosMapping
    declared_data_origin: Literal['REAL', 'SYNTHETIC']
    declared_sales_unit: Literal['portion']
    declared_currency: Literal['KZT']
    source: PosSource


def inspect_text(text, delimiter, fail):
    try:
        raw = text.encode('utf-8')
    except UnicodeEncodeError:
        fail('POS_HEADER_INVALID', 'CSV UTF-8 файлын таңдаңыз.', 422)
    if len(raw) > adapter.MAX_BYTES:
        fail('POS_FILE_TOO_LARGE', 'CSV файлы 20 MiB шегінен асады.', 422)
    reader = csv.reader(io.StringIO(text.removeprefix('\ufeff'), newline=''), delimiter=delimiter, strict=True)
    try:
        headers = next(reader, [])
    except csv.Error:
        fail('POS_HEADER_INVALID', 'CSV бағандарын және бөлгішті тексеріңіз.', 422)
    if (not headers or len(headers) > 64 or len(headers) != len(set(headers))
            or any(not value or len(value) > 128 or value != value.strip() for value in headers)):
        fail('POS_HEADER_INVALID', 'CSV бағандарын және бөлгішті тексеріңіз.', 422)
    if any(adapter.FORBIDDEN_HEADERS.search(value) for value in headers):
        fail('POS_HEADER_FORBIDDEN', 'Жеке немесе зерттеуге арналған бағандар қабылданбайды.', 422)
    return raw, {
        'headers': headers,
        'required_fields': [field for field in FIELDS if field != 'data_origin'],
        'optional_fields': ['data_origin'],
        'suggested_columns': {field: field for field in FIELDS if field in headers},
        'header_sha256': hashlib.sha256(
            json.dumps(headers, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest(),
        'received_pos_text_sha256': hashlib.sha256(raw).hexdigest(),
        'validation': 'header_only', 'rows_validated': False, 'import_performed': False,
    }


def register_pos_import_routes(app, *, current, get_db, roles, branch_access, fail):
    def authorize(db, user, branch_id):
        roles(user, 'admin', 'manager')
        branch_access(db, user, branch_id)
        context = policy_context(db, user.organization_id)
        if context['data_origin'] is None:
            fail('TENANT_DATA_POLICY_REQUIRED', 'Деректер режимі қолжетімсіз.', 403)
        if context['source'] and context['source']['branch_id'] != branch_id:
            fail('SOURCE_BRANCH_MISMATCH', 'Тіркелген дерек көзінің бөлімшесі сәйкес емес.', 403)
        return context

    @app.post('/api/v1/imports/pos/inspect')
    def inspect(data: InspectInput, user=Depends(current), db=Depends(get_db)):
        context = authorize(db, user, data.branch_id)
        _, result = inspect_text(data.csv_text, data.delimiter, fail)
        return {**result, 'kind': KIND, 'branch_id': data.branch_id,
                'data_origin': context['data_origin'], 'usage_mode': context['usage_mode']}

    @app.post('/api/v1/imports/pos/preview')
    def preview(data: PreviewInput, user=Depends(current), db=Depends(get_db)):
        context = authorize(db, user, data.branch_id)
        if data.declared_data_origin != context['data_origin']:
            fail('POS_ORIGIN_MISMATCH', 'Файлдың шығу тегі жұмыс кеңістігіне сәйкес емес.', 422)
        # Reject the source contract before parsing or returning any row values.
        source = data.source.model_dump()
        if context['source'] and any(source[key] != context['source'][key]
                                     for key in ('source_id', 'mapping_version')):
            fail('SOURCE_PROFILE_MISMATCH', 'Тіркелген дерек көзін таңдаңыз.', 422)
        raw, header = inspect_text(data.csv_text, data.delimiter, fail)
        declared_hash = data.source.declared_original_sha256
        if declared_hash and declared_hash.lower() != header['received_pos_text_sha256']:
            fail('POS_FILE_HASH_MISMATCH', 'Файл өзгерген. Оны қайта таңдаңыз.', 422)
        mapping = {**data.mapping.model_dump(), 'kind': KIND, 'delimiter': data.delimiter,
                   'declared_data_origin': data.declared_data_origin,
                   'declared_sales_unit': data.declared_sales_unit, 'declared_currency': data.declared_currency}
        try:
            rows, report = adapter.adapt(raw, mapping)
        except adapter.AdapterError:
            fail('POS_MAPPING_INVALID', 'Әр міндетті өрісті файл бағанымен сәйкестендіріңіз.', 422)
        if not report['valid']:
            return {'adapter': report, 'batch': None}
        if any(row['branch_id'] != data.branch_id for row in rows):
            fail('POS_BRANCH_MISMATCH', 'Файлдағы барлық жол таңдалған бөлімшеге тиесілі болуы керек.', 422)
        output = io.StringIO(newline='')
        writer = csv.DictWriter(output, fieldnames=FIELDS, lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
        prepared = preview_import(db, user, kind=KIND, csv_text=output.getvalue(), source=source)
        evidence = db.get(ImportEvidence, prepared['id'])
        # Keep canonical received-text hashes and unverified original-hash semantics.
        # This server-built subdocument describes only the received transformation.
        evidence.source = {**evidence.source, 'provenance': 'mapped_pos_csv_text', 'pos_adapter': {
            'version': '1', 'header_sha256': header['header_sha256'],
            'received_pos_text_sha256': header['received_pos_text_sha256'],
            'mapping_sha256': report['mapping_sha256'], 'mapping': mapping,
            'origin_evidence': report['origin_evidence'],
            'rows_checked': report['quality']['rows_checked'],
            'scan_complete': report['quality']['scan_complete'],
        }}
        db.flush()
        result = batch_view(db, user, db.get(ImportBatch, prepared['id']), evidence)
        db.commit()
        return {'adapter': report, 'batch': result}
