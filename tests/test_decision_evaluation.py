"""Independent decision examples and temporal/data-integrity regression checks."""
from copy import deepcopy
import csv
from decimal import Decimal
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from apps.api.decision_evaluation import (CostScenario, DecisionCase, POLICIES,
    choose_past_policy, measured_portions, observed_sales_loss, portions,
    prequential_decisions, stockout_loss_bounds, validate_cases)
from scripts import run_decision_research as research


def case(fold, observed, *, branch='01', day=None, stockout=False, plans=None):
    day = day or f'2025-01-{fold:02d}'
    return DecisionCase(branch, '001', day, fold, observed, stockout, plans or {
        'seasonal_naive_7':20, 'rolling_mean_28':20, 'hgb_point':20,
        'hgb_p10':10, 'hgb_p50':20, 'hgb_p90':30})


class DecisionCostTests(unittest.TestCase):
    def test_same_absolute_error_has_different_business_scenario_cost(self):
        scenario=CostScenario('costly_shortfall','100','900')
        self.assertEqual(observed_sales_loss(8,10,scenario),Decimal('1800'))
        self.assertEqual(observed_sales_loss(12,10,scenario),Decimal('200'))
        self.assertEqual(scenario.quantile_level.numerator,9)
        self.assertEqual(scenario.quantile_level.denominator,10)

    def test_lower_mae_need_not_mean_lower_scenario_cost(self):
        scenario=CostScenario('costly_overproduction','900','100')
        self.assertLess(abs(11-10),abs(8-10))
        self.assertGreater(observed_sales_loss(11,10,scenario),observed_sales_loss(8,10,scenario))

    def test_money_and_integer_rounding_are_explicit(self):
        s=CostScenario('cents','0.10','0.30')
        self.assertEqual(observed_sales_loss(13,10,s),Decimal('0.30'))
        self.assertEqual(portions('2.5'),3)
        self.assertEqual(portions('2.499999'),2)
        self.assertEqual(portions('0'),0)
        with self.assertRaises(ValueError):measured_portions('2.5')

    def test_invalid_or_unknown_values_are_not_zero(self):
        for value in (None,'','NaN','Infinity','-0.01',True,'1000000001'):
            with self.subTest(value=value),self.assertRaises(ValueError):portions(value)
        for value in ('0','-1','NaN','0.001',0.1,None):
            with self.subTest(value=value),self.assertRaises(ValueError):CostScenario('bad',value,'1')

    def test_stockout_does_not_turn_unsold_forecast_into_measured_waste(self):
        s=CostScenario('bounds','600','200')
        self.assertEqual(observed_sales_loss(30,10,s),Decimal(12000))
        bounds=stockout_loss_bounds(30,10,s)
        self.assertEqual(bounds['lower_kzt'],'0.00')
        self.assertIsNone(bounds['upper_kzt'])
        # The same observed sales permit latent demand 30 with exactly zero loss.
        self.assertEqual(observed_sales_loss(30,30,s),0)

    def test_censored_lower_bound_matches_independent_enumeration(self):
        s=CostScenario('bounds','7.50','2.25')
        for q in (0,5,10,15):
            losses=[Decimal('7.50')*max(q-d,0)+Decimal('2.25')*max(d-q,0) for d in range(10,101)]
            self.assertEqual(Decimal(stockout_loss_bounds(q,10,s)['lower_kzt']),min(losses))


