"""Exact monetary boundaries and evidence for a read-only menu price comparison."""
from datetime import date
from fractions import Fraction
import unittest
from unittest.mock import patch

from sqlalchemy import func, select

from apps.api.db import Audit, Organization, OrganizationSource, RecipeActivation, Record, StockMovement
from apps.api.importing import insert_rows
from apps.api.menu_channel import channel_result
import test_stock_api as fixture


class ThresholdTests(unittest.TestCase):
    def test_first_feasible_cent_matches_enumeration(self):
        for cost in (Fraction(0), Fraction(1, 3), Fraction(1001, 1000)):
            for rate in ('0','17.365','80','100'):
                for target in (Fraction(0), Fraction('0.23')):
                    result = channel_result('delivery','0.03',rate,'0','0',cost,target)
                    retained = 1 - Fraction(rate) / 100
                    first = next((Fraction(i,100) for i in range(801) if Fraction(i,100)*retained-cost >= target), None)
                    with self.subTest(cost=cost, rate=rate, target=target):
                        if first is None:
                            self.assertEqual(result['threshold_status'],'unattainable')
                            self.assertIsNone(result['minimum_price_kzt'])
                        else:
                            self.assertEqual(Fraction(result['minimum_price_kzt']),first)
                            self.assertTrue(result['minimum_meets_target'])
                            self.assertEqual(result['below_minimum_meets_target'],False if first else None)
        near = channel_result('hall','1','99.9999','0','0',Fraction(1,3),Fraction(0))
        self.assertEqual(near['minimum_price_kzt'],'333333.34')
        self.assertFalse(near['below_minimum_meets_target'])


class ChannelApiTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    activation = fixture.StockApiTests.activation
    post_preview = fixture.StockApiTests.post_preview
    open = fixture.StockApiTests.open
    movement = fixture.StockApiTests.movement

    def request(self, actor='Amanager', **changes):
        params = dict(branch_id='001',meal_id='01',recipe_date='2026-01-01',
            hall_price_kzt='0.34',hall_packaging_kzt='0',hall_fixed_kzt='0',hall_commission_pct='0',
            delivery_price_kzt='0.44',delivery_packaging_kzt='0.01',delivery_fixed_kzt='0.01',delivery_commission_pct='20')
        return self.client(actor).get('/api/v1/menu-channel-comparison',params=params|changes)

    def read(self, actor='Amanager', **changes):
        r = self.request(actor,**changes)
        self.assertEqual(r.status_code,200,r.text)
        return r.json()

    def recipe(self):
        with self.factory.begin() as db:
            row = db.scalar(select(Record).where(Record.organization_id=='A',Record.kind=='ingredients'))
            row.data = row.data | {'yield_factor':'0.3'}
        self.post_preview('/stock/recipes',self.activation(rows=[dict(ingredient_id='0007',net_qty_per_portion='0.1')]),'recipe')

    def intake(self, price, *, extra=False):
        self.open()
        body = self.movement(supplier_name='Market', receipt_basis='external_invoice')
        body['lines'][0]['unit_cost_kzt'] = price
        if extra:
            body['lines'].append(body['lines'][0] | {'lot_id':'second','unit_cost_kzt':'2'})
        return self.post_preview('/stock/movements',body,'invoice')['movement_id']

    def test_exact_ingredients_and_channel_terms_applied_only_after_frozen_yield(self):
        self.recipe()
        receipt = self.intake('1')
        self.client('Aanalyst')
        def counts():
            with self.factory() as db:
                return [db.scalar(select(func.count()).select_from(t)) for t in (Record,Audit,StockMovement)]
        before = counts()
        data = self.read('Aanalyst')
        self.assertEqual((data['ingredient_cost_kzt'],data['ingredients'][0]['gross_quantity']),('0.33','0.333333333'))
        self.assertEqual(data['ingredients'][0]['receipt_id'],receipt)
        self.assertEqual(data['ingredients'][0]['source_reference'],'receipt-001')
        hall, delivery = data['channels']
        self.assertEqual((hall['remainder_kzt'],hall['minimum_price_kzt'],hall['below_minimum_price_kzt']),
                         ('0.01','0.34','0.33'))
        self.assertEqual((delivery['remainder_kzt'],delivery['remainder_sign'],delivery['meets_target']),('0.00','negative',False))
        self.assertEqual((delivery['commission_kzt'],delivery['minimum_price_kzt'],delivery['below_minimum_price_kzt']),
                         ('0.09','0.45','0.44'))
        with_goal = self.read(target_remainder_kzt='0.50')['channels']
        self.assertEqual([r['minimum_price_kzt'] for r in with_goal],['0.84','1.07'])
        self.assertTrue(all(r['minimum_meets_target'] and r['below_minimum_meets_target'] is False for r in with_goal))
        self.assertEqual(self.read('Aanalyst'),data)
        self.assertEqual(before,counts())

    def test_no_offers_instead_of_receipts_and_reversed_ambiguous_or_old_evidence(self):
        with self.factory.begin() as db:
            insert_rows(db,'A','supplier_offers',[dict(ingredient_id='0007',supplier_id='X',unit_cost_kzt='100',
                pack_qty='1',min_packs=0,max_packs=10,lead_time_days=0,data_origin='SYNTHETIC')])
        self.assertEqual(self.read()['cost_status'],'missing_recipe')
        self.recipe()
        self.assertEqual(self.read()['ingredients'][0]['price_status'],'missing_price')
        receipt = self.intake('1',extra=True)
        ambiguous = self.read()
        self.assertEqual(ambiguous['ingredients'][0]['price_status'],'ambiguous_price')
        self.assertIsNone(ambiguous['ingredient_cost_kzt'])
        self.assertTrue(all(r['minimum_price_kzt'] is None and r['remainder_kzt'] is None for r in ambiguous['channels']))
        self.post_preview('/stock/movements',self.movement(kind='reversal',expected_version=2,lines=None,
                          reverses_id=receipt,source_reference='return'),'revert')
        self.assertEqual(self.read()['ingredients'][0]['price_status'],'missing_price')
        self.assertEqual(self.read(recipe_date='2025-12-31')['cost_status'],'missing_recipe')

    def test_free_ingredients_full_commission_and_scope(self):
        self.recipe()
        self.intake('0')
        r=self.read('Awarehouse',hall_commission_pct='100',delivery_commission_pct='100')
        self.assertEqual((r['cost_status'],r['ingredient_cost_kzt']),('complete','0.00'))
        hall,delivery=r['channels']
        self.assertEqual((hall['remainder_kzt'],hall['minimum_price_kzt'],hall['below_minimum_price_kzt']),('0.00','0.00',None))
        self.assertEqual((delivery['remainder_kzt'],delivery['threshold_status']),('-0.02','unattainable'))
        self.assertEqual(self.read('Bmanager')['cost_status'],'missing_recipe')
        self.assertEqual(self.request(branch_id='other').status_code,403)
        self.assertEqual(self.request(meal_id='other').status_code,404)
        for bad in ({'delivery_commission_pct':'100.01'},{'hall_commission_pct':'-1'},{'hall_price_kzt':'0.001'},
                    {'target_remainder_kzt':'NaN'},{'recipe_date':'2026-01-02'}):
            self.assertEqual(self.request(**bad).status_code,422)

    def test_partly_priced_recipe_exposes_subtotal_and_no_threshold(self):
        with self.factory.begin() as db:
            insert_rows(db,'A','ingredients',[dict(ingredient_id='oil',ingredient_name='Fixture oil',unit='L',
                reference_cost_kzt='10',shelf_life_days=5,yield_factor='1',storage_capacity='100',data_origin='SYNTHETIC')])
        rows=[dict(ingredient_id='0007',net_qty_per_portion='0.1'),dict(ingredient_id='oil',net_qty_per_portion='0.05')]
        self.post_preview('/stock/recipes',self.activation(rows=rows),'two-components')
        self.intake('5')
        r=self.read()
        self.assertEqual((r['known_ingredient_subtotal_kzt'],r['ingredient_cost_kzt'],r['cost_status']),('1.00',None,'incomplete_prices'))
        self.assertEqual([c['price_status'] for c in r['ingredients']],['known','missing_price'])
        self.assertTrue(all(c['threshold_status']=='incomplete_cost' and c['remainder_kzt'] is None for c in r['channels']))
        with self.factory.begin() as db:
            db.scalar(select(RecipeActivation).where(RecipeActivation.organization_id=='A')).snapshot_sha256='0'*64
        damaged=self.read()
        self.assertEqual(damaged['cost_status'],'invalid_recipe')
        self.assertIsNone(damaged['known_ingredient_subtotal_kzt'])

    def test_real_test_next_day_clips_receipts_at_local_today(self):
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='generated',mapping_version='v1',branch_id='001',
                authorization_reference='test-reference',purpose='test_fixture',actor_id='operator'))
            for row in db.scalars(select(Record).where(Record.organization_id=='A')):
                row.data=row.data|{'data_origin':'REAL'}
        with patch('apps.api.menu_channel.business_clock', return_value=(None,date(2026,11,9))):
            d=self.read(recipe_date='2026-11-10')
            self.assertEqual((d['data_origin'],d['usage_mode'],d['price_as_of']),('REAL','TEST','2026-11-09'))
            self.assertEqual(self.request(recipe_date='2026-11-11').status_code,422)
