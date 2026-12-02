"""Physical tills use only separately attested cash components, scoped to one branch and day."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import func, select

from apps.api.cash_drawer import CashDrawerRevision
from apps.api.db import Audit, CashDayRevision, DayClosure, OrganizationSource, Record, User
import test_cash_day as cash


class CashDrawerTests(TestCase):
    setUpClass=classmethod(cash.CashDayTests.setUpClass.__func__)
    setUp=cash.CashDayTests.setUp
    client=cash.CashDayTests.client
    real=cash.CashDayTests.real
    day='2026-01-01'
    path='/api/v1/cash-drawer-day'

    def get(self,client,**fields):
        return client.get(self.path,params={'branch_id':'1','business_date':self.day,'include_history':True}|fields)

    def body(self,doc,**fields):
        return dict(branch_id='1',business_date=self.day,scope='all_branch_till_drawers',currency='KZT',
                    expected_version=doc['version'],expected_scope_token=doc['scope_token'],
                    opening={'amount_kzt':'10000','reference':'OPEN-1'},
                    cash_tender={'source_kind':'cash_tender_report','reference':'CASH-1','sales_before_refunds_kzt':'5300','refunds_kzt':'200'},
                    movements={'reference':'JOURNAL-1','paid_in_kzt':'1000','paid_out_excluding_collection_kzt':'500','collected_kzt':'4000'},
                    counted={'amount_kzt':'11550','reference':'COUNT-1'})|fields

    def command(self,c,body,key=None,suffix=''):
        return c.post(self.path+suffix,json=body,headers={'Idempotency-Key':key or uuid4().hex})

    def test_explicit_counts_independent_of_all_tender_report_and_other_books(self):
        c=self.client()
        all_tender=c.post('/api/v1/cash-day',headers={'Idempotency-Key':'separate-cash-day'},json=cash.CashDayTests.body(self,sales_amount_kzt='85000'))
        self.assertEqual(all_tender.status_code,200,all_tender.text)
        with self.factory() as db:
            before=db.scalar(select(func.count()).select_from(Record))
        new=self.get(c).json()
        self.assertEqual((new['status'],new['version'],new['report'],new['history']),('missing',0,None,[]))
        response=self.command(c,self.body(new))
        self.assertEqual(response.status_code,200,response.text)
        data=response.json()
        self.assertEqual((data['status'],data['scope'],data['data_origin']),('reconciled','all_branch_till_drawers','SYNTHETIC'))
        self.assertEqual((data['report']['expected_kzt'],data['report']['difference_kzt'],data['report']['missing_fields']),('11600.00','-50.00',[]))
        self.assertEqual(data['report']['cash_tender']['sales_before_refunds_kzt'],'5300.00')
        by_day=self.get(c).json()
        self.assertEqual(by_day['history'][0]['report'],data['report'])
        self.assertEqual(c.get('/api/v1/cash-day',params={'branch_id':'1','business_date':self.day}).json()['report'],all_tender.json()['report'])
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Record)),before)
            self.assertEqual(db.scalar(select(func.count()).select_from(DayClosure)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDayRevision)),1)

    def test_unknown_zero_cents_and_signed_result(self):
        c=self.client()
        doc=self.get(c).json()
        fields=dict(opening=None,cash_tender=None,movements=None,counted={'amount_kzt':'0','reference':'COUNT-1'})
        row=self.command(c,self.body(doc,**fields)).json()
        report=row['report']
        self.assertEqual((row['status'],report['counted']['amount_kzt'],report['expected_kzt'],report['difference_kzt']),
                         ('incomplete','0.00',None,None))
        self.assertEqual(len(report['missing_fields']),6)
        fields={'opening':{'amount_kzt':'0','reference':'O'},'counted':None,
                'cash_tender':{'source_kind':'cash_register_journal','reference':'T','sales_before_refunds_kzt':'0','refunds_kzt':'999999999999.99'},
                'movements':{'reference':'M','paid_in_kzt':'0.01','paid_out_excluding_collection_kzt':'0.02','collected_kzt':'0'}}
        next_row=self.command(c,self.body(row,reason='Reviewed the cash-only totals',**fields)).json()
        self.assertEqual((next_row['status'],next_row['report']['expected_kzt'],next_row['report']['difference_kzt'],next_row['report']['missing_fields']),
                         ('incomplete','-1000000000000.00',None,['counted_kzt']))
        fields['counted']={'amount_kzt':'999999999999.99','reference':'COUNT-2'}
        final=self.command(c,self.body(next_row,reason='Physical count received',**fields)).json()
        self.assertEqual((final['status'],final['report']['difference_kzt']),('reconciled','1999999999999.99'))

    def test_boundaries_reject_net_all_payment_sources_invalid_amounts_with_no_record(self):
        c=self.client();doc=self.get(c).json()
        original=self.body(doc)
        variants=[dict(opening=None,cash_tender=None,movements=None,counted=None),
                  dict(movements=dict(reference='J',paid_in_kzt=None,paid_out_excluding_collection_kzt=None,collected_kzt=None)),
                  dict(cash_tender=original['cash_tender']|{'source_kind':'all_payment_z_report'}),
                  dict(cash_tender=original['cash_tender']|{'net_sales_kzt':'100'}),
                  dict(movements=original['movements']|{'market_purchases_kzt':'60'}),
                  dict(scope='one_drawer'),dict(currency='USD'),dict(expected_kzt='100'),dict(opening={'amount_kzt':'10','reference':'  '})]
        for value in ('','1,00','1e3','-1','0.001','1000000000000',False,0,3.5):
            variants.append(dict(opening={'reference':'OPEN','amount_kzt':value}))
        for changes in variants:
            with self.subTest(changes=changes):
                self.assertEqual(self.command(c,original|changes).status_code,422)
        self.assertEqual(self.get(c,business_date='2025-12-31').status_code,422)
        self.assertEqual(self.get(c,business_date='2026-02-30').status_code,422)
        self.assertEqual(self.get(c).json()['version'],0)

    def test_replay_revision_void_restore_race_and_audit(self):
        c=self.client();doc=self.get(c).json();body=self.body(doc)
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses=list(pool.map(lambda actor:self.command(actor,body),[c,self.client()]))
        self.assertEqual(sorted(r.status_code for r in responses),[200,409])
        first=next(r.json() for r in responses if r.status_code==200)
        self.assertEqual(self.command(c,self.body(first)).status_code,422)
        correction=self.body(first,counted={'reference':'Verified','amount_kzt':'11600'},reason='Recounted all drawers')
        second=self.command(c,correction,'correction-key').json()
        self.assertEqual((second['version'],second['report']['difference_kzt']),(2,'0.00'))
        self.assertEqual(self.command(c,correction,'correction-key').json(),second)
        self.assertEqual(self.command(c,correction|{'reason':'A different request'},'correction-key').status_code,409)
        void={k:correction[k] for k in ('branch_id','business_date','expected_scope_token')}|dict(expected_version=2,reason='Incorrect drawer scope')
        third=self.command(c,void,'void-key','/void').json()
        self.assertEqual((third['status'],third['report']),('voided',None))
        self.assertEqual(self.command(c,void,'void-key','/void').json(),third)
        self.assertEqual(self.command(c,void|{'expected_version':3},suffix='/void').status_code,409)
        fourth=self.command(c,self.body(third,reason='Scope and original count checked')).json()
        self.assertEqual((fourth['version'],fourth['archive_id']),(4,first['archive_id']))
        self.assertEqual([r['status'] for r in self.get(c).json()['history']],['reconciled','voided','reconciled','reconciled'])
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action.like('cash_drawer.%'))),4)

    def test_concurrent_same_command_returns_one_receipt_without_extra_audit(self):
        a,b=self.client(),self.client()
        body=self.body(self.get(a).json())
        with ThreadPoolExecutor(max_workers=2) as pool:
            left,right=pool.map(lambda client:self.command(client,body,'one-signed-command'),[a,b])
        self.assertEqual((left.status_code,right.status_code),(200,200))
        self.assertEqual(left.json(),right.json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDrawerRevision)),1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='cash_drawer.recorded')),1)

    def test_real_mapping_change_and_source_archive_permissions(self):
        self.real();c=self.client();other=self.client('B')
        with patch('apps.api.cash_day.business_clock',return_value=(None,date.fromisoformat(self.day))):
            doc=self.get(c).json()
            self.assertEqual((doc['data_origin'],doc['usage_mode'],doc['source']['mapping_version']),('REAL','TEST','v1'))
            first=self.command(c,self.body(doc),'source-v1').json()
            self.assertEqual(self.get(c,business_date='2026-01-02').status_code,422)
            with self.factory.begin() as db:
                db.get(OrganizationSource,'A').mapping_version='v2'
            second=self.get(c).json()
            self.assertEqual((second['version'],second['report'],second['history']),(0,None,[]))
            self.assertNotEqual(second['scope_token'],first['scope_token'])
            self.assertEqual(self.command(c,self.body(doc),'source-v1').json()['detail']['code'],'DRAWER_SOURCE_CHANGED')
            archived=self.get(c,archive_id=first['archive_id']).json()
            self.assertEqual((archived['current_source'],archived['write_allowed'],archived['scope_token']),(False,False,None))
            self.assertEqual(archived['report'],first['report'])
            self.assertEqual(archived['source'],first['source'])
            self.assertEqual(second['archived_sources'][0]['archive_id'],first['archive_id'])
            self.assertEqual(self.get(other,archive_id=first['archive_id']).status_code,404)
            refreshed=self.command(c,self.body(second)).json()
            self.assertNotEqual(refreshed['archive_id'],first['archive_id'])
            self.assertEqual(refreshed['version'],1)
            self.assertNotIn('private-attestation',str([doc,second,archived,refreshed]))
            self.assertEqual(self.get(c,branch_id='2').status_code,403)
            with self.factory.begin() as db:db.get(User,'A-user').role='analyst'
            reader=self.get(c).json()
            self.assertEqual((reader['write_allowed'],reader['scope_token'],reader['version']),(False,None,1))
            self.assertEqual(self.command(c,self.body(refreshed,reason='Attempt by analyst')).status_code,403)
            with self.factory.begin() as db:db.get(User,'A-user').role='warehouse'
            self.assertEqual(self.get(c,archive_id=first['archive_id']).status_code,403)
