"""Follow a measured closeout through the historical ingredient valuation endpoint."""
import unittest
import uuid
from unittest.mock import patch

from sqlalchemy import func, select, update

from apps.api.db import Audit, OrganizationSource, RecipeActivation, Record, StockMovement
from apps.api import kitchen_loss_valuation as valuation
from apps.api.importing import insert_rows
from apps.api.stock import fingerprint
import test_day_finalization as real
import test_kitchen_losses as kitchen_fixture
import test_stock_api as fixture


DAY = '2026-01-01'
ROUTE = '/api/v1/kitchen-loss-valuation'


class KitchenLossValuationTests(unittest.TestCase):
    setUp = fixture.StockApiTests.setUp
    client = fixture.StockApiTests.client
    movement = fixture.StockApiTests.movement
    open = fixture.StockApiTests.open
    activation = fixture.StockApiTests.activation
    post_preview = fixture.StockApiTests.post_preview

    def close(self, amounts, *, confirm=True, business_day=DAY):
        lines = []
        for meal, wasted in amounts.items():
            row = dict(meal_id=meal, state='sold', units_sold=4, available_portions=7,
                       stockout_flag=0, promo=0, price_kzt='1000')
            if wasted is not None:
                row['kitchen'] = dict(opening_portions=0, prepared_portions=7 + wasted, staff_portions=1,
                                      leftover_portions=2, other_out_portions=0, waste_portions=wasted,
                                      waste_reason='overproduction' if wasted else None)
            lines.append(row)
        client = self.client()
        scope = dict(branch_id='001', business_date=business_day)
        draft = client.put('/api/v1/day-close', json=dict(**scope, expected_version=0, is_open=1, lines=lines),
                           headers={'Idempotency-Key': uuid.uuid4().hex})
        self.assertEqual(draft.status_code, 200, draft.text)
        if confirm:
            closed = client.post('/api/v1/day-close/close', json=dict(**scope, expected_version=1),
                                 headers={'Idempotency-Key': uuid.uuid4().hex})
            self.assertEqual(closed.status_code, 200, closed.text)

    def report(self, actor='Amanager', status=200, **overrides):
        result = self.client(actor).get(ROUTE, params=dict(branch_id='001', date_from=DAY, date_to=DAY) | overrides)
        self.assertEqual(result.status_code, status, result.text)
        return result.json()

    def buy(self, version=1, cost='10', *, extra=(), day=DAY):
        body = self.movement(expected_version=version, source_reference='invoice-' + str(version), business_date=day)
        body['lines'][0]['unit_cost_kzt'] = cost
        body['lines'].extend(extra)
        return self.post_preview('/stock/movements', body, body['source_reference'])['movement_id']

    def activate(self, **changes):
        return self.post_preview('/stock/recipes', self.activation(**changes), uuid.uuid4().hex)

    def add_meal(self, meal):
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'meals', [dict(meal_id=meal, meal_name=meal, base_price_kzt='2000',
                                                data_origin='SYNTHETIC')])

    def test_applies_historical_activation_and_price_once_and_preserves_receipt_evidence(self):
        self.activate(effective_date='2025-12-26', recipe_version='old',
                      rows=[dict(ingredient_id='0007', net_qty_per_portion='0.001')])
        self.activate(expected_version=1)
        self.activate(expected_version=2, effective_date='2026-01-02', recipe_version='future',
                      rows=[dict(ingredient_id='0007', net_qty_per_portion='10')])
        self.open()
        receipt = self.buy(cost='5.55')
        self.buy(2, '999', day='2026-01-02')
        self.close({'01': 3})
        self.client('Aanalyst')
        with self.factory.begin() as db:
            ingredient = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == 'ingredients'))
            ingredient.data = ingredient.data | {'yield_factor': '0.01', 'ingredient_name': 'New catalog name'}
            before = tuple(db.scalar(select(func.count()).select_from(table)) for table in (StockMovement, Audit))
        report = self.report(actor='Aanalyst')
        row, = report['items']
        component, = row['ingredients']
        self.assertEqual((row['status'], row['recipe_version'], row['closure_version']), ('complete', 'v1.0 fixture', 2))
        self.assertEqual((component['receipt_id'], component['receipt_date'], component['unit_cost_kzt']),
                         (receipt, DAY, '5.55'))
        self.assertEqual(component['ingredient_name'], 'Fixture rice')
        # Three wasted portions × 0.25 net / 0.5 frozen yield × 5.55 per gross kg = 8.325.
        self.assertEqual((component['gross_quantity'], row['estimated_cost_kzt'], report['summary']['estimated_total_kzt']),
                         ('1.500000000', '8.33', '8.33'))
        self.assertEqual(report['summary']['fully_valued_portions'], 3)
        self.assertIsNone(report['summary']['partial_known_cost_kzt'])
        self.assertEqual((report['data_origin'], report['usage_mode']), ('SYNTHETIC', 'DEMO'))
        with self.factory() as db:
            self.assertEqual(before, tuple(db.scalar(select(func.count()).select_from(table)) for table in (StockMovement, Audit)))
        # A legacy recipe snapshot may have no name. Keep its ID rather than
        # borrowing a later catalog label for a historical observation.
        with self.factory.begin() as db:
            active = db.scalar(select(RecipeActivation).where(RecipeActivation.id == row['activation_id']))
            old_rows = [item | {'ingredient_catalog': {}} for item in active.rows]
            db.execute(update(RecipeActivation).where(RecipeActivation.id == active.id)
                       .values(rows=old_rows, snapshot_sha256=fingerprint(old_rows)))
        self.assertEqual(self.report()['items'][0]['ingredients'][0]['ingredient_name'], '0007')

    def test_partial_and_missing_recipe_separate_from_fully_valued_amount(self):
        self.add_meal('02')
        self.add_meal('03')
        with self.factory.begin() as db:
            insert_rows(db, 'A', 'ingredients', [dict(ingredient_id='W', ingredient_name='Water', unit='L',
                yield_factor='1', storage_capacity='100', shelf_life_days=10, data_origin='SYNTHETIC')])
        self.activate()
        self.activate(meal_id='02', rows=[dict(ingredient_id='0007', net_qty_per_portion='0.1'),
                                          dict(ingredient_id='W', net_qty_per_portion='0.2')])
        self.open()
        self.buy(cost='10')
        self.close({'01': 2, '02': 3, '03': 4})
        report = self.report()
        rows = {item['meal_id']: item for item in report['items']}
        self.assertEqual([rows[mid]['status'] for mid in sorted(rows)], ['complete', 'partial', 'missing_recipe'])
        self.assertEqual(rows['02']['missing_ingredient_ids'], ['W'])
        self.assertEqual(rows['02']['known_cost_kzt'], '6.00')
        self.assertIsNone(rows['02']['estimated_cost_kzt'])
        self.assertIsNone(rows['03']['known_cost_kzt'])
        self.assertEqual(report['summary'], dict(measured_meal_days=3, observed_waste_portions=9,
            fully_valued_portions=2, partially_valued_portions=3, unvalued_portions=4,
            fully_valued_cost_kzt='10.00', partial_known_cost_kzt='6.00', estimated_total_kzt=None))
        self.assertEqual(report['by_reason'], [dict(reason='overproduction', portions=9, fully_valued_portions=2,
            partially_valued_portions=3, unvalued_portions=4, fully_valued_cost_kzt='10.00',
            partial_known_cost_kzt='6.00', estimated_total_kzt=None)])

    def test_ambiguous_and_reversed_invoices_do_not_fabricate_an_amount(self):
        self.activate()
        self.open()
        first = self.buy(cost='0')
        self.close({'01': 2})
        self.assertEqual(self.report()['summary']['estimated_total_kzt'], '0.00')
        lot = self.movement()['lines'][0] | {'lot_id': 'second', 'unit_cost_kzt': '6'}
        mixed = self.buy(2, '5', extra=[lot])
        row, = self.report()['items']
        self.assertEqual((row['status'], row['ingredients'][0]['price_status'], row['known_cost_kzt']),
                         ('unpriced', 'ambiguous_price', None))
        for version, receipt in [(3, mixed), (4, first)]:
            self.post_preview('/stock/movements', self.movement(kind='reversal', expected_version=version,
                source_reference='reverse-' + str(version), reverses_id=receipt, lines=None), uuid.uuid4().hex)
        report = self.report()
        self.assertEqual(report['items'][0]['ingredients'][0]['price_status'], 'missing_price')
        self.assertIsNone(report['summary']['estimated_total_kzt'])
        self.assertIsNone(report['summary']['fully_valued_cost_kzt'])

    def test_reopen_and_receipt_reversal_cannot_mix_old_portions_and_new_prices(self):
        self.activate()
        self.open()
        receipt = self.buy(cost='10')
        self.close({'01': 2})
        read_quantities = valuation.kitchen_loss_report

        def reopen_after_quantities(*args, **kwargs):
            observed = read_quantities(*args, **kwargs)
            reopened = self.client().post('/api/v1/day-close/reopen',
                json=dict(branch_id='001', business_date=DAY, expected_version=2,
                          reason='Recount removed kitchen and invoice observations'),
                headers={'Idempotency-Key': 'reopen-before-reversal'})
            self.assertEqual(reopened.status_code, 200, reopened.text)
            self.post_preview('/stock/movements', self.movement(kind='reversal', expected_version=2,
                source_reference='concurrent-reversal', reverses_id=receipt, lines=None), 'reverse-after-reopening')
            return observed

        with patch.object(valuation, 'kitchen_loss_report', side_effect=reopen_after_quantities):
            during = self.report()
        self.assertEqual(during['summary']['estimated_total_kzt'], '10.00')
        self.assertEqual(during['by_reason'][0]['estimated_total_kzt'], '10.00')
        after = self.report()
        self.assertEqual(after['coverage']['draft_days'], 1)
        self.assertIsNone(after['summary']['observed_waste_portions'])
        self.assertEqual(after['by_reason'], [])

    def test_filters_reopened_or_conflicting_closures_and_does_not_infer_waste(self):
        self.close({'01': 2})
        with self.factory.begin() as db:
            actual = db.scalar(select(Record).where(Record.organization_id == 'A', Record.kind == 'daily_sales',
                                                    Record.natural_key.startswith('["2026-01-01",')))
            actual.data = actual.data | {'units_sold': 6}
        report = self.report()
        self.assertEqual(report['items'], [])
        self.assertEqual(report['coverage']['excluded_meal_days'], 1)
        self.assertIsNone(report['summary']['observed_waste_portions'])
        self.assertIsNone(report['summary']['estimated_total_kzt'])
        reopened = self.client().post('/api/v1/day-close/reopen', json=dict(branch_id='001', business_date=DAY,
            expected_version=2, reason='Recount cooked portions'), headers={'Idempotency-Key': 'recount'})
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(self.report()['coverage']['draft_days'], 1)

    def test_measured_zero_distinct_from_unmeasured_or_other_organization(self):
        self.close({'01': 0})
        zero = self.report()['summary']
        self.assertEqual((zero['observed_waste_portions'], zero['estimated_total_kzt']), (0, '0.00'))
        self.assertEqual(self.report()['by_reason'], [])
        other = self.report('Bmanager')
        self.assertEqual(other['items'], [])
        self.assertEqual(other['by_reason'], [])
        self.assertIsNone(other['summary']['observed_waste_portions'])
        self.report('Awarehouse', status=403)
        self.report(status=403, branch_id='other')
        self.report(status=422, date_from='2025-01-01')
        self.report(status=422, date_to='2026-01-02')

    def test_undated_csv_or_invalid_historical_activation_is_never_used_as_evidence(self):
        self.open()
        self.buy()
        self.close({'01': 3})
        row, = self.report()['items']
        self.assertEqual(row['status'], 'missing_recipe')
        self.activate()
        with self.factory.begin() as db:
            db.execute(update(RecipeActivation).where(RecipeActivation.organization_id == 'A')
                       .values(snapshot_sha256='0' * 64))
        row, = self.report()['items']
        self.assertEqual((row['status'], row['estimated_cost_kzt'], row['ingredients']), ('invalid_recipe', None, []))