class TemporalPolicyTests(unittest.TestCase):
    def test_warmup_excluded_equally_and_ties_favour_predeclared_baseline(self):
        s=CostScenario('balanced','1','1')
        rows,selections=prequential_decisions([case(1,20),case(2,20)],s)
        self.assertEqual(len(rows),7)
        self.assertTrue(all(row['fold']==2 for row in rows))
        self.assertEqual(selections[0]['selected_policy'],'rolling_mean_28')
        self.assertEqual(selections[0]['prior_cases'],1)
        self.assertEqual(selections[0]['selection_end'],'2025-01-01')

    def test_current_and_future_outcomes_cannot_choose_the_current_policy(self):
        s=CostScenario('balanced','1','1')
        baseline=[case(1,10),case(2,30),case(3,30)]
        poisoned=[case(1,10),case(2,10000),case(3,0)]
        first=prequential_decisions(baseline,s)[1][0]
        changed=prequential_decisions(poisoned,s)[1][0]
        self.assertEqual(first,changed)
        self.assertEqual(first['selected_policy'],'hgb_p10')
        # Once fold 2 closes, its outcomes may affect fold 3: this is deliberate.
        self.assertLess(first['selection_end'],first['test_start'])

    def test_branches_do_not_borrow_other_branches_labels(self):
        s=CostScenario('balanced','1','1')
        cases=[case(1,10,branch='01'),case(1,30,branch='02'),
               case(2,20,branch='01'),case(2,20,branch='02')]
        selected={r['branch_id']:r['selected_policy'] for r in prequential_decisions(cases,s)[1]}
        self.assertEqual(selected,{'01':'hgb_p10','02':'hgb_p90'})

    def test_no_past_branch_has_explicit_cold_start_baseline(self):
        s=CostScenario('balanced','1','1')
        rows,selected=prequential_decisions([case(1,10),case(2,30,branch='02')],s)
        self.assertEqual(selected[0]['selected_policy'],'rolling_mean_28')
        self.assertIsNone(selected[0]['selection_end'])
        self.assertEqual(selected[0]['prior_cases'],0)

    def test_duplicate_out_of_order_overlapping_or_missing_folds_rejected(self):
        for cases in ([case(1,10)], [case(1,10),case(3,10)],
                      [case(1,10),case(2,10,day='2025-01-01')],
                      [case(1,10,day='2025-01-03'),case(2,10)],
                      [case(1,10),case(2,10),case(2,10)]):
            with self.subTest(cases=cases),self.assertRaises(ValueError):validate_cases(cases)

    def test_source_identity_and_unknown_stockout_are_preserved(self):
        item=case(1,10)
        self.assertEqual((item.branch_id,item.meal_id),('01','001'))
        with self.assertRaises(ValueError):case(1,10,stockout=None)
        plans=dict(item.plans);plans.pop('hgb_p90')
        with self.assertRaises(ValueError):case(1,10,plans=plans)


