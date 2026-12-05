"""Read-only FEFO over saved human portions, a frozen warehouse opening and posted movements."""
from datetime import date
from threading import Event, Thread
from unittest.mock import patch
import unittest
import uuid

from sqlalchemy import func, select

from apps.api import kitchen_picklist
from apps.api.data_policy import execution_context
from apps.api.db import DayClosure, Forecast, Organization, OrganizationSource, Record, StockMovement
from apps.api.importing import insert_rows, rows_for
from apps.api.lineage import capture_lineage
import test_stock_api as fixture


class PicklistTests(unittest.TestCase):
    setUp=fixture.StockApiTests.setUp
    client=fixture.StockApiTests.client
    forecast=fixture.StockApiTests.forecast
    activation=fixture.StockApiTests.activation
    post_preview=fixture.StockApiTests.post_preview
    movement=fixture.StockApiTests.movement
    open=fixture.StockApiTests.open

    def prepare(self, portions=None):
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'meals', [dict(meal_id='02',meal_name='Side dish',base_price_kzt='100',data_origin='SYNTHETIC')])
            rice=rows_for(db,'A','ingredients')[0]
            insert_rows(db,'A','ingredients',[rice|dict(ingredient_id='oil',ingredient_name='Oil',unit='L',yield_factor='1')])
            first=rows_for(db,'A','inventory_lots')[0]
            insert_rows(db,'A','inventory_lots',[first|dict(lot_id='earlier-A',on_hand_qty='0.1',expiry_date='2026-01-01'),
                first|dict(lot_id='earlier-B',on_hand_qty='0.3',expiry_date='2026-01-01'),
                first|dict(lot_id='expired',on_hand_qty='100',expiry_date='2025-12-31'),
                first|dict(ingredient_id='oil',lot_id='oil-known-zero',unit='L',on_hand_qty='0')])
        self.forecast()
        with self.factory.begin() as db:
            f=db.get(Forecast,'forecast')
            f.result=f.result|dict(predictions=f.result['predictions']+[dict(meal_id='02',point_forecast=2,p10=None,p50=None,p90=None)])
        c=self.client()
        body=dict(branch_id='001',forecast_id='forecast',name='Lunch menu',reason='Manual portions for shift',
                  portions=[dict(meal_id=k,portions=v) for k,v in (portions or {'01':2,'02':2}).items()])
        saved=c.post('/api/v1/production-plans',json=body,headers={'Idempotency-Key':uuid.uuid4().hex})
        self.assertEqual(saved.status_code,201,saved.text)
        return saved.json()['id']

    def recipe(self,meal,oil=True):
        rows=[dict(ingredient_id='0007',net_qty_per_portion='0.25')]
        if oil:
            rows.append(dict(ingredient_id='oil',net_qty_per_portion='0.05'))
        return self.post_preview('/stock/recipes',self.activation(meal_id=meal,rows=rows),'recipe-'+meal)

    def read(self,plan,actor='Amanager',**params):
        return self.client(actor).get('/api/v1/production-plans/'+plan+'/picklist',params=dict(branch_id='001')|params)

    def result(self,plan,actor='Amanager',**params):
        res=self.read(plan,actor,**params)
        self.assertEqual(res.status_code,200,res.text)
        return res.json()

    def test_shared_ingredient_ties_expired_known_zero_and_read_only(self):
        plan=self.prepare(); self.open(); self.recipe('01'); self.recipe('02')
        for role in ('Amanager','Aadmin','Awarehouse','Aanalyst'):
            report=self.result(plan,role)
            self.assertEqual(report['status'],'shortage')
            rice,oil=report['rows']
            self.assertEqual((rice['gross_required'],rice['available_qty'],rice['pick_qty'],rice['short_qty']),('2','10.4','2','0'))
            self.assertEqual([(r['lot_id'],r['pick_qty']) for r in rice['lots']],
                             [('earlier-A','0.1'),('earlier-B','0.3'),('lot01','1.6')])
            self.assertEqual((oil['unit'],oil['gross_required'],oil['available_qty'],oil['short_qty'],oil['lots']),('L','0.2','0','0.2',[]))
        self.assertEqual(self.result(plan)['source'],report['source'])
        self.assertEqual(self.read(plan,'Badmin').status_code,404)
        self.assertEqual(self.read(plan,branch_id='003').status_code,403)
        self.assertEqual(self.result(plan,working_version=3)['reason'],'working_plan_changed')
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(StockMovement)),0)

    def test_receipt_same_day_partial_usage_reversal_and_future_guard(self):
        plan=self.prepare();self.open();self.recipe('01');self.recipe('02')
        before=self.result(plan)
        line=dict(ingredient_id='oil',lot_id='delivery',unit='L',expiry_date='2026-01-01',quantity='0.3')
        self.post_preview('/stock/movements',self.movement(lines=[line]),'receive-oil')
        after=self.result(plan)
        self.assertEqual(after['status'],'ready')
        self.assertEqual(after['rows'][1]['lots'][0]['pick_qty'],'0.2')
        self.assertEqual(after['source']['through_sequence'],1)
        self.assertNotEqual(after['source']['fingerprint'],before['source']['fingerprint'])
        usage=self.movement(kind='recipe_usage',expected_version=2,source_reference='cooked one',
            lines=[dict(ingredient_id='0007',lot_id='lot01',unit='kg',expiry_date='2026-01-05',quantity='0.5'),line|dict(quantity='0.05')],
            recipe_usage=dict(portions={'01':1}))
        used=self.post_preview('/stock/movements',usage,'used-one')
        blocked=self.result(plan)
        self.assertEqual((blocked['reason'],blocked['rows'],blocked['source']),('usage_already_posted',[],None))
        self.post_preview('/stock/movements',self.movement(kind='reversal',expected_version=3,
            source_reference='reverse kitchen',lines=None,reverses_id=used['movement_id']),'undo-kitchen')
        again=self.result(plan)
        self.assertEqual(again['rows'],after['rows'])
        self.assertNotEqual(again['source']['fingerprint'],after['source']['fingerprint'])
        self.post_preview('/stock/movements',self.movement(expected_version=4,business_date='2026-01-02',source_reference='next-date'),'next-day')
        self.assertEqual(self.result(plan)['reason'],'journal_outside_cutoff')

    def test_missing_coverage_missing_recipe_stale_plan_and_closed_day(self):
        plan=self.prepare()
        pending=self.result(plan)
        self.assertEqual((pending['reason'],[r['meal_id'] for r in pending['missing_meals']]),('recipes_unverified',['01','02']))
        self.recipe('01');self.recipe('02')
        self.assertEqual(self.result(plan)['reason'],'journal_missing')
        with self.factory.begin() as db:
            oil=next(r for r in db.scalars(select(Record).filter_by(organization_id='A',kind='inventory_lots')) if r.data['ingredient_id']=='oil')
            db.delete(oil)
        self.open()
        missing=self.result(plan)
        self.assertEqual(missing['missing_ingredients'],[dict(ingredient_id='oil',ingredient_name='Oil')])
        self.assertEqual((missing['reason'],missing['rows']),('ingredients_uncounted',[]))
        with self.factory.begin() as db:
            entry=db.scalar(select(Record).filter_by(organization_id='A',kind='daily_sales'))
            entry.data=entry.data|dict(units_sold=2)
        self.assertEqual(self.result(plan)['reason'],'plan_changed')
        with self.factory.begin() as db:
            db.add(DayClosure(organization_id='A',branch_id='001',business_date='2026-01-01',version=1,status='closed',
                              lines=[],data_origin='SYNTHETIC',created_by='Amanager',updated_by='Amanager'))
        self.assertEqual(self.result(plan)['reason'],'day_closed')

    def test_unrelated_dish_consumes_shared_stock_without_blocking(self):
        plan=self.prepare({'01':4,'02':0});self.open();self.recipe('01',False);self.recipe('02',False)
        self.post_preview('/stock/movements',self.movement(kind='recipe_usage',source_reference='other dish',
            recipe_usage={'portions':{'02':1}},lines=[dict(ingredient_id='0007',lot_id='lot01',quantity='0.5',expiry_date='2026-01-05',unit='kg')]),'other')
        report=self.result(plan)
        self.assertEqual(report['status'],'ready')
        self.assertEqual(report['rows'][0]['available_qty'],'9.9')
        self.assertEqual([r['meal_id'] for r in report['meals']],['01'])
        with self.factory.begin() as db:
            rec=next(r for r in db.scalars(select(Record).filter_by(organization_id='A',kind='inventory_lots')) if r.data['lot_id']=='lot01')
            rec.data=rec.data|dict(on_hand_qty='9.9')
        self.assertEqual(self.result(plan)['reason'],'opening_changed')

    def test_each_dated_recipe_preserves_its_yield_and_rounding_only_after_aggregation(self):
        plan=self.prepare({'01':1,'02':1});self.open()
        for meal,factor,net in [('01','0.3','0.1'),('02','0.6','0.2')]:
            with self.factory.begin() as db:
                rice=next(r for r in db.scalars(select(Record).filter_by(organization_id='A',kind='ingredients')) if r.data['ingredient_id']=='0007')
                rice.data=rice.data|dict(yield_factor=factor)
            self.post_preview('/stock/recipes',self.activation(meal_id=meal,recipe_version='version-'+meal,
                rows=[dict(ingredient_id='0007',net_qty_per_portion=net)]),'activate-'+meal)
        report=self.result(plan)
        self.assertEqual(report['status'],'ready')
        self.assertEqual(report['rows'][0]['gross_required'],'0.666666667')
        self.assertEqual(report['rows'][0]['lots'][-1]['pick_qty'],'0.266666667')
        proof=report['recipe_evidence']
        self.assertEqual(proof['rounding'],'ceil_9_decimal_places_after_ingredient_aggregation')
        self.assertEqual([(row['meal_id'],row['recipe_version'],row['portions'],row['net_qty_per_portion'],
                           row['yield_factor'],row['unit']) for row in proof['rows']],
                         [('01','version-01',1,'0.1','0.3','kg'),('02','version-02',1,'0.2','0.6','kg')])

    def test_recipe_inputs_keep_a_billionth_litre_and_omit_zero_portion_dishes(self):
        plan=self.prepare({'01':1,'02':0});self.open()
        self.post_preview('/stock/recipes',self.activation(meal_id='01',rows=[
            dict(ingredient_id='oil',net_qty_per_portion='0.000000001')]),'tiny-recipe')
        report=self.result(plan)
        self.assertEqual(report['status'],'shortage')
        self.assertEqual(report['rows'][0]['short_qty'],'0.000000001')
        self.assertEqual(report['recipe_evidence']['rows'],[dict(meal_id='01',recipe_version='v1.0 fixture',
            ingredient_id='oil',portions=1,net_qty_per_portion='0.000000001',yield_factor='1',unit='L')])

    def test_zero_portions_and_one_consistent_snapshot_during_a_receipt(self):
        plan=self.prepare({'01':0,'02':0})
        self.assertEqual(self.result(plan)['status'],'empty')
        c=self.client();response=c.post('/api/v1/production-plans',json=dict(branch_id='001',forecast_id='forecast',
            name='Second shift variant',reason='Prepare two portions',portions=[dict(meal_id='01',portions=2),dict(meal_id='02',portions=0)]),
            headers={'Idempotency-Key':'second-pick-variant'})
        self.assertEqual(response.status_code,201,response.text)
        plan=response.json()['id']
        self.open();self.recipe('01',False)
        original=kitchen_picklist.journal._history
        ready,release=Event(),Event()
        # Place barrier inside the request on its first _history, not the mutation.
        def pause_once(db,*args):
            history=original(db,*args)
            if not ready.is_set():
                ready.set()
                if not release.wait(10):
                    raise RuntimeError('Timed out waiting for commit')
            return history
        received=[]
        with patch.object(kitchen_picklist.journal,'_history',pause_once):
            reader=Thread(target=lambda:received.append(self.result(plan)),name='picklist-read')
            reader.start()
            try:
                self.assertTrue(ready.wait(10))
                self.post_preview('/stock/movements',self.movement(),'concurrent-receipt')
                with self.factory.begin() as db:
                    entry=next(r for r in db.scalars(select(Record).filter_by(organization_id='A',kind='inventory_lots'))
                               if r.data['lot_id']=='lot01')
                    entry.data=entry.data|dict(on_hand_qty='40')
            finally:
                release.set();reader.join(10)
        latest=self.result(plan)
        self.assertEqual(received[0]['rows'][0]['available_qty'],'10.4')
        self.assertEqual((latest['reason'],latest['rows']),('opening_changed',[]))

    def test_real_test_only_current_local_day_and_independent_count(self):
        self.forecast()
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='picklist-test',mapping_version='fixture-v1',
                branch_id='001',authorization_reference='private-test-only',purpose='test_fixture',actor_id='operator'))
            for r in db.scalars(select(Record).filter_by(organization_id='A')):
                r.data=r.data|dict(data_origin='REAL')
            db.flush()
            baseline=rows_for(db,'A','inventory_lots','001')[0]
            insert_rows(db,'A','inventory_lots',[baseline|dict(snapshot_date='2025-12-31')])
            f=db.get(Forecast,'forecast')
            f.result=f.result|dict(data_origin='REAL',execution_context=execution_context(db,'A','001','2025-12-31'),
                input_lineage=capture_lineage(db,'A',[dict(kind='daily_sales',branch_id='001',date_lte='2025-12-31',
                    rows=rows_for(db,'A','daily_sales','001'))]))
        self.recipe('01',False)
        response=self.client().post('/api/v1/production-plans',json=dict(branch_id='001',forecast_id='forecast',name='Current shift',
            reason='Portions agreed for today',portions=[dict(meal_id='01',portions=2)]),headers={'Idempotency-Key':'real-shift-variant'})
        self.assertEqual(response.status_code,201,response.text)
        plan=response.json()['id']
        self.post_preview('/stock/open',dict(branch_id='001',baseline_date='2025-12-31',reason='Independent previous count'),'open-previous')
        for wrong_day in (date(2025,12,31),date(2026,1,2)):
            with patch('apps.api.kitchen_picklist.business_clock',return_value=(None,wrong_day)):
                self.assertEqual(self.result(plan)['reason'],'outside_business_day')
        with patch('apps.api.kitchen_picklist.business_clock',return_value=(None,date(2026,1,1))):
            report=self.result(plan)
            self.assertEqual((report['status'],report['data_origin'],report['usage_mode']),('ready','REAL','TEST'))
            self.assertNotIn('private-test-only',str(report))
            with self.factory.begin() as db:
                entry=next(r for r in db.scalars(select(Record).filter_by(organization_id='A',kind='inventory_lots'))
                           if r.data['snapshot_date']=='2026-01-01')
                entry.data=entry.data|dict(on_hand_qty='9')
            self.assertEqual(self.result(plan)['reason'],'count_mismatch')
            with self.factory.begin() as db:
                db.delete(next(r for r in db.scalars(select(Record).filter_by(organization_id='A',kind='inventory_lots'))
                               if r.data['snapshot_date']=='2026-01-01'))
            self.assertEqual(self.result(plan)['reason'],'count_missing')
