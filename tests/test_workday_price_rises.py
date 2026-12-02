"""Daily price signals use the same branch, posted receipts and business date."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from sqlalchemy import select

from apps.api import workday_price_rises as rises
from apps.api.db import StockLedger
import test_receipt_prices as receipts


class WorkdayPriceRiseTests(unittest.TestCase):
    setUp = receipts.ReceiptPriceApiTests.setUp
    client = receipts.ReceiptPriceApiTests.client
    open = receipts.ReceiptPriceApiTests.open
    post_preview = receipts.ReceiptPriceApiTests.post_preview
    movement = receipts.ReceiptPriceApiTests.movement
    receipt = receipts.ReceiptPriceApiTests.receipt

    def post(self, version, price, supplier='A', day='2026-01-01', amount='2', extra=None):
        reference = 'PRICE-' + str(version)
        body = self.receipt(reference, version, day, price, supplier, amount)
        if extra:
            for i, (paid, quantity) in enumerate(extra):
                line = deepcopy(body['lines'][0]); line.update(lot_id='other-'+str(i), quantity=quantity, unit_cost_kzt=paid)
                body['lines'].append(line)
        return self.post_preview('/stock/movements', body, reference)

    def get(self, actor='Amanager', branch='001'):
        return self.client(actor).get('/api/v1/workday/purchase-price-rises', params={'branch_id':branch})

    def test_zero_exact_supplier_scope_dataset_and_cache_refresh(self):
        self.open()
        self.post(1, '0', supplier='A')
        self.post(2, '900', supplier='a')
        self.post(3, '0.01', supplier='A', amount='2.5', extra=[('0.01','1.5')])
        with patch.object(rises, 'compare_today', wraps=rises.compare_today) as calculate:
            first=self.get()
            self.assertEqual(first.status_code, 200, first.text)
            view=first.json(); self.assertEqual(view['total'], 1)
            row=view['items'][0]
            self.assertEqual((row['ingredient_name'],row['previous_source_reference'],row['quantity'],row['change_pct'],row['additional_cost_kzt']),
                             ('Fixture rice','PRICE-1','4',None,'0.04'))
            self.assertEqual(self.get('Aanalyst').json(), view)
            self.assertEqual(calculate.call_count, 1)
            self.assertEqual(self.get('Awarehouse').status_code, 403)
            self.assertEqual(self.get(branch='other').status_code, 403)
            self.assertEqual(self.get('Bmanager').json()['items'], [])
            self.post(4,'0.00')
            self.assertEqual(self.get().json()['items'], [])
            self.assertEqual(calculate.call_count, 2)

    def test_conflicting_lots_and_unknown_current_price_never_reuse_an_old_rise(self):
        self.open()
        self.post(1,'10'); self.post(2,'12')
        self.assertEqual(self.get().json()['total'],1)
        self.post(3,'20',extra=[('25','1')])
        self.assertEqual(self.get().json()['items'],[])
        self.post(4,'30')  # The directly preceding priced document was ambiguous.
        self.assertEqual(self.get().json()['items'],[])
        self.post(5,'31')
        self.assertEqual(self.get().json()['items'][0]['delta_kzt'],'1.00')
        self.post(6,None)
        self.assertEqual(self.get().json()['items'],[])

    def test_dated_reversal_and_latest_drop_do_not_publish_old_movements(self):
        self.open(); self.post(1,'100')
        rise=self.post(2,'140',day='2026-01-02')
        self.post(3,'130',day='2026-01-02')
        self.assertEqual(self.get().json()['items'],[])  # Fixed demo day is Jan 1.
        with self.factory() as db:
            ledger=db.scalar(select(StockLedger))
            self.assertEqual(rises.compare_today(db,ledger,'2026-01-02',3),(0,[]))
        self.post_preview('/stock/movements',dict(branch_id='001',expected_version=4,kind='reversal',business_date='2026-01-03',
            source_reference='REV-RISE',reason='Generated reversal',reverses_id=rise['movement_id']),'reverse-rise')
        with self.factory() as db:
            ledger=db.scalar(select(StockLedger))
            self.assertEqual(rises.compare_today(db,ledger,'2026-01-02',4),(0,[]))
            self.assertEqual(rises.compare_today(db,ledger,'2026-01-03',4),(0,[]))
        self.post(5,'150',day='2026-01-03')
        with self.factory() as db:
            ledger=db.scalar(select(StockLedger))
            total,items=rises.compare_today(db,ledger,'2026-01-03',5)
            self.assertEqual((total,items[0]['previous_unit_cost_kzt'],items[0]['change_pct']),(1,'130.00','15.38'))

    def test_ranks_by_effect_for_actual_quantity_and_caps_display(self):
        self.open()
        version=1
        for supplier,old,new,qty in [('Huge pct','1','10','1'),('Bulk','100','101','100'),('Middle','5','8','4'),('Last','3','4','1')]:
            self.post(version,old,supplier=supplier)
            self.post(version+1,new,supplier=supplier,amount=qty)
            version+=2
        result=self.get().json()
        self.assertEqual(result['total'],4)
        self.assertEqual([row['supplier_name'] for row in result['items']],['Bulk','Middle','Huge pct'])

    def test_quiet_day_skips_history_completely(self):
        self.open(); self.post(1,'100'); self.post(2,'150')
        with self.factory() as db, patch.object(rises,'receipts',side_effect=AssertionError('History was accessed')):
            ledger=db.scalar(select(StockLedger))
            self.assertEqual(rises.compare_today(db,ledger,'2026-01-03',2),(0,[]))
