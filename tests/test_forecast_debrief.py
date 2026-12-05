"""Human notes are scope-checked, versioned, and stay outside saved forecast/shift facts."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import unittest
import uuid

from sqlalchemy import func, select

from apps.api.data_policy import policy_context
from apps.api.db import Audit, DayClosure, Forecast, Idempotency, Organization
from apps.api.forecast_debrief import DebriefNote
from apps.api.forecast_review import review_period
import test_forecast_review as f


class ForecastDebriefTests(unittest.TestCase):
    setUp=f.ForecastReviewTests.setUp
    close=f.ForecastReviewTests.close
    http_client=f.ForecastReviewTests.http_client
    path='/api/v1/forecast-debrief'

    def forecast(self):
        row=f.ForecastReviewTests.forecast(self)
        row.result=row.result|dict(execution_context=row.result['execution_context']|dict(source=policy_context(self.db,'one')['source']))
        self.db.commit()

    def get(self,c,**changes):
        return c.get(self.path,params=dict(branch_id='1',meal_id='1',business_date=f.DAY)|changes)

    def post(self,c,doc,key=None,**changes):
        return c.post(self.path,headers={'Idempotency-Key':key or uuid.uuid4().hex},json=dict(branch_id='1',meal_id='1',
            business_date=f.DAY,classification='observation',category='sold_out',text='Queue at 13:30 near the till',
            expected_version=0,expected_evidence_fingerprint=doc['evidence_fingerprint'])|changes)

    def test_read_only_evidence_and_versions_do_not_change_metrics_or_data(self):
        self.forecast();self.close(stockout=True)
        manager=self.http_client();analyst=self.http_client('analyst')
        forecast_before=deepcopy(self.db.get(Forecast,'forecast').result)
        closure_before=deepcopy(self.db.get(DayClosure,('one','1',f.DAY)).lines)
        before=review_period(self.db,'one','1',1,f.date.fromisoformat(f.DAY));self.db.rollback()
        result=self.get(manager)
        self.assertEqual(result.status_code,200,result.text)
        doc=result.json()
        self.assertEqual((doc['can_record'],doc['notes'],doc['versions'],doc['previous']),(True,[],{},[]))
        self.assertEqual((doc['evidence']['actual_units'],doc['evidence']['forecast_point'],doc['evidence']['delta']),(12,10,-2))
        initial=self.post(manager,doc,'entry-first')
        self.assertEqual(initial.status_code,201,initial.text)
        self.assertEqual(self.post(manager,doc,'entry-first').json(),initial.json())
        self.assertEqual(self.post(manager,doc,'entry-first',text='Different source note').status_code,409)
        self.assertEqual(self.post(manager,doc).json()['detail']['code'],'DEBRIEF_VERSION_CONFLICT')
        self.assertEqual(self.post(manager,doc,expected_version=1).json()['detail']['code'],'DEBRIEF_REVISION_REASON')
        second=self.post(manager,doc,expected_version=1,revision_reason='Checked shift journal',text='Queue observed at 13:45')
        self.assertEqual(second.status_code,201,second.text)
        hypothesis=self.post(manager,doc,classification='hypothesis',category='event',text='A local event may have affected orders')
        self.assertEqual(hypothesis.status_code,201,hypothesis.text)
        read=self.get(analyst).json()
        self.assertEqual((read['can_record'],read['versions'],len(read['notes'])),(False,{'observation':2,'hypothesis':1},3))
        self.assertEqual([n['fact_state'] for n in read['notes']],['unchanged']*3)
        self.assertEqual(self.get(analyst,limit=1).json()['next_cursor'],1)
        self.assertEqual(self.get(analyst,limit=1,cursor=2).json()['notes'][0],initial.json()['note'])
        self.assertEqual(self.post(analyst,doc).status_code,403)
        self.assertEqual(self.get(self.http_client('warehouse')).status_code,403)
        self.assertEqual(self.get(manager,branch_id='other').status_code,403)
        self.assertEqual(self.get(manager,meal_id='2').json()['notes'],[])
        self.db.expire_all()
        self.assertEqual(self.db.get(Forecast,'forecast').result,forecast_before)
        self.assertEqual(self.db.get(DayClosure,('one','1',f.DAY)).lines,closure_before)
        self.assertEqual(review_period(self.db,'one','1',1,f.date.fromisoformat(f.DAY))['summary'],before['summary'])
        self.assertEqual(self.db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='forecast_debrief.recorded')),3)
        self.assertNotIn('private-test-reference',str(read))

    def test_missing_unclosed_not_offered_late_forecast_and_stale_body(self):
        c=self.http_client()
        no_fact=self.get(c).json()
        self.assertFalse(no_fact['can_record'])
        self.assertEqual(self.post(c,no_fact).json()['detail']['code'],'DEBRIEF_EVIDENCE_CHANGED')
        self.forecast();self.close(not_offered=('2',))
        doc=self.get(c).json()
        self.assertEqual(self.get(c,meal_id='2').json()['unavailable_reason'],'fact_unconfirmed')
        self.assertEqual(self.post(c,doc,expected_evidence_fingerprint='0'*64).status_code,409)
        for bad in [dict(category='model_cause'),dict(classification='verified_cause'),dict(recorded_at='2026-01-01'),
                    dict(text='  '),dict(text='line\nwith control'),dict(expected_version=True)]:
            with self.subTest(bad=bad):
                self.assertEqual(self.post(c,doc,**bad).status_code,422)
        self.assertEqual(self.post(c,doc,revision_reason='first entry').status_code,422)
        with self.sessions.begin() as db:
            forecast=db.get(Forecast,'forecast');forecast.created_at='2026-10-02T05:00:00+00:00'
        late=self.get(c).json()
        self.assertEqual((late['evidence']['forecast_kind'],late['unavailable_reason']),('historical','no_prior_forecast'))
        self.assertEqual(self.post(c,late).status_code,409)
        self.assertEqual(self.db.scalar(select(func.count()).select_from(DebriefNote)),0)

    def test_concurrent_revision_inserts_and_idempotent_replay(self):
        self.forecast();self.close()
        c=self.http_client();doc=self.get(c).json()
        with ThreadPoolExecutor(max_workers=2) as pool:
            pair=list(pool.map(lambda _:self.post(c,doc,'shared-commit'),range(2)))
        self.assertEqual([r.status_code for r in pair],[201,201])
        self.assertEqual(pair[0].json(),pair[1].json())
        with ThreadPoolExecutor(max_workers=2) as pool:
            pair=list(pool.map(lambda n:self.post(c,doc,expected_version=1,revision_reason='Verified clock',
                text='Source revision '+str(n)),range(2)))
        self.assertEqual(sorted(r.status_code for r in pair),[201,409])
        self.assertEqual(self.db.scalar(select(func.count()).select_from(DebriefNote)),2)
        self.assertEqual(self.db.scalar(select(func.count()).select_from(Idempotency)),2)

    def test_note_retains_recorded_stockout_after_reopen_and_count_only_correction(self):
        day = '2026-01-01'
        self.db.get(Organization, 'one').data_policy = 'synthetic_only'
        f.ForecastReviewTests.forecast(self, origin='SYNTHETIC', usage='DEMO', day=day)
        closure = self.close(stockout=True, origin='SYNTHETIC', day=day)
        def change_line(**fields):
            lines = deepcopy(closure.lines)
            lines[0].update(fields)
            closure.lines = lines
            self.db.commit()
        change_line(stockout_time='13:30', replenished_time='13:50', unserved_portions=0)
        client = self.http_client()
        view = self.get(client, business_date=day).json()
        observation = dict(unserved_portions=0, stockout_time='13:30', replenished_time='13:50',
                           recorded_interval_minutes=20)
        self.assertEqual(view['evidence']['stockout_observation'], observation)
        response = self.post(client, view, business_date=day)
        self.assertEqual(response.status_code, 201, response.text)
        frozen = response.json()['note']['evidence']
        closure.status = 'draft'
        closure.version += 1
        self.db.commit()
        opened = self.get(client, business_date=day).json()
        self.assertIsNone(opened['evidence']['stockout_observation'])
        self.assertEqual(opened['notes'][0]['fact_state'], 'unverified')
        closure.status = 'closed'
        closure.version += 1
        change_line(unserved_portions=None)
        corrected = self.get(client, business_date=day).json()
        self.assertEqual(corrected['evidence']['actual_units'], frozen['actual_units'])
        self.assertIsNone(corrected['evidence']['stockout_observation']['unserved_portions'])
        self.assertEqual(corrected['notes'][0]['evidence'], frozen)
        self.assertEqual(corrected['notes'][0]['fact_state'], 'changed')
        self.assertTrue(corrected['notes'][0]['closure_changed'])
        self.assertNotEqual(corrected['evidence_fingerprint'], view['evidence_fingerprint'])
        stale = self.post(client, view, business_date=day, expected_version=1, revision_reason='Count corrected')
        self.assertEqual(stale.json()['detail']['code'], 'DEBRIEF_EVIDENCE_CHANGED')

        # A note from before counts were captured retains only the old clocks.
        stored = self.db.get(DebriefNote, response.json()['note']['id'])
        stored.evidence = {k:v for k,v in frozen.items() if k != 'stockout_observation'}
        self.db.commit()
        change_line(unserved_portions=7)
        history = self.get(client, business_date=day).json()
        self.assertEqual(history['evidence']['stockout_observation']['unserved_portions'], 7)
        self.assertNotIn('stockout_observation', history['notes'][0]['evidence'])
        self.assertEqual(history['notes'][0]['fact_state'], 'unchanged')
