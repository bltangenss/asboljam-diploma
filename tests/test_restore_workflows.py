import copy
from datetime import date
import unittest
from urllib.parse import parse_qs, urlsplit

from scripts.verify_restore import Client, DrillFailure, compare, journal_summary, snapshot


class RestoreReads(Client):
    def __init__(self, branches, *, price='152.25', repeat_cursor=False):
        super().__init__('http://localhost', 'http://localhost')
        self.branches = branches
        self.price = price
        self.repeat_cursor = repeat_cursor
        self.queries = []

    def call(self, method, path, payload=None, *, raw=False):
        assert method == 'GET'
        url = urlsplit(path)
        query = parse_qs(url.query)
        self.queries.append((url.path, query))
        if url.path == '/branches':
            rows = [{'branch_id': b} for b in self.branches]
        elif url.path == '/stock/purchase-prices':
            rows = [{'lot': 'L1', 'price': self.price}]
        elif url.path == '/day-close':
            return {'status': 'closed', 'business_date': query['business_date'][0], 'meals': [{'sold': 15}]}
        elif url.path == '/stock/order-receipt-register':
            return {'items': [], 'coverage': {'complete': True}}
        elif raw:
            return b'csv\n'
        else:
            rows = []
        offset = int(query.get('cursor', ['0'])[0])
        limit = int(query.get('limit', ['50'])[0])
        page = rows[offset:offset + limit]
        following = str(offset + limit) if offset + limit < len(rows) else None
        return {'items': page, 'next_cursor': '0' if self.repeat_cursor else following}


class RestoreWorkflowTests(unittest.TestCase):
    def test_every_branch_is_paged_and_scoped_identifiers_are_encoded(self):
        branches = [f'branch-{i:03}' for i in range(200)] + ['z & 1']
        api = RestoreReads(branches)
        result = snapshot(api)
        self.assertEqual([row['branch_id'] for row in result['branches']], branches)
        self.assertEqual(set(result['plans']), set(branches))
        self.assertIn(('/plans', {'branch_id': ['z & 1'], 'limit': ['200'], 'cursor': ['0']}), api.queries)
        self.assertNotIn('dated_operations', result)

    def test_paid_price_change_with_equal_counts_fails_comparison(self):
        day = date(2026, 1, 1)
        original = RestoreReads(['b'])
        source = snapshot(original, day)
        restored = snapshot(RestoreReads(['b'], price='153.25'), day)
        restored['audit'] = {'test-login': {'action': 'session.login', 'actor_id': 'operator', 'entity_id': 'operator'}}
        checks = compare(source, restored, login_user_id='operator')
        self.assertFalse(checks.pop('dated_operations_identical'))
        self.assertTrue(all(checks.values()))
        before = source['dated_operations']['b']
        after = restored['dated_operations']['b']
        self.assertEqual(before['paid_prices']['rows'], after['paid_prices']['rows'])
        self.assertNotEqual(before['paid_prices']['sha256'], after['paid_prices']['sha256'])
        self.assertEqual(before['shift'], after['shift'])
        self.assertTrue(before['shift']['closed'])
        for path, query in original.queries:
            if path in ('/stock/purchase-prices', '/stock/order-receipt-register'):
                self.assertEqual(query['as_of'], ['2026-01-01'])
        same = copy.deepcopy(source)
        same['audit'] = restored['audit']
        self.assertTrue(all(compare(source, same, login_user_id='operator').values()))

    def test_same_action_for_another_actor_is_not_a_drill_login(self):
        source = snapshot(RestoreReads([]))
        restored = copy.deepcopy(source)
        source['audit']['old'] = {'action': 'session.login', 'actor_id': 'operator', 'entity_id': 'other'}
        restored['audit']['new'] = {'action': 'session.login', 'actor_id': 'other', 'entity_id': 'other'}
        checks = compare(source, restored, login_user_id='operator', source_login_after_backup=True)
        self.assertFalse(checks['audit_only_drill_source_login_missing'])
        self.assertFalse(checks['audit_only_restored_login_added'])

    def test_canonical_hash_preserves_rows_and_ignores_object_key_order(self):
        rows = [{'qty': '1.50', 'unit': 'kg'}, {'qty': '2.00', 'unit': 'L'}]
        self.assertEqual(journal_summary(rows), journal_summary([dict(reversed(list(r.items()))) for r in rows]))
        self.assertNotEqual(journal_summary(rows), journal_summary(reversed(rows)))
        self.assertNotEqual(journal_summary(rows), journal_summary(rows + rows[:1]))

    def test_non_advancing_cursor_terminates_with_diagnostic(self):
        api = RestoreReads(['b'], repeat_cursor=True)
        with self.assertRaisesRegex(DrillFailure, 'Repeated pagination cursor'):
            api.pages('/branches', 1)
