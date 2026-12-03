"""The HTTP import history exposes the public REAL/TEST mapping while retaining its full internal snapshot."""
import unittest

from apps.api.db import ImportEvidence, OrganizationSource
import test_day_finalization as real


class ImportPublicSourceTests(unittest.TestCase):
    setUpClass = classmethod(real.DayFinalizationTests.setUpClass.__func__)
    setUp = real.DayFinalizationTests.setUp
    login = real.DayFinalizationTests.login

    def preview(self, row, **extra):
        response = self.client.post('/api/v1/imports/preview', json=dict(kind='daily_sales',
            csv_text=real.csv_text('daily_sales', [row]), source=real.SOURCE, **extra))
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['valid'])
        return response.json()

    def test_private_reference_stays_in_storage_and_never_in_preview_detail_or_history(self):
        row = self.rows['daily_sales'][-1]
        prepared = self.preview(row)
        batch_id = prepared['id']
        path = '/api/v1/imports/' + batch_id
        public = self.client.get('/api/v1/settings', params={'branch_id':real.BRANCH}).json()['data_context']['source']
        self.assertEqual(set(public), {'source_id','mapping_version','branch_id','purpose','version'})
        self.assertEqual(public['purpose'], 'test_fixture')
        with self.factory() as db:
            private = db.get(ImportEvidence, batch_id).source['source_contract']
            marker = private['authorization_reference']
            self.assertEqual({k:v for k,v in private.items() if k != 'authorization_reference'},public)
        analyst = self.login('analyst@service.test')
        self.assertEqual(analyst.get(path).status_code, 404)
        self.assertEqual(self.client.post(path+'/commit',headers={'Idempotency-Key':'publish-test'}).status_code,200)
        views = [prepared, self.client.get(path).json(), analyst.get(path).json(),
                 self.client.get('/api/v1/imports').json()['items'][0], analyst.get('/api/v1/imports').json()['items'][0]]
        for view in views:
            self.assertFalse('authorization_reference' in view['source']['source_contract'], 'private source field was serialized')
            self.assertFalse(marker in str(view), 'private source value was serialized')
            self.assertEqual(view['source']['source_contract'], public)
            self.assertEqual((view['source']['data_origin'],view['source']['usage_mode']),('REAL','TEST'))
            self.assertEqual(view['source']['source_id'],real.SOURCE['source_id'])
        correction = self.preview({**row,'units_sold':0}, mode='correction', reason='Fixture correction', corrects_batch_id=batch_id)
        self.assertEqual(correction['source']['source_contract'],public)
        corrected_path = '/api/v1/imports/'+correction['id']
        with self.factory.begin() as db:
            self.assertEqual(db.get(ImportEvidence,correction['id']).source['source_contract']['authorization_reference'],marker)
            db.get(OrganizationSource,'fixture').authorization_reference = 'updated-internal-fixture-reference'
        self.assertEqual(self.client.post(corrected_path+'/commit',headers={'Idempotency-Key':'stale-test'}).status_code,409)
        self.assertEqual(self.login('other@service.test').get(path).status_code,404)
