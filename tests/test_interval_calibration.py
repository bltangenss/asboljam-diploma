from dataclasses import replace
from datetime import date, timedelta
import csv
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import unittest

from scripts.run_interval_calibration import Observation, evaluate, past_margins
from scripts.verify_interval_calibration import STUDY, verify


def panel():
    start = date(2025, 8, 14)
    windows, observations = [], []
    for fold in range(1, 6):
        first = start + timedelta(days=28*(fold-1))
        windows.append(dict(fold=fold, test_start=first.isoformat(), test_end=(first+timedelta(days=27)).isoformat(),
                            fit_frozen_after=(first-timedelta(days=1)).isoformat()))
        for offset in range(28):
            sold = (12 if offset < 24 else 5) if fold == 1 else 9
            observations.append(Observation('A','dish',(first+timedelta(days=offset)).isoformat(),fold,sold,4,6,False,offset%7==0))
    return windows, observations


class IntervalCalibrationTests(unittest.TestCase):
    def test_finite_sample_rank_uses_the_next_order_statistic(self):
        _, rows = panel()
        progressively_larger = [replace(r, sold=6+i) for i,r in enumerate(rows[:28])]
        self.assertEqual(past_margins(progressively_larger)[('A','dish')], (23,28,24))
        with self.assertRaisesRegex(ValueError, 'Too few'):
            past_margins(rows[:2])

    def test_next_block_uses_only_before_the_forecast_and_both_tails_are_scored(self):
        windows, observations = panel()
        def evaluate_rows(data):
            margins, scores = evaluate(data, windows, ['A'], 1)
            return ({(r['fold'], r['meal']):r['margin'] for r in margins},
                    {(r['scope'], r['variant']):r for r in scores})
        margins, scores = evaluate_rows(observations)
        self.assertEqual(margins[2,''], 6)
        self.assertEqual(margins[3,''], 3)
        self.assertEqual(scores['fold/2','raw_p10_p90']['mean_interval_score'], 32)
        covered = scores['fold/2','previous_block_branch']
        self.assertEqual((covered['coverage'], covered['mean_width'], covered['mean_interval_score']), (1,12,12))
        changed = [replace(r,sold=1) if r.fold==2 else r for r in observations]
        next_margins, next_scores = evaluate_rows(changed)
        self.assertEqual(next_margins[2,''], margins[2,''])
        self.assertEqual(next_scores['fold/2','raw_p10_p90']['below'], 28)
        self.assertEqual(next_scores['fold/2','raw_p10_p90']['mean_interval_score'], 32)
        future = [replace(r,sold=99) if r.fold==5 else r for r in observations]
        self.assertEqual(evaluate_rows(future)[0], margins)

    def test_missing_day_and_duplicate_cannot_artificially_improve_coverage(self):
        windows, observations = panel()
        for corrupted in (observations[1:], [observations[1],*observations[1:]]):
            with self.assertRaisesRegex(ValueError, 'missing, duplicated'):
                evaluate(corrupted, windows, ['A'], 1)

    def test_rehashed_output_with_a_changed_margin_fails_independent_recalculation(self):
        with tempfile.TemporaryDirectory() as scratch:
            folder = Path(scratch)/'copy'
            shutil.copytree(STUDY/'results', folder)
            path = folder/'margins.csv'
            with path.open(encoding='utf-8', newline='') as stream:
                rows = list(csv.DictReader(stream))
            rows[0]['margin'] = str(float(rows[0]['margin']) + 1)
            with path.open('w', encoding='utf-8', newline='') as stream:
                writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
                writer.writeheader()
                writer.writerows(rows)
            manifest = folder/'provenance.json'
            stored = json.loads(manifest.read_bytes())
            stored['sha256']['margins.csv'] = hashlib.sha256(path.read_bytes()).hexdigest()
            manifest.write_text(json.dumps(stored), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'Margin or calibration rank differs'):
                verify(folder)
