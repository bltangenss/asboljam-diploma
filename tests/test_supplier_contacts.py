from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
import unittest
import uuid

from sqlalchemy import func, select

from apps.api.db import Audit, Idempotency, Organization, OrganizationSource, Record, SupplierContact, User
import test_import_lineage as fixture


class SupplierContactTests(unittest.TestCase):
    setUpClass = classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    client = fixture.ImportLineageTests.client

    def setUp(self):
        fixture.ImportLineageTests.setUp(self)
        with self.factory.begin() as db:
            db.get(User,'A-user').role = 'admin'
        self.admin = self.client()
        self.url = '/api/v1/suppliers/1/contact'
        self.values = {'person':'Сынақ Тест', 'phone':'+7 (000) 000-00-01', 'email':'desk@example.invalid', 'note':'Тестовое окно\nдо утра'}

    def get(self, client=None, branch='1', url=None):
        return (client or self.admin).get(url or self.url, params={'branch_id':branch})

    def command(self, view, action='save', **fields):
        return dict(action=action,expected_version=view['version'],expected_basis=view['basis'],**fields)

    def put(self, body, key=None, client=None, branch='1', extra_headers=None):
        return (client or self.admin).put(self.url,params={'branch_id':branch},json=body,
            headers={'Idempotency-Key':key or uuid.uuid4().hex, **(extra_headers or {})})

    def test_absent_save_retry_clear_and_tombstone_do_not_copy_private_values_into_receipts_or_audit(self):
        initial=self.get().json()
        self.assertEqual((initial['version'],initial['state'],initial['contact'],initial['updated_at']),(0,'absent',None,None))
        key=uuid.uuid4().hex
        body=self.command(initial,**self.values)
        receipt=self.put(body,key)
        self.assertEqual(receipt.status_code,200,receipt.text)
        self.assertEqual(self.put(body,key).json(),receipt.json())
        self.assertEqual(self.put(dict(body,note='another'),key).status_code,409)
        view=self.get().json()
        self.assertEqual((view['contact'],view['updated_by'],view['version']),(self.values,'A-user',1))
        self.assertEqual(self.put(self.command(view,**self.values)).json()['changed_fields'],[])
        cleared=self.put(self.command(view,action='clear')).json()
        self.assertEqual(cleared['version'],2)
        empty=self.get().json()
        self.assertEqual((empty['state'],empty['version'],empty['contact']),('cleared',2,None))
        self.assertEqual(self.put(body,key).json(),receipt.json())
        self.assertEqual(self.put(body).json()['detail']['code'],'SUPPLIER_CONTACT_VERSION')
        self.assertEqual(self.put(self.command(empty,action='clear')).status_code,409)
        with self.factory() as db:
            audits=list(db.scalars(select(Audit).where(Audit.action.like('supplier_contact.%'))))
            self.assertEqual({a.action for a in audits},{'supplier_contact.updated','supplier_contact.cleared'})
            self.assertEqual(len(audits),2)
            outputs=[receipt.json(),cleared]+[a.details for a in audits]+[r.response for r in db.scalars(select(Idempotency))]
            for private in self.values.values():
                self.assertNotIn(private,json.dumps(outputs,ensure_ascii=False))
            card=db.get(SupplierContact,('A','1','1'))
            self.assertIsNone(card.phone);self.assertIsNone(card.note)

    def test_source_or_supplier_identity_changes_hide_values_and_prevent_replay(self):
        source=dict(source_id='test-contacts',mapping_version='v1',branch_id='1',authorization_reference='private-attestation',
                    purpose='test_fixture',version=1,actor_id='operator')
        with self.factory.begin() as db:
            org=db.get(Organization,'A')
            org.data_policy='real_only';org.timezone='Asia/Almaty';org.currency='KZT'
            db.add(OrganizationSource(organization_id='A',**source))
            for record in db.scalars(select(Record).filter_by(organization_id='A',kind='suppliers')):
                record.data=dict(record.data,data_origin='REAL')
        before=self.get().json();key=uuid.uuid4().hex;cmd=self.command(before,**self.values)
        self.assertEqual(self.put(cmd,key).status_code,200)
        with self.factory.begin() as db:
            db.get(OrganizationSource,'A').authorization_reference='new-private-reference'
        hidden=self.get().json()
        self.assertEqual((hidden['state'],hidden['version'],hidden['contact'],hidden['updated_by']),('binding_changed',1,None,None))
        self.assertNotIn('private-reference',json.dumps(hidden))
        self.assertEqual(self.put(cmd,key).json()['detail']['code'],'SUPPLIER_CONTACT_BASIS_CHANGED')
        self.assertEqual(self.put(self.command(hidden,phone='+7 000 000 00 02')).json()['version'],2)
        with self.factory.begin() as db:
            supplier=db.scalar(select(Record).filter_by(organization_id='A',kind='suppliers'))
            supplier.data=dict(supplier.data,supplier_name='Новая компания')
        self.assertIsNone(self.get().json()['contact'])

    def test_role_and_branch_controls_no_pii_in_denials_validation_or_generic_catalog(self):
        initial=self.get().json()
        cmd=self.command(initial,**self.values)
        self.assertEqual(self.put(cmd).status_code,200)
        other=self.client('B')
        self.assertIsNone(self.get(other).json()['contact'])
        self.assertEqual(self.get(branch='2').status_code,403)
        for role in ('manager','warehouse','analyst'):
            with self.factory.begin() as db:
                db.get(User,'A-user').role=role
            self.assertEqual(self.get().status_code,200 if role=='manager' else 403)
            denied=self.put(cmd)
            self.assertEqual(denied.status_code,403)
            self.assertNotIn(self.values['phone'],denied.text)
        with self.factory.begin() as db:
            user=db.get(User,'A-user');user.role='admin';user.branch_ids=['1','2']
        self.assertIsNone(self.get(branch='2').json()['contact'])
        for patch in ({'phone':'bad-private-phone'},{'email':'bad-private-mail'},{'note':'x'*401},
                      {'phone':' ', 'email':None}, {'extra':'secret'}, {'action':'clear'}):
            bad=self.put(dict(cmd,**patch))
            self.assertEqual(bad.status_code,422)
            self.assertEqual(bad.json()['detail']['code'],'SUPPLIER_CONTACT_INVALID')
            self.assertNotIn('example.invalid',bad.text)
            self.assertNotIn('bad-private',bad.text)
        self.assertEqual(self.put(cmd,extra_headers={'Origin':'https://other.invalid'}).status_code,403)
        self.assertEqual(self.put(cmd,extra_headers={'X-CSRF-Token':'invalid'}).status_code,403)
        preflight={'Origin':'http://localhost:3000','Access-Control-Request-Method':'PUT',
                   'Access-Control-Request-Headers':'content-type,x-csrf-token,idempotency-key'}
        allowed=self.admin.options(self.url,headers=preflight)
        self.assertEqual(allowed.headers['Access-Control-Allow-Origin'],preflight['Origin'])
        self.assertIn('PUT',allowed.headers['Access-Control-Allow-Methods'])
        denied=self.admin.options(self.url,headers=dict(preflight,Origin='https://other.invalid'))
        self.assertNotIn('Access-Control-Allow-Origin',denied.headers)
        for path in ('/api/v1/suppliers','/api/v1/audit?branch_id=1'):
            body=self.admin.get(path).text
            for val in (self.values['person'],self.values['phone'],self.values['email']):
                self.assertNotIn(val,body)

    def test_simultaneous_updates_have_one_winner_and_duplicate_key_is_replayed(self):
        first=self.get().json()
        a,b=self.client(),self.client()
        key=uuid.uuid4().hex;cmd=self.command(first,**self.values)
        with ThreadPoolExecutor(max_workers=2) as threads:
            requests=[threads.submit(self.put,deepcopy(cmd),key,client) for client in (a,b)]
            left,right=[r.result(timeout=20) for r in requests]
        self.assertEqual((left.status_code,right.status_code),(200,200))
        self.assertEqual(left.json(),right.json())
        current=self.get().json()
        with ThreadPoolExecutor(max_workers=2) as threads:
            pending=[threads.submit(self.put,self.command(current,phone='+7 000 000 00 0'+i),None,c)
                     for i,c in [('2',a),('3',b)]]
            self.assertEqual(sorted(r.result(timeout=20).status_code for r in pending),[200,409])
        self.assertEqual(self.get().json()['version'],2)
