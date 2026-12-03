"""Measure a dish once while allocating its cooked portions to recorded reasons."""

from copy import deepcopy
import hashlib
import json
import unittest
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import select

from apps.api.day_close import DraftInput, KitchenEntry, kitchen_completeness
from apps.api.db import Audit, DayClosure, DayFinalization, Idempotency
import test_day_finalization as finalization
import test_day_close_transfer as transfer
import test_kitchen_losses as losses
import test_kitchen_loss_comparison as comparison
import test_kitchen_loss_valuation as valuation


def split(sold=10):
    return {
        **comparison.kitchen(sold, 5),
        'waste_reason': None,
        'waste_breakdown': [{'reason': 'quality', 'portions': 2}, {'reason': 'overproduction', 'portions': 3}],
    }


class InputTests(unittest.TestCase):
    def test_invalid_values_and_conflicting_modes_are_rejected_but_partial_rows_are_saved(self):
        base = split()
        for rows in (
            [{'reason': 'missing', 'portions': 1}],
            [{'reason': 'quality', 'portions': 0}],
            [{'reason': 'quality', 'portions': 1.5}],
            [{'reason': 'quality', 'portions': True}],
            [{'reason': 'quality', 'portions': '3'}],
            [{'portions': 1_000_000_001}],
            [{}] * 6,
            [{'reason': 'quality', 'portions': 1}, {'reason': 'quality', 'portions': 3}],
        ):
            with self.subTest(rows=rows), self.assertRaises(ValidationError):
                KitchenEntry.model_validate(base | {'waste_breakdown': rows})
        for single in ({'waste_reason': 'overproduction'}, {'waste_note': 'old note'}):
            with self.assertRaises(ValidationError):
                KitchenEntry.model_validate(base | single)

        def check(**changes):
            kitchen = KitchenEntry.model_validate(base | changes).model_dump()
            return kitchen_completeness({'units_sold': 10, 'kitchen': kitchen})

        missing, invalid = check(waste_breakdown=[{'reason': 'other', 'note': '  x  '}, {'portions': 1}])
        self.assertEqual(
            missing,
            [
                'kitchen.waste_breakdown.0.portions',
                'kitchen.waste_breakdown.0.note',
                'kitchen.waste_breakdown.1.reason',
            ],
        )
        self.assertEqual(invalid, [])
        self.assertIn('kitchen.waste_breakdown', check(waste_breakdown=[])[0])
        self.assertIn('kitchen.waste_portions', check(waste_portions=None)[0])
        self.assertEqual(check(waste_portions=0, prepared_portions=10, waste_breakdown=[]), ([], []))
        self.assertIn({'code': 'KITCHEN_REASON_WITHOUT_WASTE'}, check(waste_portions=0, prepared_portions=10)[1])
        self.assertEqual(
            check(waste_breakdown=[{'reason': 'other', 'portions': 5, 'note': 'broken tray'}]), ([], [])
        )
        self.assertEqual(
            check(waste_breakdown=[{'reason': 'other', 'portions': 4, 'note': 'broken tray'}])[1],
            [{'code': 'KITCHEN_WASTE_BREAKDOWN_TOTAL', 'waste_portions': 5, 'allocated_portions': 4}],
        )


