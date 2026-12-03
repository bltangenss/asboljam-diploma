"""Frozen procurement exclusions explain the timeline of a recorded shortage."""

from copy import deepcopy
import unittest
from unittest.mock import patch

from sqlalchemy import func, select

from apps.api import procurement_lead_times as report
from apps.api.data_policy import execution_context
from apps.api.db import Audit, Forecast, Job, Organization, OrganizationSource, Plan, Record, User
from apps.api.importing import insert_rows, rows_for
from apps.api.lineage import capture_lineage
import test_production_plans as fixture


class LeadTimeTests(unittest.TestCase):
    base = fixture.ProductionPlanTests
    setUpClass = classmethod(base.setUpClass.__func__)
    setUp = base.setUp
    client = base.client
    compute_forecast = base.compute_forecast
    save = base.save
    payload = base.payload
    enqueue = base.enqueue
    calculate = base.calculate

    def setup_sources(self):
        with self.factory.begin() as db:
            named = [
                {
                    'supplier_id': key,
                    'supplier_name': f'Outlet {key}',
                    'lead_time_days': 99,
                    'data_origin': 'SYNTHETIC',
                }
                for key in ('late-b', 'late-a', 'distant', 'empty')
            ]
            insert_rows(db, 'A', 'suppliers', named)
            specs = [('late-b', 2, 4), ('late-a', 2, 4), ('distant', 10**9, 2), ('empty', 3, 0), ('absent', 2, 4)]
            insert_rows(
                db,
                'A',
                'supplier_offers',
                [
                    dict(
                        supplier_id=key,
                        ingredient_id='1',
                        min_packs=0 if maximum == 0 else 1,
                        max_packs=maximum,
                        pack_qty='1',
                        unit_cost_kzt='11',
                        lead_time_days=lead,
                        data_origin='SYNTHETIC',
                    )
                    for key, lead, maximum in specs
                ],
            )

    def get(self, client, pid, expected=200):
        result = client.get(f'/api/v1/plans/{pid}/lead-time-options')
        self.assertEqual(result.status_code, expected, result.text)
        return result.json()

    def test_both_frozen_demand_sources_and_authoritative_offer_days(self):
        self.setup_sources()
        with self.factory.begin() as db:
            lot = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == 'inventory_lots'))
            lot.data = dict(lot.data, on_hand_qty='0')
        actor = self.client()
        fid = self.compute_forecast(actor)
        saved = self.save(actor, fid, 25)
        manual = self.calculate(actor, fid, saved['id'], budget='0')
        model = self.calculate(actor, fid, None, budget='0')
        with self.factory() as db:
            count_before = db.scalar(select(func.count()).select_from(Audit))
        for plan in (model, manual):
            with self.subTest(pid=plan['id']):
                view = self.get(actor, plan['id'])
                self.assertEqual(
                    (view['status'], view['reason'], view['source'], view['plan_version']),
                    ('ready', None, None, 1),
                )
                self.assertEqual(
                    view['items'],
                    [
                        dict(
                            ingredient_id='1',
                            ingredient_name=plan['requirements'][0]['ingredient_name'],
                            unit='kg',
                            shortage_qty=plan['requirements'][0]['shortage_qty'],
                            supplier_id=key,
                            supplier_name=f'Outlet {key}',
                            lead_time_days=lead,
                            order_by_date=cutoff,
                        )
                        for key, lead, cutoff in [
                            ('late-a', 2, '2025-12-30'),
                            ('late-b', 2, '2025-12-30'),
                            ('distant', 10**9, None),
                        ]
                    ],
                )
        original = self.get(actor, manual['id'])
        with self.factory.begin() as db:
            for row in db.scalars(
                select(Record).where(Record.organization_id == 'A', Record.kind == 'supplier_offers')
            ):
                row.data = dict(row.data, lead_time_days=0)
            supplier = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == 'suppliers'))
            supplier.data = dict(supplier.data, supplier_name='new catalog')
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit)), count_before)
        self.assertEqual(self.get(actor, manual['id']), original)
        fulfilled = self.calculate(actor, fid, saved['id'], budget='1000')
        self.assertEqual(self.get(actor, fulfilled['id'])['items'], [])

    def test_unknown_evidence_and_tampered_decision_never_become_an_empty_ready_report(self):
        self.setup_sources()
        actor = self.client()
        fid = self.compute_forecast(actor)
        manual = self.calculate(actor, fid, self.save(actor, fid, 25)['id'], budget='0')
        pid = manual['id']
        with self.factory() as db:
            persisted = deepcopy(db.get(Plan, pid).result)
            original = deepcopy(db.get(Job, pid).snapshot)
        for mutation in ('excluded', 'unproven_gross', 'purchase', 'count', 'variant'):
            altered = deepcopy(persisted)
            if mutation == 'excluded':
                altered['excluded_offers'][0]['reason'] = 'unavailable'
            elif mutation == 'unproven_gross':
                altered['requirements'][0].update(gross_required='1001', shortage_qty='1000')
            elif mutation == 'purchase':
                altered['requirements'][0]['purchased_qty'] = '12'
            elif mutation == 'count':
                altered['shortage_count'] = 0
            else:
                altered['production_plan_evidence']['portions'][0]['portions'] = 7
            with self.factory.begin() as db:
                db.get(Plan, pid).result = altered
            result = self.get(actor, pid)
            self.assertEqual(
                (result['status'], result['reason'], result['items']), ('unavailable', 'evidence_mismatch', [])
            )
        with self.factory.begin() as db:
            db.get(Plan, pid).result = persisted
        for limit in ('MAX_ITEMS', 'MAX_LIST_ROWS', 'MAX_SNAPSHOT_CHARS'):
            with patch.object(report, limit, 1):
                over = self.get(actor, pid)
            self.assertEqual((over['reason'], over['items']), ('calculation_limit', []))
        with self.factory.begin() as db:
            altered = deepcopy(original)
            altered['supplier_offers'][0]['lead_time_days'] = 17
            db.get(Job, pid).snapshot = altered
        self.assertEqual(self.get(actor, pid)['reason'], 'evidence_mismatch')
        with self.factory.begin() as db:
            del original['supplier_offers']
            db.get(Job, pid).snapshot = original
        self.assertEqual(self.get(actor, pid)['reason'], 'snapshot_unavailable')
        with self.factory.begin() as db:
            db.delete(db.get(Job, pid))
        self.assertEqual(self.get(actor, pid)['reason'], 'snapshot_unavailable')

    def test_forecast_quantile_strategy_uses_its_own_archived_values(self):
        self.setup_sources()
        actor = self.client()
        fid = self.compute_forecast(actor)
        with self.factory.begin() as db:
            frozen = db.get(Forecast, fid)
            (row,) = frozen.result['predictions']
            frozen.result = dict(frozen.result, predictions=[dict(row, p10=2, p50=18, p90=36)])
        for strategy, expected in [('p50', '1'), ('p90_stress', '3')]:
            with self.subTest(strategy=strategy):
                plan = self.calculate(actor, fid, None, budget='0', strategy=strategy)
                view = self.get(actor, plan['id'])
                self.assertEqual((view['status'], view['reason']), ('ready', None))
                self.assertEqual({item['shortage_qty'] for item in view['items']}, {expected})

    def test_filter_uses_strict_shortage_tolerance_and_preserves_litres(self):
        self.setup_sources()
        with self.factory.begin() as db:
            for kind, changes in [
                ('inventory_lots', {'unit': 'L', 'on_hand_qty': '0'}),
                ('ingredients', {'unit': 'L', 'yield_factor': '1'}),
                ('recipes', {'net_qty_per_portion': '0.000000001'}),
            ]:
                row = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == kind))
                row.data = dict(row.data, **changes)
        actor = self.client()
        fid = self.compute_forecast(actor)
        for portions, expected in [(0, None), (999, None), (1000, None), (1001, '0.000001001')]:
            with self.subTest(portions=portions):
                variant = self.save(actor, fid, portions)
                stored = self.calculate(actor, fid, variant['id'], budget='0')
                view = self.get(actor, stored['id'])
                self.assertEqual((view['status'], view['reason']), ('ready', None))
                if expected:
                    self.assertEqual(
                        {(row['shortage_qty'], row['unit']) for row in view['items']}, {(expected, 'L')}
                    )
                else:
                    self.assertEqual(view['items'], [])

    def test_real_source_remap_and_tenant_branch_role_scope(self):
        self.setup_sources()
        actor = self.client()
        fid = self.compute_forecast(actor)
        with self.factory.begin() as db:
            db.get(Organization, 'A').data_policy = 'real_only'
            db.add(
                OrganizationSource(
                    organization_id='A',
                    source_id='fixture',
                    mapping_version='v1',
                    branch_id='1',
                    authorization_reference='private-source-reference',
                    purpose='test_fixture',
                    actor_id='operator',
                )
            )
            for record in db.scalars(select(Record).where(Record.organization_id == 'A')):
                record.data = dict(record.data, data_origin='REAL')
            db.flush()
            forecast = db.get(Forecast, fid)
            forecast.result = dict(
                forecast.result,
                data_origin='REAL',
                execution_context=execution_context(db, 'A', '1', '2025-12-31'),
                input_lineage=capture_lineage(
                    db,
                    'A',
                    [
                        dict(
                            kind='daily_sales',
                            rows=rows_for(db, 'A', 'daily_sales', '1'),
                            branch_id='1',
                            date_lte='2025-12-31',
                        )
                    ],
                ),
            )
        plan = self.calculate(actor, fid, None, budget='0')
        pid = plan['id']
        view = self.get(actor, pid)
        self.assertEqual((view['status'], view['data_origin'], view['usage_mode']), ('ready', 'REAL', 'TEST'))
        self.assertEqual(
            view['source'],
            dict(source_id='fixture', mapping_version='v1', branch_id='1', version=1, purpose='test_fixture'),
        )
        self.assertNotIn('private-source-reference', str(view))
        self.get(self.client('B'), pid, 404)
        with self.factory.begin() as db:
            db.get(User, 'A-user').role = 'warehouse'
        self.get(actor, pid, 403)
        with self.factory.begin() as db:
            db.get(User, 'A-user').role = 'analyst'
        self.assertEqual(self.get(actor, pid), view)
        with self.factory.begin() as db:
            db.get(User, 'A-user').branch_ids = ['other-branch']
        self.get(actor, pid, 404)
        with self.factory.begin() as db:
            db.get(User, 'A-user').branch_ids = ['1']
        read_context = report.source_context

        def remap_before_context(db, organization, branch):
            with self.factory.begin() as writer:
                writer.get(OrganizationSource, 'A').mapping_version = 'remapped'
            return read_context(db, organization, branch)

        with patch.object(report, 'source_context', side_effect=remap_before_context):
            self.assertEqual(self.get(actor, pid), view)
        self.assertEqual(self.get(actor, pid, 409)['detail']['code'], 'LEAD_TIME_SOURCE_CHANGED')
