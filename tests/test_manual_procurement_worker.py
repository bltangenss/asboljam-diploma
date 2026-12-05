"""Exercise the standalone portion basis with generated SQLite records and the real solver."""
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from api_fixture import create_app
from database_fixture import isolated_database_url
from apps.api import engine
from apps.api.data_policy import DEMO_TARGET, business_clock, policy_context
from apps.api.db import Forecast, Job, Organization, OrganizationSource, Plan, ProductionPlan, Record, User
from apps.api.importing import insert_rows
from apps.api.security import password_hash
from apps.worker import main as worker


class ManualProcurementWorkerTests(unittest.TestCase):
    def fixture(self, origin='REAL', *, rice_yield='0.5'):
        directory = tempfile.TemporaryDirectory(prefix='manual-purchase-worker-')
        self.addCleanup(directory.cleanup)
        self.app = create_app(isolated_database_url('sqlite:///' + (Path(directory.name) / 'test.sqlite').as_posix()))
        self.addCleanup(self.app.state.engine.dispose)
        self.factory = self.app.state.sessions
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.branch = '001'
        password = 'Generated-only-test-816!'
        with self.factory.begin() as db:
            db.add(Organization(id='O', name='Generated test workspace', timezone='Asia/Qyzylorda', currency='KZT',
                                data_policy='real_only' if origin == 'REAL' else 'synthetic_only', provenance='test_fixture'))
            db.add(User(id='M', organization_id='O', email='manual-worker@fixture.invalid',
                        password_hash=password_hash(password), role='manager', branch_ids=[self.branch]))
            if origin == 'REAL':
                db.add(OrganizationSource(organization_id='O', source_id='generated-only', mapping_version='v1',
                    purpose='test_fixture', branch_id=self.branch, authorization_reference='generated-test-only', version=1,actor_id='M'))
            db.flush()
            self.day = business_clock(policy_context(db, 'O'))[1].isoformat() if origin == 'REAL' else DEMO_TARGET
            data = {
                'branches': [dict(branch_id=self.branch, branch_name='Fixture')],
                'meals': [dict(meal_id=k, meal_name=name, base_price_kzt='100') for k,name in [('01','Rice'),('02','Milk')]],
                'ingredients': [dict(ingredient_id=k, ingredient_name=name, unit=unit, yield_factor=yield_factor,
                                     reference_cost_kzt='1', shelf_life_days=3, storage_capacity='30')
                                for k,name,unit,yield_factor in [('0007','Rice','kg',rice_yield),('0008','Milk','L','1')]],
                'inventory_lots': [dict(branch_id=self.branch, snapshot_date=self.day, ingredient_id='0007',
                                    lot_id=lot, on_hand_qty=qty, unit='kg', expiry_date=expiry)
                                   for lot,qty,expiry in [('counted','1',self.day),('expired','100','2020-01-01')]],
                'suppliers': [dict(supplier_id=k,supplier_name=k,lead_time_days=1) for k in ['S1','S2']],
                'supplier_offers': [dict(supplier_id=k,ingredient_id='0007',pack_qty='2',unit_cost_kzt=cost,
                                          min_packs=2,max_packs=6,lead_time_days=lead)
                                    for k,cost,lead in [('S1','3.25',0),('S2','0.01',1)]],
            }
            for kind,rows in data.items():
                insert_rows(db,'O',kind,[dict(row,data_origin=origin) for row in rows])
        response=self.client.post('/api/v1/session/login',json=dict(email='manual-worker@fixture.invalid',password=password),
                                  headers={'Origin':'http://localhost:3000'})
        self.assertEqual(response.status_code,200,response.text)
        self.client.headers.update({'Origin':'http://localhost:3000','X-CSRF-Token':response.json()['csrf_token']})
        for meal,ingredient in [('01','0007'),('02','0008')]:
            self.preview_commit('/stock/recipes',dict(branch_id=self.branch,meal_id=meal,recipe_version='v1',
                effective_date=self.day,expected_version=0,reason='Frozen test recipe',
                rows=[dict(ingredient_id=ingredient,net_qty_per_portion='0.25')]),'recipe-'+meal,200)
        self.basis=self.preview_commit('/procurement/manual-bases',dict(branch_id=self.branch,target_date=self.day,
            name='Direct portions',reason='Manager confirmed meal counts',
            portions=[dict(meal_id='01',portions=10),dict(meal_id='02',portions=0)]),'manual-basis',201)['id']

    def preview_commit(self,route,body,key,status):
        preview=self.client.post('/api/v1'+route+'/preview',json=body)
        self.assertEqual(preview.status_code,200,preview.text)
        commit=self.client.post('/api/v1'+route,json=dict(body,expected_fingerprint=preview.json()['preview_fingerprint']),
                                headers={'Idempotency-Key':key})
        self.assertEqual(commit.status_code,status,commit.text)
        return commit.json()

    def queue(self,budget='13'):
        response=self.client.post('/api/v1/procurement',json=dict(branch_id=self.branch,manual_basis_id=self.basis,
                                  budget=budget,strategy='point'),headers={'Idempotency-Key':'run-'+budget})
        self.assertEqual(response.status_code,202,response.text)
        return response.json()['run_id']

    def test_real_child_publishes_direct_portions_without_forecast_or_production_plan(self):
        self.fixture()
        run_id=self.queue()
        self.assertTrue(worker.run_once(self.factory))
        with self.factory() as db:
            job,plan=db.get(Job,run_id),db.get(Plan,run_id)
            self.assertEqual(job.status,'succeeded',job.error)
            self.assertEqual((plan.forecast_id,plan.manual_basis_id),(None,self.basis))
            self.assertEqual(db.scalar(select(func.count()).select_from(Forecast)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(ProductionPlan)),0)
            result=plan.result
            self.assertEqual(result['demand_basis'],'manual_portions')
            self.assertNotIn('predictions',result)
            self.assertNotIn('origin',result['execution_context'])
            self.assertEqual(result['input_lineage'],job.snapshot['input_lineage'])
            self.assertFalse(any(s['kind']=='daily_sales' for s in result['input_lineage']['selectors']))
            self.assertEqual([(r['meal_id'],r['portions']) for r in result['manual_basis_evidence']['portions']],
                             [('01',10),('02',0)])
            self.assertEqual([(r['ingredient_id'],r['net_required'],r['gross_required'],r['usable_stock'])
                              for r in result['requirements']],[('0007','2.5','5','1')])
            self.assertEqual([(r['supplier_id'],r['packs']) for r in result['lines']],[('S1',2)])
            self.assertEqual(result['total_cost'],'13')
            self.assertEqual(result['shortage_count'],0)
            self.assertEqual(result['expired_lot_ids'],['expired'])
            self.assertTrue(result['constraints_valid'])

    def test_synthetic_manual_still_requires_a_count_for_each_positive_recipe(self):
        self.fixture('SYNTHETIC')
        run_id=self.queue('0')
        with self.factory() as db:
            job=db.get(Job,run_id)
            snap=job.snapshot
            params=(self.basis,snap['manual_basis_evidence'],snap['ingredients'],snap['recipes'])
            tail=(snap['supplier_offers'],snap['suppliers'],self.branch,self.day,'0')
            milk=dict(snap['inventory_lots'][0],ingredient_id='0008',unit='L')
            with self.assertRaisesRegex(ValueError,'unknown stock is not zero'):
                engine.manual_procurement(*params,[milk],*tail,execution_context=snap['execution_context'])
            count=dict(snap['inventory_lots'][0],on_hand_qty='0',expiry_date=self.day)
            result=engine.manual_procurement(*params,[count],*tail,execution_context=snap['execution_context'])
            self.assertEqual(result['requirements'][0]['usable_stock'],'0')
            self.assertEqual(result['requirements'][0]['shortage_qty'],'5')
            self.assertEqual(result['lines'],[])
            self.assertIn('manual portions',result['warnings'][0])

    def test_nonterminating_yield_matches_reviewed_kg_and_rejects_a_changed_preview(self):
        self.fixture(rice_yield='0.75')
        run_id=self.queue()
        with self.factory() as db:
            job=db.get(Job,run_id)
            result=worker.inline_calculation(job.payload,job.snapshot,job.kind)
            demand=result['manual_basis_evidence']['requirements'][0]
            self.assertEqual((demand['unit'],demand['gross_required']),('kg','3.333333334'))
            self.assertEqual(result['requirements'][0]['gross_required'],demand['gross_required'])
            self.assertEqual(result['requirements'][0]['required_purchase'],'2.333333334')
            tampered=deepcopy(job.snapshot)
            tampered['manual_basis_evidence']['requirements'][0]['gross_required']='3.333333333'
            with self.assertRaisesRegex(ValueError,'saved review'):
                worker.inline_calculation(job.payload,tampered,job.kind)

    def test_new_journal_invalidates_queued_snapshot_next_job_reconciles_counted_lots(self):
        self.fixture()
        stale_id=self.queue('13')
        self.preview_commit('/stock/open',dict(branch_id=self.branch,baseline_date=self.day,
                            reason='Explicit counted opening'),'open-journal',200)
        self.assertTrue(worker.run_once(self.factory,calculator=worker.inline_calculation))
        with self.factory() as db:
            self.assertEqual(db.get(Job,stale_id).status,'failed')
            self.assertIsNone(db.get(Plan,stale_id))
        fresh_id=self.queue('14')
        self.assertTrue(worker.run_once(self.factory,calculator=worker.inline_calculation))
        with self.factory() as db:
            job=db.get(Job,fresh_id)
            self.assertEqual(job.status,'succeeded',job.error)
            plan=db.get(Plan,fresh_id)
            self.assertEqual(plan.result['stock_evidence']['source'],'reconciled_counted_snapshot')
            self.assertEqual(plan.result['stock_evidence']['target_date'],self.day)
            self.assertEqual(plan.result['requirements'][0]['usable_stock'],'1')

    def test_claim_rejects_altered_operational_rows_demand_or_mixed_basis(self):
        self.fixture()
        run_id=self.queue()
        with self.factory() as db:
            original=db.get(Job,run_id)
            actor=db.get(User,'M')
            self.assertIsNone(worker.access_error(db,original,actor))
            for label,change in [
                ('different count', lambda p,s:s['inventory_lots'][0].update(on_hand_qty='9')),
                ('missing dated lot', lambda p,s:s['inventory_lots'].pop()),
                ('changed frozen yield',lambda p,s:s['recipes'][0].update(captured_yield_factor='1')),
                ('changed explicit demand',lambda p,s:s['manual_basis_evidence']['portions'][0].update(portions=11)),
                ('missing lineage',lambda p,s:s.pop('input_lineage')),
                ('mixed forecast',lambda p,s:p.update(forecast_id='unrelated')),
                ('injected forecast evidence',lambda p,s:s.update(forecast_result={})),
                ('unsupported quantile',lambda p,s:p.update(strategy='p90_stress')),
            ]:
                with self.subTest(label=label):
                    job=Job(id=original.id,organization_id=original.organization_id,branch_id=original.branch_id,
                            kind=original.kind,actor_id=original.actor_id,created_at=original.created_at,
                            payload=deepcopy(original.payload),snapshot=deepcopy(original.snapshot))
                    change(job.payload,job.snapshot)
                    self.assertIsNotNone(worker.access_error(db,job,actor))

    def test_publication_fences_snapshot_hash_inputs_and_changed_source_after_claim(self):
        self.fixture()
        run_id=self.queue()
        claimed=worker.claim(self.factory)
        self.assertIsNone(claimed[2])
        self.assertTrue(worker.claim_is_active(self.factory,run_id,claimed[1],claimed[4]['execution_context']))
        result=worker.inline_calculation(claimed[3],claimed[4],claimed[5])
        with self.factory() as db:
            job=db.get(Job,run_id)
            self.assertIsNone(worker.result_error(job,result))
            for label,change in [
                ('input hash',lambda r:r['metadata'].update(input_hash='0'*64)),
                ('private snapshot hash',lambda r:r.update(input_snapshot_sha256='0'*64)),
                ('provenance',lambda r:r.update(input_lineage=None)),
                ('basis id',lambda r:r.update(manual_basis_id='other')),
                ('basis evidence',lambda r:r['manual_basis_evidence']['portions'][0].update(portions=20)),
                ('labelling counted stock',lambda r:r['stock_evidence'].update(source='reconciled_counted_snapshot')),
                ('recipe source',lambda r:r['recipe_evidence'].update(source='canonical_csv')),
                ('wrong computed demand',lambda r:r['requirements'][0].update(gross_required='4')),
                ('different budget',lambda r:r.update(budget='17')),
                ('invalid decisions',lambda r:r.update(constraints_valid=False)),
                ('forecast present',lambda r:r.update(forecast_id='other')),
            ]:
                with self.subTest(label=label):
                    altered=deepcopy(result)
                    change(altered)
                    self.assertIsNotNone(worker.result_error(job,altered))
        with self.factory.begin() as db:
            record=db.scalar(select(Record).where(Record.organization_id=='O',Record.kind=='supplier_offers',
                             Record.data['supplier_id'].as_string()=='S1'))
            record.data=dict(record.data,unit_cost_kzt='10')
        worker.finish(self.factory,run_id,claimed[1],result=result)
        with self.factory() as db:
            self.assertIsNone(db.get(Plan,run_id))
            self.assertEqual(db.get(Job,run_id).status,'failed')
            self.assertTrue(db.get(Job,run_id).error.startswith('JOB_INPUT_INVALID'))

    def test_background_job_cannot_cross_business_day_or_revoked_source(self):
        self.fixture()
        run_id=self.queue()
        claimed=worker.claim(self.factory)
        self.assertIsNone(claimed[2])
        with patch('apps.api.manual_procurement._current_date',return_value='2099-12-31'):
            self.assertFalse(worker.claim_is_active(self.factory,run_id,claimed[1],claimed[4]['execution_context']))
        with self.factory.begin() as db:
            db.get(OrganizationSource,'O').mapping_version='changed'
        self.assertFalse(worker.claim_is_active(self.factory,run_id,claimed[1],claimed[4]['execution_context']))