class DayTests(unittest.TestCase):
    fixture = losses.KitchenLossTests
    setUp = fixture.setUp
    client = fixture.client
    send = fixture.send
    full_lines = fixture.full_lines
    measured_lines = fixture.measured_lines
    draft = fixture.draft
    close = fixture.close
    report = fixture.report

    def test_measured_zero_has_empty_daily_reasons_only_after_close(self):
        actor = self.client()
        zero = comparison.kitchen(10, 0) | {'waste_breakdown': []}
        draft = self.draft(actor, self.measured_lines(zero))
        self.assertEqual(draft.status_code, 200, draft.text)
        self.assertIsNone(self.report(actor).json()['totals'])
        closed = self.close(actor)
        self.assertEqual(closed.status_code, 200, closed.text)
        report = self.report(actor).json()
        self.assertEqual((report['totals']['waste_portions'], report['days'][0]['reasons']), (0, []))
        self.assertEqual(report['coverage']['measured_meal_days'], 1)
        self.assertGreater(report['coverage']['unmeasured_meal_days'], 0)

    def test_period_and_day_count_both_causes_once_per_dish_and_preserve_reopen_audit(self):
        manager = self.client()
        analyst = self.client('analyst@day.test')
        lines = self.measured_lines(split())
        second = lines[1]
        second['kitchen'] = comparison.kitchen(second['units_sold'], 4)
        self.assertEqual(self.draft(analyst, lines).status_code, 403)
        incomplete = deepcopy(lines)
        incomplete[0]['kitchen']['waste_breakdown'][0]['portions'] = None
        saved = self.draft(manager, incomplete)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertFalse(saved.json()['completeness']['complete'])
        self.assertEqual(self.close(manager).status_code, 422)
        self.assertIsNone(self.report(analyst).json()['totals'])
        self.assertEqual(self.draft(manager, lines, version=1).status_code, 200)
        self.assertEqual(self.close(manager, version=2).status_code, 200)
        report = self.report(analyst).json()
        reasons = [
            {'code': 'overproduction', 'portions': 7, 'meal_days': 2},
            {'code': 'quality', 'portions': 2, 'meal_days': 1},
        ]
        self.assertEqual((report['coverage']['measured_meal_days'], report['totals']['waste_portions']), (2, 9))
        self.assertEqual(report['days'][0]['reasons'], reasons)
        self.assertEqual(report['reasons'], reasons)
        self.assertEqual(
            self.send(
                manager,
                'POST',
                '/api/v1/day-close/reopen',
                {
                    'branch_id': '1',
                    'business_date': losses.DAY,
                    'expected_version': 3,
                    'reason': 'Correct a reason',
                },
            ).status_code,
            200,
        )
        self.assertIsNone(self.report(analyst).json()['totals'])
        changed = lines[0]['kitchen']['waste_breakdown']
        changed[0].update(reason='other', note='broken tray')
        self.assertEqual(self.draft(manager, lines, version=4).status_code, 200)
        self.assertEqual(self.close(manager, version=5).status_code, 200)
        report = self.report(analyst).json()
        self.assertEqual(report['reasons'], [reasons[0], {'code': 'other', 'portions': 2, 'meal_days': 1}])
        self.assertNotIn('broken tray', str(report))
        with self.app.state.sessions() as db:
            audits = list(
                db.scalars(select(Audit).where(Audit.action == 'day_close.closed').order_by(Audit.created_at))
            )
            self.assertEqual(
                [r.details['kitchen'][0]['waste_breakdown'][0]['reason'] for r in audits], ['quality', 'other']
            )

    def test_measured_legacy_draft_hash_and_response_replay_without_new_nested_keys(self):
        manager = self.client()
        key = uuid4().hex
        lines = self.measured_lines()
        body = dict(branch_id='1', business_date=losses.DAY, expected_version=0, is_open=1, lines=lines)
        old = DraftInput.model_validate(body).model_dump(mode='json')
        for line in old['lines']:
            if line['kitchen'] is None:
                del line['kitchen']
            else:
                self.assertNotIn('waste_breakdown', line['kitchen'])
        digest = hashlib.sha256(
            json.dumps({'action': 'draft', **old}, sort_keys=True, default=str, ensure_ascii=False).encode()
        ).hexdigest()
        with self.app.state.sessions.begin() as db:
            db.add(
                Idempotency(
                    id=uuid4().hex,
                    organization_id='demo',
                    actor_id='manager@day.test',
                    key=key,
                    payload_hash=digest,
                    response={'old': 'receipt'},
                )
            )
        lines[0]['kitchen']['waste_breakdown'] = None
        response = self.draft(manager, lines, key=key)
        self.assertEqual((response.status_code, response.json()), (200, {'old': 'receipt'}))
        prepared = DraftInput.model_validate(body).model_dump(mode='json')
        self.assertNotIn('waste_breakdown', prepared['lines'][0]['kitchen'])  # nested POS proposal checksum
        self.assertEqual(self.draft(manager, lines).status_code, 200)
        closed = self.close(manager)
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertNotIn('waste_breakdown', closed.json()['meals'][0]['entry']['kitchen'])
        self.assertNotIn('reasons', self.report(manager).json()['days'][0])


class ValueTests(unittest.TestCase):
    fixture = valuation.KitchenLossValuationTests
    setUp = fixture.setUp
    client = fixture.client
    movement = fixture.movement
    open = fixture.open
    activation = fixture.activation
    post_preview = fixture.post_preview
    buy = fixture.buy
    activate = fixture.activate
    report = fixture.report

    def test_price_and_recipe_are_applied_to_total_once_with_private_notes_excluded(self):
        self.activate()
        self.open()
        self.buy(cost='5.55')
        kitchen = split(sold=4)
        kitchen['waste_breakdown'][0].update(reason='other', note='internal note')
        row = dict(
            meal_id='01',
            state='sold',
            units_sold=4,
            available_portions=9,
            stockout_flag=0,
            promo=0,
            price_kzt='1000',
            kitchen=kitchen,
        )
        scope = dict(branch_id='001', business_date=valuation.DAY)
        actor = self.client()
        draft = actor.put(
            '/api/v1/day-close',
            json=dict(**scope, expected_version=0, is_open=1, lines=[row]),
            headers={'Idempotency-Key': uuid4().hex},
        )
        self.assertEqual(draft.status_code, 200, draft.text)
        close = actor.post(
            '/api/v1/day-close/close',
            json=dict(**scope, expected_version=1),
            headers={'Idempotency-Key': uuid4().hex},
        )
        self.assertEqual(close.status_code, 200, close.text)
        report = self.report(actor='Aanalyst')
        (item,) = report['items']
        self.assertEqual(
            (item['waste_reason'], item['waste_portions'], item['estimated_cost_kzt']), ('multiple', 5, '13.88')
        )
        self.assertEqual(
            item['waste_breakdown'],
            [{'reason': 'other', 'portions': 2}, {'reason': 'overproduction', 'portions': 3}],
        )
        self.assertEqual(
            (report['summary']['measured_meal_days'], report['summary']['estimated_total_kzt']), (1, '13.88')
        )
        self.assertNotIn('internal note', str(report))
        self.assertEqual([(row['reason'], row['portions'], row['estimated_total_kzt']) for row in report['by_reason']],
                         [('overproduction', 3, '8.33'), ('other', 2, '5.55')])


