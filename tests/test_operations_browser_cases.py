"""Catch fixture crossover and title drift before expensive operational browser acceptance runs."""
import re
import unittest
from pathlib import Path

from scripts.operations_browser_cases import CASES
from scripts.pilot_browser_cases import CASES as PILOT


class OperationsBrowserCaseTests(unittest.TestCase):
    def test_registered_operational_paths_have_exactly_their_expected_executable_titles(self):
        self.assertFalse(CASES.keys() & PILOT.keys(), "A fixture cannot be both REAL/TEST and SYNTHETIC/DEMO")
        root = Path(__file__).resolve().parents[1]
        setup = (root / "scripts/prepare_stock_e2e.py").read_text(encoding="utf8")
        for name, case in CASES.items():
            with self.subTest(name=name):
                spec = (root / "tests/e2e" / (name + "_live.spec.ts")).read_text(encoding="utf8")
                titles = re.findall(r"\btest\(\s*'([^'\n]+)'\s*,", spec)
                self.assertTrue(case.expected_titles)
                self.assertEqual(tuple(titles), case.expected_titles)
                self.assertIn("test.skip(!process.env." + case.fixture_variable, spec)
                self.assertIn("'SYNTHETIC'", spec)
                self.assertFalse(case.empty_organization)
                self.assertNotIn("--real-test", case.flags)
                for flag in case.flags:
                    self.assertIn("add_argument('" + flag + "'", setup)
