"""Scoped held prices and dated recipe inputs, exercised via real HTTP and receipt posting."""
from datetime import date
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import unittest
from unittest.mock import patch

from sqlalchemy import event, select

from apps.api import workday_price_rises as rises
from apps.api.db import ImportEvidence, Organization, OrganizationSource, RecipeActivation, Record
from apps.api.importing import SCHEMAS, insert_rows
import test_stock_api as stock
import test_workday_price_rises as workday


class PurchaseRecipeImpactTests(unittest.TestCase):
    setUp = workday.WorkdayPriceRiseTests.setUp
    client = workday.WorkdayPriceRiseTests.client
    open = workday.WorkdayPriceRiseTests.open
    post_preview = workday.WorkdayPriceRiseTests.post_preview
    movement = workday.WorkdayPriceRiseTests.movement
    receipt = workday.WorkdayPriceRiseTests.receipt
    post = workday.WorkdayPriceRiseTests.post
    activation = stock.StockApiTests.activation

    def read(self, actor='Amanager', branch='001', *, expand=True):
        return self.client(actor).get('/api/v1/workday/purchase-price-rises',
            params={'branch_id':branch, **({'include_recipe_impact':'true'} if expand else {})})

    def doc(self, **kwargs):
        response=self.read(**kwargs)
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def add_recipe(self,db,meal,parts):
        insert_rows(db,'A','meals',[dict(meal_id=meal,meal_name=meal,base_price_kzt='1000',data_origin='SYNTHETIC')])
        if parts:
            insert_rows(db,'A','recipes',[dict(meal_id=meal,recipe_version=version,ingredient_id=ingredient,
                net_qty_per_portion=amount,data_origin='SYNTHETIC') for ingredient,amount,version in parts])

    def test_supplier_scenarios_keep_exact_ranking_and_report_partial_coverage(self):
        with self.factory.begin() as db:
            insert_rows(db,'A','ingredients',[dict(ingredient_id='oil',unit='L',ingredient_name='Oil',yield_factor='1',
                shelf_life_days=4,storage_capacity='20',reference_cost_kzt='1',data_origin='SYNTHETIC')])
            for i in range(12):
                self.add_recipe(db,f'r{i:02}',[('0007',f'0.1020000{i:02}','legacy')])
            self.add_recipe(db,'unchanged',[('oil','0.5','legacy')])
            self.add_recipe(db,'ambiguous',[('0007','0.5','legacy'),('oil','0.1','other')])
            self.add_recipe(db,'missing',[])
        self.open();self.post(1,'100');self.post(2,'101');self.post(3,'40',supplier='B');self.post(4,'44',supplier='B')
        with patch.object(rises,'recipe_impacts',side_effect=AssertionError('Default endpoint scanned recipes')):
            default=self.doc(expand=False)
        self.assertIsNone(default['source'])
        self.assertTrue(all('recipe_impact' not in row for row in default['items']))
        detailed=self.doc(actor='Aanalyst')
        parts={item['supplier_name']:item['recipe_impact'] for item in detailed['items']}
        result=parts['A'];self.assertEqual((result['recipe_date'],result['recipe_mode']),('2026-01-01','canonical_csv'))
        self.assertEqual((result['menu_meals'],result['assessed_meals'],result['unassessed_meals'],result['affected_total']),(16,14,2,13))
        self.assertEqual([m['meal_id'] for m in result['meals']],[f'r{n:02}' for n in range(11,1,-1)])
        self.assertEqual({m['delta_per_portion_kzt'] for m in result['meals']},{'0.20'})
        self.assertEqual(parts['B']['meals'][0]['delta_per_portion_kzt'],'0.82')
        self.assertNotIn('recipe_impact',self.doc(expand=False)['items'][0])
        self.assertEqual(self.doc(actor='Bmanager')['items'],[])
        self.assertEqual(self.read(branch='002').status_code,403)
        self.assertEqual(self.read(actor='Awarehouse').status_code,403)

    def test_dated_exact_yield_once_no_csv_fallback_and_latest_cost_is_not_cached(self):
        with self.factory.begin() as db:
            self.add_recipe(db,'uncovered',[('0007','1','legacy')])
        self.open();self.post(1,'80');self.post(2,'100')
        self.post_preview('/stock/recipes',self.activation(effective_date='2026-01-02',recipe_version='future'),'future-only')
        self.assertEqual(self.doc()['items'][0]['recipe_impact']['recipe_mode'],'canonical_csv')
        # Activate the second dish on the target date. Its recorded yield is 0.5.
        self.post_preview('/stock/recipes',self.activation(meal_id='uncovered',rows=[{'ingredient_id':'0007',
            'net_qty_per_portion':'0.000125'}],recipe_version='today'),'today-only')
        with self.factory.begin() as db:
            ing=db.scalar(select(Record).where(Record.organization_id=='A',Record.kind=='ingredients'))
            ing.data=ing.data|{'yield_factor':'0.25'}
        result=self.doc()['items'][0]['recipe_impact']
        self.assertEqual((result['recipe_mode'],result['menu_meals'],result['assessed_meals'],result['unassessed_meals']),('dated_activations',2,1,1))
        self.assertEqual(result['meals'],[dict(meal_id='uncovered',meal_name='uncovered',recipe_version='today',
            net_qty_per_portion='0.000125',yield_factor='0.5',delta_per_portion_kzt='0.01')])
        with self.factory.begin() as db:
            target=db.scalar(select(RecipeActivation).where(RecipeActivation.recipe_version=='today'))
            target.data_context=target.data_context|{'data_policy':'other'}
        self.assertEqual(self.read().json()['detail']['code'],'STOCK_RECIPE_CONTEXT_CHANGED')
        self.assertEqual(self.doc(expand=False)['total'],1)

    def test_revoked_receipt_excluded_and_query_count_independent_of_menu_size(self):
        self.open();self.post(1,'90');receipt=self.post(2,'100')
        def queried():
            statements=[]
            def log(conn,cursor,statement,parameters,context,executemany):
                if statement.lstrip().upper().startswith('SELECT'):
                    statements.append(statement)
            event.listen(self.app.state.engine,'before_cursor_execute',log)
            try: out=self.doc()
            finally:event.remove(self.app.state.engine,'before_cursor_execute',log)
            return out,statements
        self.doc()
        initial,small=queried()
        with self.factory.begin() as db:
            for i in range(50):self.add_recipe(db,'big-'+str(i),[('0007','0.1','legacy')])
        large,more=queried()
        self.assertEqual(len(small),len(more))
        self.assertEqual((initial['items'][0]['recipe_impact']['affected_total'],large['items'][0]['recipe_impact']['affected_total']),(1,51))
        self.assertEqual([row['meal_id'] for row in large['items'][0]['recipe_impact']['meals']],
            sorted(['01']+['big-'+str(i) for i in range(50)])[:10])
        self.post_preview('/stock/movements',dict(branch_id='001',expected_version=3,kind='reversal',business_date='2026-01-01',
            source_reference='REVERSE-PRICE',reason='Incorrect invoice',reverses_id=receipt['movement_id']),'revoke')
        with patch.object(rises,'recipe_impacts',side_effect=AssertionError('Read recipes without a rise')):
            self.assertEqual(self.doc()['items'],[])

    def test_receipts_and_recipes_share_one_snapshot_while_another_operator_commits(self):
        self.open();self.post(1,'10');self.post(2,'12')
        self.client('Aanalyst')
        started,done=Event(),Event()
        compute=rises.recipe_impacts
        def paused(*args):
            started.set()
            self.assertTrue(done.wait(15))
            return compute(*args)
        with ThreadPoolExecutor(max_workers=1) as executor,patch.object(rises,'recipe_impacts',side_effect=paused):
            pending=executor.submit(self.doc,actor='Aanalyst')
            try:
                self.assertTrue(started.wait(15))
                self.post(3,'14')
                with self.factory.begin() as db:
                    row=db.scalar(select(Record).where(Record.organization_id=='A',Record.kind=='recipes'))
                    row.data=row.data|{'net_qty_per_portion':'0.2'}
            finally:done.set()
            old=pending.result(timeout=15)['items'][0]
        new=self.doc()['items'][0]
        self.assertEqual((old['source_reference'],old['recipe_impact']['meals'][0]['delta_per_portion_kzt']),('PRICE-2','0.40'))
        self.assertEqual((new['source_reference'],new['recipe_impact']['meals'][0]['delta_per_portion_kzt']),('PRICE-3','0.80'))

    def test_incompatible_units_are_unknown_and_sub_tiyn_effect_is_still_counted(self):
        self.open();self.post(1,'10');self.post(2,'10.01')
        result=self.doc()['items'][0]['recipe_impact']
        self.assertEqual((result['affected_total'],result['meals'][0]['delta_per_portion_kzt']),(1,'0.00'))
        with self.factory.begin() as db:
            item=db.scalar(select(Record).where(Record.organization_id=='A',Record.kind=='ingredients'))
            item.data=item.data|{'unit':'L'}
        result=self.doc()['items'][0]['recipe_impact']
        self.assertEqual((result['assessed_meals'],result['unassessed_meals'],result['affected_total'],result['meals']),(0,1,0,[]))

    def test_real_source_whitelist_and_current_csv_revisions_are_required(self):
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='receipts',mapping_version='v1',branch_id='001',
                   authorization_reference='private-source-attestation',purpose='test_fixture',actor_id='Amanager'))
            for row in db.scalars(select(Record).where(Record.organization_id=='A')):
                row.data=row.data|{'data_origin':'REAL'}
        self.open();self.post(1,'10');self.post(2,'11')
        with patch.object(rises,'business_clock',return_value=(None,date(2026,1,1))):
            initial=self.doc()
            self.assertEqual(initial['source'],dict(source_id='receipts',mapping_version='v1',branch_id='001',purpose='test_fixture',version=1))
            self.assertEqual(initial['source'],self.doc(expand=False)['source'])
            self.assertEqual(initial['items'][0]['recipe_impact']['unassessed_meals'],1)
            c=self.client('Aadmin')
            for kind,line in [('meals','02,Verified meal,1001,REAL'),('ingredients','0008,Rice verified,kg,400,5,0.4,100,REAL'),
                              ('recipes','02,0008,0.2,legacy,REAL')]:
                csv=SCHEMAS[kind].replace(' ',',')+'\n'+line+'\n'
                response=c.post('/api/v1/imports/preview',json={'kind':kind,'csv_text':csv,'mode':'append',
                    'source':{'source_id':'receipts','mapping_version':'v1'}})
                self.assertEqual(response.status_code,200,response.text)
                batch=response.json()
                posted=c.post('/api/v1/imports/'+batch['id']+'/commit',headers={'Idempotency-Key':'real-cost-'+kind})
                self.assertEqual(posted.status_code,200,posted.text)
            for version,price in ((3,'30'),(4,'31')):
                receipt=self.receipt('VERIFIED-'+str(version),version,'2026-01-01',price,'producer')
                receipt['lines'][0].update(ingredient_id='0008',lot_id='verified-lot')
                self.post_preview('/stock/movements',receipt,'verified-price-'+str(version))
            result=self.doc()
            verified=next(row['recipe_impact'] for row in result['items'] if row['ingredient_id']=='0008')
            self.assertEqual(verified['meals'][0]['delta_per_portion_kzt'],'0.50')
            self.assertEqual((verified['assessed_meals'],verified['unassessed_meals']),(1,1))
            self.assertNotIn('private-source-attestation',str(result))
            with self.factory.begin() as db:
                entry=db.scalar(select(ImportEvidence).where(ImportEvidence.kind=='recipes'))
                entry.source=entry.source|{'source_contract':entry.source['source_contract']|{'mapping_version':'old'}}
            self.assertTrue(all(row['recipe_impact']['unassessed_meals']==2 for row in self.doc()['items']))