class SealTests(unittest.TestCase):
    fixture = comparison.LossComparisonApiTests
    setUpClass = classmethod(finalization.DayFinalizationTests.setUpClass.__func__)
    setUp = fixture.setUp
    login = fixture.login
    command = fixture.command
    draft = fixture.draft
    close = fixture.close
    report = fixture.report

    def test_pos_proposal_binds_the_nested_breakdown_and_preserves_it_after_fill(self):
        scope = {'branch_id': finalization.BRANCH, 'business_date': finalization.DAY}
        line = dict(
            meal_id='test-meal',
            state='sold',
            units_sold=None,
            available_portions=20,
            stockout_flag=0,
            promo=0,
            price_kzt='1500',
            kitchen=split(sold=12),
        )
        draft = self.command('', dict(**scope, expected_version=0, is_open=1, lines=[line]), method='PUT')
        self.assertEqual(draft.status_code, 200, draft.text)
        adapter = transfer.DayCloseTransferTests
        upload = adapter.payload(self, version=1)
        original = adapter.preview(self, upload).json()
        self.assertTrue(original['can_apply'])
        with self.factory.begin() as db:
            row = db.get(DayClosure, ('fixture', finalization.BRANCH, finalization.DAY))
            changed = deepcopy(row.lines)
            # Keep total, sales, source and version fixed to isolate the effect on the proposal hash.
            changed[0]['kitchen']['waste_breakdown'][0]['portions'] = 3
            changed[0]['kitchen']['waste_breakdown'][1]['portions'] = 2
            row.lines = changed
        latest = adapter.preview(self, upload).json()
        self.assertNotEqual(original['proposal_sha256'], latest['proposal_sha256'])
        self.assertEqual(adapter.apply(self, upload, original).status_code, 409)
        result = adapter.apply(self, upload, latest)
        self.assertEqual(result.status_code, 200, result.text)
        entry = result.json()['meals'][0]['entry']
        self.assertEqual(entry['units_sold'], 12)
        self.assertEqual(entry['kitchen']['waste_breakdown'], changed[0]['kitchen']['waste_breakdown'])

    def test_nested_allocation_changes_invalidate_real_seal_even_when_waste_total_and_sales_match(self):
        for day, measurement in [(comparison.OLD, comparison.kitchen(10, 5)), (comparison.NEW, split())]:
            self.draft(day=day, units=10, kitchen=measurement)
            close = self.close(day=day, declaration=finalization.DECLARATION if day == comparison.NEW else None)
            self.assertEqual(close.status_code, 200, close.text)
        report = self.report().json()
        self.assertEqual(report['status'], 'ready')
        self.assertEqual(
            (report['coverage']['matched_meal_days'], report['standardized']['difference_per_100']), (1, '0.00')
        )
        with self.factory.begin() as db:
            old = db.scalar(select(DayFinalization).where(DayFinalization.business_date == comparison.OLD))
            self.assertNotIn('waste_breakdown', old.sealed_closure['lines'][0]['kitchen'])
            closure = db.get(DayClosure, ('fixture', finalization.BRANCH, comparison.NEW))
            changed = deepcopy(closure.lines)
            changed[0]['kitchen']['waste_breakdown'][0]['portions'] = 3
            changed[0]['kitchen']['waste_breakdown'][1]['portions'] = 2
            closure.lines = changed
        report = self.report().json()
        self.assertEqual(report['status'], 'no_comparable_pairs')
        self.assertIsNone(report['comparison']['waste_portions'])
        params = dict(branch_id=finalization.BRANCH, date_from=comparison.NEW, date_to=comparison.NEW)
        report = self.client.get('/api/v1/kitchen-losses', params=params).json()
        self.assertEqual((report['coverage']['excluded_meal_days'], report['totals']), (1, None))
