from datetime import date, timedelta
import unittest

from scripts.stuttgart_week_sensitivity import METHODS, by_week, score


def sample():
    # Seven high-volume dates followed by seven low-volume dates.
    rows = []
    for i in range(14):
        actual = 100 if i < 7 else 1
        rows.append({'date': (date(2020, 1, 5) + timedelta(days=i)).isoformat(),
                     'actual': str(actual), METHODS[0]: str(actual), METHODS[1]: str(actual + 2),
                     METHODS[2]: str(actual + (0 if i < 7 else 3))})
    return rows


class WeekSensitivityTests(unittest.TestCase):
    def test_pools_the_paired_errors_and_omits_the_whole_week(self):
        rows = sample()
        report = by_week(rows[::-1])
        self.assertEqual(report['all_weeks']['boosting_gain_pp'][METHODS[1]], '0.990099')
        self.assertEqual(report['all_weeks']['actual'], 707)
        first, second = report['weeks']
        self.assertEqual(first['from'], '2020-01-05')
        self.assertEqual(second['through'], '2020-01-18')
        self.assertEqual(first['this_week'], second['remaining_after_omission'])
        self.assertEqual(second['this_week'], first['remaining_after_omission'])
        self.assertEqual(first['remaining_after_omission']['boosting_gain_pp'][METHODS[1]], '-100.000000')

    def test_unknown_ratio_for_zero_sales(self):
        row = sample()[0] | {'actual': '0'}
        result = score([row])
        self.assertEqual(set(result['boosting_gain_pp'].values()), {None})
        self.assertEqual(set(result['wape_percent'].values()), {None})

    def test_rejects_an_incomplete_evaluation_week(self):
        with self.assertRaisesRegex(ValueError, 'complete'):
            by_week(sample()[1:])
