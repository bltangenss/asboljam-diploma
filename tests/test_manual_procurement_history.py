"""Finding a saved menu and its calculation attempts is always a read-only operation."""
from datetime import datetime, timedelta, timezone
from copy import deepcopy
import base64
import json
import unittest
from unittest.mock import patch

from sqlalchemy import event, func, select, update

from apps.api.db import Job, ManualProcurementBasis, OrganizationSource, Plan
from apps.api import manual_procurement_history as history
import test_manual_procurement as synthetic
import test_manual_procurement_http as first


class ManualMenuHistoryTests(unittest.TestCase):
    setUp = first.ManualProcurementHttpTests.setUp
    client = first.ManualProcurementHttpTests.client
    activation = first.ManualProcurementHttpTests.activation
    post_preview = first.ManualProcurementHttpTests.post_preview
    save = first.ManualProcurementHttpTests.save_basis
    enqueue = first.ManualProcurementHttpTests.enqueue
    calculate = first.ManualProcurementHttpTests.calculate
    decision = first.ManualProcurementHttpTests.decision
    route = '/api/v1/procurement/manual-bases'

    def menus(self, actor='Amanager', **query):
        return self.client(actor).get(self.route,params=dict(branch_id='001',target_date=self.today)|query)

    def activity(self, basis, actor='Amanager', **query):
        return self.client(actor).get(f'{self.route}/{basis}/activity',params=dict(branch_id='001')|query)

    def test_saved_menu_is_discoverable_with_no_calculation_or_action(self):
        basis=self.save(name='Первый обед',reason='Не выдавать текст частного основания')
        response=self.menus()
        self.assertEqual(response.status_code,200,response.text)
        self.assertNotIn('Не выдавать',response.text)
        self.assertNotIn('authorization_reference',response.text)
        self.assertNotIn('recipe_evidence',response.text)
        page=response.json();self.assertIsNone(page['next_cursor']);self.assertFalse(page['partial'])
        row=page['items'][0]
        self.assertEqual((row['id'],row['name'],row['meal_count'],row['total_portions']),(basis,'Первый обед',1,4))
        self.assertEqual(row['activity'],dict(queued=0,running=0,failed=0,ready=0,approved=0,rejected=0,unknown=0,complete=True))
        self.assertEqual(self.activity(basis).json()['items'],[])
        self.assertEqual(self.menus('Aanalyst').json()['items'][0]['id'],basis)
        self.assertEqual(self.menus('Awarehouse').status_code,403)
        self.assertEqual(self.activity(basis,'Awarehouse').status_code,403)
        self.assertEqual(self.menus(branch_id='002').status_code,403)
        self.assertEqual(self.activity(basis,'Bmanager').status_code,404)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Job)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Plan)),0)

    def test_current_and_historical_dates_same_branch_and_source_only(self):
        initial=self.save(); other_day=(self.day-timedelta(days=1)).isoformat()
        self.assertEqual(self.menus(target_date=other_day).json()['items'],[])
        self.assertEqual(self.menus(target_date=(self.day+timedelta(days=1)).isoformat()).status_code,422)
        future=self.day+timedelta(days=1)
        with patch.object(history,'business_clock',return_value=(datetime.now(timezone.utc),future)):
            self.assertEqual(self.menus().json()['items'][0]['id'],initial)
        with self.factory.begin() as db:
            db.get(OrganizationSource,'A').authorization_reference='replacement-private-source'
        new=self.menus()
        self.assertEqual(new.status_code,200,new.text);self.assertEqual(new.json()['items'],[])
        self.assertNotIn('First lunch',new.text);self.assertNotIn(initial,new.text)
        self.assertEqual(self.activity(initial).status_code,404)

    def test_three_distinct_budgets_are_separate_and_cannot_be_started_by_reading(self):
        basis=self.save()
        plan=self.calculate(basis)
        decision=self.decision(plan);self.assertEqual(decision.status_code,200,decision.text)
        second=self.calculate(basis,key='another-budget',budget='101')
        third=self.enqueue(basis,key='third-budget',budget='0').json()['run_id']
        first_page=self.activity(basis,limit=2).json()
        tail=self.activity(basis,limit=2,cursor=first_page['next_cursor']).json()
        attempts=first_page['items']+tail['items']
        self.assertEqual([(row['run_id'],row['status'],row['plan_id'],row['budget']) for row in attempts],
                         [(third,'queued',None,'0.00'),(second['id'],'ready',second['id'],'101.00'),(plan['id'],'approved',plan['id'],'100.00')])
        self.assertEqual([r['plan_version'] for r in attempts],[None,1,2])
        self.assertEqual(first_page['unknown_count'],0);self.assertIsNone(tail['next_cursor'])
        summary=self.menus().json()['items'][0]['activity']
        self.assertEqual(summary,dict(queued=1,running=0,failed=0,ready=1,approved=1,rejected=0,unknown=0,complete=True))
        reject=self.decision(second,action='reject',key='reject-other-budget')
        self.assertEqual(reject.status_code,200,reject.text)
        with self.factory.begin() as db:
            db.get(Job,third).status='running'
        counts=self.menus().json()['items'][0]['activity']
        self.assertEqual((counts['running'],counts['rejected'],counts['ready']),(1,1,0))
        # An operational failure before publication is still a visible attempt.
        with self.factory.begin() as db:
            db.get(Job,third).status='failed'
        self.assertEqual(self.menus().json()['items'][0]['activity']['failed'],1)
        self.assertEqual(self.activity(basis).json()['items'][0]['status'],'failed')
        # An incomplete successful publication must never acquire a copyable plan link.
        with self.factory.begin() as db:
            db.get(Job,third).status='succeeded'
        suspect=self.activity(basis).json()
        self.assertTrue(suspect['partial']);self.assertEqual(suspect['unknown_count'],1)
        self.assertNotIn(third,json.dumps(suspect['items']))
        self.assertEqual(self.menus().json()['items'][0]['activity']['unknown'],1)

    def test_plan_evidence_members_may_reorder_but_may_not_change(self):
        basis=self.save()
        plan=self.calculate(basis)
        with self.factory.begin() as db:
            stored=db.get(Plan,plan['id'])
            canonical=deepcopy(stored.result)
            stored.result=json.loads(json.dumps(canonical,sort_keys=True))
        self.assertEqual(self.activity(basis).json()['items'][0]['plan_id'],plan['id'])
        for location,field,value in [('manual_basis_evidence','reason','Unverified private reason'),
                ('execution_context','branch_id','wrong'),(None,'budget','101')]:
            with self.subTest(location=location,field=field):
                with self.factory.begin() as db:
                    changed=deepcopy(canonical)
                    (changed[location] if location else changed)[field]=value
                    db.get(Plan,plan['id']).result=changed
                response=self.activity(basis)
                self.assertEqual(response.status_code,200,response.text)
                body=response.json()
                self.assertEqual((body['items'],body['partial'],body['unknown_count']),([],True,1))
                self.assertNotIn('Unverified private reason',response.text)
                self.assertNotIn(plan['id'],response.text)

    def test_cursor_scope_amount_caps_and_tied_creation_times(self):
        # Fix both timestamps in all immutable documents, not just their DB sort columns.
        stamp=datetime.now(timezone.utc)
        with patch('apps.api.manual_procurement.business_clock',return_value=(stamp,self.day)):
            ids=[self.save(name='Меню '+str(i)) for i in range(3)]
        first_page=self.menus(limit=1).json()
        newest=sorted(ids,reverse=True)
        self.assertEqual(first_page['items'][0]['id'],newest[0])
        cursor=first_page['next_cursor']
        second_page=self.menus(limit=1,cursor=cursor).json()
        self.assertEqual(second_page['items'][0]['id'],newest[1])
        self.assertEqual(self.menus(limit=1,cursor=second_page['next_cursor']).json()['items'][0]['id'],newest[2])
        self.assertEqual(self.menus(target_date=(self.day-timedelta(days=1)).isoformat(),cursor=cursor).status_code,422)
        self.assertEqual(self.activity(ids[0],cursor=cursor).status_code,422)
        self.assertEqual(self.menus(cursor='broken!!!').status_code,422)
        marker=json.loads(base64.urlsafe_b64decode(cursor+'='*(-len(cursor)%4)))
        marker[1]=newest[2]
        forged=base64.urlsafe_b64encode(json.dumps(marker,separators=(',',':')).encode()).decode().rstrip('=')
        self.assertEqual(self.menus(cursor=forged).status_code,422)
        with patch.object(history,'MAX_DOCUMENT_BYTES',8):
            short=self.menus(limit=1).json()
            self.assertTrue(short['partial']);self.assertEqual(short['items'],[]);self.assertTrue(short['next_cursor'])
            self.assertEqual(self.activity(ids[0]).json()['detail']['code'],'MANUAL_HISTORY_LIMIT')
        with self.factory.begin() as db:
            db.execute(update(ManualProcurementBasis).where(ManualProcurementBasis.id==newest[1]).values(document_sha256='f'*64))
        unverified=self.menus().json()
        self.assertTrue(unverified['partial']);self.assertEqual(len(unverified['items']),2)
        self.assertNotIn(newest[1],json.dumps(unverified['items']))

    def test_bounded_grouped_queries_never_load_job_snapshots(self):
        basis=self.save();self.enqueue(basis,key='first-variant');self.enqueue(basis,key='second-variant',budget='200')
        for index in range(3):self.save(name='Соседнее меню '+str(index))
        statements=[]
        def record(_conn,_cursor,sql,_params,_execution,_many):
            statements.append(sql.lower())
        event.listen(self.factory.kw['bind'],'before_cursor_execute',record)
        try:
            with patch.object(history,'SUMMARY_LIMIT',1):
                page=self.menus().json()
                summary=next(r['activity'] for r in page['items'] if r['id']==basis)
                self.assertFalse(summary['complete']);self.assertEqual(summary['queued'],1)
            statements_with_history=[sql for sql in statements if 'from manual_procurement_bases' in sql or 'menu_runs as' in sql]
            self.assertEqual(len(statements_with_history),3,statements_with_history)
            self.assertFalse(any('jobs.snapshot' in sql for sql in statements))
            self.assertFalse(any('recipe_activations' in sql for sql in statements))
        finally:
            event.remove(self.factory.kw['bind'],'before_cursor_execute',record)


