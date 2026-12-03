"""The deletion diagnostic uses one panel, observed-sales totals and frozen source identities."""
from datetime import date, timedelta
from fractions import Fraction
import gzip
import json
from pathlib import Path
import shutil
import tempfile
import unittest

from scripts import history_depth_block_sensitivity as analysis


class BlockSensitivityTests(unittest.TestCase):
    def test_common_denominator_includes_zero_sales_and_rejects_missing_or_duplicated_pairs(self):
        days = [date(2025, 7, 1), date(2025, 7, 2)]
        pairs = {('1', 'rice'), ('2', 'rice'), ('1', 'soup'), ('2', 'soup')}
        rows = []
        for day, sales in zip(days, (1, 99), strict=True):
            for branch, dish in sorted(pairs):
                actual = sales if (branch, dish) == ('1', 'rice') else 0
                extra = 4 if day == days[0] and (branch, dish) == ('2', 'soup') else 0
                rows.append(dict(target_date=day.isoformat(), branch_id=branch, meal_id=dish, units_sold=str(actual),
                                 hgb_168=str(actual+extra), hgb_84=str(actual), rolling_mean_28=str(actual)))
        panel = analysis.daily_panel(rows, days, pairs)
        self.assertEqual([row.wape('hgb_168') for row in panel.values()], [400, 0])
        full = analysis.score(panel.values())
        self.assertEqual((full.cases, full.actual, full.wape('hgb_168'), full.delta('hgb_84')), (8, 100, 4, 4))
        with self.assertRaisesRegex(ValueError, 'incomplete daily'):
            analysis.daily_panel(rows[:-1], days, pairs)
        with self.assertRaisesRegex(ValueError, 'duplicate paired'):
            analysis.daily_panel(rows[:-1]+[rows[0]], days, pairs)

    def test_each_date_and_all_its_meals_and_branches_are_excluded_once_per_scheme(self):
        ends = analysis.original.QUARTERS
        daily = {}
        for end in ends:
            for offset in range(28):
                day = end - timedelta(days=offset)
                # Distinct denominators identify exclusions that happen to have the same number of rows.
                daily[day] = analysis.Totals(cases=36, actual=day.toordinal())
        full = analysis.score(daily.values())
        runs = analysis.deletion_scores(daily, ends)
        for length, expected in [(7, 16), (28, 4)]:
            selected = [row for row in runs if row[0] == length]
            self.assertEqual(len(selected), expected)
            omitted = []
            for _, first, last, kept in selected:
                dates = [first+timedelta(days=i) for i in range(length)]
                self.assertEqual(dates[-1], last)
                self.assertEqual(kept.cases, (112-length)*36)
                self.assertEqual(kept.actual, full.actual-sum(daily[d].actual for d in dates))
                omitted.extend(dates)
            self.assertEqual(sorted(omitted), sorted(daily))

    def test_signs_use_unrounded_deltas_and_zero_denominators_are_unknown(self):
        def result(old, new, sold=100):
            counts = analysis.Totals(cases=1, actual=sold)
            counts.absolute.update(hgb_84=Fraction(old), hgb_168=Fraction(new))
            return counts
        full = result(2, 1)
        tiny_positive = result(1, '1.0000000001')
        unknown = result(3, 2, sold=0)
        self.assertIsNone(unknown.delta('hgb_84'))
        self.assertEqual(analysis.shown(tiny_positive.delta('hgb_84')), '0,000000')
        self.assertEqual(analysis.delta_range(full, [full, tiny_positive, result(3, 3), unknown], 'hgb_84'),
                         (-1, Fraction(1, 10**10), 1, 1, 1))

    def test_changed_forecasts_fail_with_original_or_rewritten_manifest(self):
        with tempfile.TemporaryDirectory() as temporary:
            copy = Path(temporary)
            for name in ('summary.csv', 'protocol.json', 'paired_points.csv.gz'):
                shutil.copyfile(analysis.BUNDLE/name, copy/name)
            matrix = copy/'paired_points.csv.gz'
            lines = gzip.decompress(matrix.read_bytes()).splitlines(keepends=True)
            fields = lines[1].rstrip(b'\r\n').split(b',')
            fields[-1] = b'123456'
            lines[1] = b','.join(fields) + b'\n'
            raw = b''.join(lines)
            matrix.write_bytes(gzip.compress(raw, mtime=0))
            with self.assertRaisesRegex(ValueError, 'output hash'):
                analysis.build_report(copy)
            path = copy/'protocol.json'
            changed = json.loads(path.read_bytes())
            changed['uncompressed_points_sha256'] = analysis.original.sha(raw)
            changed['outputs'][matrix.name] = analysis.original.sha(matrix.read_bytes())
            path.write_text(json.dumps(changed), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'published b30b113 protocol'):
                analysis.build_report(copy)

    def test_tracked_result_is_reproducible_without_training(self):
        published = analysis.original.ROOT / analysis.REPORT_PATH
        self.assertEqual(analysis.build_report(analysis.BUNDLE), published.read_text(encoding='utf-8'))
