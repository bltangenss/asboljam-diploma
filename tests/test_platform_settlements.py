"""A provider statement is observed settlement evidence, independent of till sales."""
from concurrent.futures import ThreadPoolExecutor
import unittest
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from apps.api.db import Audit, CashDayRevision, Idempotency, Organization, OrganizationSource, Record, User
from apps.api.platform_settlements import PlatformSettlementRevision as Revision
import test_import_lineage as fixture


class PlatformSettlementTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp = fixture.ImportLineageTests.setUp
    client = fixture.ImportLineageTests.client
    path = '/api/v1/platform-settlements'

    def body(self, **changes):
        return dict(branch_id='1',expected_version=0,channel_code='Platform_A',report_reference='REPORT-24',
                    period_start='2025-12-25',period_end='2026-01-01',currency='KZT',complete=True,
                    sales_after_discounts_kzt='750.25',refunds_kzt='100.15',commission_kzt='80.20',
                    other_withholdings_kzt='30.05',compensation_kzt='10.15',
                    bank_match='unmatched',bank_transfers=[]) | changes

    def transfer(self, amount='550.00', ref='BANK-884', date='2026-01-01'):
        return dict(amount_kzt=amount, bank_reference=ref, transfer_date=date)

    def post(self, c, key=None, **changes):
        return c.post(self.path, json=self.body(**changes), headers={'Idempotency-Key':key or uuid4().hex})

    def report(self, c, **changes):
        reply = self.post(c, **changes)
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()

    def void(self, c, doc, key=None):
        return c.post(f"{self.path}/{doc['id']}/void",json=dict(branch_id=doc['branch_id'],expected_version=doc['version'],
            reason='Wrong report was registered'),headers={'Idempotency-Key':key or uuid4().hex})

    def listed(self, c, **changes):
        return c.get(self.path,params=dict(branch_id='1',date_from='2025-12-01',date_to='2026-01-01') | changes)

    def view(self, c, doc, **changes):
        return c.get(self.path+'/'+doc['id'],params=dict(branch_id='1',include_history=True) | changes)

    def test_hand_reconciliation_zero_negative_and_no_implicit_transfer_or_sales(self):
        c = self.client()
        self.assertEqual(self.listed(c).json()['items'],[])
        with self.factory() as db:
            baseline = db.scalar(select(func.count()).select_from(Record))
        first=self.report(c)
        values=first['report']
        # 750.25 after discounts – 100.15 refund – 80.20 commission – 30.05 other + 10.15 compensation.
        self.assertEqual(values['expected_payout_kzt'],'550.00')
        self.assertEqual((values['match_status'],values['actual_transfer_kzt'],values['discrepancy_kzt']),('awaiting_transfer',None,None))
        second=self.report(c,expected_version=1,correction_reason='Confirmed full bank statement',bank_match='exclusive_complete',
                           bank_transfers=[self.transfer('600','credit-1'),self.transfer('-50','debit-2')])
        values=second['report']
        self.assertEqual((values['actual_transfer_kzt'],values['discrepancy_kzt'],values['match_status']),('550.00','0.00','matched'))
        self.assertEqual(values['bank_transfers'][1]['amount_kzt'],'-50.00')
        zero=self.report(c,report_reference='zero',bank_match='exclusive_complete',bank_transfers=[self.transfer('0','bank-zero')])
        self.assertEqual((zero['report']['actual_transfer_kzt'],zero['report']['discrepancy_kzt']),('0.00','-550.00'))
        debit=self.report(c,report_reference='debit',sales_after_discounts_kzt='0',refunds_kzt='15',commission_kzt='1',
            other_withholdings_kzt='2',compensation_kzt='3',bank_match='exclusive_complete',bank_transfers=[self.transfer('-17.01','bank-debit')])
        self.assertEqual((debit['report']['expected_payout_kzt'],debit['report']['discrepancy_kzt'],debit['report']['match_status']),
                         ('-15.00','-2.01','difference'))
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Record)),baseline)
            self.assertEqual(db.scalar(select(func.count()).select_from(CashDayRevision)),0)

    def test_report_identity_history_transfer_rotation_void_retry_and_restore(self):
        c = self.client()
        bank=dict(bank_match='exclusive_complete',bank_transfers=[self.transfer()])
        original = self.report(c,key='same-statement',**bank)
        self.assertEqual(self.post(c,key='same-statement',**bank).json(),original)
        duplicate=self.post(c,channel_code='PLATFORM_A',report_reference='  report-24  ')
        self.assertEqual(duplicate.json()['detail']['code'],'SETTLEMENT_VERSION_CONFLICT')
        self.assertEqual(self.post(c,key='same-statement',compensation_kzt='9').status_code,409)
        clashing=dict(bank_match='exclusive_complete',bank_transfers=[self.transfer(ref='bank-884')])
        for scope in ({'report_reference':'different-report'},{'channel_code':'other'}):
            result=self.post(c,**scope,**clashing)
            self.assertEqual(result.json()['detail']['code'],'SETTLEMENT_TRANSFER_ALREADY_USED')
        changed=self.report(c,expected_version=1,correction_reason='Correction entered by manager',bank_match='exclusive_complete',
                            bank_transfers=[self.transfer('551.25','ANOTHER')])
        second=self.report(c,channel_code='other',**clashing)
        self.assertEqual(self.void(c,original).status_code,409)
        voided=self.void(c,second,key='void-platform')
        self.assertEqual(voided.status_code,200,voided.text)
        self.assertEqual((voided.json()['status'],voided.json()['report']),('voided',None))
        self.assertEqual(self.void(c,second,key='void-platform').json(),voided.json())
        self.assertEqual(self.post(c,key='same-statement',**bank).json(),original)
        revived=self.report(c,channel_code='other',expected_version=2,correction_reason='Restored confirmed statement',**bank)
        self.assertEqual(revived['id'],second['id'])
        history=self.view(c,second).json()['history']
        self.assertEqual([r['status'] for r in history],['reported','voided','reported'])
        self.assertEqual(self.view(c,original).json()['report']['discrepancy_kzt'],'1.25')
        self.assertEqual(changed['channel_code'],'PLATFORM_A')
        self.assertEqual(self.listed(c,limit=1).json()['total'],2)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Revision)),5)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action.like('platform_settlement.%'))),5)

    def test_concurrent_distinct_managers_cannot_claim_shared_bank_reference_for_two_reports(self):
        c=self.client()
        with self.factory.begin() as db:
            db.add(User(id='A-manager-two',organization_id='A',email='second@example.invalid',role='manager',branch_ids=['1'],
                        password_hash=db.get(User,'A-user').password_hash))
        c2=TestClient(self.app)
        self.addCleanup(c2.close)
        login=c2.post('/api/v1/session/login',json=dict(email='second@example.invalid',password=fixture.PASSWORD),headers=fixture.ORIGIN)
        self.assertEqual(login.status_code,200,login.text)
        c2.headers.update(fixture.ORIGIN | {'X-CSRF-Token':login.json()['csrf_token']})
        clients=[c,c2]
        def issue(i):
            return self.post(clients[i],report_reference='R-'+str(i),bank_match='exclusive_complete',bank_transfers=[self.transfer()])
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(issue,range(2)))
        self.assertEqual(sorted(r.status_code for r in results),[200,409])
        self.assertEqual(next(r for r in results if r.status_code==409).json()['detail']['code'],'SETTLEMENT_TRANSFER_ALREADY_USED')

    def test_tenant_branch_roles_csrf_and_real_period_latest_version(self):
        c=self.client()
        org_b=self.client('B')
        with self.factory.begin() as db:
            db.get(User,'A-user').branch_ids=['1','2']
        bank=dict(bank_match='exclusive_complete',bank_transfers=[self.transfer()])
        original=self.report(c,**bank)
        self.assertEqual(self.view(org_b,original).status_code,404)
        self.assertNotEqual(self.report(org_b,**bank)['id'],original['id'])
        self.assertNotEqual(self.report(c,branch_id='2',**bank)['id'],original['id'])
        self.assertEqual(self.view(c,original,branch_id='2').status_code,404)
        self.assertEqual(c.post(self.path,json=self.body(),headers={'X-CSRF-Token':'bad','Idempotency-Key':'csrf-key-1'}).status_code,403)
        with self.factory.begin() as db:
            db.get(User,'A-user').role='analyst'
        self.assertFalse(self.listed(c).json()['write_allowed'])
        self.assertEqual(self.view(c,original).status_code,200)
        self.assertEqual(self.post(c).status_code,403)
        self.assertEqual(self.void(c,original).status_code,403)
        with self.factory.begin() as db:
            db.get(User,'A-user').role='warehouse'
        self.assertEqual(self.listed(c).status_code,403)
        self.assertEqual(self.view(c,original).status_code,403)
        with self.factory.begin() as db:
            db.get(Organization,'B').data_policy='real_only'
            db.add(OrganizationSource(organization_id='B',source_id='settle-test',mapping_version='v1',branch_id='1',
                authorization_reference='private-source-reference',purpose='test_fixture',actor_id='B-user'))
        self.assertEqual(self.listed(org_b).json()['detail']['code'],'SETTLEMENT_SOURCE_CHANGED')
        real = self.report(org_b,report_reference='newreal',period_start='2025-08-04',period_end='2025-08-11')
        self.assertEqual((real['data_origin'],real['usage_mode']),('REAL','TEST'))
        self.report(org_b,report_reference='newreal',period_start='2025-09-01',period_end='2025-09-07',
                    expected_version=1,correction_reason='Initially entered wrong report dates')
        self.assertEqual(self.listed(org_b,date_from='2025-08-01',date_to='2025-08-31').json()['items'],[])
        report=self.listed(org_b,date_from='2025-09-01',date_to='2025-09-10')
        self.assertEqual(report.json()['items'][0]['id'],real['id'])
        self.assertNotIn('private-source-reference',report.text)

    def test_reject_nonexclusive_partial_duplicate_future_or_nonmonetary_inputs(self):
        c=self.client()
        t=self.transfer()
        for values in ({'complete':False},{'complete':1},{'bank_match':'unmatched','bank_transfers':[t]},
            {'bank_match':'exclusive_complete','bank_transfers':[]},
            {'bank_match':'exclusive_complete','bank_transfers':[t,t | {'bank_reference':' bank-884 '}]},
            {'bank_match':'exclusive_complete','bank_transfers':[t | {'transfer_date':'2026-01-02'}]},
            {'bank_match':'exclusive_complete','bank_transfers':[t | {'amount_kzt':'1.001'}]},
            {'bank_match':'exclusive_complete','bank_transfers':[t | {'bank_reference':'a\nb'}]},
            {'period_start':'2026-01-02'}, {'period_end':'2025-12-31'}, {'currency':'USD'}, {'commission_kzt':'-3'},
            {'refunds_kzt':2}, {'sales_after_discounts_kzt':'1e3'}, {'card_number':'sensitive-test-field'}):
            with self.subTest(values=values):
                response=self.post(c,**values)
                self.assertEqual(response.status_code,422,response.text)
                self.assertNotIn('sensitive-test-field',response.text)
        self.assertEqual(self.listed(c).json()['items'],[])
        self.assertEqual(self.listed(c,date_from='2024-12-01').status_code,422)
        self.assertEqual(self.listed(c,date_to='2026-01-02').status_code,422)

    def test_failed_audit_rolls_back_report_claim_and_idempotency_key(self):
        c=self.client()
        postgres=self.app.state.engine.dialect.name=='postgresql'
        with self.factory.begin() as db:
            if postgres:
                db.execute(text("""CREATE FUNCTION settlement_abort() RETURNS trigger LANGUAGE plpgsql AS
                    $$ BEGIN RAISE EXCEPTION 'fixture failure' USING ERRCODE='23514'; END $$"""))
                db.execute(text("""CREATE TRIGGER settlement_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW
                    WHEN (NEW.action='platform_settlement.reported') EXECUTE FUNCTION settlement_abort()"""))
            else:
                db.execute(text("""CREATE TRIGGER settlement_audit_failure BEFORE INSERT ON audit_events
                    WHEN NEW.action='platform_settlement.reported' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"""))
        body=dict(key='same-bank-attempt',bank_match='exclusive_complete',bank_transfers=[self.transfer()])
        self.assertEqual(self.post(c,**body).status_code,409)
        with self.factory.begin() as db:
            for model in (Revision,Idempotency):
                self.assertEqual(db.scalar(select(func.count()).select_from(model)),0)
            db.execute(text('DROP TRIGGER settlement_audit_failure ON audit_events' if postgres else 'DROP TRIGGER settlement_audit_failure'))
        self.assertEqual(self.post(c,**body).status_code,200)
