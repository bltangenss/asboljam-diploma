"""Original POS file bytes, canonical import evidence, and immutable shift prefill previews."""
import base64
import codecs
from copy import deepcopy
import hashlib
import json
import unittest
from unittest.mock import patch

from sqlalchemy import select

from apps.api import pos_file_transport as transport
from apps.api.db import Audit, Idempotency, ImportBatch, ImportEvidence, Record
from apps.api.day_close_transfer import VERSION, _hash
import test_day_close_transfer as transfer_fixture
import test_pos_import_api as pos_fixture


ENCODINGS = [('utf-8', b'', 'utf-8'), ('utf-8-sig', codecs.BOM_UTF8, 'utf-8'),
             ('utf-16-le', codecs.BOM_UTF16_LE, 'utf-16-le'), ('utf-16-be', codecs.BOM_UTF16_BE, 'utf-16-be')]


def wire(raw):
    return base64.b64encode(raw).decode('ascii')


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class PosFileTests(unittest.TestCase):
    setUpClass = classmethod(pos_fixture.PosImportApiTests.setUpClass.__func__)
    setUp = pos_fixture.PosImportApiTests.setUp
    client = pos_fixture.PosImportApiTests.client
    payload = pos_fixture.PosImportApiTests.payload
    count = pos_fixture.PosImportApiTests.count
    source = pos_fixture.PosImportApiTests.source
    inspect_url = '/api/v1/imports/pos/inspect'
    preview_url = '/api/v1/imports/pos/preview'

    def test_encodings_share_text_canonical_rows_and_mapping_but_keep_distinct_original_hashes(self):
        client = self.client()
        text = self.source(bom=False, delimiter='\t').replace('product_code', 'Тағам коды').replace('\n','\r\n')
        legacy = self.payload()
        legacy.update(csv_text=text, delimiter='\t')
        legacy['mapping']['columns']['meal_id'] = 'Тағам коды'
        original = client.post(self.preview_url, json=legacy)
        self.assertEqual(original.status_code, 200, original.text)
        canonical = original.json()['batch']
        self.assertFalse(canonical['source']['original_hash_verified'])
        self.assertNotIn('received_file_sha256', canonical['source']['pos_adapter'])
        for label, bom, codec in ENCODINGS:
            with self.subTest(encoding=label):
                raw = bom + text.encode(codec)
                form = deepcopy(legacy)
                del form['csv_text']
                form['file_base64'] = wire(raw)
                form['source']['declared_original_sha256'] = sha(raw).upper()
                peek = client.post(self.inspect_url, json={'branch_id':'001','file_base64':wire(raw),'delimiter':'\t'})
                self.assertEqual(peek.status_code, 200, peek.text)
                self.assertEqual(peek.json()['received_file_encoding'], label)
                self.assertEqual(peek.json()['received_file_sha256'], sha(raw))
                self.assertEqual(peek.json()['received_pos_text_sha256'], sha(text.encode()))
                self.assertIn('Тағам коды', peek.json()['headers'])
                response = client.post(self.preview_url, json=form)
                self.assertEqual(response.status_code, 200, response.text)
                result = response.json()
                batch = result['batch']
                self.assertTrue(batch['source']['original_hash_verified'])
                self.assertEqual(result['adapter']['received_file_sha256'], sha(raw))
                self.assertEqual(batch['received_text_sha256'], canonical['received_text_sha256'])
                self.assertEqual(batch['canonical_rows_sha256'], canonical['canonical_rows_sha256'])
                self.assertEqual(batch['preview'], canonical['preview'])
                evidence = batch['source']['pos_adapter']
                self.assertEqual(evidence['received_file_sha256'], sha(raw))
                self.assertEqual(evidence['received_file_encoding'], label)
                self.assertEqual(evidence['received_pos_text_sha256'], sha(text.encode()))
                self.assertNotIn(form['file_base64'], response.text)
                self.assertEqual(client.get('/api/v1/imports/'+batch['id']).json(), batch)
                with self.factory() as db:
                    stored = db.get(ImportEvidence, batch['id'])
                    serialized = json.dumps(stored.source, ensure_ascii=False)
                    self.assertNotIn(form['file_base64'], serialized)
                    self.assertNotIn(text, serialized)
        self.assertEqual(self.count(Record,kind='daily_sales'), 0)

    def test_separator_line_preserves_original_proof_and_only_maps_the_actual_header(self):
        client = self.client()
        text = self.source(bom=False)
        original = client.post(self.preview_url, json=self.payload() | {'csv_text': text}).json()['batch']
        marked = 'SeP=;\r\n' + text
        binary = codecs.BOM_UTF16_LE + marked.encode('utf-16-le')
        form = self.payload()
        del form['csv_text']
        form['file_base64'] = wire(binary)
        wrong = client.post(self.preview_url, json=form | {'delimiter': ','})
        self.assertEqual(wrong.status_code, 422)
        self.assertIn('POS_DELIMITER_MISMATCH', wrong.text)
        result = client.post(self.preview_url, json=form)
        self.assertEqual(result.status_code, 200, result.text)
        batch = result.json()['batch']
        self.assertEqual(batch['canonical_rows_sha256'], original['canonical_rows_sha256'])
        proof = batch['source']['pos_adapter']
        self.assertEqual(proof['received_file_sha256'], sha(binary))
        self.assertEqual(proof['received_pos_text_sha256'], sha(marked.encode()))
        self.assertEqual(self.count(Record, kind='daily_sales'), 0)

    def test_invalid_binary_size_bom_and_hash_reject_without_rows_or_raw_input_echo(self):
        client = self.client()
        raw = codecs.BOM_UTF16_LE + self.source(bom=False).encode('utf-16-le')
        form = self.payload()
        text = form.pop('csv_text').removeprefix('\ufeff')
        form['file_base64'] = wire(raw)
        form['source']['declared_original_sha256'] = sha(text.encode())
        mismatch = client.post(self.preview_url,json=form)
        self.assertEqual((mismatch.status_code,mismatch.json()['detail']['code']), (422,'POS_FILE_HASH_MISMATCH'))
        sample = b'Code\tQty\n001\t8'
        for encoded in [wire(codecs.BOM_UTF32_LE + sample), wire(codecs.BOM_UTF32_BE + sample),
                        wire(codecs.BOM_UTF16_BE + b'\x00'), wire(codecs.BOM_UTF8 + codecs.BOM_UTF8 + sample),
                        wire(codecs.BOM_UTF16_LE + b'\x00\xd8'), wire(b'PK\x03\x04'+sample),
                        wire(b'%PDF-1.3\n'+sample), wire(sample + b'\x00bad'),wire(b'\xef\xffbad'), 'not valid base64$']:
            with self.subTest(encoded=encoded):
                bad = client.post(self.inspect_url, json={'branch_id':'001','file_base64':encoded})
                self.assertEqual(bad.status_code, 422)
                self.assertNotIn(encoded, bad.text)
        for invalid in ({}, {'file_base64':wire(sample),'csv_text':'private-file-content'}):
            rejected = client.post(self.inspect_url, json={'branch_id':'001'} | invalid)
            self.assertEqual(rejected.status_code, 422)
            self.assertNotIn('private-file-content', rejected.text)
        # Small patched quota exercises both original and normalized byte boundaries.
        with patch.object(transport.adapter, 'MAX_BYTES', 12):
            too_many = client.post(self.inspect_url,json={'branch_id':'001','file_base64':wire(b'x'*13)})
            self.assertEqual(too_many.json()['detail']['code'], 'POS_FILE_TOO_LARGE')
            expansion = codecs.BOM_UTF16_LE + ('米'*5).encode('utf-16-le')
            self.assertEqual(len(expansion), 12)
            too_wide = client.post(self.inspect_url,json={'branch_id':'001','file_base64':wire(expansion)})
            self.assertEqual(too_wide.json()['detail']['code'], 'POS_FILE_TOO_LARGE')
        self.assertEqual(self.count(ImportBatch), 0)

    def test_transport_body_limit_is_scoped_to_exact_pos_routes(self):
        client = self.client()
        length = {'Content-Length': str(23 * 1024 * 1024)}
        self.assertEqual(client.post(self.inspect_url, json={'branch_id':'001','file_base64':wire(b'A,B')}, headers=length).status_code, 200)
        self.assertEqual(client.post('/api/v1/imports/preview', json={}, headers=length).status_code, 413)
        self.assertEqual(client.post(self.inspect_url, json={}, headers={'Content-Length':str(transport.MAX_FILE_REQUEST_BYTES+1)}).status_code, 413)


