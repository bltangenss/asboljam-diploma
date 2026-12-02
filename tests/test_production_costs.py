"""Check exact monetary interval weights and evidence-bound human cooking decisions."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime
from fractions import Fraction
from itertools import product
import unittest
from unittest.mock import patch
import uuid
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from apps.api.db import Forecast, Job, Organization, OrganizationSource, Plan, ProductionPlan, Record, StockMovement
from apps.api.importing import insert_rows
from apps.api.kitchen_capacity import weighted_portions
import test_stock_api as fixture


def dish(meal, low=2, high=8):
    return dict(meal_id=meal, point_forecast=(low+high)/2, p10=low, p50=(low+high)/2, p90=high)


class ExactCostOptimizerTests(unittest.TestCase):
    def test_exhaustive_vectors_match_unequal_fractional_and_zero_weights_with_bookings(self):
        predictions = [dish('a', 0.25, 3.75), dish('b', 1.5, 4.25)]
        pairs = [(0,0), (0,7), (5,0), (1,10), (7,2), (Fraction(2,3),Fraction(11,7))]
        for a,b in product(pairs,repeat=2):
            for minimum in (0,2,5):
                for cap in range(minimum,9):
                    saved = weighted_portions(predictions,cap,{'a':a,'b':b},{'a':minimum})
                    chosen = tuple(row['portions'] for row in saved['rows'])
                    def score(vector):
                        return sum(max(over*max(0, q-Fraction(str(d['p10']))),
                                       under*max(0, Fraction(str(d['p90']))-q))
                                   for q,d,(over,under) in zip(vector,predictions,(a,b)))
                    brute = min(score((i,j)) for i in range(minimum,cap+1) for j in range(cap-i+1))
                    self.assertEqual(score(chosen),brute,(a,b,minimum,cap,chosen))
                    self.assertLessEqual(sum(chosen),cap)
                    self.assertGreaterEqual(chosen[0],minimum)


class CostPlanApiTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    open = fixture.StockApiTests.open
    movement = fixture.StockApiTests.movement
    activation = fixture.StockApiTests.activation
    post_preview = fixture.StockApiTests.post_preview
    forecast = fixture.StockApiTests.forecast

    def seed_forecast(self, second=True):
        if second:
            with self.factory.begin() as db:
                insert_rows(db,'A','meals',[dict(meal_id='02',meal_name='Side dish',base_price_kzt='100',data_origin='SYNTHETIC')])
        self.forecast()
        with self.factory.begin() as db:
            fc = db.get(Forecast,'forecast')
            fc.result = fc.result | {'predictions':[dish('01'), dish('02')] if second else [dish('01')]}

    def activate(self, meal):
        body = self.activation(meal_id=meal,rows=[dict(ingredient_id='0007',net_qty_per_portion='0.25' if meal=='01' else '0.2')])
        return self.post_preview('/stock/recipes',body,'recipe-'+meal)

    def receipt_body(self, price='200', version=1, day='2026-01-01'):
        body=self.movement(expected_version=version,source_reference='market-'+str(version),business_date=day)
        body['lines'][0]['unit_cost_kzt']=price
        return body

    def ready(self, *, price='200', second=True):
        self.seed_forecast(second)
        for meal in (('01','02') if second else ('01',)):
            self.activate(meal)
        self.open()
        return self.post_preview('/stock/movements',self.receipt_body(price),'invoice')['movement_id']

    def preview(self, actor='Amanager', cap=6, **changes):
        return self.client(actor).get('/api/v1/production-cost-comparison',params=dict(
            branch_id='001',forecast_id='forecast',capacity=cap)|changes)

    def data(self, actor='Amanager', cap=6):
        res=self.preview(actor,cap)
        self.assertEqual(res.status_code,200,res.text)
        return res.json()

    def save(self, report, *, portions=None, actor='Amanager', key='saved-cost-plan-001', **changes):
        body=dict(branch_id='001',forecast_id='forecast',name='Kitchen plan',reason='Manager chose this plan',
            cost_basis=dict(capacity=report['capacity'],cost_fingerprint=report['cost_fingerprint']),
            portions=[dict(meal_id=r['meal_id'],portions=(portions or {}).get(r['meal_id'],r['weighted_portions']))
                      for r in report['rows']])
        return self.client(actor).post('/api/v1/production-plans',json=body|changes,headers={'Idempotency-Key':key})

    def book(self, meal='02', portions=1, ref=None):
        res=self.client().post('/api/v1/meal-reservations',json=dict(branch_id='001',service_date='2026-01-01',
            reference=ref or uuid.uuid4().hex,lines=[dict(meal_id=meal,portions=portions)]),
            headers={'Idempotency-Key':uuid.uuid4().hex})
        self.assertEqual(res.status_code,201,res.text)
        return res.json()

    def test_ready_compares_both_plans_in_same_kzt_and_human_can_edit_and_save(self):
        invoice=self.ready()
        self.book()
        report=self.data()
        a,b=report['rows']
        self.assertEqual((a['ingredient_cost_kzt'],a['underage_cost_kzt'],b['ingredient_cost_kzt'],b['underage_cost_kzt']),
                         ('100.00','900.00','80.00','20.00'))
        self.assertEqual((a['weighted_portions'],b['weighted_portions'],b['confirmed_minimum']),(5,1,1))
        self.assertEqual((a['balanced_portions'],b['balanced_portions']),(3,3))
        self.assertEqual((report['weighted_objective_kzt'],report['balanced_objective_kzt']),('2840.00','4600.00'))
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(ProductionPlan)),0)
        changed={'01':4,'02':2}
        save=self.save(report,portions=changed)
        self.assertEqual(save.status_code,201,save.text)
        basis=save.json()['cost_basis']
        self.assertEqual((basis['cost_fingerprint'],basis['applied_objective_kzt']),(report['cost_fingerprint'],'3720.00'))
        self.assertEqual(basis['rows'][0]['components'][0]['receipt_id'],invoice)
        self.assertEqual(self.save(report,portions=changed).json(),save.json())
        self.assertEqual(self.save(report,portions={'01':5,'02':1}).status_code,409)
        self.assertEqual(self.save(report,key='cannot-have-both',suggestion_basis={'capacity':6,'priority':'balanced'}).status_code,422)
        under=self.save(report,portions={'01':6,'02':0},key='below-minimum')
        self.assertEqual(under.json()['detail']['code'],'PRODUCTION_BELOW_BOOKED_MINIMUM')
        over=self.save(report,portions={'01':6,'02':1},key='over-capacity')
        self.assertEqual(over.json()['detail']['code'],'PRODUCTION_CAPACITY_EXCEEDED')
        with self.factory() as db:
            self.assertEqual([db.scalar(select(func.count()).select_from(t)) for t in (ProductionPlan,Plan,Job,StockMovement)],
                             [1,0,0,1])

    def test_whole_menu_blocks_unpriced_undated_ambiguous_and_reversed_evidence(self):
        self.seed_forecast()
        self.activate('01')
        incomplete=self.data()
        self.assertEqual([r['status'] for r in incomplete['rows']],['incomplete_prices','missing_recipe'])
        self.assertIsNone(incomplete['weighted_total_portions'])
        self.assertIsNone(incomplete['rows'][0]['weighted_portions'])
        self.assertIsNone(incomplete['cost_fingerprint'])
        self.activate('02')
        self.open()
        split=self.receipt_body()
        split['lines'].append(split['lines'][0] | {'lot_id':'other','unit_cost_kzt':'201'})
        receipt=self.post_preview('/stock/movements',split,'split')['movement_id']
        row=self.data()['rows'][0]
        self.assertEqual(row['ingredients'][0]['price_status'],'ambiguous_price')
        self.post_preview('/stock/movements',self.movement(expected_version=2,kind='reversal',lines=None,
            reverses_id=receipt,source_reference='cancel'),'cancel')
        self.assertEqual(self.data()['rows'][0]['ingredients'][0]['price_status'],'missing_price')

    def test_same_price_replacement_and_changed_reservations_invalidate_preview_but_replay_stays_exact(self):
        self.ready()
        original=self.data()
        saved=self.save(original)
        self.assertEqual(saved.status_code,201,saved.text)
        self.post_preview('/stock/movements',self.receipt_body(version=2),'later-same-price')
        self.assertEqual(self.save(original,key='new-save-stale').json()['detail']['code'],'PRODUCTION_COST_BASIS_CHANGED')
        self.assertEqual(self.save(original).json(),saved.json())
        revised=self.data()
        self.assertNotEqual(original['cost_fingerprint'],revised['cost_fingerprint'])
        booked=self.book()
        with_booking=self.data()
        self.assertEqual(self.save(revised,key='changed-booking').json()['detail']['code'],'PRODUCTION_COST_BASIS_CHANGED')
        cancelled=self.client().post('/api/v1/meal-reservations/'+booked['id']+'/cancel',
            json={'branch_id':'001','expected_version':1,'reason':'Updated booking'},headers={'Idempotency-Key':'cancel-booking'})
        self.assertEqual(cancelled.status_code,200,cancelled.text)
        self.book()
        self.assertNotEqual(with_booking['cost_fingerprint'],self.data()['cost_fingerprint'])

    def test_scope_zero_price_zero_contribution_and_future_receipts(self):
        self.ready(price='0')
        self.assertEqual(self.data('Awarehouse')['rows'][0]['ingredient_cost_kzt'],'0.00')
        self.post_preview('/stock/movements',self.receipt_body('3000',2),'high')
        self.book('02',2)
        before=self.data()
        self.assertEqual([row['underage_cost_kzt'] for row in before['rows']],['0.00','0.00'])
        self.assertEqual([row['weighted_portions'] for row in before['rows']],[0,2])
        self.post_preview('/stock/movements',self.receipt_body('4000',3,'2026-01-02'),'future')
        self.assertEqual(self.data()['cost_fingerprint'],before['cost_fingerprint'])
        self.assertEqual(self.save(before,actor='Aanalyst').status_code,403)
        self.assertEqual(self.preview('Bmanager').status_code,404)
        self.assertEqual(self.preview(branch_id='other').status_code,403)
        self.assertEqual(self.preview(cap=1).json()['detail']['code'],'PRODUCTION_BOOKINGS_OVER_CAPACITY')
        with self.factory.begin() as db:
            r=db.scalar(select(Record).where(Record.organization_id=='A',Record.kind=='meals',Record.natural_key=='["01"]'))
            r.data=r.data|{'base_price_kzt':'999'}
        self.assertEqual(self.save(before,key='new-menu-change').json()['detail']['code'],'INPUTS_CHANGED')

    def ready_real_day(self):
        # Shared synthetic fixture values, explicitly authorized only as a real-mode test fixture.
        self.instant = datetime.fromisoformat('2025-12-31T19:01:00+00:00')
        def clock(context, instant=None):
            current = instant or self.instant
            return current, current.astimezone(ZoneInfo(context['timezone'])).date()
        for module in ('data_policy', 'day_close', 'import_service', 'production_costs'):
            stub = patch(f'apps.api.{module}.business_clock', side_effect=clock)
            stub.start()
            self.addCleanup(stub.stop)
        stub = patch('apps.api.day_finalization.now', side_effect=lambda: self.instant.isoformat())
        stub.start()
        self.addCleanup(stub.stop)
        with self.factory.begin() as db:
            org = db.get(Organization, 'A')
            org.data_policy = 'real_only'
            org.timezone = 'Asia/Qyzylorda'
            db.add(OrganizationSource(organization_id='A', source_id='cost-test', mapping_version='v1',
                branch_id='001', authorization_reference='fixture-only', purpose='test_fixture', actor_id='Amanager'))
            for row in db.scalars(select(Record).where(Record.organization_id=='A')):
                row.data = dict(row.data, data_origin='REAL')
        self.seed_forecast(second=False)
        with self.factory.begin() as db:
            forecast = db.get(Forecast, 'forecast')
            forecast.result = dict(forecast.result, data_origin='REAL')
        self.activate('01')
        self.open()
        self.post_preview('/stock/movements', self.receipt_body(), 'price-registered')
        return self.data()

    def close_real_day(self, day, *, today=False):
        client = self.client()
        line = dict(meal_id='01', state='sold', units_sold=4, available_portions=4,
                    stockout_flag=0, promo=0, price_kzt='1000')
        draft = client.put('/api/v1/day-close', json=dict(branch_id='001', business_date=day,
            expected_version=0, is_open=1, lines=[line]), headers={'Idempotency-Key':'cost-draft-'+day})
        self.assertEqual(draft.status_code, 200, draft.text)
        command = dict(branch_id='001', business_date=day, expected_version=1)
        if today:
            command['service_end'] = dict(acknowledge_service_finished=True, reason='Service is finished')
        closed = client.post('/api/v1/day-close/close', json=command, headers={'Idempotency-Key':'cost-close-'+day})
        self.assertEqual(closed.status_code, 200, closed.text)

    def test_real_organization_date_window_preserves_unknown_tomorrow_prices_and_elapsed_replay(self):
        report = self.ready_real_day()
        self.assertEqual((report['data_origin'], report['usage_mode'], report['status']), ('REAL', 'TEST', 'ready'))
        original = self.save(report)
        self.assertEqual(original.status_code, 201, original.text)
        # The receipt is dated Jan 1. Just before the local midnight it belongs to tomorrow.
        self.instant = datetime.fromisoformat('2025-12-31T18:59:00+00:00')
        tomorrow = self.data()
        self.assertEqual((tomorrow['target_date'], tomorrow['price_as_of'], tomorrow['status']),
                         ('2026-01-01', '2025-12-31', 'incomplete_costs'))
        self.assertIsNone(tomorrow['rows'][0]['ingredients'][0]['unit_cost_kzt'])
        for instant in ('2025-12-30T18:59:00+00:00','2026-01-01T19:01:00+00:00'):
            self.instant = datetime.fromisoformat(instant)
            for denied in (self.preview(), self.save(report, key='new-outside-window')):
                self.assertEqual(denied.status_code, 409, denied.text)
                self.assertEqual(denied.json()['detail']['code'], 'PRODUCTION_COST_DATE_INVALID')
        self.assertEqual(self.save(report).json(), original.json())
        self.assertEqual(self.client().get('/api/v1/production-plans/'+original.json()['id']).status_code, 200)

    def test_real_target_day_closed_between_comparison_and_save_preserves_saved_decision(self):
        report = self.ready_real_day()
        original = self.save(report)
        self.assertEqual(original.status_code, 201, original.text)
        self.close_real_day(report['target_date'], today=True)
        for denied in (self.preview(), self.save(report, key='new-after-day-close')):
            self.assertEqual(denied.status_code, 409, denied.text)
            self.assertEqual(denied.json()['detail']['code'], 'PRODUCTION_COST_DAY_CLOSED')
        self.assertEqual(self.save(report).json(), original.json())
        detail = self.client().get('/api/v1/production-plans/'+original.json()['id'])
        self.assertEqual(detail.json()['cost_basis'], original.json()['cost_basis'])
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(ProductionPlan)), 1)

    def test_real_finalization_changed_on_forecast_origin_requires_a_new_forecast(self):
        report = self.ready_real_day()
        self.close_real_day('2025-12-31')
        for denied in (self.preview(), self.save(report)):
            self.assertEqual(denied.status_code, 409, denied.text)
            self.assertEqual(denied.json()['detail']['code'], 'DAY_FINALIZATION_CHANGED')

    def test_historical_recipe_activation_replacement_is_bound_even_at_equal_cost(self):
        self.seed_forecast(second=False)
        old=self.activation(effective_date='2025-12-30',recipe_version='old')
        self.post_preview('/stock/recipes',old,'initial-recipe')
        self.open()
        self.post_preview('/stock/movements',self.receipt_body(),'invoice')
        initial=self.data()
        new=old|{'effective_date':'2026-01-01','expected_version':1,'recipe_version':'revised'}
        self.post_preview('/stock/recipes',new,'new-recipe')
        current=self.data()
        self.assertEqual(current['weighted_objective_kzt'],initial['weighted_objective_kzt'])
        self.assertNotEqual(current['cost_fingerprint'],initial['cost_fingerprint'])
        self.assertEqual(self.save(initial,key='stale-recipe-id').json()['detail']['code'],'PRODUCTION_COST_BASIS_CHANGED')
        future=new|{'effective_date':'2026-01-02','expected_version':2,'recipe_version':'future','rows':[
            dict(ingredient_id='0007',net_qty_per_portion='1')]}
        self.post_preview('/stock/recipes',future,'future-recipe')
        self.assertEqual(self.data()['cost_fingerprint'],current['cost_fingerprint'])

    def test_missing_captured_menu_and_missing_intervals_do_not_gain_an_implicit_fallback(self):
        self.ready(second=False)
        confirmed=self.data()
        with self.factory.begin() as db:
            fc=db.get(Forecast,'forecast')
            doc=deepcopy(fc.result)
            inputs=doc['input_lineage']
            # Older saved calculations may have captured only the sales collection.
            for key in ('records','selectors'):
                inputs[key]=[r for r in inputs[key] if r['kind']!='meals']
            fc.result=doc
        absent=self.data()
        self.assertEqual(absent['status'],'incomplete_costs')
        self.assertEqual(absent['rows'][0]['status'],'missing_menu_price')
        self.assertEqual(absent['rows'][0]['ingredient_cost_kzt'],'100.00')
        self.assertIsNone(absent['rows'][0]['menu_price_kzt'])
        self.assertIsNone(absent['weighted_objective_kzt'])
        self.assertEqual(self.save(confirmed,key='menu-unverified').json()['detail']['code'],'PRODUCTION_COST_BASIS_CHANGED')
        with self.factory.begin() as db:
            fc=db.get(Forecast,'forecast')
            doc=deepcopy(fc.result)
            doc['predictions'][0]['p90']=None
            fc.result=doc
        self.assertEqual(self.preview().json()['detail']['code'],'PRODUCTION_INTERVAL_REQUIRED')

    def test_free_menu_with_free_ingredients_allocates_only_confirmed_minimum(self):
        with self.factory.begin() as db:
            meal=db.scalar(select(Record).where(Record.organization_id=='A',Record.kind=='meals'))
            meal.data=meal.data|{'base_price_kzt':'0'}
        self.ready(price='0',second=False)
        self.book('01',2)
        report=self.data()
        row,=report['rows']
        self.assertEqual((row['menu_price_kzt'],row['ingredient_cost_kzt'],row['underage_cost_kzt']),('0','0.00','0.00'))
        self.assertEqual(report['weighted_total_portions'],2)
        self.assertEqual(report['weighted_objective_kzt'],'0.00')

    def test_concurrent_warehouse_receipt_and_manager_save_serialize_on_organization(self):
        first=self.ready(second=False)
        before=self.data()
        body=self.receipt_body('220',2)
        wh=self.client('Awarehouse')
        checked=wh.post('/api/v1/stock/movements/preview',json=body)
        self.assertEqual(checked.status_code,200,checked.text)
        with ThreadPoolExecutor(max_workers=2) as workers:
            posting=workers.submit(wh.post,'/api/v1/stock/movements',
                json=body|{'expected_fingerprint':checked.json()['preview_fingerprint']},
                headers={'Idempotency-Key':'concurrent-receipt'})
            saving=workers.submit(self.save,before)
            posted,saved=posting.result(),saving.result()
        self.assertEqual(posted.status_code,200,posted.text)
        if saved.status_code==201:
            self.assertEqual(saved.json()['cost_basis']['rows'][0]['components'][0]['receipt_id'],first)
            self.assertEqual(self.save(before).json(),saved.json())
        else:
            self.assertEqual(saved.status_code,409,saved.text)
            self.assertEqual(saved.json()['detail']['code'],'PRODUCTION_COST_BASIS_CHANGED')
        fresh=self.data()
        self.assertNotEqual(fresh['cost_fingerprint'],before['cost_fingerprint'])
        self.assertEqual(fresh['rows'][0]['ingredients'][0]['receipt_id'],posted.json()['movement_id'])
