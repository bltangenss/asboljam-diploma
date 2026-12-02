"""An advisory cross-check before approval, including old and incomplete purchase evidence."""

import unittest
from copy import deepcopy
from decimal import Decimal
from unittest.mock import patch

import test_stock_order_receipts as fixture
from sqlalchemy import func, select

from apps.api.db import Audit, Idempotency, OrganizationSource, Plan, StockMovement
from apps.api.procurement_overlap import approved_history, purchased_quantities


def line(ingredient='rice', unit='kg', packs=2, pack='2.5', supplier='wholesaler'):
    return {
        'ingredient_id': ingredient,
        'unit': unit,
        'packs': packs,
        'pack_qty': pack,
        'purchased_qty': format(Decimal(pack) * packs, 'f'),
        'supplier_id': supplier,
    }


class ProcurementOverlapTests(unittest.TestCase):
    day = fixture.StockOrderReceiptTests.day
    setUp = fixture.StockOrderReceiptTests.setUp
    client = fixture.StockOrderReceiptTests.client
    plan = fixture.StockOrderReceiptTests.plan
    real = fixture.StockOrderReceiptTests.real

    def view(self, plan_id='candidate', actor='Amanager', **params):
        return self.client(actor).get(
            f'/api/v1/plans/{plan_id}/approval-overlap',
            params={'branch_id': '001', 'expected_version': 2} | params,
        )

    def test_two_suppliers_and_two_plans_compare_only_matching_units_and_count_each_order_once(self):
        self.plan(
            'candidate',
            status='ready',
            lines=[line(), line(packs=1, pack='1'), line('milk', 'L', 1, '.35')],
            requirements=[{'ingredient_id': 'rice', 'ingredient_name': 'Рис'}],
        )
        self.plan(
            'po-1',
            lines=[
                line(packs=3, pack='1.5'),
                line(packs=2, pack='.5', supplier='grower'),
                line('milk', 'L', 1, '.25'),
            ],
        )
        self.plan('po-2', lines=[line(packs=1, pack='3.1', supplier='other')])
        self.plan('rejected', status='rejected', lines=[line()])
        self.plan('alternative', status='ready', lines=[line()])
        self.plan('another-org', org='B', lines=[line()])
        self.plan('another-branch', branch='002', lines=[line()])
        self.plan('another-day', lines=[line()], target_date='2026-01-02', execution_context=None)

        def counts():
            with self.factory() as db:
                return [
                    db.scalar(select(func.count()).select_from(model))
                    for model in (Plan, Audit, Idempotency, StockMovement)
                ]

        self.client('Aanalyst')
        before = counts()
        response = self.view(actor='Aanalyst')
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result['status'], 'overlap')
        self.assertEqual(
            result['coverage'], {'checked_plans': 2, 'incomplete_plans': 0, 'limit_reached': False}
        )
        self.assertIsNone(result['source'])
        milk, rice = result['rows']
        self.assertEqual(
            (milk['unit'], milk['candidate_qty'], milk['approved_qty'], milk['possible_overlap_qty']),
            ('L', '0.35', '0.25', '0.25'),
        )
        self.assertEqual(
            (
                rice['ingredient_name'],
                rice['candidate_qty'],
                rice['approved_qty'],
                rice['possible_overlap_qty'],
            ),
            ('Рис', '6', '8.6', '6'),
        )
        self.assertEqual(
            {p['plan_id']: p['approved_qty'] for p in rice['approved_plans']},
            {'po-1': '5.5', 'po-2': '3.1'},
        )
        self.assertEqual(counts(), before)
        self.assertEqual(self.view(plan_id='po-1').status_code, 409)
        self.assertEqual(self.view(expected_version=3).status_code, 409)
        self.assertEqual(self.view(expected_version=0).status_code, 422)
        self.assertEqual(self.view(actor='Awarehouse').status_code, 403)
        self.assertEqual(self.view(branch_id='002').status_code, 403)
        self.assertEqual(self.view(actor='Bmanager').status_code, 404)

    def test_missing_dates_ambiguous_units_and_bad_quantities_are_never_reported_clear(self):
        self.plan('candidate', status='ready', lines=[line()])
        self.plan('bad-date', target_date=None, lines=[line()])
        self.plan('bad-calendar-date', target_date='2026-02-31', execution_context=None, lines=[line()])
        self.plan('wrong-target-with-matching-execution-date', target_date='2026-04-01', lines=[line()])
        self.plan('bad-packs', lines=[line() | {'purchased_qty': '4.999999999'}])
        self.plan('mistyped-validity', constraints_valid=1, lines=[line()])
        self.plan('wrong-unit', lines=[line(unit='L')])
        self.plan('different-food', lines=[line(ingredient='peppers')])
        result = self.view().json()
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['rows'], [])
        self.assertEqual(
            result['coverage'], {'checked_plans': 1, 'incomplete_plans': 6, 'limit_reached': False}
        )
        self.assertEqual(result['reasons'], ['approved_evidence_incomplete'])
        self.plan('good', lines=[line(packs=1, pack='0.000000001')])
        result = self.view().json()
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['rows'][0]['possible_overlap_qty'], '0.000000001')

    def test_clear_empty_and_unknown_candidates_remain_distinguishable(self):
        self.plan('candidate', status='ready', lines=[line()])
        self.plan('different-food', lines=[line(ingredient='potato')])
        self.assertEqual(self.view().json()['status'], 'clear')
        self.plan('nothing-to-buy', status='ready', lines=[])
        self.assertEqual(self.view('nothing-to-buy').json()['status'], 'clear')
        self.plan('broken', status='ready', target_date='bad', lines=None)
        broken = self.view('broken').json()
        self.assertEqual(broken['status'], 'unknown')
        self.assertEqual(broken['rows'], [])
        self.assertIsNone(broken['target_date'])
        self.assertIn('candidate_incomplete', broken['reasons'])
        self.plan('no-source', status='ready', data_origin=None)
        self.assertEqual(self.view('no-source').json()['reasons'], ['candidate_source_unverified'])

    def test_bound_yields_uncertainty_and_does_not_spend_the_limit_on_other_dates(self):
        self.plan('candidate', status='ready', lines=[line()])
        for day in range(2, 8):
            self.plan(f'other-{day}', target_date=f'2026-01-{day:02d}', execution_context=None)
        self.plan('right-day', lines=[line()])
        with patch('apps.api.procurement_overlap.MAX_APPROVED_PLANS', 1):
            self.assertEqual(self.view().json()['status'], 'overlap')
            self.plan('right-day-also', lines=[line(ingredient='potato')])
            constrained = self.view().json()
            self.assertEqual(constrained['status'], 'partial')
            self.assertTrue(constrained['coverage']['limit_reached'])
            self.assertIn('scan_limit', constrained['reasons'])
        with patch('apps.api.procurement_overlap.MAX_TOTAL_LINES', 0):
            constrained = self.view().json()
            self.assertEqual((constrained['status'], constrained['rows']), ('partial', []))

    def test_real_source_is_whitelisted_exact_and_unverified_history_never_becomes_zero(self):
        self.real()
        self.plan('old-map', lines=[line()])
        self.plan('prior-ready', status='ready', lines=[line()])
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'A').mapping_version = 'v2'
        self.plan('candidate', status='ready', lines=[line()])
        self.plan('new-map', lines=[line(packs=1, pack='1')])
        self.plan('unverified', execution_context=None, lines=[line()])
        result = self.view().json()
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['rows'][0]['approved_qty'], '1')
        self.assertEqual(
            result['coverage'], {'checked_plans': 1, 'incomplete_plans': 1, 'limit_reached': False}
        )
        self.assertEqual(
            set(result['source']), {'source_id', 'mapping_version', 'branch_id', 'purpose', 'version'}
        )
        self.assertEqual(result['source']['mapping_version'], 'v2')
        self.assertNotIn('authorization_reference', str(result))
        self.assertNotIn('private-attestation', str(result))
        rejected = self.view('prior-ready')
        self.assertEqual(rejected.json()['detail']['code'], 'OVERLAP_SOURCE_CHANGED')
        self.assertEqual(rejected.status_code, 409)

    def test_concurrent_approval_appears_only_on_the_next_read(self):
        self.plan('candidate', status='ready', lines=[line()])
        self.plan('other', status='ready', lines=[line()])

        def approve_other(*args):
            # A competing transaction commits after the candidate was read, before the history query.
            with self.factory.begin() as writer:
                plan = writer.get(Plan, 'other')
                plan.status = 'approved'
                plan.version += 1
            return approved_history(*args)

        with patch('apps.api.procurement_overlap.approved_history', side_effect=approve_other):
            earlier = self.view().json()
        self.assertEqual((earlier['status'], earlier['rows']), ('clear', []))
        later = self.view().json()
        self.assertEqual(later['status'], 'overlap')
        self.assertEqual(
            later['rows'][0]['approved_plans'],
            [{'plan_id': 'other', 'plan_version': 3, 'approved_qty': '5'}],
        )


class PhysicalQuantityTests(unittest.TestCase):
    def test_rejects_inconsistent_pack_evidence_and_preserves_small_fraction(self):
        doc = {
            'constraints_valid': True,
            'lines': [line(pack='0.000000001', packs=3), line(pack='9.999999999', packs=1)],
        }
        self.assertEqual(purchased_quantities(doc), {('rice', 'kg'): Decimal('10.000000002')})
        for override in (
            {'packs': True},
            {'packs': -1},
            {'pack_qty': 'NaN'},
            {'unit': None},
            {'supplier_id': ''},
            {'purchased_qty': '0.1'},
        ):
            broken = deepcopy(doc)
            broken['lines'][0].update(override)
            self.assertIsNone(purchased_quantities(broken))