class ResearchInputTests(unittest.TestCase):
    def fixture(self,folder):
        sales=folder/'daily_sales.csv'
        with sales.open('w',encoding='utf-8',newline='') as f:
            writer=csv.DictWriter(f,fieldnames=['branch_id','meal_id','date','units_sold','stockout_flag','data_origin','latent_demand_ORACLE_ONLY'])
            writer.writeheader()
            for fold in (1,2):writer.writerow(dict(branch_id='01',meal_id='001',date=f'2025-01-0{fold}',
                units_sold=10*fold,stockout_flag=fold-1,data_origin='SYNTHETIC',latent_demand_ORACLE_ONLY=99999))
        predictions=[]
        for fold in (1,2):
            for model in research.engine.HISTORY_MODELS:
                hgb=model=='hist_gradient_boosting'
                predictions.append(dict(branch_id='01',meal_id='001',date=f'2025-01-0{fold}',fold=fold,
                    variant='full',model=model,actual=10*fold,point=20,
                    p10=10 if hgb else '',p50=20 if hgb else '',p90=30 if hgb else '',
                    raw_crossing=False if hgb else None))
        windows=[dict(fold=i,test_start=f'2025-01-0{i}',test_end=f'2025-01-0{i}',
                      fit_frozen_after=f'2024-12-31' if i==1 else '2025-01-01') for i in (1,2)]
        return sales,predictions,windows

    def test_same_day_audit_and_oracle_fields_never_reach_training(self):
        with tempfile.TemporaryDirectory() as tmp:
            sales,_,_=self.fixture(Path(tmp));model,audit=research.load_sales(sales)
            self.assertTrue(all(set(r)=={'branch_id','meal_id','date','units_sold','data_origin'} for r in model))
            self.assertEqual(audit[('01','001','2025-01-02')],(20,True))

    def test_real_data_refused_before_output_or_model_training(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp);sales,_,_=self.fixture(folder)
            sales.write_text(sales.read_text().replace('SYNTHETIC','REAL'),encoding='utf-8')
            with patch.object(research,'compute_predictions') as fit,self.assertRaisesRegex(ValueError,'SYNTHETIC'):
                research.run(sales,folder/'out')
            fit.assert_not_called();self.assertFalse((folder/'out').exists())

    def test_prediction_join_requires_same_actuals_and_complete_pairing(self):
        with tempfile.TemporaryDirectory() as tmp:
            sales,predictions,windows=self.fixture(Path(tmp));_,audit=research.load_sales(sales)
            self.assertEqual(len(research.build_cases(predictions,audit,windows)),2)
            with self.assertRaisesRegex(ValueError,'same test targets'):research.build_cases(predictions[:-1],audit,windows)
            changed=deepcopy(predictions);changed[0]['actual']=11
            with self.assertRaisesRegex(ValueError,'actual differs'):research.build_cases(changed,audit,windows)
            with self.assertRaisesRegex(ValueError,'duplicate'):research.build_cases(predictions+[predictions[0]],audit,windows)

    def test_baseline_intervals_cannot_be_invented_and_crossing_is_not_hidden(self):
        with tempfile.TemporaryDirectory() as tmp:
            sales,predictions,windows=self.fixture(Path(tmp));_,audit=research.load_sales(sales)
            wrong=deepcopy(predictions);wrong[0]['p10']=0
            with self.assertRaisesRegex(ValueError,'baseline quantiles'):research.build_cases(wrong,audit,windows)
            wrong=deepcopy(predictions);wrong[2]['p10']=999
            with self.assertRaisesRegex(ValueError,'not ordered'):research.build_cases(wrong,audit,windows)

    def test_fabricated_training_boundary_and_common_missing_day_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            sales,predictions,windows=self.fixture(Path(tmp));_,audit=research.load_sales(sales)
            windows[1]['fit_frozen_after']='2025-01-02'
            with self.assertRaisesRegex(ValueError,'temporal metadata'):research.build_cases(predictions,audit,windows)
            windows[1]['fit_frozen_after']='2025-01-01'
            windows[1]['test_end']='2025-01-03'
            audit[('01','001','2025-01-03')]=(0,False)
            with self.assertRaisesRegex(ValueError,'incomplete'):research.build_cases(predictions,audit,windows)

    def test_manifest_scope_and_tamper_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);sales,predictions,windows=self.fixture(root)
            cache=root/'research-output';cache.mkdir()
            research.dump_csv(cache/'predictions.csv',predictions)
            research.dump_json(cache/'provenance.json',dict(data_origin='SYNTHETIC',target='observed units_sold',
                input_files={'daily_sales.csv':{'sha256':research.sha(sales)}},
                engine_sha256=research.sha(research.ROOT/'apps/api/engine.py'),windows=windows,
                runtime_versions={},model_seed=42,script_sha256='prior',features={'full':research.engine.FEATURES}))
            manifest=root/'manifest.json'
            research.dump_json(manifest,{'research-output/'+name:research.sha(cache/name) for name in ('predictions.csv','provenance.json')}
                | {'procurement-output/provenance.json':'unrelated'})
            rows,_=research.reuse_predictions(cache,manifest,sales)
            self.assertEqual(len(rows),6)
            with (cache/'predictions.csv').open('a') as f:f.write('\n')
            with self.assertRaisesRegex(ValueError,'manifest'):research.reuse_predictions(cache,manifest,sales)

    def test_existing_output_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)
            with patch.object(research,'load_sales') as read,self.assertRaisesRegex(ValueError,'new directory'):
                research.run(path/'absent.csv',path)
            read.assert_not_called()

    def test_coverage_uses_unrounded_interval_and_keeps_raw_crossing(self):
        with tempfile.TemporaryDirectory() as tmp:
            _,predictions,_=self.fixture(Path(tmp))
            predictions[-1].update(p10=20.1,p50=25,raw_crossing=True)
            diagnostic={r['model']:r for r in research.forecast_diagnostics(predictions)}
            hgb=diagnostic['hist_gradient_boosting']
            self.assertEqual(hgb['n_cases'],1)  # Same excluded warmup as decisions.
            self.assertEqual(hgb['nominal_coverage'],.8)
            self.assertEqual(hgb['empirical_coverage'],0)
            self.assertEqual(hgb['raw_crossing_rate'],1)
            self.assertIsNone(diagnostic['rolling_mean_28']['nominal_coverage'])
            self.assertIsNone(diagnostic['seasonal_naive_7']['empirical_coverage'])
            predictions[-1]['raw_crossing']=None
            with self.assertRaisesRegex(ValueError,'explicitly recorded'):
                research.forecast_diagnostics(predictions)


