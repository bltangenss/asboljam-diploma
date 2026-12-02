"""Read-only weekday matching through the authenticated cash API."""
from datetime import date, timedelta
import unittest
from unittest.mock import patch

from sqlalchemy import select

from apps.api.db import CashDayRevision
import test_cash_day as cash


class CashWeekdayComparisonTests(unittest.TestCase):
    setUpClass = classmethod(cash.CashDayTests.setUpClass.__func__)
    client = cash.CashDayTests.client
    real = cash.CashDayTests.real
    body = cash.CashDayTests.body
    post = cash.CashDayTests.post
    void = cash.CashDayTests.void
    day = '2026-01-01'
    path = '/api/v1/cash-day'

    def setUp(self):
        cash.CashDayTests.setUp(self)
        clock = patch('apps.api.cash_day.business_clock', return_value=(None,date(2026,1,15)))
        clock.start()
        self.addCleanup(clock.stop)

    def period(self, c, start, end, **query):
        return c.get('/api/v1/cash-days',params={'branch_id':'1','date_from':start,'date_to':end,'compare_weekdays':True} | query)

    def record(self, c, day, count, sales, returns='0', **values):
        response=self.post(c,key='report-'+day+'-'+str(values.get('expected_version',0)),business_date=day,
                           sale_receipt_count=count,sales_amount_kzt=sales,refund_amount_kzt=returns,**values)
        self.assertEqual(response.status_code,200,response.text)

    def test_pair_only_latest_same_method_full_register_days_and_exact_weighting(self):
        c=self.client()
        self.real()
        self.record(c,'2026-01-01',3,'60')
        self.record(c,'2026-01-02',1,'240','50')
        self.record(c,'2026-01-03',2,'10')
        self.assertEqual(self.void(c,business_date='2026-01-03').status_code,200)
        self.record(c,'2026-01-04',1,'700',source_kind='pos_daily_summary')
        self.record(c,'2026-01-08',1,'90')
        self.record(c,'2026-01-08',1,'100.02','300',expected_version=1,correction_reason='Full branch totals')
        self.record(c,'2026-01-09',4,'200','25')
        self.record(c,'2026-01-10',2,'1000')
        self.record(c,'2026-01-11',7,'600')
        report=self.period(c,'2026-01-08','2026-01-12').json()
        self.assertEqual(report['observed_totals']['sale_receipt_count'],14)
        paired=report['comparison']
        self.assertEqual((paired['shift_days'],paired['matched_days']),(7,2))
        self.assertEqual([x['status'] for x in paired['pairs']],['paired','paired','uncovered','different_report_type','uncovered'])
        self.assertEqual(paired['pairs'][2]['previous_status'],'voided')
        self.assertEqual(paired['change'],{'sale_receipt_count':1,'sales_amount_kzt':'0.02','refund_amount_kzt':'275.00',
                                         'net_turnover_kzt':'-274.98','average_sale_receipt_kzt':'-15.00'})
        self.assertEqual(paired['current_totals']['average_sale_receipt_kzt'],'60.00')
        self.assertEqual(paired['previous_totals']['average_sale_receipt_kzt'],'75.00')
        original=self.period(c,'2026-01-08','2026-01-12',compare_weekdays=False).json()
        self.assertNotIn('comparison',original)
        self.assertEqual(original, {k:v for k,v in report.items() if k!='comparison'})

    def test_zero_receipts_refund_only_and_changed_prior_source(self):
        c=self.client()
        self.real()
        self.record(c,'2026-01-01',0,'0','125.25')
        self.record(c,'2026-01-08',1,'0')
        data=self.period(c,'2026-01-08','2026-01-08').json()['comparison']
        self.assertEqual(data['matched_days'],1)
        self.assertEqual(data['change']['net_turnover_kzt'],'125.25')
        self.assertIsNone(data['change']['average_sale_receipt_kzt'])
        with self.factory.begin() as db:
            old=db.scalar(select(CashDayRevision).where(CashDayRevision.business_date=='2026-01-01'))
            old.source_fingerprint='older-dataset-do-not-merge'
        isolated=self.period(c,'2026-01-08','2026-01-08').json()
        self.assertEqual(isolated['observed_totals']['sale_receipt_count'],1)
        self.assertEqual(isolated['comparison']['matched_days'],0)
        self.assertEqual(isolated['comparison']['pairs'][0]['status'],'different_source')
        self.assertIsNone(isolated['comparison']['change'])

    def test_previous_block_never_overlaps_and_matches_weekdays_across_leap_and_year_boundaries(self):
        c=self.client()
        for size in [1,6,7,8,14,15,28,29,31]:
            start=date(2024,2,25);end=start+timedelta(days=size-1)
            data=self.period(c,start.isoformat(),end.isoformat()).json()['comparison']
            self.assertEqual(data['shift_days'],7*((size+6)//7))
            self.assertLess(data['previous_date_to'],start.isoformat())
            self.assertEqual(len(data['pairs']),size)
            for pair in data['pairs']:
                self.assertEqual(date.fromisoformat(pair['current_date']).weekday(),date.fromisoformat(pair['previous_date']).weekday())
        jan=self.period(c,'2026-01-01','2026-01-01').json()['comparison']
        self.assertEqual(jan['previous_date_from'],'2025-12-25')
        self.assertIsNone(jan['current_totals'])
        self.assertEqual(self.period(c,'0001-01-01','0001-01-01').status_code,422)
        self.assertEqual(self.period(c,'2025-12-01','2026-01-01').status_code,422)
        self.assertEqual(self.period(c,'2026-01-01','2026-01-01',branch_id='2').status_code,403)

    def test_average_delta_is_rounded_once_after_weighting(self):
        c=self.client()
        self.real()
        self.record(c,'2026-01-01',3,'0.02')
        self.record(c,'2026-01-08',3,'0.01')
        data=self.period(c,'2026-01-08','2026-01-08').json()['comparison']
        self.assertEqual(data['previous_totals']['average_sale_receipt_kzt'],'0.01')
        self.assertEqual(data['current_totals']['average_sale_receipt_kzt'],'0.00')
        self.assertEqual(data['change']['average_sale_receipt_kzt'],'0.00')
