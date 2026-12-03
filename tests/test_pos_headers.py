"""Russian/Kazakh POS headers are suggested without weakening row or tenant validation."""
import unittest

import test_day_close_transfer as day_fixture
import test_pos_import_api as import_fixture
from scripts import adapt_pos_csv, pos_headers
from scripts.pilot_fixture import BRANCH
from test_day_finalization import DAY


RU = ('Дата продажи', 'Код филиала', 'Код блюда', 'Продано порций', 'Доступно порций',
      'Признак дефицита', 'Филиал открыт', 'Признак акции', 'Цена порции, ₸', 'Происхождение данных')
KK = ('Сату күні', 'Филиал коды', 'Тағам коды', 'Сатылған порция саны', 'Қолжетімді порция саны',
      'Тағам таусылды', 'Филиал ашық', 'Акция белгісі', 'Порция бағасы, ₸', 'Деректердің шығу тегі')
FIELDS = adapt_pos_csv.SCHEMAS['daily_sales']


class HeaderMeaningTests(unittest.TestCase):
    def test_only_unambiguous_fields_are_suggested_and_original_spelling_is_preserved(self):
        for headers in (RU, KK, FIELDS):
            self.assertEqual(pos_headers.classify(headers)['suggested_columns'], dict(zip(FIELDS, headers)))
        original = '  кОд\u00a0  филиала  '
        headers = [original, 'Branch ID', 'Сатылған порция саны', 'Продано порций',
                   'Валюта коды', 'Сумма', 'Количество', 'Наименование', 'Итого']
        result = pos_headers.classify(headers)
        self.assertEqual(result['suggested_columns'], {})
        self.assertEqual(result['scope_columns'], {original:'branch_id', 'Branch ID':'branch_id'})
        self.assertEqual(result['ambiguous_columns'], {'branch_id':headers[:2], 'units_sold':headers[2:4]})
        self.assertEqual(result['unit_columns'], {'Валюта коды':'currency'})


class FullImportHeaderTests(unittest.TestCase):
    base = import_fixture.PosImportApiTests
    setUpClass = classmethod(base.setUpClass.__func__)
    setUp = base.setUp
    client = base.client
    source = base.source
    payload = base.payload
    count = base.count

    def test_real_http_inspect_and_explicit_kk_mapping_to_staged_rows(self):
        client = self.client()
        values = ['31.12.2025', '001', '0009', '7', '10', '0', '1', '0', '1250,10', 'SYNTHETIC']
        data = self.payload()
        data['csv_text'] = self.source(headers=KK, values=values)
        inspection = client.post('/api/v1/imports/pos/inspect', json={
            key:data[key] for key in ('branch_id', 'csv_text', 'delimiter')})
        self.assertEqual(inspection.status_code, 200, inspection.text)
        header = inspection.json()
        self.assertFalse(header['rows_validated'])
        self.assertEqual(header['suggested_columns'], dict(zip(FIELDS, KK)))
        self.assertEqual(header['scope_columns'], {KK[0]:'date',KK[1]:'branch_id',KK[9]:'data_origin'})
        self.assertEqual(self.count(), 0)
        duplicated = self.source(headers=[*KK, KK[0], KK[1]], values=['private-row-data'])
        refused = client.post('/api/v1/imports/pos/inspect', json={
            'branch_id':'001', 'csv_text':duplicated, 'delimiter':';'})
        self.assertEqual(refused.status_code, 422)
        error = refused.json()['detail']
        self.assertEqual((error['code'],error['details']),('POS_SCOPE_AMBIGUOUS',{'duplicate_scope_fields':['branch_id','date']}))
        self.assertNotIn('private-row-data',refused.text)
        data['mapping']['columns'] = header['suggested_columns']
        response = client.post('/api/v1/imports/pos/preview', json=data)
        self.assertEqual(response.status_code, 200, response.text)
        row = response.json()['batch']['preview'][0]
        self.assertEqual((row['date'],row['branch_id'],row['meal_id'],row['units_sold'],row['price_kzt']),
                         ('2025-12-31','001','0009',7,'1250.10'))

    def test_field_swap_scope_aliases_and_unit_headers_cannot_enter_pos_even_via_offline_adapter(self):
        client = self.client()
        for changed, code in (({0:'Дата продажи',1:'Код филиала'},'POS_SCOPE_MAPPING_REQUIRED'),
                              ({0:'Дата продажи',2:'Сату күні'},'POS_SCOPE_AMBIGUOUS'),
                              ({8:'Валюта'},'POS_UNIT_MAPPING_INVALID')):
            with self.subTest(code=code):
                headers = list(import_fixture.HEADERS)
                for index, name in changed.items():
                    headers[index] = name
                data = self.payload()
                data['csv_text'] = self.source(headers=headers)
                columns = dict(zip(FIELDS, headers))
                if code == 'POS_SCOPE_MAPPING_REQUIRED':
                    columns['date'],columns['branch_id'] = columns['branch_id'],columns['date']
                data['mapping']['columns'] = columns
                response = client.post('/api/v1/imports/pos/preview', json=data)
                self.assertEqual((response.status_code,response.json()['detail']['code']),(422,code))
                mapping = {**data['mapping'], 'kind':'daily_sales', 'delimiter':';',
                           'declared_data_origin':'SYNTHETIC', 'declared_sales_unit':'portion', 'declared_currency':'KZT'}
                rows, report = adapt_pos_csv.adapt(data['csv_text'].encode(), mapping)
                self.assertEqual((rows, report['errors'][0]['code']), ([],code))
        self.assertEqual(self.count(), 0)


