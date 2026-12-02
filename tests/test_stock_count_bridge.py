"""Exercise physical counts, signed stock documents and interval selection over HTTP."""
import unittest
import uuid

from sqlalchemy import select

from apps.api.db import User
from apps.api.importing import insert_rows, rows_for
import test_stock_anchor_api as anchors
import test_stock_api as fixture


ROUTE = '/api/v1/stock/count-bridge'


class CountBridgeTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    open = fixture.StockApiTests.open
    movement = fixture.StockApiTests.movement
    activation = fixture.StockApiTests.activation
    post_preview = fixture.StockApiTests.post_preview
    anchor = anchors.StockAnchorApiTests.anchor
    preview = anchors.StockAnchorApiTests.preview
    options = anchors.StockAnchorApiTests.options
    correct = anchors.StockAnchorApiTests.correct
    counts = anchors.StockAnchorApiTests.counts

    def report(self, *, actor='Amanager', expect=200, **params):
        response = self.client(actor).get(ROUTE, params={'branch_id': '001'} | params)
        self.assertEqual(response.status_code, expect, response.text)
        return response.json()

    def snapshot(self, day, lots):
        with self.factory.begin() as db:
            original = rows_for(db, 'A', 'inventory_lots', '001')[0]
            insert_rows(db, 'A', 'inventory_lots', [original | dict(snapshot_date=day, lot_id=lot,
                on_hand_qty=qty, expiry_date=expiry) for lot, qty, expiry in lots])

    def post(self, version, kind, quantity=None, *, day='2026-01-01', lot='lot01', expiry='2026-01-05', **fields):
        key = uuid.uuid4().hex
        lines = [self.movement()['lines'][0] | {'quantity': quantity, 'lot_id': lot, 'expiry_date': expiry}] if quantity is not None else None
        body = self.movement(kind=kind, expected_version=version, business_date=day,
                             source_reference=key, lines=lines, **fields)
        return self.post_preview('/stock/movements', body, key)['movement_id']

    def test_decomposes_purchases_usage_waste_adjustments_and_reversals_without_double_counting(self):
        self.post_preview('/stock/recipes', self.activation(), 'activate')
        baseline = self.open()['ledger_id']
        self.post(1, 'receipt', '2')
        self.post(2, 'recipe_usage', '1', recipe_usage={'portions': {'01': 2}})
        waste = self.post(3, 'waste', '0.5')
        self.post(4, 'adjustment', '0.25')
        self.post(5, 'reversal', reverses_id=waste)
        self.snapshot('2026-01-02', [('lot01', '11', '2026-01-05')])
        first = self.anchor(expected_version=6)['anchor_id']
        prior = self.report()
        row, = prior['items']
        self.assertEqual((row['opening_qty'], row['received_qty'], row['recipe_usage_qty'], row['waste_qty'],
                          row['adjustment_qty'], row['reversal_qty']), ('10', '2', '1', '0.5', '0.25', '0.5'))
        self.assertEqual((row['expected_qty'], row['counted_qty'], row['unexplained_qty'], row['status']),
                         ('11.25', '11', '-0.25', 'shortage'))
        self.assertEqual(row['movements'][-1]['reverses_id'], waste)
        self.assertEqual([r['sequence'] for r in row['movements']], [1, 2, 3, 4, 5])
        after = self.post(7, 'adjustment', '2', day='2026-01-02')
        self.snapshot('2026-01-03', [('lot01', '12', '2026-01-05')])
        second = self.anchor('second', expected_version=8, count_date='2026-01-03')['anchor_id']
        # The start-date document belongs to the second interval only.
        recent = self.report()
        self.assertEqual((recent['start']['id'], recent['end']['id'], recent['movement_count']), (first, second, 1))
        self.assertEqual(recent['items'][0]['movements'][0]['id'], after)
        earlier = self.report(start_id=baseline, end_id=first)
        self.assertEqual(earlier['items'], prior['items'])
        whole = self.report(actor='Aanalyst', start_id=baseline, end_id=second)
        row, = whole['items']
        self.assertEqual((whole['intermediate_count_count'], whole['movement_count']), (1, 6))
        self.assertEqual((row['unexplained_qty'], row['intermediate_count_delta_qty'], row['closing_variance_qty']),
                         ('-1.25', '-0.25', '-1'))

    def test_expired_lot_remains_countable_and_a_reversed_new_receipt_explains_zero(self):
        self.open()
        receipt = self.post(1, 'receipt', '3', lot='new', expiry='2026-01-02')
        self.post(2, 'reversal', reverses_id=receipt)
        self.snapshot('2026-01-06', [('lot01', '10', '2026-01-05'), ('new', '0', '2026-01-02'),
                                     ('found', '2', '2026-01-06')])
        self.anchor(expected_version=3, count_date='2026-01-06')
        rows = {r['lot_id']: r for r in self.report()['items']}
        self.assertTrue(rows['lot01']['expired_at_close'])
        self.assertEqual((rows['lot01']['expected_qty'], rows['lot01']['waste_qty']), ('10', '0'))
        returned = rows['new']
        self.assertEqual((returned['opening_qty'], returned['opening_basis'], returned['received_qty'], returned['reversal_qty']),
                         (None, 'introduced_by_receipt', '3', '-3'))
        self.assertEqual((returned['expected_qty'], returned['unexplained_qty'], returned['status']), ('0', '0', 'matched'))
        found = rows['found']
        self.assertFalse(found['expired_at_close'])
        self.assertEqual((found['opening_basis'], found['counted_qty'], found['expected_qty'], found['status']),
                         ('unknown', '2', None, 'unknown'))
        self.assertIsNone(found['unexplained_qty'])

    def test_new_lot_first_discovered_at_intermediate_count_retains_unknown_original_balance(self):
        baseline = self.open()['ledger_id']
        lots = [('lot01', '10', '2026-01-05'), ('discovered', '2', '2026-01-05')]
        self.snapshot('2026-01-02', lots)
        first = self.anchor(expected_version=1)['anchor_id']
        self.post(2, 'receipt', '2', lot='discovered', day='2026-01-02')
        self.snapshot('2026-01-03', [lots[0], ('discovered', '5', '2026-01-05')])
        last = self.anchor('last', count_date='2026-01-03', expected_version=3)['anchor_id']
        whole = self.report(start_id=baseline, end_id=last)
        found = next(r for r in whole['items'] if r['lot_id'] == 'discovered')
        self.assertEqual((found['opening_basis'], found['received_qty'], found['counted_qty']), ('unknown', '2', '5'))
        self.assertEqual((found['unexplained_qty'], found['intermediate_count_delta_qty'], found['closing_variance_qty']),
                         (None, None, '1'))
        short = self.report(start_id=first, end_id=last)
        found = next(r for r in short['items'] if r['lot_id'] == 'discovered')
        self.assertEqual((found['opening_qty'], found['status'], found['unexplained_qty']), ('2', 'surplus', '1'))

    def test_same_day_recount_preserves_accepted_measurements_after_a_source_correction(self):
        baseline = self.open()['ledger_id']
        self.correct('2026-01-01', '7.000000001')
        anchor = self.anchor(expected_version=1, count_date='2026-01-01')['anchor_id']
        source = self.report(start_id=baseline, end_id=anchor)
        self.assertEqual(source['start']['date'], source['end']['date'])
        self.assertEqual((source['movement_count'], source['start_source_freshness'], source['end_source_freshness']),
                         (0, 'changed', 'unchanged'))
        self.correct('2026-01-01', '20')
        self.client('Awarehouse')
        before = self.counts()
        later = self.report(actor='Awarehouse', start_id=baseline, end_id=anchor)
        self.assertEqual(self.counts(), before)
        self.assertEqual(later['items'], source['items'])
        self.assertEqual(later['items'][0]['unexplained_qty'], '-2.999999999')
        self.assertEqual(later['end_source_freshness'], 'changed')

    def test_missing_evidence_invalid_pairs_roles_and_scope(self):
        self.assertEqual(self.report()['status'], 'no_ledger')
        baseline = self.open()['ledger_id']
        just_opened = self.report()
        self.assertEqual((just_opened['status'], len(just_opened['checkpoints']), just_opened['start']),
                         ('need_two_counts', 1, None))
        self.snapshot('2026-01-02', [('lot01', '8', '2026-01-05')])
        final = self.anchor()['anchor_id']
        self.report(expect=422, start_id=baseline)
        self.report(expect=422, start_id=final, end_id=baseline)
        self.report(expect=422, start_id=baseline, end_id=baseline)
        self.report(expect=404, start_id='unknown', end_id=final)
        self.report(actor='Bmanager', expect=404, start_id=baseline, end_id=final)
        self.report(expect=403, branch_id='foreign')
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'branches', [dict(branch_id='west', branch_name='Other branch', data_origin='SYNTHETIC')])
            manager = db.scalar(select(User).where(User.id == 'Amanager'))
            manager.branch_ids = ['001', 'west']
        self.assertEqual(self.report(branch_id='west')['status'], 'no_ledger')
        self.report(branch_id='west', expect=404, start_id=baseline, end_id=final)
        c = self.client()
        native = c.post('/api/v1/auth/token', json=dict(email='Amanager@fixture.invalid', password=fixture.PASSWORD)).json()
        denied = c.get(ROUTE, params={'branch_id': '001'}, headers={'Authorization': 'Bearer ' + native['access_token']})
        self.assertEqual(denied.status_code, 403)
