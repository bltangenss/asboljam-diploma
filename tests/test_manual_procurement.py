"""Isolated HTTP checks of frozen manual menus. No forecast or purchase is created."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timezone
import json
import uuid
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import delete, func, select, update

from apps.api.db import Audit, Forecast, Idempotency, Job, ManualProcurementBasis, Organization, OrganizationSource, Plan, Record, RecordRevision, User
from apps.api.importing import insert_rows
from apps.api.lineage import input_freshness, row_digest
from apps.api.manual_procurement import (checked_manual_basis, manual_basis_freshness, public_manual_document,
    sealed_manual_basis, validate_manual_context, validate_manual_evidence)
from apps.api.stock_recipes import activate_recipe, preview_activation
import test_import_lineage as fixture


ROUTE='/api/v1/procurement/manual-bases'


def activate_manual_recipe(factory, *, org='A', branch='1', day='2026-01-01', meal='1', net='0.1', version=0):
    values=dict(branch_id=branch,meal_id=meal,recipe_version=f'manual-fixture-{version+1}',effective_date=day,
                rows=[dict(ingredient_id='1',net_qty_per_portion=net)],expected_version=version,
                reason='Проверка полного датированного рецепта')
    with factory.begin() as db:
        actor=db.get(User,org+'-user')
        preview=preview_activation(db,actor,**values)
        return activate_recipe(db,actor,**values,expected_fingerprint=preview['preview_fingerprint'],
                               idempotency_key=uuid.uuid4().hex)


class ManualProcurementBasisTests(unittest.TestCase):
    setUpClass=classmethod(fixture.ImportLineageTests.setUpClass.__func__)
    client=fixture.ImportLineageTests.client

    def setUp(self):
        fixture.ImportLineageTests.setUp(self)
        self.actor=self.client()
        self.values=dict(branch_id='1',target_date='2026-01-01',name='Меню первой смены',reason='Открываем новую точку',
                         portions=[dict(meal_id='1',portions=3)])
        with self.factory.begin() as db:
            db.execute(delete(Record).where(Record.kind=='daily_sales'))

    def preview(self,body=None):
        return self.actor.post(ROUTE+'/preview',json=body or self.values)

    def persist(self,body=None,*,fingerprint=None,key=None,client=None):
        body=body or self.values
        if fingerprint is None:
            response=self.preview(body)
            self.assertEqual(response.status_code,200,response.text)
            fingerprint=response.json()['preview_fingerprint']
        return (client or self.actor).post(ROUTE,json=dict(body,expected_fingerprint=fingerprint),
            headers={'Idempotency-Key':key or uuid.uuid4().hex})

    def get(self,identifier,actor=None):
        return (actor or self.actor).get(ROUTE+'/'+identifier,params={'branch_id':'1'})

    def test_review_create_read_replay_and_guarded_history(self):
        self.assertEqual(self.preview().json()['detail']['code'],'STOCK_RECIPE_NOT_ACTIVE')
        activate_manual_recipe(self.factory)
        # A second meal left out of the menu cannot become implied demand.
        with self.factory.begin() as db:
            insert_rows(db,'A','meals',[dict(meal_id='other',meal_name='Другое',base_price_kzt='1',data_origin='SYNTHETIC')])
        response=self.preview()
        self.assertEqual(response.status_code,200,response.text)
        view=response.json()
        self.assertEqual(view['portions'],[dict(meal_id='1',meal_name='A-meal',portions=3)])
        self.assertEqual(view['requirements'],[dict(ingredient_id='1',ingredient_name='A-ingredient',unit='kg',gross_required='0.333333334')])
        self.assertNotIn('authorization_reference',response.text)
        key=uuid.uuid4().hex
        first=self.persist(fingerprint=view['preview_fingerprint'],key=key)
        self.assertEqual(first.status_code,201,first.text)
        identifier=first.json()['id']
        self.assertEqual(self.get(identifier).json()['input_freshness'],'unchanged')
        self.assertEqual(self.get(identifier,self.client('B')).status_code,404)
        with self.factory.begin() as db:
            insert_rows(db,'A','meals',[dict(meal_id='future',meal_name='Новинка',base_price_kzt='2',data_origin='SYNTHETIC')])
            stored=db.get(ManualProcurementBasis,identifier)
            self.assertEqual(validate_manual_evidence(stored.document,identifier,'1',context=stored.document['execution_context']),{'1':3})
            self.assertEqual(input_freshness(db,'A',stored.input_lineage),'unchanged')
            self.assertEqual(db.scalar(select(func.count()).select_from(Forecast)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Plan)),0)
            self.assertEqual(db.scalar(select(func.count()).select_from(Job)),0)
        with self.factory.begin() as db:
            menu=db.scalar(select(Record).filter_by(organization_id='A',kind='meals',natural_key='["1"]'))
            before=deepcopy(menu.data)
            edited=dict(before,meal_name='Обновлённое блюдо')
            # Same final content after two revisions is still fresh evidence of an edit.
            for version,(left,right) in enumerate([(before,edited),(edited,before)],1):
                db.add(RecordRevision(id=uuid.uuid4().hex,organization_id='A',kind='meals',natural_key=menu.natural_key,
                    branch_id=None,record_id=menu.id,revision=version,before_data=left,after_data=right,before_sha256=row_digest(left),
                    after_sha256=row_digest(right),batch_id=uuid.uuid4().hex,actor_id='A-user',reason='Проверка исправления'))
        after=self.get(identifier)
        self.assertEqual(after.json()['input_freshness'],'changed',after.text)
        self.assertEqual(self.persist(fingerprint=view['preview_fingerprint'],key=key).json(),first.json())
        self.assertEqual(self.persist(fingerprint=view['preview_fingerprint']).json()['detail']['code'],'MANUAL_PROCUREMENT_PREVIEW_CHANGED')
        with self.factory() as db:
            with self.assertRaises(HTTPException):checked_manual_basis(db,'A','1',identifier)
            self.assertEqual(checked_manual_basis(db,'A','1',identifier,fresh=False).id,identifier)
            self.assertEqual(db.scalar(select(func.count()).select_from(ManualProcurementBasis)),1)
            self.assertEqual(db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='procurement.manual_basis.saved')),1)

    def test_zero_stays_explicit_but_not_positive_demand_and_bad_inputs_fail(self):
        for portions in ([],[{'meal_id':'1','portions':0}],[{'meal_id':'1','portions':True}],[{'meal_id':'1','portions':2.4}],
                        [{'meal_id':'1','portions':1},{'meal_id':'1','portions':2}]):
            self.assertEqual(self.preview(dict(self.values,portions=portions)).status_code,422)
        self.assertEqual(self.preview(dict(self.values,target_date='2026-01-02')).status_code,422)
        self.assertEqual(self.preview(dict(self.values,branch_id='2')).status_code,403)
        self.assertEqual(self.preview(dict(self.values,portions=[dict(meal_id='unavailable',portions=1)])).json()['detail']['code'],
                         'MANUAL_PROCUREMENT_MENU')
        with self.factory.begin() as db:
            insert_rows(db,'A','meals',[dict(meal_id='01',meal_name='Нулевое блюдо',base_price_kzt='1',data_origin='SYNTHETIC')])
        activate_manual_recipe(self.factory)
        body=dict(self.values,portions=[dict(meal_id='1',portions=1),dict(meal_id='01',portions=0)])
        self.assertEqual(self.preview(body).json()['detail']['code'],'STOCK_RECIPE_NOT_ACTIVE')
        activate_manual_recipe(self.factory,meal='01',day='2025-12-31')
        response=self.persist(body);self.assertEqual(response.status_code,201,response.text)
        with self.factory() as db:
            row=checked_manual_basis(db,'A','1',response.json()['id'])
            self.assertEqual([r['portions'] for r in row.document['portions']],[0,1])
            self.assertEqual(set(row.document['recipe_evidence']['versions']),{'1','01'})
            self.assertEqual(validate_manual_evidence(row.document,row.id,'1',context=row.document['execution_context']),{'1':1})
        activate_manual_recipe(self.factory,meal='01',version=1)
        with self.factory() as db:
            self.assertEqual(manual_basis_freshness(db,'A','1',row.id),'changed')
            self.assertEqual(sealed_manual_basis(db,'A','1',row.id).document_sha256,row.document_sha256)
        # Tampered snapshot with unchanged row hash cannot become an order.
        with self.factory.begin() as db:
            doc=deepcopy(row.document);doc['portions'][1]['portions']=100
            db.execute(update(ManualProcurementBasis).where(ManualProcurementBasis.id==row.id).values(document=doc))
        self.assertEqual(self.get(row.id).json()['detail']['code'],'INPUTS_UNVERIFIED')

    def test_real_source_privacy_business_date_and_roles(self):
        source=dict(source_id='manual-fixture',mapping_version='v1',branch_id='1',authorization_reference='private-manual-note',
                    purpose='test_fixture',version=1,actor_id='A-user')
        with self.factory.begin() as db:
            db.get(Organization,'A').data_policy='real_only'
            db.add(OrganizationSource(organization_id='A',**source))
            for r in db.scalars(select(Record).filter_by(organization_id='A')):
                r.data=dict(r.data,data_origin='REAL')
        stamp=datetime(2026,1,1,20,tzinfo=timezone.utc)
        data=dict(self.values,target_date='2026-01-02')
        activate_manual_recipe(self.factory,day=data['target_date'])
        with patch('apps.api.manual_procurement.business_clock',return_value=(stamp,datetime(2026,1,2).date())):
            result=self.preview(data)
            self.assertEqual(result.status_code,200,result.text)
            self.assertNotIn('private-manual-note',result.text)
            self.assertEqual(self.preview().json()['detail']['code'],'MANUAL_PROCUREMENT_DAY')
            saved=self.persist(data,fingerprint=result.json()['preview_fingerprint'])
        self.assertEqual(saved.status_code,201,saved.text)
        identifier=saved.json()['id']
        for role,read_status in [('analyst',200),('warehouse',403),('admin',200)]:
            with self.factory.begin() as db:
                db.get(User,'A-user').role=role
            view=self.get(identifier)
            self.assertEqual(view.status_code,read_status)
            self.assertNotIn('private-manual-note',view.text)
            if role!='admin':self.assertEqual(self.preview(data).status_code,403)
        with self.factory.begin() as db:
            db.get(OrganizationSource,'A').authorization_reference='new-private-identity'
        self.assertEqual(self.get(identifier).json()['detail']['code'],'SOURCE_CONTEXT_CHANGED')
        with self.factory() as db:
            self.assertEqual(manual_basis_freshness(db,'A','1',identifier),'changed')
            stored=sealed_manual_basis(db,'A','1',identifier)
            public=public_manual_document(stored.document)
            self.assertEqual(public['target_date'],data['target_date'])
            self.assertNotIn('private-manual-note',json.dumps(public));self.assertNotIn('execution_context',public)
            invalid=dict(stored.document['execution_context'],origin='2026-01-01')
            with self.assertRaises(ValueError):validate_manual_context(invalid,'1')
            self.assertIsNone(public_manual_document(dict(stored.document,execution_context=invalid)))

    def test_same_key_concurrency_published_once_and_recipe_revision_breaks_preview(self):
        activate_manual_recipe(self.factory,day='2025-12-31')
        basis=self.preview().json()['preview_fingerprint'];key=uuid.uuid4().hex
        clients=[self.client(),self.client()]
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests=[pool.submit(self.persist,fingerprint=basis,key=key,client=c) for c in clients]
            answers=[f.result(timeout=25) for f in requests]
        self.assertEqual([r.status_code for r in answers],[201,201]);self.assertEqual(answers[0].json(),answers[1].json())
        changed=self.persist(dict(self.values,name='Новое имя'),fingerprint=basis,key=key)
        self.assertEqual(changed.json()['detail']['code'],'IDEMPOTENCY_CONFLICT')
        activate_manual_recipe(self.factory,version=1,net='0.2')
        self.assertEqual(self.persist(fingerprint=basis).json()['detail']['code'],'MANUAL_PROCUREMENT_PREVIEW_CHANGED')
        self.assertEqual(self.get(answers[0].json()['id']).json()['input_freshness'],'changed')
        with self.factory() as db:
            receipts=list(db.scalars(select(Idempotency).filter_by(key=key)))
            self.assertEqual(len(receipts),1)
            self.assertNotIn('private',json.dumps(receipts[0].response))
