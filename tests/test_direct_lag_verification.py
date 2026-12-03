"""The independent read-only auditor must catch internally rehashed changes to published evidence."""
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import shutil
import tempfile
import unittest

from scripts import verify_direct_lag_ablation as checker


class DirectLagVerificationTests(unittest.TestCase):
    def test_altered_frozen_baseline_and_incorrect_but_rehashed_metric_are_detected(self):
        published = checker.STUDY / 'results'
        for name, column, expected in [('summary.csv','bias_units','metric mismatch'),
                                       ('paired_points.csv.gz','full','frozen observations')]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                folder = Path(temp)
                for member in ('provenance.json','summary.csv','paired_points.csv.gz'):
                    shutil.copyfile(published/member, folder/member)
                mutated = folder/name
                raw = mutated.read_bytes()
                compressed = name.endswith('.gz')
                if compressed:
                    raw = gzip.decompress(raw)
                reader = csv.DictReader(io.StringIO(raw.decode('utf-8')))
                rows = list(reader)
                rows[0][column] = str(float(rows[0][column])+1)
                buffer = io.StringIO(newline='')
                writer = csv.DictWriter(buffer, fieldnames=reader.fieldnames, lineterminator='\n')
                writer.writeheader()
                writer.writerows(rows)
                updated = buffer.getvalue().encode()
                mutated.write_bytes(gzip.compress(updated,mtime=0) if compressed else updated)
                provenance = json.loads((folder/'provenance.json').read_bytes())
                provenance['outputs'][name] = hashlib.sha256(mutated.read_bytes()).hexdigest()
                if compressed:
                    provenance['uncompressed_points_sha256'] = hashlib.sha256(updated).hexdigest()
                (folder/'provenance.json').write_text(json.dumps(provenance),encoding='utf-8')
                with self.assertRaisesRegex(ValueError,expected):
                    checker.audit(folder)
