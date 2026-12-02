"""Explanations use saved input only, without training or causal attribution."""
from copy import deepcopy
from datetime import date, timedelta
import json
from pathlib import Path
import tempfile
import unittest

from sqlalchemy.orm import sessionmaker

from apps.api.db import Forecast, Job, make_engine
from apps.api.engine import _hash, _normalize_sales
from apps.api.forecast_explanation import explain_forecast
from apps.api.importing import natural_key
from apps.api.lineage import VERSION, row_digest
from apps.api.migrations import migrate


class ExplanationTests(unittest.TestCase):
    def setUp(self):
        Path('.cache').mkdir(exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir='.cache', prefix='explanation-')
        self.addCleanup(temp.cleanup)
        self.engine = make_engine('sqlite:///' + (Path(temp.name).resolve() / 'explanation.sqlite').as_posix())
        self.addCleanup(self.engine.dispose)
        migrate(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.sales = [dict(date=(date(2025, 10, 9) + timedelta(days=i)).isoformat(), branch_id='1', meal_id='01',
            units_sold=i, price_kzt='1200', promo=0, stockout_flag=0, data_origin='SYNTHETIC', oracle_do_not_train='private') for i in range(84)]
        history = _normalize_sales(self.sales, '1', date(2025, 12, 31))
        self.result = dict(origin='2025-12-31', target_date='2026-01-01', model='seasonal_naive_7',
            predictions=[dict(meal_id='01', point_forecast=77)], metadata={'data_hash': _hash(history)})

    def explain(self, *, result=None, snapshot=None, with_job=True, job_org='A'):
        with self.sessions.begin() as db:
            f = Forecast(id='f', organization_id='A', branch_id='1', result=result or self.result)
            db.add(f)
            if with_job:
                db.add(Job(id='job', organization_id=job_org, branch_id='1', actor_id='actor', kind='forecast',
                    status='succeeded', payload={}, snapshot={'sales': self.sales} if snapshot is None else snapshot, result_id='f'))
            db.flush()
            return explain_forecast(db, f)

    def test_seasonal_basis_is_the_exact_saved_date_and_not_current_sales(self):
        result = self.explain()
        self.assertEqual(result['source'], 'saved_job_snapshot')
        self.assertEqual(result['rows'][0]['basis'], {'method': 'seasonal_naive_7', 'from': '2025-12-25', 'to': '2025-12-25', 'value': 77.0})
        self.assertEqual(result['rows'][0]['features']['lag_1'], 83)
        self.assertNotIn('private', json.dumps(result))
        self.assertNotIn('oracle', json.dumps(result))

    def test_rolling_basis_uses_only_the_saved_28_days(self):
        result = deepcopy(self.result);result['model'] = 'rolling_mean_28';result['predictions'][0]['point_forecast'] = 69.5
        explanation = self.explain(result=result)['rows'][0]['basis']
        self.assertEqual((explanation['from'], explanation['to'], explanation['value']), ('2025-12-04', '2025-12-31', 69.5))

    def test_missing_snapshot_is_explicitly_unavailable(self):
        self.assertEqual(self.explain(with_job=False)['source'], 'unavailable')

    def test_legacy_sales_digest_alone_cannot_verify_availability(self):
        self.assertIsNone(self.explain()['rows'][0]['comparison_days'])

    def test_comparable_weekdays_verify_stockout_facts_and_preserve_zero(self):
        history = [dict(row, available_portions=100, is_open=1) for row in self.sales]
        selected = {row['date']: row for row in history}
        selected['2025-12-25']['stockout_flag'] = 1
        selected['2025-12-18']['units_sold'] = 0
        selected['2025-12-11'].update(units_sold=0, available_portions=0, is_open=0)
        facts = [dict(kind='daily_sales', branch_id='1', natural_key=natural_key('daily_sales', row),
                      row_sha256=row_digest(row)) for row in history]
        result = deepcopy(self.result)
        result['metadata']['data_hash'] = _hash(_normalize_sales(history, '1', date(2025, 12, 31)))
        result['input_lineage'] = dict(version=VERSION, complete=True, organization_id='A', records=facts)
        # Editing an availability flag preserves the sales hash but invalidates the full-row digest.
        selected['2025-12-04']['stockout_flag'] = 1
        findings = self.explain(result=result, snapshot={'sales':history})['rows'][0]['comparison_days']
        self.assertEqual(len(findings), 8)
        self.assertEqual(findings[:4], [
            dict(date='2025-12-25', status='observed', units_sold=77, stockout_flag=1),
            dict(date='2025-12-18', status='observed', units_sold=0, stockout_flag=0),
            dict(date='2025-12-11', status='not_offered', units_sold=None, stockout_flag=None),
            dict(date='2025-12-04', status='no_evidence', units_sold=None, stockout_flag=None)])
        self.assertTrue(all(date.fromisoformat(row['date']).weekday() == 3 for row in findings))

    def test_snapshot_from_another_organization_is_never_used(self):
        self.assertEqual(self.explain(job_org='B')['source'], 'unavailable')

    def test_changed_snapshot_and_inconsistent_point_are_not_explained(self):
        changed = deepcopy(self.sales);changed[-1]['units_sold'] = 999
        self.assertEqual(self.explain(snapshot={'sales': changed})['reason'], 'SAVED_INPUT_MISMATCH')

    def test_unverifiable_point_returns_mismatch(self):
        result = deepcopy(self.result);result['predictions'][0]['point_forecast'] = 900
        self.assertEqual(self.explain(result=result)['reason'], 'SAVED_RESULT_MISMATCH')

    def test_factor_inputs_include_saved_assumptions_without_causal_claims(self):
        result = deepcopy(self.result);result['model'] = 'hist_gradient_boosting_factors'
        result['metadata']['factor_model'] = {'features': ['lag_1', 'menu_price_ratio', 'promo', 'stockout_recent', 'rainfall_mm'],
            'used': [{'code': 'rainfall_mm', 'target_value': 4}]}
        explanation = self.explain(result=result)
        self.assertEqual(explanation['rows'][0]['features'], {'lag_1': 83.0, 'menu_price_ratio': 1.0, 'promo': 0.0, 'stockout_recent': 0.0, 'rainfall_mm': 4.0})
        self.assertEqual(explanation['interpretation'], 'reconstructed_inputs_not_causal_contributions')

    def test_explanation_binds_recorded_promotion_and_price_to_the_same_saved_source(self):
        from apps.api.engine import FACTOR_MODEL, _sales_extras
        self.sales[-1]['promo'] = 1
        meta = {'feature_version':'past_sales_v2', 'features':['promo_lag_1','menu_price_ratio'],
                'factors_hash':_hash(()), 'sales_extras_hash':_hash(_sales_extras(self.sales,'1',date(2025,12,31)))}
        result = {**self.result, 'model':FACTOR_MODEL, 'metadata':{**self.result['metadata'], 'factor_model':meta}}
        self.assertEqual(self.explain(result=result)['rows'][0]['features'], {'promo_lag_1':1.0,'menu_price_ratio':1.0})

    def test_changed_sale_price_without_changed_portions_does_not_explain_a_saved_factor_run(self):
        from apps.api.engine import FACTOR_MODEL, _sales_extras
        meta = {'feature_version':'past_sales_v2', 'features':['menu_price_ratio'],'factors_hash':_hash(()),
                'sales_extras_hash':_hash(_sales_extras(self.sales,'1',date(2025,12,31)))}
        result = {**self.result, 'model':FACTOR_MODEL, 'metadata':{**self.result['metadata'], 'factor_model':meta}}
        altered = deepcopy(self.sales)
        altered[-1]['price_kzt']='1201'
        self.assertEqual(self.explain(result=result,snapshot={'sales':altered})['reason'],'SAVED_INPUT_MISMATCH')
