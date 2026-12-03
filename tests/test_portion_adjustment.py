"""The kitchen can test a signed offset without mutating the forecast or plan."""
from copy import deepcopy
from dataclasses import replace
from datetime import timedelta
import unittest
from unittest.mock import patch

import numpy as np
from sqlalchemy import func, inspect, select

from apps.api import engine
from apps.api import migrations
from apps.api.db import Audit, Forecast, Organization, OrganizationSource, Plan, Record, User, migrate
from apps.api.forecast_reliability import HoldoutPredictions
from apps.api.importing import insert_rows
from apps.api.portion_adjustment import ForecastPortionEvidence
from apps.api.portion_replay import capture_evidence, evaluate_cases
from apps.worker.main import inline_calculation, run_once
from test_auto_history import END, sales
import test_day_factors as factors
import test_import_lineage as fixture
import test_stock_migration as migration_fixture


class PairedReplayTests(unittest.TestCase):
    def test_published_synthetic_projection_recovers_identical_pairs_in_each_policy(self):
        from scripts.verify_portion_adjustment import PROJECTION, PROJECTION_SHA256, audit, sha, windows_and_hashes
        windows,_,_=windows_and_hashes()
        self.assertEqual(sha(PROJECTION),PROJECTION_SHA256)
        folds=audit(PROJECTION,windows)
        self.assertEqual({k:len(rows) for k,rows in folds.items()},{2:1008,3:1008,4:1008,5:1008})
        cases=[row for rows in folds.values() for row in rows]
        under=evaluate_cases(cases,3,3,1)
        self.assertEqual([c['observations'] for c in under],[4032,3367,665,0])
        self.assertEqual((under[0]['baseline']['score'],under[0]['adjusted']['score']),(71581,60937))
        equal=evaluate_cases(cases,3,1,1)
        self.assertEqual((equal[0]['baseline']['score'],equal[0]['adjusted']['score']),(34033,34759))

    def sample(self):
        start = END - timedelta(days=27)
        days = [(start+timedelta(days=i)).isoformat() for i in range(28)]
        result = dict(model='test',branch_id='01',origin=END.isoformat(),target_date=(END+timedelta(days=1)).isoformat(),
                      predictions=[dict(meal_id='0007',point_forecast=2.5)],
                      metadata=dict(test_start=days[0],test_end=days[-1],test_days=28,data_hash='a'*64))
        actual = np.array([float(i % 4) for i in range(28)])
        held = HoldoutPredictions(('0007',),np.zeros(28),actual,{'test':(np.full(28,2.5),None)},tuple(days))
        raw = [dict(date=day,meal_id='0007',branch_id='01',units_sold=str(i%4),stockout_flag=['0',1,None,'no'][i%4])
               for i,day in enumerate(days)]
        return result, held, raw

    def test_exact_dates_half_up_and_separate_flags_do_not_pollute_prediction(self):
        result,held,raw = self.sample()
        doc,summary = capture_evidence(held,list(reversed(raw)),result)
        self.assertEqual((summary['meal_count'],summary['observations'],summary['test_days']), (1,28,28))
        self.assertEqual(doc['meals']['0007'][0],3)
        self.assertEqual(doc['meals']['0007'][1][:4],[[3,0,0],[3,1,1],[3,2,None],[3,3,None]])
        future = dict(raw[0],date=result['target_date'],units_sold=9999)
        self.assertEqual(capture_evidence(held,[*raw,future,{'branch_id':'other'}],result),(doc,summary))
        changed = deepcopy(raw)
        changed[0]['stockout_flag'] = 1
        revised,s2 = capture_evidence(held,changed,result)
        self.assertEqual(revised['scope']['data_hash'],doc['scope']['data_hash'])
        self.assertNotEqual(s2['evidence_sha256'],summary['evidence_sha256'])

    def test_missing_or_mislabeled_dates_category_or_actual_are_unavailable(self):
        result,held,raw=self.sample()
        for altered,observations in ((replace(held,dates=held.dates[::-1]),raw),
                                    (replace(held,dates=(*held.dates[:-1],held.dates[0])),raw),
                                    (replace(held,categories=np.ones(28)),raw),
                                    (held,raw[:-1]),(held,[*raw,raw[0]])):
            doc,summary=capture_evidence(altered,observations,result)
            self.assertIsNone(doc)
            self.assertEqual(summary['reason'],'evidence_invalid')
            self.assertIsNone(summary['observations'])

    def test_paired_scores_with_censoring_floor_equality_and_empty_strata(self):
        rows=[[0,1,1],[1,1,None],[4,1,1]]
        groups=evaluate_cases(rows,-3,3,1)
        self.assertEqual([r['observations'] for r in groups],[3,0,2,1])
        self.assertIsNone(groups[1]['adjusted'])
        first=groups[0]
        self.assertEqual(first['baseline'],dict(under_portions=1,over_portions=3,score=6,below_days=1,equal_days=1,above_days=1))
        self.assertEqual(first['adjusted'],dict(under_portions=2,over_portions=0,score=6,below_days=2,equal_days=1,above_days=0))
        neutral=evaluate_cases(rows,0,1,3)
        for item in neutral:
            self.assertEqual(item['baseline'],item['adjusted'])
        for measure in first['baseline']:
            self.assertEqual(first['baseline'][measure],sum(r['baseline'][measure] for r in groups[1:] if r['observations']))

    def test_actual_auto_factor_and_baseline_keep_the_same_predictions_and_frozen_rows(self):
        raw,inputs,_=factors.history()
        for model in (engine.HISTORY_MODELS[0],engine.AUTO_HISTORY,engine.FACTOR_MODEL):
            with self.subTest(model=model):
                kwargs=dict(sales=raw,branch_id='1',origin=factors.LAST.isoformat(),model=model,factors=inputs)
                plain=engine.forecast(**kwargs)
                result=engine.forecast_for_job(**kwargs)
                self.assertEqual((result['predictions'],result['metrics']),(plain['predictions'],plain['metrics']))
                evidence=result['_portion_evidence']
                self.assertEqual(evidence['scope']['model'],plain['model'])
                self.assertEqual(result['metadata']['portion_adjustment']['observations'],len(plain['predictions'])*28)
                self.assertNotIn('_portion_evidence',plain)
                history=engine._normalize_sales(raw,'1',factors.LAST)
                if model==engine.FACTOR_MODEL:
                    target=factors.LAST+timedelta(days=1)
                    f,x=engine.forecast_factor_inputs(raw,'1',factors.LAST,target,inputs,None)
                    hold=engine._evaluate_factors(history,factors.LAST.isoformat(),f,x)[2]
                else:
                    hold=engine._evaluate(history,factors.LAST.isoformat())[2]
                from apps.api.decision_evaluation import portions
                for category,meal in enumerate(hold.meals):
                    predicted=hold.predictions[plain['model']][0][hold.categories==category]
                    self.assertEqual([p[0] for p in evidence['meals'][meal][1]],[portions(float(x)) for x in predicted])