class SyntheticMenuHistoryTests(unittest.TestCase):
    setUpClass=classmethod(synthetic.ManualProcurementBasisTests.setUpClass.__func__)
    setUp=synthetic.ManualProcurementBasisTests.setUp
    client=synthetic.ManualProcurementBasisTests.client
    preview=synthetic.ManualProcurementBasisTests.preview
    persist=synthetic.ManualProcurementBasisTests.persist

    def test_demo_history_uses_its_fixed_operational_day(self):
        synthetic.activate_manual_recipe(self.factory)
        saved=self.persist()
        self.assertEqual(saved.status_code,201,saved.text)
        route='/api/v1/procurement/manual-bases'
        query=dict(branch_id='1',target_date='2026-01-01')
        page=self.actor.get(route,params=query)
        self.assertEqual(page.status_code,200,page.text)
        self.assertEqual(page.json()['items'][0]['id'],saved.json()['id'])
        self.assertEqual(page.json()['public_context']['data_origin'],'SYNTHETIC')
        self.assertIsNone(page.json()['public_context']['source'])
        wrong=self.actor.get(route,params=query|{'target_date':'2025-12-31'})
        self.assertEqual(wrong.status_code,422,wrong.text)
        self.assertEqual(wrong.json()['detail']['code'],'MANUAL_HISTORY_DAY')