class AggregateTests(unittest.TestCase):
    def rows(self):
        cases=[case(1,10,day='2025-01-01')]
        cases += [case(2,20+i%3,day=f'2025-01-{i+2:02d}',stockout=i%2==0) for i in range(14)]
        return prequential_decisions(cases,CostScenario('example','900','100'))[0]

    def test_cohorts_partition_the_same_target_set(self):
        result=research.summary_rows(self.rows())
        for policy in (*POLICIES,'past_only_selector'):
            parts={r['cohort']:r for r in result if r['policy']==policy}
            self.assertEqual(parts['all_observed_sales']['n_cases'],14)
            self.assertEqual(parts['no_reported_stockout']['n_cases']+parts['reported_stockout']['n_cases'],14)
            self.assertTrue(all(r['measured_enterprise_savings_kzt'] is None for r in parts.values()))

    def test_empty_cohort_and_zero_total_do_not_claim_accuracy(self):
        rows=prequential_decisions([case(1,0),case(2,0)],CostScenario('zero','1','1'))[0]
        result=research.summary_rows(rows)
        self.assertTrue(all(r['wape'] is None for r in result))
        empty=[r for r in result if r['cohort']=='reported_stockout']
        self.assertTrue(all(r['n_cases']==0 and r['mean_scenario_loss_kzt'] is None for r in empty))

    def test_paired_bootstrap_reproducible_and_null_for_no_observations(self):
        rows=self.rows()
        first=research.paired_intervals(rows,replicates=100)
        self.assertEqual(first,research.paired_intervals(list(reversed(rows)),replicates=100))
        self.assertTrue(all(r['n_cases'] in (7,14) and not r['causal_savings'] for r in first))
        all_clear=[dict(r,reported_stockout=False) for r in rows]
        result=research.paired_intervals(all_clear,replicates=100)
        self.assertTrue(all(r['ci95_low'] is None and r['valid_replicates']==0
                            for r in result if r['cohort']=='reported_stockout'))

    def test_missing_paired_policy_day_is_rejected(self):
        rows=self.rows();rows.pop(next(i for i,r in enumerate(rows) if r['policy']=='hgb_point'))
        with self.assertRaisesRegex(ValueError,'unpaired'):research.paired_intervals(rows,replicates=100)

    def test_constant_paired_difference_has_exact_degenerate_interval(self):
        cases=[case(1,20,day='2025-01-01')]
        cases += [case(2,20,day=f'2025-01-{i+2:02d}') for i in range(14)]
        rows=prequential_decisions(cases,CostScenario('fixed','100','900'))[0]
        result=research.paired_intervals(rows,replicates=100)
        p90=next(r for r in result if r['policy']=='hgb_p90' and r['cohort']=='all_observed_sales')
        # Baseline q=20 has zero loss; q=30 costs 10*100 on every sampled day.
        self.assertEqual((p90['delta_kzt_per_case'],p90['ci95_low'],p90['ci95_high']),(-1000.,-1000.,-1000.))


if __name__=='__main__':unittest.main()
