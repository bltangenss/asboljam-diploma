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
from scripts import pos_headers
from .data_policy import policy_context
from .db import ImportBatch, ImportEvidence
from .import_service import batch_view, preview_import
from .pos_file_transport import FileInput, receive


SourceId = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$')]
ColumnName = Annotated[str, Field(min_length=1, max_length=128)]
KIND = 'daily_sales'
FIELDS = adapter.SCHEMAS[KIND]


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')


class InspectInput(FileInput):
    branch_id: SourceId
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


def inspect_text(document, delimiter, fail):
    try:
        stream, _ = adapter.pos_table(document.text.removeprefix('\ufeff'), delimiter)
    except adapter.AdapterError:
        fail('POS_DELIMITER_MISMATCH', 'Файлдың бірінші жолындағы бөлгішті таңдаңыз.', 422)
    reader = csv.reader(stream, delimiter=delimiter, strict=True)
    try:
        headers = next(reader, [])
    except csv.Error:
        fail('POS_HEADER_INVALID', 'CSV бағандарын және бөлгішті тексеріңіз.', 422)
    if (not headers or len(headers) > 64
            or any(not pos_headers.normalized(value) or len(value) > 128
                   or any(ord(char) < 32 for char in value) for value in headers)):
        fail('POS_HEADER_INVALID', 'CSV бағандарын және бөлгішті тексеріңіз.', 422)
    if any(adapter.FORBIDDEN_HEADERS.search(value) for value in headers):
        fail('POS_HEADER_FORBIDDEN', 'Жеке немесе зерттеуге арналған бағандар қабылданбайды.', 422)
    meanings = pos_headers.classify(headers)
    if len(headers) != len(set(headers)):
        duplicated = sorted(field for field, names in meanings['ambiguous_columns'].items()
                            if field in pos_headers.SCOPE_FIELDS and len(names) != len(set(names)))
        if duplicated:
            fail('POS_SCOPE_AMBIGUOUS', pos_headers.MAPPING_MESSAGES['POS_SCOPE_AMBIGUOUS'], 422,
                 {'duplicate_scope_fields': duplicated})
        fail('POS_HEADER_INVALID', 'CSV баған атаулары қайталанбауы керек.', 422)
    return {
        'headers': headers,
        'required_fields': [field for field in FIELDS if field != 'data_origin'],
        'optional_fields': ['data_origin'],
        **meanings,
        'header_sha256': hashlib.sha256(
            json.dumps(headers, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest(),
        'received_pos_text_sha256': document.text_sha256, **document.file_evidence(),
        'validation': 'header_only', 'rows_validated': False, 'import_performed': False,
    }


def check_mapping(header, columns, fail):
    issue = pos_headers.mapping_issue(header, columns)
    if issue == 'POS_SCOPE_AMBIGUOUS':
        fields = sorted(pos_headers.SCOPE_FIELDS.intersection(header['ambiguous_columns']))
        fail(issue, pos_headers.MAPPING_MESSAGES[issue], 422, {'duplicate_scope_fields':fields})
    if issue:
        fail(issue, pos_headers.MAPPING_MESSAGES[issue], 422)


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
        result = inspect_text(receive(data, fail), data.delimiter, fail)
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
        declared_hash = data.source.declared_original_sha256
        document = receive(data, fail, declared_hash)
        header = inspect_text(document, data.delimiter, fail)
        check_mapping(header, data.mapping.columns, fail)
        mapping = {**data.mapping.model_dump(), 'kind': KIND, 'delimiter': data.delimiter,
                   'declared_data_origin': data.declared_data_origin,
                   'declared_sales_unit': data.declared_sales_unit, 'declared_currency': data.declared_currency}
        try:
            rows, report = adapter.adapt(document.text, mapping)
        except adapter.AdapterError:
            fail('POS_MAPPING_INVALID', 'Әр міндетті өрісті файл бағанымен сәйкестендіріңіз.', 422)
        report.update(document.file_evidence())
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
        evidence.source = {**evidence.source, 'provenance': 'mapped_pos_csv_text',
            'original_hash_verified': document.file_sha256 is not None and declared_hash is not None, 'pos_adapter': {
            'version': '1', 'header_sha256': header['header_sha256'],
            'received_pos_text_sha256': header['received_pos_text_sha256'], **document.file_evidence(),
            'mapping_sha256': report['mapping_sha256'], 'mapping': mapping,
            'origin_evidence': report['origin_evidence'],
            'rows_checked': report['quality']['rows_checked'],
            'scan_complete': report['quality']['scan_complete'],
        }}
        db.flush()
        result = batch_view(db, user, db.get(ImportBatch, prepared['id']), evidence)
        db.commit()
        return {'adapter': report, 'batch': result}