class TransferFileTests(unittest.TestCase):
    setUpClass = classmethod(transfer_fixture.DayCloseTransferTests.setUpClass.__func__)
    setUp = transfer_fixture.DayCloseTransferTests.setUp
    login = transfer_fixture.DayCloseTransferTests.login
    payload = transfer_fixture.DayCloseTransferTests.payload
    preview = transfer_fixture.DayCloseTransferTests.preview
    apply = transfer_fixture.DayCloseTransferTests.apply
    counts = transfer_fixture.DayCloseTransferTests.counts
    assert_only_draft = transfer_fixture.DayCloseTransferTests.assert_only_draft

    def test_separator_line_in_pasted_sales_and_error_row(self):
        form = self.payload()
        source = form['csv_text']
        marked = 'sep=,\n' + source
        before = self.counts()
        plain = self.preview(form).json()
        confirmed = self.preview(form | {'csv_text': marked})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(confirmed.json()['preview'], plain['preview'])
        self.assertEqual(confirmed.json()['received_text_sha256'], sha(marked.encode()))
        invalid = self.preview(form | {'csv_text': marked.replace('test-meal', 'unknown-dish')})
        self.assertTrue(any(x['code'] == 'MEAL_UNKNOWN' and x['row_number'] == 3 for x in invalid.json()['errors']))
        self.assertEqual(self.counts(), before)

    def test_preview_apply_replay_and_audit_bind_original_file_even_if_decoded_text_is_identical(self):
        base = self.payload()
        text = base.pop('csv_text').replace(',', '\t').replace('\n','\r\n')
        base['delimiter'] = '\t'
        raw = codecs.BOM_UTF16_BE + text.encode('utf-16-be')
        form = base | {'file_base64':wire(raw)}
        prior = self.counts()
        report = self.preview(form)
        self.assertEqual(report.status_code, 200, report.text)
        report = report.json()
        self.assertEqual((report['received_file_sha256'], report['received_file_encoding']), (sha(raw), 'utf-16-be'))
        self.assertFalse(report['original_hash_verified'])
        verified = self.preview(form | {'source':base['source'] | {'declared_original_sha256':sha(raw)}})
        self.assertEqual(verified.status_code, 200, verified.text)
        self.assertTrue(verified.json()['original_hash_verified'])
        self.assertEqual(report['received_text_sha256'], sha(text.encode()))
        self.assertEqual(self.counts(), prior)
        alternative = base | {'file_base64':wire(text.encode())}
        other = self.preview(alternative).json()
        self.assertEqual(other['received_text_sha256'], report['received_text_sha256'])
        self.assertNotEqual(other['proposal_sha256'], report['proposal_sha256'])
        for different in (alternative, base | {'csv_text':text}):
            stale = self.apply(different, report)
            self.assertEqual((stale.status_code,stale.json()['detail']['code']), (409,'TRANSFER_PREVIEW_CHANGED'))
        bad = self.preview(form | {'source':base['source'] | {'declared_original_sha256':sha(text.encode())}})
        self.assertEqual(bad.json()['detail']['code'], 'POS_FILE_HASH_MISMATCH')
        saved = self.apply(form, report, key='unicode-file')
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['transfer']['received_file_sha256'], sha(raw))
        self.assertEqual(self.apply(form, report, key='unicode-file').json(), saved.json())
        conflict = self.apply(alternative, report, key='unicode-file')
        self.assertEqual(conflict.json()['detail']['code'], 'IDEMPOTENCY_CONFLICT')
        self.assert_only_draft(prior,self.counts())
        with self.factory() as db:
            audit = db.scalar(select(Audit).where(Audit.action=='day_close.sales_file_prefilled'))
            self.assertEqual((audit.details['received_file_sha256'],audit.details['received_file_encoding']), (sha(raw),'utf-16-be'))
            stored = db.scalar(select(Idempotency).where(Idempotency.key=='unicode-file'))
            for public in (audit.details, stored.response):
                self.assertNotIn(form['file_base64'], json.dumps(public))
                self.assertNotIn(text, json.dumps(public))

    def test_pre_upgrade_text_idempotency_key_can_replay_its_original_response(self):
        form = self.payload()
        report = self.preview(form)
        self.assertEqual(report.status_code, 200, report.text)
        signed = report.json()
        saved = self.apply(form, signed, key='text-key')
        self.assertEqual(saved.status_code, 200, saved.text)
        legacy_request = {**form,'proposal_sha256':signed['proposal_sha256'],'acknowledge_draft_only':True}
        original = legacy_request.pop('csv_text')
        legacy_digest = _hash({'action':VERSION,'request':legacy_request,'received_text_sha256':sha(original.encode())})
        with self.factory() as db:
            receipt = db.scalar(select(Idempotency).where(Idempotency.key=='text-key'))
            self.assertEqual(legacy_digest, receipt.payload_hash)
            self.assertNotIn('received_file_sha256', receipt.response['transfer'])
        self.assertEqual(self.apply(form,signed,key='text-key').json(), saved.json())
