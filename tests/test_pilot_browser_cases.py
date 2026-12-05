"""The live pilot suite cannot silently pass after a missing, skipped or repeated viewport run."""
import json
from pathlib import Path
import unittest

from scripts import pilot_browser_cases as catalog


class PilotBrowserCaseTests(unittest.TestCase):
    def test_real_fixture_switches_and_gates_match_checked_in_specs(self):
        selected = {
            'day_close_menu': (('--day-close-transfer',), False), 'pos_full_import': ((), False),
            'manual_procurement': (('--manual-first-shift',), True),
            'stock_count_bridge': (('--count-bridge',), False), 'continuous_tail': (('--supplier-order',), True),
            'today_purchase_prices': ((), False), 'cash_day': ((), False), 'cash_drawer': ((), False),
            'cash_weekday_comparison': ((), False), 'platform_settlements': ((), False),
            'owner_price_navigation': (('--day-close-transfer',), False),
            'day_close_unserved': (('--day-close-transfer',), False),
            'production_unserved': (('--day-close-transfer',), True),
            'day_close_table': (('--day-close-transfer',), False),
        }
        root = Path(__file__).resolve().parents[1]
        setup = (root/'scripts/prepare_stock_e2e.py').read_text(encoding='utf-8')
        for name, (flags, worker) in selected.items():
            with self.subTest(name=name):
                config = catalog.CASES[name]
                self.assertFalse(config.empty_organization)
                self.assertEqual((config.flags,config.worker), (flags,worker))
                spec = (root/'tests/e2e'/(name+'_live.spec.ts')).read_text(encoding='utf-8')
                self.assertIn('process.env.'+config.fixture_variable, spec)
                self.assertIn('test.skip(',spec)
                self.assertIn("'TEST'",spec)
                self.assertIn("'REAL'",spec)
                for flag in flags:
                    self.assertIn("add_argument('"+flag+"'",setup)
        self.assertEqual(sum(catalog.CASES[n].expected_tests for n in selected),17)

    def test_four_named_results_are_required_and_each_must_execute_once(self):
        name = 'owner_price_navigation'
        filename = name + '_live.spec.ts'
        case = catalog.CASES[name]
        self.assertEqual(case.expected_tests,4)

        def result(titles, skipped=None, retried=None, exit_code=0):
            specs = []
            for i,title in enumerate(titles):
                skipped_here = i == skipped
                attempt = dict(status='skipped' if skipped_here else 'passed',errors=[])
                runs = [dict(status='failed',errors=[]), attempt] if i==retried else [attempt]
                item = dict(status='skipped' if skipped_here else 'expected',expectedStatus='passed',results=runs)
                specs.append(dict(file=filename,title=title,tests=[item]))
            data = json.dumps(dict(suites=[dict(specs=specs,suites=[])],errors=[])).encode()
            return catalog.test_results(data,filename,exit_code,case.expected_titles)

        titles = list(case.expected_titles)
        passed = result(titles)
        self.assertEqual((passed['status'],passed['expected_tests'],passed['passed_tests']),('passed',4,4))
        with self.assertRaises(catalog.CaseFailure):
            result(titles[:-1])
        with self.assertRaises(catalog.CaseFailure):
            result(titles[:-1]+titles[:1])
        self.assertEqual(result(titles,skipped=2)['status'],'skipped')
        self.assertEqual(result(titles,retried=1)['status'],'failed')
        self.assertEqual(result(titles,exit_code=1)['status'],'failed')
