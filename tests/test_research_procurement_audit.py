import copy
from decimal import Decimal, localcontext
import json
from pathlib import Path
import tempfile
import unittest

from scripts.verify_research_procurement import ROOT, audit_plan, read_inputs, verify, verify_csv_table


class ResearchProcurementAuditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = ROOT/'artifacts/research'
        study = json.loads((folder/'runs.json').read_bytes(), parse_float=Decimal)
        cls.inputs = read_inputs(ROOT/'data/raw', json.loads((folder/'provenance.json').read_bytes()))
        cls.plan = next(p for p in study['procurement'] if p['scenario'] == 'budget_limited' and p['lines'])
        cls.forecast = next(f for f in study['forecasts']
                            if (f['branch_id'], f['model']) == (cls.plan['branch_id'], cls.plan['model']))

    def test_published_reports_reconcile_to_the_original_six_csvs(self):
        report = verify(ROOT/'artifacts/research', ROOT/'data/raw')
        self.assertEqual((report['branches'], report['forecasts'], report['plans']), (['1', '2', '3'], 9, 36))
        self.assertEqual((report['ingredient_rows'], report['purchased_lines'], report['shortage_rows']), (360, 308, 130))

    def test_pack_terms_units_and_capacity_use_the_source(self):
        for field, replacement in (('packs', True), ('packs', 100000), ('unit_cost_kzt', '0.01'), ('unit', 'wrong')):
            with self.subTest(field=field, value=replacement):
                plan = copy.deepcopy(self.plan)
                plan['lines'][0][field] = replacement
                with self.assertRaises(ValueError):
                    audit_plan(plan, self.forecast, self.inputs)
        inputs = self.inputs.copy()
        inputs['ingredients'] = copy.deepcopy(inputs['ingredients'])
        ingredient = self.plan['lines'][0]['ingredient_id']
        next(i for i in inputs['ingredients'] if i['ingredient_id'] == ingredient)['storage_capacity'] = '0'
        plan = copy.deepcopy(self.plan)
        next(i for i in plan['requirements'] if i['ingredient_id'] == ingredient)['storage_capacity'] = '0'
        with self.assertRaisesRegex(ValueError, 'Receiving capacity exceeded'):
            audit_plan(plan, self.forecast, inputs)

    def test_stock_expiry_yield_and_shortage_are_independently_checked(self):
        for key in ('gross_required', 'usable_stock', 'shortage_qty', 'ending_stock'):
            with self.subTest(key=key):
                plan = copy.deepcopy(self.plan)
                plan['requirements'][0][key] = '99999'
                with self.assertRaisesRegex(ValueError, key):
                    audit_plan(plan, self.forecast, self.inputs)
        inputs = self.inputs.copy()
        lots = [r.copy() for r in inputs['inventory_lots']]
        lot = next(r for r in lots if r['branch_id'] == self.plan['branch_id'] and Decimal(r['on_hand_qty']) > 0)
        lot['expiry_date'] = '2026-01-01'
        inputs['inventory_lots'] = lots
        with localcontext() as ctx:
            ctx.prec = 55
            audit_plan(self.plan, self.forecast, inputs)
        lot['expiry_date'] = '2025-12-31'
        with self.assertRaisesRegex(ValueError, 'Expired lot IDs differ'):
            audit_plan(self.plan, self.forecast, inputs)
        inputs['inventory_lots'] = [dict(r, snapshot_date='2025-12-31') for r in lots]
        with self.assertRaisesRegex(ValueError, 'Missing dated inventory'):
            audit_plan(self.plan, self.forecast, inputs)

    def test_export_rejects_missing_duplicate_or_changed_rows(self):
        rows = [{'id': '007', 'cost': Decimal('152.25')}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'prices.csv'
            for text in ('id,cost\n', 'id,cost\n007,153.25\n', 'id,cost\n007,152.25\n007,152.25\n'):
                path.write_text(text, encoding='utf-8')
                with self.assertRaises(ValueError):
                    verify_csv_table(path, rows, ('id',))
            path.write_text('id,cost\n007,152.250\n', encoding='utf-8')
            verify_csv_table(path, rows, ('id',))