class RealModeHistoricalWasteTest(unittest.TestCase):
    """Generated TEST tenant; exercise two real-mode sealed service days."""
    setUpClass = classmethod(real.DayFinalizationTests.setUpClass.__func__)
    setUp = real.DayFinalizationTests.setUp
    login = real.DayFinalizationTests.login
    command = real.DayFinalizationTests.command
    close = real.DayFinalizationTests.close
    draft = real.DayFinalizationTests.draft

    def post_stock(self, route, body):
        url = '/api/v1/stock/' + route
        preview = self.client.post(url + '/preview', json=body)
        self.assertEqual(preview.status_code, 200, preview.text)
        body = body | {'expected_fingerprint': preview.json()['preview_fingerprint']}
        saved = self.client.post(url, json=body, headers={'Idempotency-Key': uuid.uuid4().hex})
        self.assertEqual(saved.status_code, 200, saved.text)

    def test_each_service_day_uses_its_own_recipe_and_invoice_and_excludes_invalidated_evidence(self):
        first, second = '2026-06-02', real.DAY
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'ingredients', self.rows['ingredients'])
            lot = self.rows['inventory_lots'][0] | {'snapshot_date': first, 'expiry_date': '2026-06-30'}
            insert_rows(db, 'fixture', 'inventory_lots', [lot])
        self.post_stock('open', dict(branch_id=real.BRANCH, baseline_date=first, reason='Counted fixture lot'))
        for index, (day, net, price) in enumerate([(first, '0.1', '8'), (second, '0.2', '12')]):
            self.post_stock('recipes', dict(branch_id=real.BRANCH, meal_id='test-meal', recipe_version='v' + str(index),
                effective_date=day, expected_version=index, reason='Dated recipe for fixture',
                rows=[dict(ingredient_id='test-ingredient', net_qty_per_portion=net)]))
            self.post_stock('movements', dict(branch_id=real.BRANCH, expected_version=index + 1, kind='receipt',
                business_date=day, source_reference='invoice-' + str(index), reason='Invoice for test fixture',
                lines=[dict(ingredient_id='test-ingredient', lot_id='test-lot', unit='kg', quantity='1',
                            expiry_date='2026-06-30', unit_cost_kzt=price)]))
            self.draft(day=day, kitchen=kitchen_fixture.kitchen(staff_portions=2))
            closed = self.close(day=day, declaration=real.DECLARATION if day == second else None)
            self.assertEqual(closed.status_code, 200, closed.text)
        params = dict(branch_id=real.BRANCH, date_from=first, date_to=second)
        response = self.client.get(ROUTE, params=params)
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual((result['data_origin'], result['usage_mode']), ('REAL', 'TEST'))
        self.assertEqual([(row['business_date'], row['recipe_version'], row['estimated_cost_kzt'])
                          for row in result['items']], [(first, 'v0', '2.00'), (second, 'v1', '6.00')])
        self.assertEqual(result['summary']['estimated_total_kzt'], '8.00')
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'fixture').mapping_version = 'other-test-source'
        changed = self.client.get(ROUTE, params=params)
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()['coverage']['excluded_meal_days'], 2)
        self.assertIsNone(changed.json()['summary']['estimated_total_kzt'])
