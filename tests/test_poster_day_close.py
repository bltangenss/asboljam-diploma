"""Read-only provider fixture. No request leaves the test process."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import date
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

from sqlalchemy import func, select

from apps.api.db import Audit, DayClosure, Organization, Record
from apps.api.day_close import DayCloseError
from apps.api.poster_products import read_products
from scripts.pilot_fixture import BRANCH, SOURCE
import test_day_finalization as fixture


def product(pid='12', modifier='0', count='12.0000', **fields):
    return dict(product_id=pid,modification_id=modifier,count=count,weight_flag='0',unit='p',**fields)


class PosterDayTests(unittest.TestCase):
    setUpClass=classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    login=fixture.DayFinalizationTests.login
    call=fixture.DayFinalizationTests.command

    def setUp(self):
        fixture.DayFinalizationTests.setUp(self)
        folder=tempfile.TemporaryDirectory(dir='.cache',prefix='poster-map-')
        self.addCleanup(folder.cleanup)
        self.config=Path(folder.name)/'binding.json'
        self.binding=dict(organization_id='fixture',branch_id=BRANCH,timezone='Asia/Qyzylorda',usage_mode='TEST',
            **SOURCE,spot_id='4',products=[dict(product_id='12',modification_id=m,meal_id='test-meal') for m in ('0','2')]
                +[dict(product_id='40',modification_id='0',ignore=True)])
        self.config.write_text(json.dumps(self.binding))
        env=patch.dict(os.environ,ASBOLJAM_POSTER_BINDING_FILE=str(self.config),ASBOLJAM_POSTER_READ_TOKEN='test-only-placeholder')
        env.start();self.addCleanup(env.stop)
        self.vendor=[product(),product(modifier='2',count='3.00'),product(pid='40')]
        self.fetches=[]
        def read(token,spot,day):
            self.assertEqual((token,spot,day),('test-only-placeholder','4',date.fromisoformat(fixture.DAY)))
            self.fetches.append(spot)
            return deepcopy(self.vendor)
        self.app.state.poster_products_reader=read
        self.day=dict(branch_id=BRANCH,business_date=fixture.DAY,expected_version=0)

    def preview(self,**changes):
        return self.call('/poster/preview',self.day|changes)

    def apply(self,report,key='same-receipt',**changes):
        return self.call('/poster/apply',dict(**self.day,proposal_sha256=report['proposal_sha256'],
            acknowledge_report_scope=True,acknowledge_draft_only=True)|changes,key=key)

    def test_prefill_never_invents_price_stock_or_zero_for_missing_dish(self):
        from apps.api.importing import insert_rows
        with self.factory() as db:
            insert_rows(db,'fixture','meals',[dict(meal_id='unsold-or-absent',meal_name='Unknown',base_price_kzt='100',data_origin='REAL')])
            db.commit()
            before=db.scalar(select(func.count()).select_from(Record))
        status=self.client.get('/api/v1/day-close/poster/status',params={'branch_id':BRANCH}).json()
        self.assertEqual(status,{'branch_id':BRANCH,'enabled':True});self.assertFalse(self.fetches)
        response=self.preview();self.assertEqual(response.status_code,200,response.text);report=response.json()
        self.assertTrue(report['can_apply']);self.assertEqual(report['poster']['ignored_rows'],1)
        self.assertEqual(report['preview'][0]['units_sold'],15)
        self.assertIsNone(report['preview'][0]['price_kzt'])
        with self.factory() as db:self.assertEqual(db.scalar(select(func.count()).select_from(DayClosure)),0)
        result=self.apply(report);self.assertEqual(result.status_code,200,result.text);saved=result.json()
        self.assertEqual(saved['transfer']['provider'],'poster')
        self.assertEqual((saved['version'],saved['status'],saved['is_open']),(1,'draft',None))
        rows={r['meal_id']:r['entry'] for r in saved['meals']}
        self.assertIsNone(rows['unsold-or-absent']);self.assertEqual(rows['test-meal']['units_sold'],15)
        for key in ('state','price_kzt','available_portions','stockout_flag','promo'):
            self.assertIsNone(rows['test-meal'][key])
        self.assertEqual(self.apply(report).json(),saved);self.assertEqual(len(self.fetches),2)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Record)),before)
            events=db.scalars(select(Audit).where(Audit.action=='day_close.poster_sales_prefilled')).all()
            self.assertEqual(len(events),1);self.assertEqual(events[0].details['spot_id'],'4')
            self.assertNotIn('test-only-placeholder',json.dumps(events[0].details)+response.text+result.text)

    def test_unmapped_fractional_weight_duplicate_and_missing_vendor_rows_block(self):
        for vendor in ([product(pid='999')],[product(count='0.5')], [product()|{'weight_flag':'1'}],
                       [product()|{'unit':'kg'}],[product(),product()],[],[product(pid='40')],[product()]):
            with self.subTest(vendor=vendor):
                self.vendor=vendor
                response=self.preview();self.assertEqual(response.status_code,200,response.text)
                self.assertFalse(response.json()['can_apply']);self.assertIsNone(response.json()['proposal_sha256'])
        self.vendor=[product(count='0.0000'),product(modifier='2',count='0')]
        self.assertEqual(self.preview().json()['preview'][0]['units_sold'],0)
        self.vendor=[product(),product(modifier='2',count='0.5')]
        report=self.preview().json()
        self.assertFalse(report['can_apply'])
        self.assertEqual(report['preview'],[])

    def test_conflicting_or_changed_report_requires_new_review(self):
        report=self.preview().json()
        self.assertEqual(self.apply(report,acknowledge_report_scope=False).status_code,422)
        self.vendor=[product(count='20'),product(modifier='2',count='0')]
        changed=self.apply(report);self.assertEqual(changed.status_code,409,changed.text)
        self.assertEqual(changed.json()['detail']['code'],'POSTER_REVIEW_REQUIRED')
        with self.factory() as db:self.assertEqual(db.scalar(select(func.count()).select_from(DayClosure)),0)
        updated=self.preview().json()
        self.assertEqual(self.apply(updated).status_code,200)
        self.vendor=[product(count='19'),product(modifier='2',count='0')]
        conflict=self.preview(expected_version=1).json()
        self.assertFalse(conflict['can_apply']);self.assertEqual(conflict['conflicts'][0]['code'],'KNOWN_VALUE_CONFLICT')

    def test_binding_role_source_and_date_before_outbound_read(self):
        analyst=self.login('analyst@service.test')
        self.assertEqual(self.call('/poster/preview',self.day,client=analyst).status_code,403)
        self.assertEqual(self.preview(branch_id='other-branch').status_code,403)
        self.assertGreaterEqual(self.preview(business_date='2026-06-04').status_code,400)
        for key,value in [('organization_id','other'),('branch_id','other-branch'),('usage_mode','PILOT'),('timezone','UTC'),
                          ('source_id','other'),('mapping_version','wrong'),('spot_id','0')]:
            self.config.write_text(json.dumps(self.binding|{key:value}))
            self.assertEqual(self.preview().status_code,409,key)
        self.assertFalse(self.fetches)

    def test_revocation_while_waiting_for_poster_cancels_write(self):
        report=self.preview().json();reader=self.app.state.poster_products_reader
        def revoke(*args):
            with self.factory() as db:
                db.get(Organization,'fixture').status='suspended';db.commit()
            return reader(*args)
        self.app.state.poster_products_reader=revoke
        response=self.apply(report);self.assertEqual(response.status_code,401,response.text)
        with self.factory() as db:self.assertEqual(db.scalar(select(func.count()).select_from(DayClosure)),0)

    def test_concurrent_confirmation_returns_same_receipt_and_one_event(self):
        report=self.preview().json()
        with ThreadPoolExecutor(max_workers=2) as pool:
            result=list(pool.map(lambda _: self.apply(report),range(2)))
        self.assertEqual([r.status_code for r in result],[200,200],[r.text for r in result])
        self.assertEqual(result[0].json(),result[1].json())
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='day_close.poster_sales_prefilled')),1)


class PosterNetworkTests(unittest.TestCase):
    def connection(self,data,status=200):
        client=MagicMock()
        response=client.getresponse.return_value
        response.status=status;response.read1.side_effect=[data,b'']
        return client

    def test_documented_method_exact_branch_and_inclusive_single_day(self):
        client=self.connection(json.dumps({'response':[product()]}).encode())
        with patch('apps.api.poster_products.http.client.HTTPSConnection',return_value=client) as connect:
            rows=read_products('test-only-placeholder','4',date(2026,6,3))
        connect.assert_called_once_with('joinposter.com',timeout=5)
        method,path=client.request.call_args.args
        self.assertEqual((method,urlsplit(path).path),('GET','/api/dash.getProductsSales'))
        self.assertEqual(parse_qs(urlsplit(path).query),dict(token=['test-only-placeholder'],spot_id=['4'],date_from=['20260603'],date_to=['20260603']))
        self.assertEqual(rows,[product()]);client.close.assert_called_once()

    def test_refusal_or_redirect_does_not_echo_vendor_payload_or_credentials(self):
        for client in (self.connection(b'ignored',302),self.connection(b'{"error":"test-only-placeholder"}'),self.connection(b'not-json')):
            with patch('apps.api.poster_products.http.client.HTTPSConnection',return_value=client):
                with self.assertRaises(DayCloseError) as failure:read_products('test-only-placeholder','4',date(2026,6,3))
            self.assertNotIn('placeholder',str(failure.exception));client.request.assert_called_once()
