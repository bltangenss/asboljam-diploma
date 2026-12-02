"""Confirmed service availability is distinct from eventual sales or a closed location."""

import unittest
from copy import deepcopy

import test_day_finalization as fixture
from sqlalchemy import func, select

from apps.api.db import (
    Audit,
    DayClosure,
    DayFinalization,
    OrganizationSource,
    ReconciliationSnapshot,
    Record,
)
from apps.api.importing import insert_rows

MEAL = 'test-meal'
REFERENCE = 'other-test-meal'


def sold(meal=MEAL, units=10, stockout=0, times=None):
    return {
        'meal_id': meal,
        'state': 'sold',
        'units_sold': units,
        'available_portions': max(10, units),
        'price_kzt': '1000',
        'stockout_flag': stockout,
        'promo': 0,
        **(times or {}),
    }


class ServingInterruptionsTests(unittest.TestCase):
    setUpClass = classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    login = fixture.DayFinalizationTests.login
    command = fixture.DayFinalizationTests.command
    close = fixture.DayFinalizationTests.close

    def setUp(self):
        fixture.DayFinalizationTests.setUp(self)
        with self.factory.begin() as db:
            insert_rows(
                db,
                'fixture',
                'meals',
                [
                    {
                        'meal_id': REFERENCE,
                        'meal_name': 'Other fixture meal',
                        'base_price_kzt': '1000',
                        'data_origin': 'REAL',
                    }
                ],
            )

    def service_day(self, day, line=None, is_open=1):
        lines = [line, sold(REFERENCE)] if is_open else []
        draft = self.command(
            '',
            {
                'branch_id': fixture.BRANCH,
                'business_date': day,
                'expected_version': 0,
                'is_open': is_open,
                'lines': lines,
            },
            method='PUT',
        )
        self.assertEqual(draft.status_code, 200, draft.text)
        committed = self.close(day=day, declaration=fixture.DECLARATION if day == fixture.DAY else None)
        self.assertEqual(committed.status_code, 200, committed.text)

    def review(self, *, client=None, days=7, end=fixture.DAY):
        return (client or self.client).get(
            '/api/v1/forecast-review',
            params={
                'branch_id': fixture.BRANCH,
                'days': days,
                'end_date': end,
            },
        )

    def meal_rows(self, report):
        return {
            day['date']: line
            for day in report['days']
            for line in day['rows']
            if line['meal_id'] == MEAL
        }

    def test_closed_days_expose_measured_times_and_an_offered_zero_sale_without_guessing(self):
        known, no_stockout, uncertain = '2026-05-28', '2026-05-29', '2026-05-30'
        closed, off_menu = '2026-05-31', '2026-06-01'
        self.service_day(
            known, sold(stockout=1, times={'stockout_time': '12:40', 'replenished_time': '13:05'})
        )
        self.service_day(no_stockout, sold(units=0))
        self.service_day(uncertain, sold(stockout=1))
        self.service_day(closed, is_open=0)
        self.service_day(off_menu, {'meal_id': MEAL, 'state': 'not_offered'})
        analyst = self.login('analyst@service.test')

        def counts():
            with self.factory() as db:
                return [
                    db.scalar(select(func.count()).select_from(table))
                    for table in (DayClosure, DayFinalization, Record, Audit, ReconciliationSnapshot)
                ]

        original = counts()
        response = self.review(client=analyst)
        self.assertEqual(response.status_code, 200, response.text)
        report = response.json()
        self.assertEqual(
            report['source'],
            {
                'source_id': fixture.SOURCE['source_id'],
                'mapping_version': fixture.SOURCE['mapping_version'],
                'branch_id': fixture.BRANCH,
                'purpose': 'test_fixture',
                'version': 1,
            },
        )
        self.assertNotIn('authorization_reference', response.text)
        rows = self.meal_rows(report)
        self.assertEqual(
            {k for k, v in rows.items() if v['offering_status'] == 'offered'},
            {known, no_stockout, uncertain},
        )
        self.assertEqual(
            [rows[d]['offering_status'] for d in (closed, off_menu)], ['not_offered', 'not_offered']
        )
        self.assertEqual((rows[no_stockout]['actual_units'], rows[no_stockout]['stockout']), (0, False))
        self.assertEqual(
            (rows[known]['stockout'], rows[known]['stockout_time'], rows[known]['replenished_time']),
            (True, '12:40', '13:05'),
        )
        self.assertEqual(
            (
                rows[uncertain]['stockout'],
                rows[uncertain]['stockout_time'],
                rows[uncertain]['replenished_time'],
            ),
            (True, None, None),
        )
        self.assertEqual(counts(), original)

    def test_legacy_unsealed_sales_and_changed_source_never_become_offered_evidence(self):
        day = '2026-06-02'
        self.service_day(day, sold())
        # The same records can exist in a pre-finalization, unsealed closure on another date.
        legacy = '2026-06-01'
        with self.factory.begin() as db:
            good = db.get(DayClosure, ('fixture', fixture.BRANCH, day))
            db.add(
                DayClosure(
                    organization_id='fixture',
                    branch_id=fixture.BRANCH,
                    business_date=legacy,
                    status='closed',
                    version=2,
                    is_open=1,
                    lines=deepcopy(good.lines),
                    data_origin='REAL',
                    created_by='manager',
                    updated_by='manager',
                )
            )
            facts = db.scalars(
                select(Record.data).where(
                    Record.organization_id == 'fixture',
                    Record.kind == 'daily_sales',
                    Record.branch_id == fixture.BRANCH,
                    Record.data['date'].as_string() == day,
                )
            )
            insert_rows(db, 'fixture', 'daily_sales', [dict(f, date=legacy) for f in facts])
        before = self.meal_rows(self.review().json())
        self.assertEqual(
            (before[legacy]['fact_status'], before[legacy]['offering_status']), ('closed', 'unknown')
        )
        self.assertEqual(before[day]['offering_status'], 'offered')
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'fixture').mapping_version = 'updated-map'
        changed = self.review().json()
        self.assertEqual(changed['source']['mapping_version'], 'updated-map')
        self.assertEqual(self.meal_rows(changed)[day]['offering_status'], 'unknown')
        self.assertFalse(
            next(d for d in changed['days'] if d['date'] == day)['fact_finalization']['valid']
        )

    def test_reopen_and_recaptured_canonical_sale_are_distinct_from_a_no_stockout_day(self):
        day = '2026-06-02'
        self.service_day(day, sold(stockout=1, times={'stockout_time': '12:40'}))
        self.assertEqual(self.meal_rows(self.review().json())[day]['offering_status'], 'offered')
        reopened = self.command(
            '/reopen',
            {
                'branch_id': fixture.BRANCH,
                'business_date': day,
                'expected_version': 2,
                'reason': 'Fixture review of register figures',
            },
        )
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(self.meal_rows(self.review().json())[day]['offering_status'], 'unknown')
        self.assertEqual(
            self.close(
                day=day, version=3, declaration=None, reason='Verified fixture quantities'
            ).status_code,
            200,
        )
        with self.factory.begin() as db:
            receipt = db.scalars(
                select(Record).where(
                    Record.organization_id == 'fixture',
                    Record.kind == 'daily_sales',
                    Record.data['date'].as_string() == day,
                    Record.data['meal_id'].as_string() == MEAL,
                )
            ).one()
            receipt.data = dict(receipt.data, stockout_flag=0)
        row = self.meal_rows(self.review().json())[day]
        self.assertEqual(
            (row['offering_status'], row['fact_status']), ('unknown', 'changed_after_closure')
        )