class DayTransferHeaderTests(unittest.TestCase):
    base = day_fixture.DayCloseTransferTests
    setUpClass = classmethod(base.setUpClass.__func__)
    setUp = base.setUp
    login = base.login
    payload = base.payload
    preview = base.preview
    apply = base.apply
    counts = base.counts

    def test_ru_kk_scope_is_binding_and_duplicate_scope_rejected_before_writes(self):
        headers = ['  Дата   смены  ', 'Код филиала', 'Деректердің шығу тегі', 'Тағам коды', 'Продано порций']
        fields = ['date','branch_id','data_origin','meal_id','units_sold']
        values = [DAY,BRANCH,'REAL','test-meal','12']
        before = self.counts()

        def body(names, row, columns, ignored=()):
            return self.payload(';'.join(names)+'\n'+';'.join(row)+'\n', delimiter=';',
                                mapping={'columns':columns, 'ignored_columns':list(ignored)})

        mapping = dict(zip(fields, headers))
        accepted = self.preview(body(headers,values,mapping))
        self.assertEqual(accepted.status_code,200,accepted.text)
        self.assertTrue(accepted.json()['can_apply'])
        for index, bad_value, error in ((0,'2025-01-03','DATE_SCOPE_MISMATCH'),
                                        (1,'different','BRANCH_SCOPE_MISMATCH'),
                                        (2,'SYNTHETIC','ORIGIN_CONFLICT')):
            altered = list(values)
            altered[index] = bad_value
            result = self.preview(body(headers,altered,mapping)).json()
            self.assertFalse(result['can_apply'])
            self.assertIn(error, [item['code'] for item in result['errors']])
            ignored = dict(mapping)
            ignored.pop(fields[index])
            result = self.preview(body(headers,values,ignored,[headers[index]]))
            self.assertEqual(result.json()['detail']['code'], 'POS_SCOPE_MAPPING_REQUIRED')
        duplicate = body(headers+['Сату күні'],values+[DAY],mapping,['Сату күні'])
        for result in (self.preview(duplicate),self.apply(duplicate,{})):
            self.assertEqual((result.status_code,result.json()['detail']['code']), (422,'POS_SCOPE_AMBIGUOUS'))
            self.assertEqual(result.json()['detail']['details'],{'duplicate_scope_fields':['date']})
        self.assertEqual(self.counts(),before)

    def test_all_supplied_local_unit_currency_values_are_checked_without_conversion(self):
        before = self.counts()
        notes = ['Единица продажи', 'САТУ БІРЛІГІ', 'Валюта', 'Валюта коды']
        columns = {'meal_id':'Код блюда', 'units_sold':'Продано порций'}
        headers = ';'.join([*columns.values(), *notes])
        def preview(values):
            text = headers+'\n'+';'.join(['test-meal','12',*values])+'\n'
            return self.preview(self.payload(text,delimiter=';',mapping={'columns':columns,'ignored_columns':notes})).json()
        for vals in (('порц.','ПОРЦИЙ','₸','Теңге'),('порция','порции','тенге','KZT')):
            self.assertEqual(preview(vals)['preview'][0]['units_sold'], 12)
        for vals, code in ((('порция','кг','₸','KZT'),'SALES_UNIT_MISMATCH'),
                           (('порция','порций','KZT','RUB'),'CURRENCY_MISMATCH')):
            report = preview(vals)
            self.assertFalse(report['can_apply'])
            self.assertIsNone(report['proposal_sha256'])
            self.assertIn(code,[item['code'] for item in report['errors']])
        self.assertEqual(self.counts(),before)
