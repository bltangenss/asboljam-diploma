"""Live REAL/TEST case contracts for fresh local pilot fixtures."""
from dataclasses import dataclass
import json
from pathlib import Path
import re


@dataclass(frozen=True)
class Case:
    fixture_variable: str
    flags: tuple[str, ...] = ()
    worker: bool = False
    empty_organization: bool = False
    # Multi-test files must execute each of these distinct scenarios once in one suite.
    expected_titles: tuple[str, ...] = ()
    # Two fixture variants can exercise the same Playwright test with different known past data.
    spec_name: str | None = None
    environment: tuple[tuple[str, str], ...] = ()

    @property
    def expected_tests(self):
        return len(self.expected_titles) or 1


CASES = {
    'supplier_invoice_number': Case('PREDAS_VENDOR_INVOICE_FIXTURE'),
    'stock_receipt_table': Case('PREDAS_RECEIPT_TABLE_FIXTURE', ('--supplier-order',)),
    'forecast_portion_adjustment': Case('PREDAS_PORTION_ADJUSTMENT_FIXTURE', ('--auto-history', '--portion-history'), True),
    'stock_supplier_price_comparison': Case('PREDAS_SUPPLIER_COMPARISON_FIXTURE', ('--supplier-order',)),
    'food_cost_target': Case('PREDAS_FOOD_COST_TARGET_FIXTURE'),
    'kitchen_waste_breakdown': Case('PREDAS_MIXED_WASTE_FIXTURE'),
    'procurement_lead_times': Case('PREDAS_LEAD_TIME_FIXTURE', ('--lead-time-options',), True),
    'manual_menu_entry': Case('PREDAS_MENU_ENTRY_FIXTURE'),
    'manual_ingredient_entry': Case('PREDAS_INGREDIENT_ENTRY_FIXTURE'),
    'manual_supplier_entry': Case('PREDAS_SUPPLIER_ENTRY_FIXTURE', ('--supplier-order',)),
    'manual_procurement': Case('PREDAS_MANUAL_PROCUREMENT_FIXTURE', ('--manual-first-shift',), True),
    'first_branch_entry': Case('PREDAS_FIRST_BRANCH_FIXTURE', empty_organization=True),
    'day_close_menu': Case('PREDAS_DAY_CLOSE_MENU_FIXTURE', ('--day-close-transfer',)),
    'day_close_unserved': Case('PREDAS_DAY_CLOSE_UNSERVED_FIXTURE', ('--day-close-transfer',)),
    'production_unserved': Case('PREDAS_PRODUCTION_UNSERVED_FIXTURE', ('--day-close-transfer',), True),
    'day_close_table': Case('PREDAS_DAY_CLOSE_TABLE_FIXTURE', ('--day-close-transfer',)),
    'pos_full_import': Case('PREDAS_POS_FULL_IMPORT_FIXTURE'),
    'stock_count_bridge': Case('PREDAS_COUNT_BRIDGE_FIXTURE', ('--count-bridge',)),
    'today_purchase_prices': Case('PREDAS_TODAY_PRICE_FIXTURE'),
    'continuous_tail': Case('PREDAS_CONTINUOUS_TAIL_FIXTURE', ('--supplier-order',), True),
    'cash_day': Case('PREDAS_CASH_DAY_FIXTURE'),
    'cash_drawer': Case('PREDAS_CASH_DRAWER_FIXTURE'),
    'cash_weekday_comparison': Case('PREDAS_CASH_COMPARISON_FIXTURE'),
    'platform_settlements': Case('PREDAS_SETTLEMENT_FIXTURE'),
    'owner_price_navigation': Case('PREDAS_OWNER_PRICE_NAV_FIXTURE', ('--day-close-transfer',), expected_titles=(
        'owner price workflows from Today 390 ru', 'owner price workflows from Today 1440 kk',
        'owner price workflows from Today 390 kk', 'owner price workflows from Today 1440 ru',
    )),
}


class CaseFailure(Exception):
    """Only safe reason codes may leave the isolated browser workspace."""


def test_results(report_bytes, filename, exit_code, expected_titles=()):
    if not report_bytes:
        raise CaseFailure('playwright_report_missing')
    report = json.loads(report_bytes)
    suites = list(report['suites'])
    tests, titles = [], []
    while suites:
        suite = suites.pop()
        suites.extend(suite.get('suites', []))
        for spec in suite['specs']:
            if Path(spec['file']).name != filename:
                raise CaseFailure('unexpected_spec')
            for item in spec['tests']:
                tests.append(item)
                titles.append(spec.get('title'))
    expected = len(expected_titles) or 1
    if len(tests) != expected or report.get('errors'):
        raise CaseFailure('expected_live_test_count_mismatch')
    if expected_titles and set(titles) != set(expected_titles):
        raise CaseFailure('expected_live_test_titles_mismatch')
    passed, skipped = 0, 0
    result = dict(status='failed', reason='assertion_or_browser_failure')
    for test in tests:
        attempts = test['results']
        if (test['status'] == 'expected' and test['expectedStatus'] == 'passed' and len(attempts) == 1
                and attempts[0]['status'] == 'passed' and not attempts[0].get('errors')):
            passed += 1
            continue
        if test['status'] == 'skipped' and all(attempt['status'] == 'skipped' for attempt in attempts):
            skipped += 1
            continue
        for attempt in attempts:
            for error in attempt.get('errors', []):
                message = error.get('message', '').lower()
                if "executable doesn't exist" in message or 'distribution' in message and 'is not found' in message:
                    result['reason'] = 'browser_not_installed_for_channel'
                elif 'timeout' in message or 'timed out' in message:
                    result['reason'] = 'browser_step_timeout'
                    operation = re.search(r'\b(page\.goto|locator\.(?:fill|click|selectoption|check)|'
                                          r'page\.waitforresponse|expect\.(?:tobevisible|tobeenabled|tohavetext))\b',
                                          message)
                    if operation:
                        result['operation'] = operation.group()
                location = error.get('location') or {}
                if Path(location.get('file') or '').name == filename and type(location.get('line')) is int:
                    result['spec_line'] = location['line']
                    if type(location.get('column')) is int:
                        result['spec_column'] = location['column']
    if exit_code == 0 and passed == expected:
        result = dict(status='passed')
    elif exit_code == 0 and skipped and passed + skipped == expected:
        result = dict(status='skipped', reason='selected_test_skipped')
    return {**result, 'expected_tests':expected, 'passed_tests':passed, 'skipped_tests':skipped}
