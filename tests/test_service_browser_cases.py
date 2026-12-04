"""Each service fixture is tied to its checked-in scenario, its generated history and its origin."""
import re
import unittest
from pathlib import Path

from scripts.service_browser_cases import HISTORY, SERVICE


class ServiceBrowserCaseTests(unittest.TestCase):
    def test_cases_bind_distinct_histories_to_their_original_specs(self):
        root = Path(__file__).resolve().parents[1]
        setup = (root / "scripts/prepare_stock_e2e.py").read_text(encoding="utf8")
        for name, case in {**SERVICE, **HISTORY}.items():
            with self.subTest(name=name):
                spec = (root / "tests/e2e" / ((case.spec_name or name) + "_live.spec.ts")).read_text(encoding="utf8")
                self.assertIn("process.env." + case.fixture_variable, spec)
                self.assertIn("test.skip(", spec)
                titles = tuple(re.findall(r"\btest\(\s*'([^'\n]+)'\s*,", spec))
                self.assertEqual(titles, case.expected_titles)
                self.assertEqual(case.expected_tests, 1)
                for flag in case.flags:
                    self.assertIn("add_argument('" + flag + "'", setup)
                for variable, _ in case.environment:
                    self.assertIn("process.env." + variable, spec)
        self.assertEqual({HISTORY[n].spec_name for n in ("auto_history_84", "auto_history_112")}, {"auto_history"})
        self.assertEqual((HISTORY["auto_history_84"].flags, dict(HISTORY["auto_history_84"].environment)),
                         ((), {"PREDAS_AUTO_HISTORY_DAYS": "84"}))
        self.assertEqual((HISTORY["auto_history_112"].flags, dict(HISTORY["auto_history_112"].environment)),
                         (("--auto-history",), {"PREDAS_AUTO_HISTORY_DAYS": "112"}))
