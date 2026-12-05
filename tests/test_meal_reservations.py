"""Branch-scoped banquet commitments through the real web API on generated data."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from apps.api.db import (Audit, DayClosure, Forecast, Idempotency, Job, MealReservation, Organization,
                         OrganizationSource, Plan, ProductionPlan, Record, StockMovement, User)
from apps.api.importing import insert_rows
from apps.api.meal_reservations import confirmed_portions
import test_import_lineage as fixture


class MealReservationTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    setUp = fixture.ImportLineageTests.setUp
    client = fixture.ImportLineageTests.client
    path = '/api/v1/meal-reservations'
    day = '2026-01-01'

    def request(self, reference='TOI-01', **changes):
        return dict(branch_id='1',service_date=self.day,reference=reference,
                    lines=[dict(meal_id='1',portions=5)]) | changes

    def post(self, client, body=None, key='reservation-1'):
        return client.post(self.path,json=self.request() if body is None else body,headers={'Idempotency-Key':key})

    def cancel(self, client, identifier, key='cancel-order-1', **changes):
        body = dict(branch_id='1',expected_version=1,reason='Customer cancelled') | changes
        return client.post(f'{self.path}/{identifier}/cancel',json=body,headers={'Idempotency-Key':key})

    def read(self, client, **changes):
        return client.get(self.path,params=dict(branch_id='1',service_date=self.day) | changes)

    def test_floors_sum_only_confirmed_and_cancelled_document_retains_identity(self):
        c = self.client()
        with self.factory.begin() as db:
            insert_rows(db,'A','meals',[dict(meal_id='02',meal_name='Toi meal',base_price_kzt='2000',data_origin='SYNTHETIC')])
        first = self.post(c,self.request(lines=[dict(meal_id='1',portions=5),dict(meal_id='02',portions=3)]))
        self.assertEqual(first.status_code,201,first.text)
        expected_lines = [{'meal_id':'02','portions':3},{'meal_id':'1','portions':5}]
        self.assertEqual(first.json()['lines'],expected_lines)
        second = self.post(c,self.request('TOI-02'),key='reservation-2')
        self.assertEqual(second.status_code,201,second.text)
        listing = self.read(c).json()
        self.assertTrue(listing['write_allowed'])
        self.assertEqual((listing['data_origin'],listing['usage_mode'],listing['scenario_date']),('SYNTHETIC','DEMO',self.day))
        self.assertEqual(listing['confirmed_portions'],[{'meal_id':'02','portions':3},{'meal_id':'1','portions':10}])
        with self.factory() as db:
            self.assertEqual(confirmed_portions(db,'A','1',self.day),{'02':3,'1':10})
        cancelled = self.cancel(c,first.json()['id'])
        self.assertEqual(cancelled.status_code,200,cancelled.text)
        self.assertEqual(cancelled.json()['status'],'cancelled')
        self.assertEqual(cancelled.json()['version'],2)
        self.assertEqual(cancelled.json()['lines'],expected_lines)
        self.assertEqual(cancelled.json()['cancellation_reason'],'Customer cancelled')
        self.assertEqual(self.read(c).json()['confirmed_portions'],[{'meal_id':'1','portions':5}])
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(
                Audit.action.like('meal_reservation.%'))),3)
            self.assertTrue(all(db.scalar(select(func.count()).select_from(model))==0
                                for model in (Forecast, ProductionPlan, Plan, Job, StockMovement)))

    def test_command_replay_survives_later_cancel_and_rejects_different_payload(self):
        c = self.client()
        posted = self.post(c).json()
        self.assertEqual(self.post(c).json(),posted)
        self.assertEqual(self.post(c,self.request('DIFFERENT')).status_code,409)
        self.assertEqual(self.post(c,key='other-key').status_code,409)
        self.assertEqual(self.cancel(c,posted['id'],expected_version=2).status_code,409)
        cancelled = self.cancel(c,posted['id'])
        self.assertEqual(cancelled.status_code,200,cancelled.text)
        self.assertEqual(self.cancel(c,posted['id']).json(),cancelled.json())
        self.assertEqual(self.cancel(c,posted['id'],reason='Other reason').status_code,409)
        self.assertEqual(self.cancel(c,posted['id'],key='new-cancel-key').status_code,409)
        self.assertEqual(self.post(c).json(),posted)
        self.assertEqual(self.read(c).json()['items'][0]['status'],'cancelled')
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(MealReservation)),1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Idempotency)),2)

    def test_current_roles_branch_organization_csrf_and_replay_enforced(self):
        c = self.client()
        self.assertEqual(c.post(self.path,json=self.request(),headers={'Idempotency-Key':'valid-key-1','X-CSRF-Token':'wrong'}).status_code,403)
        first = self.post(c).json()
        other = self.client('B')
        self.assertEqual(self.read(other).json()['items'],[])
        self.assertEqual(self.cancel(other,first['id']).status_code,404)
        self.assertEqual(self.post(c,self.request(branch_id='2')).status_code,403)
        self.assertEqual(self.read(c,branch_id='2').status_code,403)
        for role in ('warehouse','analyst'):
            with self.factory.begin() as db:
                db.get(User,'A-user').role = role
            self.assertFalse(self.read(c).json()['write_allowed'])
            self.assertEqual(self.post(c).status_code,403)
            self.assertEqual(self.cancel(c,first['id']).status_code,403)
        self.assertEqual(self.read(c).json()['items'][0]['status'],'confirmed')

    def test_create_rejects_duplicate_unknown_meals_invalid_dates_and_unknown_fields_atomically(self):
        c = self.client()
        baseline = self.request()
        for changes in (
            {'lines':[]}, {'lines':[{'meal_id':'1','portions':0}]}, {'lines':[{'meal_id':'1','portions':True}]},
            {'lines':[{'meal_id':'1','portions':'2'}]}, {'lines':[{'meal_id':'1','portions':1000000001}]},
            {'lines':baseline['lines'] * 2}, {'lines':baseline['lines'] + [{'meal_id':'404','portions':3}]},
            {'service_date':'2026-02-30'}, {'service_date':'2027-01-01'}, {'reference':'   '},
            {'reference':'x\ncorrupt'}, {'guest_phone':'rejected test field'},
        ):
            with self.subTest(changes=changes):
                self.assertEqual(self.post(c,baseline | changes).status_code,422)
        self.assertEqual(self.read(c).json()['items'],[])

    def test_real_local_date_future_service_and_closed_day_guard(self):
        c = self.client()
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='private-test',mapping_version='v1',branch_id='1',
                authorization_reference='private-attestation',purpose='test_fixture',actor_id='A-user'))
            for record in db.scalars(select(Record).where(Record.organization_id=='A')):
                record.data = dict(record.data,data_origin='REAL')
        today = date(2026,8,19)
        with patch('apps.api.meal_reservations.business_clock',return_value=(None,today)):
            yesterday = (today-timedelta(days=1)).isoformat()
            later = (today+timedelta(days=28)).isoformat()
            self.assertFalse(self.read(c,service_date=yesterday).json()['write_allowed'])
            self.assertEqual(self.post(c,self.request(service_date=yesterday)).status_code,409)
            future = self.post(c,self.request(service_date=later)).json()
            self.assertEqual((future['data_origin'],future['usage_mode']),('REAL','TEST'))
            self.assertEqual(self.read(c,service_date=later).json()['confirmed_portions'],[{'meal_id':'1','portions':5}])
            self.assertNotIn('private-attestation',self.read(c,service_date=later).text)
            body = self.request('TODAY',service_date=today.isoformat())
            same_day = self.post(c,body,key='dated-key').json()
            with self.factory.begin() as db:
                db.add(DayClosure(organization_id='A',branch_id='1',business_date=today.isoformat(),status='closed',
                    version=2,is_open=1,created_by='A-user',updated_by='A-user',closed_by='A-user',
                    closed_at='2026-08-19T15:00:00Z',lines=[],batch_ids=[],data_origin='REAL'))
            locked = self.read(c,service_date=today.isoformat()).json()
            self.assertTrue(locked['day_closed'])
            self.assertFalse(locked['write_allowed'])
            self.assertEqual(self.cancel(c,same_day['id']).status_code,409)
            self.assertEqual(self.post(c,body,key='dated-key').json(),same_day)
            self.assertEqual(self.post(c,self.request('new',service_date=today.isoformat()),key='other-day-key').status_code,409)

    def test_concurrent_distinct_cancellation_keys_cannot_cancel_twice(self):
        client = self.client()
        identifier = self.post(client).json()['id']
        def cancel_once(number):
            with TestClient(self.app) as parallel:
                parallel.cookies.update(client.cookies)
                parallel.headers.update(client.headers)
                return self.cancel(parallel,identifier,key=f'cancel-race-key-{number}')
        with ThreadPoolExecutor(max_workers=2) as pool:
            result = list(pool.map(cancel_once,range(2)))
        self.assertEqual(sorted(r.status_code for r in result),[200,409])
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit)
                .where(Audit.action=='meal_reservation.cancelled')),1)

    def test_changed_source_cannot_mix_prior_bookings_or_accept_an_invisible_new_booking(self):
        client = self.client()
        self.assertEqual(self.post(client).status_code,201)
        with self.factory.begin() as db:
            db.get(Organization,'A').timezone='UTC'
        listing = self.read(client)
        self.assertEqual(listing.status_code,409)
        self.assertEqual(listing.json()['detail']['code'],'RESERVATION_SOURCE_CHANGED')
        agenda = client.get(self.path+'/agenda', params=dict(branch_id='1',start_date=self.day))
        self.assertEqual(agenda.status_code,409)
        second = self.post(client,self.request('new-scope'),key='different-key')
        self.assertEqual(second.status_code,409)
        with self.factory() as db:
            self.assertEqual(db.scalar(select(func.count()).select_from(MealReservation)),1)

    def test_agenda_limits_synthetic_dates_and_enforces_branch_and_organization(self):
        c = self.client()
        self.assertEqual(self.post(c).status_code,201)
        path = self.path+'/agenda'
        params = dict(branch_id='1',start_date=self.day)
        report = c.get(path,params=params).json()
        self.assertEqual((report['start_date'],report['end_date']),(self.day,self.day))
        self.assertEqual(report['days'],[dict(service_date=self.day,confirmed_orders=1,confirmed_portions=5)])
        self.assertEqual(c.get(path,params=params|dict(branch_id='2')).status_code,403)
        self.assertEqual(c.get(path,params=params|dict(start_date='2026-01-02')).status_code,422)
        self.assertEqual(self.client('B').get(path,params=params).json()['days'],[])

    def test_agenda_includes_confirmed_orders_and_portions_across_month_boundary(self):
        c = self.client()
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',source_id='agenda-test',mapping_version='v1',branch_id='1',
                authorization_reference='private-agenda',purpose='test_fixture',actor_id='A-user'))
            for record in db.scalars(select(Record).where(Record.organization_id=='A')):
                record.data = dict(record.data,data_origin='REAL')
        with patch('apps.api.meal_reservations.business_clock',return_value=(None,date(2026,8,26))):
            for i,day in enumerate(['2026-08-30','2026-08-30','2026-08-31','2026-09-05','2026-09-06']):
                response = self.post(c,self.request('TOI-'+str(i),service_date=day),key='agenda-key-'+str(i))
                self.assertEqual(response.status_code,201,response.text)
                if day=='2026-08-31':
                    self.assertEqual(self.cancel(c,response.json()['id']).status_code,200)
        params = dict(branch_id='1',start_date='2026-08-30')
        with self.factory.begin() as db:
            db.get(User,'A-user').role='analyst'
        response = c.get(self.path+'/agenda',params=params)
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual(response.json()['end_date'],'2026-09-05')
        self.assertEqual(response.json()['days'],[
            dict(service_date='2026-08-30',confirmed_orders=2,confirmed_portions=10),
            dict(service_date='2026-09-05',confirmed_orders=1,confirmed_portions=5)])
        self.assertNotIn('TOI-',response.text)
        self.assertNotIn('private-agenda',response.text)
