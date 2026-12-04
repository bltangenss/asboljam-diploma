"""Exact expiry-report comparison on a 100-meal generated menu and two fixed dates."""
import hashlib
import json
import unittest

from sqlalchemy import event, select

from apps.api.db import RecipeActivation
from apps.api.stock import fingerprint
import test_expiry_actions as expiry_fixture


class ExpiryRecipeQueryTests(unittest.TestCase):
    setUp = expiry_fixture.ExpiryActionTests.setUp
    offer = staticmethod(expiry_fixture.ExpiryActionTests.offer)
    add = expiry_fixture.ExpiryActionTests.add
    lot = expiry_fixture.ExpiryActionTests.lot
    activate = expiry_fixture.ExpiryActionTests.activate
    read = expiry_fixture.ExpiryActionTests.read

    def prepare_menu(self):
        ids = [f'M{index:03}' for index in range(2, 101)]
        self.add('meals', [dict(meal_id=meal, meal_name=meal, base_price_kzt='1200',
                                data_origin='SYNTHETIC') for meal in ids])
        rows = [dict(meal_id=meal, ingredient_id='kg01', net_qty_per_portion='0.25',
                     recipe_version='csv1', data_origin='SYNTHETIC') for meal in ids[:-1]]
        # The second version of M097 is ambiguous on the earlier CSV-only date.
        self.add('recipes', rows + [{**rows[0], 'meal_id': 'M097', 'recipe_version': 'csv2'}])
        self.add('inventory_lots', [self.lot(snapshot=date, expiry=date) for date in ('2025-12-30', '2026-01-01')])
        for meal in ['01', *ids[:-1]]:
            self.activate(meal=meal, effective='2026-01-02' if meal == 'M099' else '2026-01-01')
        with self.factory.begin() as db:
            def activation(meal):
                return db.scalar(select(RecipeActivation).where(RecipeActivation.meal_id == meal))
            mismatched = activation('M097')
            mismatched.rows = [{**mismatched.rows[0], 'unit': 'L'}]
            mismatched.snapshot_sha256 = fingerprint(mismatched.rows)
            activation('M098').snapshot_sha256 = '0' * 64
            # Off-scope and unknown-meal evidence must not suppress the historical CSV.
            row = activation('01')
            for org, branch, meal in [('B', '001', '01'), ('A', '002', '01'), ('A', '001', 'retired')]:
                db.add(RecipeActivation(id=org+branch+meal, organization_id=org, branch_id=branch,
                    meal_id=meal, sequence=1, recipe_version='foreign', effective_date='2025-12-29',
                    rows=row.rows, snapshot_sha256=row.snapshot_sha256, data_context=row.data_context,
                    reason='Generated isolation case', actor_id=org+'manager'))
            # Tomorrow's new version must not replace the recipe on the counted day.
            db.add(RecipeActivation(id='historical', organization_id='A', branch_id='001', meal_id='01',
                sequence=2, recipe_version='next', effective_date='2026-01-02',
                rows=row.rows, snapshot_sha256=row.snapshot_sha256, data_context=row.data_context,
                reason='Generated next revision', actor_id='Amanager'))

    def measured_report(self, snapshot):
        selects = 0
        def count(conn, cursor, statement, params, context, many):
            nonlocal selects
            if statement.lstrip().upper().startswith('SELECT'):
                selects += 1
        event.listen(self.engine, 'before_cursor_execute', count)
        try:
            result = self.read(snapshot=snapshot)
        finally:
            event.remove(self.engine, 'before_cursor_execute', count)
        encoded = json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
        return result, selects, hashlib.sha256(encoded).hexdigest()

    def test_mixed_coverage_and_per_meal_failures_keep_full_report_and_bounded_reads(self):
        self.prepare_menu()
        for date, mode, expected, linked, original_hash in [
            ('2025-12-30', 'canonical_csv', {'M097': 'AMBIGUOUS_RECIPE', 'M100': 'MISSING_RECIPE'}, 98,
             'a0d7ffa1b670f133421f8a28e659035e2fe76c325fe7f9c1c350db57edf7d105'),
            ('2026-01-01', 'dated_activations',
             {'M097': 'STOCK_UNIT_MISMATCH', 'M098': 'STOCK_RECIPE_CONTEXT_CHANGED',
              'M099': 'MISSING_RECIPE', 'M100': 'MISSING_RECIPE'}, 96,
             'f80d7871209d7d6aec042008b52dbc8af6cb500bf06110080cfaa6722669e535'),
        ]:
            with self.subTest(date=date):
                report, selects, digest = self.measured_report(date)
                self.assertEqual(digest, original_hash)
                self.assertEqual(report['recipe_coverage'], dict(mode=mode, total_meals=100,
                    linked_meals=linked, unavailable_meals=len(expected)))
                self.assertEqual(report['recipe_issues'], [dict(meal_id=meal, code=code) for meal, code in expected.items()])
                recipes = report['near_expiry'][0]['recipes']
                self.assertEqual(len(recipes), linked)
                self.assertEqual(recipes[0]['meal_id'], '01')
                self.assertEqual(recipes[0]['recipe_version'], 'csv1' if mode == 'canonical_csv' else 'dated1')
                self.assertLessEqual(selects, 20, 'The whole expiry report must not issue SQL per meal')

    def test_report_keeps_every_meal_beyond_the_command_resolver_size_limit(self):
        self.add('inventory_lots', [self.lot()])
        self.add('meals', [dict(meal_id=f'X{index:04}', meal_name='Generated dish', base_price_kzt='1',
                                data_origin='SYNTHETIC') for index in range(1000)])
        self.activate(meal='X0999')
        report, selects, _ = self.measured_report('2026-01-01')
        self.assertEqual(report['recipe_coverage'], dict(mode='dated_activations', total_meals=1001,
            linked_meals=1, unavailable_meals=1000))
        self.assertEqual([row['meal_id'] for row in report['near_expiry'][0]['recipes']], ['X0999'])
        self.assertLessEqual(selects, 20)