class SavedReplayTests(unittest.TestCase):
    base=fixture.ImportLineageTests
    setUpClass=classmethod(base.setUpClass.__func__)
    setUp=base.setUp
    client=base.client

    def create(self):
        rows=[r | dict(data_origin='SYNTHETIC',price_kzt='1200',available_portions=100,
                       stockout_flag=i%2,is_open=1,promo=0) for i,r in enumerate(sales('1')[:-1])]
        with self.factory.begin() as db:
            insert_rows(db,'A','daily_sales',rows)
        c=self.client()
        posted=c.post('/api/v1/forecasts',json={'branch_id':'1','model':'rolling_mean_28'})
        self.assertEqual(posted.status_code,202,posted.text)
        self.assertTrue(run_once(self.factory,calculator=inline_calculation))
        return c,posted.json()['run_id']

    def get(self,c,identifier,**kwargs):
        return c.get('/api/v1/forecasts/'+identifier+'/portion-adjustment',params={
            'branch_id':'1','meal_id':'1','delta':3,'underage_weight':3,'overage_weight':1,**kwargs})

    def test_worker_storage_publication_readonly_scope_and_no_reconstruction_after_reimport(self):
        c,identifier=self.create()
        forecast=c.get('/api/v1/forecasts/'+identifier).json()
        self.assertEqual(forecast['metadata']['portion_adjustment']['status'],'ready')
        for response in (forecast,c.get('/api/v1/forecasts',params={'branch_id':'1'}).json(),
                         c.get('/api/v1/reports',params={'branch_id':'1'}).json()):
            self.assertNotIn('_portion_evidence',str(response))
            self.assertNotIn('context_sha256',str(response))
        with self.factory.begin() as db:
            self.assertIsNotNone(db.get(ForecastPortionEvidence,identifier))
            self.assertNotIn('_portion_evidence',db.get(Forecast,identifier).result)
            audit_count=db.scalar(select(func.count()).select_from(Audit))
        read=self.get(c,identifier)
        self.assertEqual(read.status_code,200,read.text)
        result=read.json()
        self.assertEqual(result['status'],'ready')
        self.assertEqual(result['evidence_sha256'],forecast['metadata']['portion_adjustment']['evidence_sha256'])
        self.assertEqual(result['data_hash'],forecast['metadata']['data_hash'])
        # The fixture's existing final date is retained and has stockout_flag=0.
        self.assertEqual([r['observations'] for r in result['cohorts']],[28,15,13,0])
        self.assertEqual(result['adjusted_target_portions'],result['baseline_target_portions']+3)
        self.assertEqual(self.get(c,identifier,meal_id='absent').json()['reason'],'meal_unverified')
        self.assertEqual(self.get(c,identifier,branch_id='foreign').status_code,403)
        self.assertEqual(self.get(c,identifier,delta=51).status_code,422)
        self.assertEqual(self.get(c,identifier,delta='1.2').status_code,422)
        self.assertEqual(self.get(c,identifier,overage_weight=3).json()['detail']['code'],'PORTION_WEIGHTS_INVALID')
        with self.factory.begin() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit)),audit_count)
            self.assertEqual(db.scalar(select(func.count()).select_from(Plan)),0)
            for row in db.scalars(select(Record).where(Record.organization_id=='A',Record.kind=='daily_sales')):
                row.data=dict(row.data,units_sold=0,stockout_flag=0)
        self.assertEqual(self.get(c,identifier).json(),result)
        self.assertEqual(self.get(self.client('B'),identifier).status_code,404)
        with self.factory.begin() as db:
            db.get(User,'A-user').role='warehouse'
        self.assertEqual(self.get(c,identifier).status_code,403)

    def test_legacy_corrupt_and_missing_evidence_are_unknown_without_zero_filled_aggregates(self):
        c,identifier=self.create()
        with self.factory.begin() as db:
            saved=db.get(Forecast,identifier)
            legacy=deepcopy(saved.result)
            del legacy['metadata']['portion_adjustment']
            db.add(Forecast(id='old',organization_id='A',branch_id='1',result=legacy))
            db.add(Forecast(id='missing',organization_id='A',branch_id='1',result=saved.result))
            evidence=db.get(ForecastPortionEvidence,identifier)
            corrupt=deepcopy(evidence.document)
            corrupt['meals']['1'][1][0][1]+=50
            evidence.document=corrupt
        for key, reason in (('old','evidence_missing'),('missing','evidence_invalid'),(identifier,'evidence_invalid')):
            response=self.get(c,key)
            self.assertEqual(response.status_code,200,response.text)
            report=response.json()
            self.assertEqual((report['status'],report['reason'],report['observations'],report['cohorts']),('unavailable',reason,None,[]))
            self.assertIsNone(report['baseline_target_portions'])

    def test_real_source_scope_stays_private_and_a_rotated_source_cannot_read_the_old_replay(self):
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy = 'real_only'
            db.add(OrganizationSource(organization_id='A',source_id='operator-fixture',mapping_version='v1',branch_id='1',
                                      authorization_reference='private-fixture-only',purpose='test_fixture',actor_id='A-user'))
            for row in db.scalars(select(Record).where(Record.organization_id=='A')):
                row.data=dict(row.data,data_origin='REAL')
            insert_rows(db,'A','daily_sales',[r | dict(data_origin='REAL',price_kzt='1200',available_portions=100,
                        stockout_flag=0,is_open=1,promo=0) for r in sales('1')[:-1]])
        c=self.client()
        post=c.post('/api/v1/forecasts',json={'branch_id':'1','origin':END.isoformat(),'model':'rolling_mean_28'})
        self.assertEqual(post.status_code,202,post.text)
        identifier=post.json()['run_id']
        self.assertTrue(run_once(self.factory,calculator=inline_calculation))
        response=self.get(c,identifier)
        self.assertEqual(response.status_code,200,response.text)
        view=response.json()
        self.assertEqual((view['status'],view['data_origin'],view['usage_mode']),('ready','REAL','TEST'))
        self.assertEqual(view['source']['mapping_version'],'v1')
        self.assertNotIn('private-fixture-only',response.text)
        self.assertNotIn('authorization_reference',response.text)
        with self.factory.begin() as db:
            db.get(OrganizationSource,'A').mapping_version='changed'
        refused=self.get(c,identifier)
        self.assertEqual((refused.status_code,refused.json()['detail']['code']),(409,'SOURCE_CONTEXT_CHANGED'))


class PortionEvidenceMigrationTests(unittest.TestCase):
    setUp=migration_fixture.StockMigrationTests.setUp

    def test_upgrade_creates_empty_evidence_and_preserves_existing_forecasts(self):
        legacy={'branch_id':'1','model':'seasonal_naive_7','predictions':[{'meal_id':'001','point_forecast':0}]}
        with patch.object(migrations,'VERSIONS',migrations.VERSIONS[:23]):
            migrate(self.engine)
        with self.engine.begin() as db:
            db.execute(Forecast.__table__.insert().values(id='old-scope',organization_id='A',branch_id='1',result=legacy))
        self.assertFalse(inspect(self.engine).has_table('forecast_portion_evidence'))
        self.assertEqual(migrate(self.engine),migrations.VERSIONS[23:])
        with self.engine.connect() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(ForecastPortionEvidence)),0)
            self.assertEqual(db.scalar(select(Forecast.result).where(Forecast.id=='old-scope')),legacy)
        self.assertEqual(migrate(self.engine),())
