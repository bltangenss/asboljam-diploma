"""A recipient checks the delivered ZIP alone. All constructed archives here are small fixtures."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile

from scripts import package_release as package


def sha(data):
    return hashlib.sha256(data).hexdigest()


class ReleaseVerifierTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.archive = self.folder / 'source.zip'
        self.files = {'README.md': b'known release fixture bytes', 'docs/empty.txt': b''}

    def manifest(self, files, working=False):
        mode = 'working_tree_snapshot' if working else 'committed_blobs'
        return dict(files={name: sha(value) for name, value in files.items()},
                    sizes_bytes={name: len(value) for name, value in files.items()},
                    packaging_mode=mode, base_commit='a' * 40, source_commit=None if working else 'a' * 40,
                    includes_uncommitted_changes=working, source_bytes=package.SOURCE_BYTES[mode],
                    deleted_tracked_paths=['old.txt'] if working else [])

    def write(self, *, files=None, manifest=None, extra=(), raw_manifest=None):
        payloads = self.files if files is None else files
        doc = self.manifest(payloads) if manifest is None else manifest
        with warnings.catch_warnings(), zipfile.ZipFile(self.archive, 'w', zipfile.ZIP_STORED) as z:
            warnings.simplefilter('ignore', UserWarning)
            for name, value in payloads.items():
                z.writestr('AsBoljam/' + name, value)
            z.writestr('AsBoljam/RELEASE_MANIFEST.json', json.dumps(doc) if raw_manifest is None else raw_manifest)
            for entry, value in extra:
                z.writestr(entry, value)

    def test_portable_cli_outside_checkout_uses_only_supplied_digest_and_writes_nothing(self):
        self.write()
        verifier = self.folder / 'scripts' / 'check.py'
        verifier.parent.mkdir()
        shutil.copyfile(package.__file__, verifier)
        self.archive.with_suffix('.zip.sha256').write_text('unused adjacent digest', encoding='ascii')
        (self.folder / '.env').write_bytes(b'\xff')
        def contents():
            return {p.relative_to(self.folder): p.read_bytes() for p in self.folder.rglob('*') if p.is_file()}
        before = contents()
        cmd = [sys.executable, '-I', '-S', '-B', str(verifier), '--verify-only', self.archive.name]
        result = subprocess.run([*cmd, '--expected-sha256', sha(self.archive.read_bytes()).upper()],
            cwd=self.folder, env={**os.environ, 'PATH': ''}, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual((report['files'], report['external_sha256'], report['crc_and_all_file_hashes']), (2, 'MATCH', 'PASS'))
        self.assertEqual(contents(), before)
        failure = subprocess.run([*cmd, '--expected-sha256', '0' * 64], cwd=self.folder, capture_output=True, text=True)
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn('differs from the supplied digest', failure.stderr)
        self.assertEqual(failure.stdout, '')

    def test_working_snapshot_and_older_document_without_exclusion_field(self):
        for working in (True, False):
            self.write(manifest=self.manifest(self.files, working))
            result = package.verify_archive(self.archive)
            self.assertEqual(result['source_commit'], None if working else result['base_commit'])
            self.assertEqual(result['includes_uncommitted_changes'], working)
            self.assertEqual(result['external_sha256'], 'NOT_SUPPLIED')

    def test_wrong_source_claims_are_rejected_even_if_file_hashes_match(self):
        for modifications in ({'source_commit': 'b' * 40}, {'includes_uncommitted_changes': 0},
                              {'source_bytes': package.SOURCE_BYTES['working_tree_snapshot']},
                              {'base_commit': 'HEAD'}, {'packaging_mode': 'guess'}, {'deleted_tracked_paths': ['a']},
                              {'excluded_packaged_examples': ['other.zip']}, {'source_commit': None}):
            with self.subTest(modifications=modifications):
                self.write(manifest={**self.manifest(self.files), **modifications})
                with self.assertRaises(SystemExit):
                    package.verify_archive(self.archive)
        working = self.manifest(self.files, True)
        del working['source_commit']
        self.write(manifest=working)
        with self.assertRaisesRegex(SystemExit, 'provenance'):
            package.verify_archive(self.archive)

    def test_content_set_crc_real_size_and_sha_are_independent(self):
        good = self.manifest(self.files)
        self.write(manifest=good, extra=[('AsBoljam/extras.txt', b'x')])
        with self.assertRaisesRegex(SystemExit, 'file list'):
            package.verify_archive(self.archive)
        self.write(manifest=good, files={'README.md': self.files['README.md']})
        with self.assertRaisesRegex(SystemExit, 'file list'):
            package.verify_archive(self.archive)
        self.write(manifest={**good, 'sizes_bytes': {**good['sizes_bytes'], 'README.md': 3}})
        with self.assertRaisesRegex(SystemExit, 'size mismatch'):
            package.verify_archive(self.archive)
        self.write(manifest=good, files={**self.files, 'README.md': self.files['README.md'].upper()})
        with self.assertRaisesRegex(SystemExit, 'checksum mismatch'):
            package.verify_archive(self.archive)
        self.write()
        self.archive.write_bytes(self.archive.read_bytes().replace(self.files['README.md'], self.files['README.md'].upper(), 1))
        with self.assertRaisesRegex(SystemExit, 'CRC'):
            package.verify_archive(self.archive)

    def test_duplicate_json_paths_unsafe_names_and_nonregular_members(self):
        body = json.dumps(self.manifest(self.files)).replace('"README.md":', '"README.md":"duplicate", "README.md":', 1)
        self.write(raw_manifest=body)
        with self.assertRaisesRegex(SystemExit, 'Duplicate key'):
            package.verify_archive(self.archive)
        link = zipfile.ZipInfo('AsBoljam/link')
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for name in ('AsBoljam/README.md', 'AsBoljam/readme.MD', 'outside', 'AsBoljam/../outside',
                     'AsBoljam/docs/empty.txt/extra', 'AsBoljam/other.zip', 'AsBoljam/RELEASE_MANIFEST.json', link):
            with self.subTest(name=name):
                self.write(extra=[(name, b'fixture')])
                with self.assertRaises(SystemExit):
                    package.verify_archive(self.archive)

    def test_original_nested_example_and_all_expanded_contents_are_bound(self):
        # The shipped source ZIP deliberately has only expanded files. Its tests must run there too.
        directory = package.ROOT / package.EXAMPLE_DIR
        expanded = {package.EXAMPLE_DIR + path.name: path.read_bytes().replace(b'\r\n', b'\n')
                    for path in directory.iterdir() if path.is_file()}
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as z:
            for name, payload in expanded.items():
                z.writestr(name.removeprefix('examples/'), payload.replace(b'\n', b'\r\n'))
        bundled = buffer.getvalue()
        files = [(name, '100644', payload) for name, payload in expanded.items()]
        tracked = (package.EXAMPLE_ZIP, '100644', bundled)
        with patch.object(package, 'EXAMPLE_SHA256', sha(bundled)):
            selected, excluded = package.omit_duplicate_example([*files, tracked])
            self.assertEqual((selected, excluded), (files, [package.EXAMPLE_ZIP]))
            for invalid in ([*files, (tracked[0], tracked[1], b'different zip')], [*files[1:], tracked],
                            [(files[0][0], '100644', b'changed'), *files[1:], tracked]):
                with self.assertRaises(SystemExit):
                    package.omit_duplicate_example(invalid)
        self.write(files=expanded, manifest={**self.manifest(expanded), 'excluded_packaged_examples': excluded})
        self.assertEqual(package.verify_archive(self.archive)['files'], 11)
        incomplete = dict(expanded)
        del incomplete[files[0][0]]
        self.write(files=incomplete, manifest={**self.manifest(incomplete), 'excluded_packaged_examples': excluded})
        with self.assertRaisesRegex(SystemExit, 'Expanded example'):
            package.verify_archive(self.archive)
