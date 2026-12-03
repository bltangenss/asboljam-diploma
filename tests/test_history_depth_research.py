"""Boundary fixtures for the strict daily research replay on the SYNTHETIC panel."""
from datetime import date, timedelta
import csv
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

from scripts import run_history_depth_research as research
from scripts import verify_history_depth_research as verifier


class HistoryDepthTests(unittest.TestCase):
    def test_old_days_target_actuals_and_later_rows_do_not_enter_a_daily_fit(self):
        start = date(2025, 1, 1)
        target = start + timedelta(days=173)
        original = {(meal, start+timedelta(days=i)): (i*7+offset) % 37
                    for meal,offset in [('01', 2),('02', 11)] for i in range(176)}
        depth = 84
        changed = {key:(value if target-timedelta(days=depth) <= key[1] < target else value+12345)
                   for key,value in original.items()}
        calls = []

        class CollectPrediction:
            def predict(self, features):
                calls[-1].append(features.copy())
                return np.zeros(len(features))

        def collect_fit(x, y, *, point_only):
            self.assertTrue(point_only)
            calls.append([x.copy(), y.copy()])
            return [CollectPrediction()]

        with patch.object(research.engine, '_fit_boosting', side_effect=collect_fit):
            for dataset in (original, changed):
                research.predict(research.prepare_branch(dataset), target, depth)
        self.assertEqual(calls[0][0].shape, (2*(depth-28),11))
        fit_dates = [target-timedelta(days=back) for back in range(depth-28,0,-1)]
        wanted = [original[meal,day] for meal in ('01','02') for day in fit_dates]
        np.testing.assert_array_equal(calls[0][1], wanted)
        for first, second in zip(*calls, strict=True):
            np.testing.assert_array_equal(first, second)

    def test_missing_day_cannot_become_a_zero_sale(self):
        samples = {('01',date(2025,1,1)):0, ('01',date(2025,1,3)):0}
        with self.assertRaisesRegex(ValueError, 'complete daily panel'):
            research.prepare_branch(samples)

    def test_an_altered_score_still_fails_when_its_output_hash_is_updated(self):
        published = research.ROOT/'artifacts/research/history-depth-20261204'
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            shutil.copyfile(published/'paired_points.csv.gz', folder/'paired_points.csv.gz')
            with (published/'summary.csv').open(encoding='utf-8', newline='') as handle:
                reader = csv.DictReader(handle)
                fields, rows = reader.fieldnames, list(reader)
            rows[0]['mae_units'] = str(Decimal(rows[0]['mae_units']) + 1)
            summary = folder/'summary.csv'
            with summary.open('w', encoding='utf-8', newline='') as handle:
                writer = csv.DictWriter(handle, fieldnames=fields, lineterminator='\n')
                writer.writeheader()
                writer.writerows(rows)
            protocol = json.loads((published/'protocol.json').read_bytes())
            protocol['outputs']['summary.csv'] = hashlib.sha256(summary.read_bytes()).hexdigest()
            (folder/'protocol.json').write_text(json.dumps(protocol), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'metric mismatch'):
                verifier.audit(folder, with_worker=False)
