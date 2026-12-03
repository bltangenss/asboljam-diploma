"""Decode a bounded original POS file while retaining independent file and decoded-text evidence."""
import base64
import binascii
import codecs
from dataclasses import dataclass
import hashlib
import re

from pydantic import BaseModel, ConfigDict, Field, model_validator

from scripts import adapt_pos_csv as adapter


FILE_ROUTES = frozenset('/api/v1/' + suffix for suffix in (
    'imports/pos/inspect', 'imports/pos/preview', 'day-close/transfer/preview', 'day-close/transfer/apply'))
MAX_FILE_REQUEST_BYTES = 28 * 1024 * 1024  # Base64 of 20 MiB plus metadata.
_BINARY_CONTROL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]')


class FileInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    csv_text: str | None = Field(default=None, max_length=adapter.MAX_BYTES)
    file_base64: str | None = Field(default=None, max_length=4 * ((adapter.MAX_BYTES + 2) // 3))

    @model_validator(mode='after')
    def exactly_one_source(self):
        if (self.csv_text is None) == (self.file_base64 is None):
            raise ValueError('Provide exactly one source.')
        return self


@dataclass(frozen=True)
class ReceivedFile:
    text: str
    text_sha256: str
    file_sha256: str | None
    encoding: str | None

    def file_evidence(self):
        return ({'received_file_sha256': self.file_sha256, 'received_file_encoding': self.encoding}
                if self.file_sha256 is not None else {})


def receive(data, fail, declared_hash=None):
    def too_large():
        fail('POS_FILE_TOO_LARGE', 'Файл 20 MiB шегінен асады.', 422)

    def invalid():
        fail('POS_FILE_ENCODING_INVALID', 'UTF-8 немесе BOM белгісі бар UTF-16 мәтін файлын таңдаңыз.', 422)

    encoded = data.file_base64
    text = data.csv_text
    file_hash = encoding = None
    if encoded is not None:
        if len(encoded) > 4 * ((adapter.MAX_BYTES + 2) // 3):
            too_large()
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            fail('POS_FILE_BASE64_INVALID', 'Файл деректерін қайта жіберіңіз.', 422)
        if len(raw) > adapter.MAX_BYTES:
            too_large()
        if raw.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE, b'%PDF-', b'PK\x03\x04')):
            invalid()
        encoding = 'utf-8'
        if raw.startswith(codecs.BOM_UTF8):
            encoding = 'utf-8-sig'
        elif raw.startswith(codecs.BOM_UTF16_LE):
            encoding = 'utf-16-le'
        elif raw.startswith(codecs.BOM_UTF16_BE):
            encoding = 'utf-16-be'
        try:
            text = raw.decode('utf-16' if encoding in {'utf-16-le','utf-16-be'} else encoding)
        except UnicodeDecodeError:
            invalid()
        if text.startswith(('\ufeff', '\ufffe')):
            invalid()
        file_hash = hashlib.sha256(raw).hexdigest()
    try:
        utf8 = text.encode('utf-8')
    except UnicodeEncodeError:
        fail('POS_HEADER_INVALID', 'Мәтін кодтамасын тексеріңіз.', 422)
    if len(utf8) > adapter.MAX_BYTES:
        too_large()
    if _BINARY_CONTROL.search(text) or text.removeprefix('\ufeff').startswith('%PDF-'):
        invalid()
    text_hash = hashlib.sha256(utf8).hexdigest()
    if declared_hash and declared_hash.lower() != (file_hash or text_hash):
        fail('POS_FILE_HASH_MISMATCH', 'Файл өзгерген. Оны қайта таңдаңыз.', 422)
    return ReceivedFile(text, text_hash, file_hash, encoding)
