"""Manager's constrained menu workflow through the production API on isolated fixtures."""
import unittest
from copy import deepcopy
import hashlib
import json

from sqlalchemy import select

from apps.api.db import Forecast, ProductionPlanReceipt, User
import test_production_plans as fixture


class ProductionSuggestionApiTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ProductionPlanTests.setUpClass.__func__)
    setUp = fixture.ProductionPlanTests.setUp
    client = fixture.ProductionPlanTests.client
    compute_forecast = fixture.ProductionPlanTests.compute_forecast
    correct_sale = fixture.ProductionPlanTests.correct_sale
    payload = fixture.ProductionPlanTests.payload
    counts = fixture.ProductionPlanTests.counts

    def interval_forecast(self, client):
        identifier = self.compute_forecast(client)
        self.update_forecast(identifier, p10=8, p50=12, p90=16, point_forecast=12)
        return identifier

    def update_forecast(self, identifier, **quantiles):
        with self.factory.begin() as db:
            row = db.get(Forecast,identifier)
            result = deepcopy(row.result)
            result['predictions'][0].update(quantiles)
            row.result = result

    def preview(self, client, identifier, **overrides):
        query = dict(branch_id='1', forecast_id=identifier, capacity=10, priority='balanced') | overrides
        return client.get('/api/v1/production-suggestion',params=query)

    def create(self, client, body, key='production-key-001'):
        return client.post('/api/v1/production-plans',json=body,headers={'Idempotency-Key':key})

    def test_preview_is_scoped_side_effect_free_and_shows_capacity_tradeoff(self):
        client = self.client()
        identifier = self.interval_forecast(client)
        with self.factory() as db:
            original = deepcopy(db.get(Forecast,identifier).result)
        before = self.counts()
        response = self.preview(client,identifier)
        self.assertEqual(response.status_code,200,response.text)
        suggestion = response.json()
        self.assertEqual((suggestion['branch_id'],suggestion['target_date'],suggestion['forecast_id']),
                         ('1','2026-01-01',identifier))
        self.assertEqual((suggestion['priority'],suggestion['method'],suggestion['capacity']),
                         ('balanced','interval_minimax_v1',10))
        self.assertEqual(suggestion['rows'],[{'meal_id':'1','portions':10,'unconstrained_portions':12}])
        self.assertEqual((suggestion['total_portions'],suggestion['unconstrained_total']),(10,12))
        self.assertEqual(self.preview(client,identifier,capacity=0).json()['total_portions'],0)
        high = self.preview(client,identifier,capacity=100,priority='avoid_shortage').json()
        self.assertGreater(high['total_portions'],suggestion['unconstrained_total'])
        self.assertEqual(self.preview(self.client('B'),identifier).status_code,404)
        self.assertEqual(self.preview(client,identifier,branch_id='2').status_code,403)
        self.assertEqual(self.counts(),before)
        with self.factory() as db:
            self.assertEqual(db.get(Forecast,identifier).result,original)

    def test_baselines_crossed_or_stale_intervals_cannot_supply_a_plan(self):
        client = self.client()
        identifier = self.compute_forecast(client)
        body = self.payload(identifier,2,suggestion_basis={'capacity':10,'priority':'balanced'})
        self.assertEqual(self.preview(client,identifier).status_code,422)
        self.assertEqual(self.create(client,body).status_code,422)
        self.update_forecast(identifier,p10=9,p50=6,p90=8)
        self.assertEqual(self.preview(client,identifier).status_code,422)
        self.update_forecast(identifier,p10=2,p50=4,p90=7)
        self.correct_sale(14)
        self.assertEqual(self.preview(client,identifier).json()['detail']['code'],'INPUTS_CHANGED')
        self.assertEqual(self.create(client,body).json()['detail']['code'],'INPUTS_CHANGED')
        self.assertEqual(self.counts(),(0,0,0,0))

    def test_manager_override_persists_with_computed_original_and_exact_replay(self):
        client = self.client()
        identifier = self.interval_forecast(client)
        original = self.preview(client,identifier).json()
        options = {'capacity':10,'priority':'balanced'}
        body = self.payload(identifier,9,suggestion_basis=options)
        first = self.create(client,body)
        self.assertEqual(first.status_code,201,first.text)
        saved = first.json()
        self.assertEqual(saved['suggestion_basis'],original)
        self.assertEqual(saved['portions'][0]['portions'],9)
        self.assertEqual(saved['reason'],body['reason'])
        self.assertEqual(client.get('/api/v1/production-plans/'+saved['id']).json()['suggestion_basis'],original)
        self.assertEqual(self.create(client,body).json(),saved)
        self.assertEqual(self.create(client,dict(body,suggestion_basis=dict(options,priority='avoid_surplus'))).status_code,409)
        self.correct_sale(13)
        self.assertEqual(self.create(client,body).json(),saved)
        self.assertEqual(self.counts(),(1,1,0,0))

    def test_over_capacity_and_fabricated_basis_are_rejected(self):
        client = self.client()
        identifier = self.interval_forecast(client)
        for capacity in (-1,1000000001,'oops'):
            self.assertEqual(self.preview(client,identifier,capacity=capacity).status_code,422)
        self.assertEqual(self.preview(client,identifier,priority='auto-approve').status_code,422)
        options = {'priority':'balanced','capacity':10}
        for basis in (options, dict(options,rows=[]), dict(options,capacity=True), dict(options,capacity='10')):
            with self.subTest(basis=basis):
                body = self.payload(identifier,11,suggestion_basis=basis)
                self.assertEqual(self.create(client,body).status_code,422)
        self.assertEqual(self.counts(),(0,0,0,0))

    def test_warehouse_and_analyst_can_preview_but_only_manager_can_save(self):
        client = self.client()
        identifier = self.interval_forecast(client)
        body = self.payload(identifier,8,suggestion_basis={'capacity':10,'priority':'balanced'})
        for role in ('warehouse','analyst'):
            with self.factory.begin() as db:
                db.get(User,'A-user').role = role
            self.assertEqual(self.preview(client,identifier).status_code,200)
            self.assertEqual(self.create(client,body).status_code,403)
        self.assertEqual(self.counts(),(0,0,0,0))

    def test_old_manual_payload_keeps_its_digest_and_replays_with_null_basis(self):
        client = self.client()
        identifier = self.compute_forecast(client)
        manual = self.payload(identifier,4)
        old_hash = hashlib.sha256(json.dumps(manual,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
        saved = self.create(client,manual)
        self.assertEqual(saved.status_code,201,saved.text)
        self.assertNotIn('suggestion_basis',saved.json())
        self.assertEqual(self.create(client,dict(manual,suggestion_basis=None)).json(),saved.json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(ProductionPlanReceipt.payload_hash)),old_hash)
