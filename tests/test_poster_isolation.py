"""Changes between human review and confirmation, using a local fake Poster reader."""
from copy import deepcopy
import json
import os
import unittest
from unittest.mock import patch

from sqlalchemy import func, select

from apps.api.db import Audit, DayClosure
import test_poster_day_close as fixture


class PosterIsolationTests(unittest.TestCase):
    setUpClass = classmethod(fixture.PosterDayTests.setUpClass.__func__)
    setUp = fixture.PosterDayTests.setUp
    login = fixture.PosterDayTests.login
    call = fixture.PosterDayTests.call
    preview = fixture.PosterDayTests.preview
    apply = fixture.PosterDayTests.apply

    def saved_count(self):
        with self.factory() as db:
            return db.scalar(select(func.count()).select_from(Audit).where(Audit.action=='day_close.poster_sales_prefilled'))

    def test_redistributed_modifier_sales_require_review_with_same_meal_total(self):
        report = self.preview().json()
        self.assertEqual(report['preview'][0]['units_sold'],15)
        self.vendor = [fixture.product(count='8.00'), fixture.product(modifier='2',count='7'), fixture.product(pid='40')]
        stale = self.apply(report)
        self.assertEqual(stale.status_code,409,stale.text)
        self.assertEqual(stale.json()['detail']['code'],'POSTER_REVIEW_REQUIRED')
        refreshed = self.preview().json()
        self.assertEqual(refreshed['preview'][0]['units_sold'],15)
        self.assertNotEqual(refreshed['proposal_sha256'],report['proposal_sha256'])
        self.assertEqual(self.saved_count(),0)

    def test_reordered_rows_and_equivalent_integer_notation_are_accepted(self):
        report = self.preview().json()
        self.vendor = [fixture.product(pid='40'), fixture.product(modifier='2',count='3'), fixture.product(count=12)]
        same = self.preview().json()
        self.assertEqual(report['proposal_sha256'],same['proposal_sha256'])
        self.assertEqual(self.apply(report).status_code,200)
        self.assertEqual(self.saved_count(),1)

    def test_rotation_requires_new_review_but_completed_receipt_replays_without_provider(self):
        self.app.state.poster_products_reader = lambda *_: deepcopy(self.vendor)
        report = self.preview().json()
        with patch.dict(os.environ,ASBOLJAM_POSTER_READ_TOKEN='fixture-rotated-first'):
            stale = self.apply(report)
            self.assertEqual(stale.status_code,409,stale.text)
            self.assertEqual(stale.json()['detail']['code'],'POSTER_REVIEW_REQUIRED')
            self.assertEqual(self.saved_count(),0)
            fresh = self.preview().json()
            self.assertNotEqual(report['proposal_sha256'],fresh['proposal_sha256'])
            result = self.apply(fresh)
            self.assertEqual(result.status_code,200,result.text)
        def unexpected(*_):
            self.fail('A completed receipt must not read another report')
        self.app.state.poster_products_reader = unexpected
        with patch.dict(os.environ,ASBOLJAM_POSTER_READ_TOKEN='fixture-rotated-second'):
            replay = self.apply(fresh)
        self.assertEqual(replay.status_code,200,replay.text)
        self.assertEqual(replay.json(),result.json())
        self.assertEqual(self.saved_count(),1)

    def test_manual_shift_change_while_pos_response_is_pending_preserves_staff_entry(self):
        original = self.preview().json()
        staff = self.login('manager@service.test')
        line = dict(meal_id='test-meal',state='sold',units_sold=27,available_portions=31,stockout_flag=0,promo=0,price_kzt='1550')
        def while_waiting(*_):
            saved = self.call('',dict(**self.day,is_open=1,lines=[line]),method='PUT',client=staff)
            self.assertEqual(saved.status_code,200,saved.text)
            return deepcopy(self.vendor)
        self.app.state.poster_products_reader = while_waiting
        response = self.apply(original)
        self.assertEqual(response.status_code,409,response.text)
        self.assertEqual(response.json()['detail']['code'],'STALE_VERSION')
        with self.factory() as db:
            day = db.scalars(select(DayClosure)).one()
            self.assertEqual((day.version,day.status,day.lines[0]['units_sold'],day.lines[0]['price_kzt']),(1,'draft',27,'1550'))
        self.assertEqual(self.saved_count(),0)

    def test_one_unmapped_row_blocks_valid_quantities_for_the_entire_report(self):
        self.vendor = [fixture.product(count='18'),fixture.product(modifier='2',count='0'),fixture.product(pid='999')]
        report = self.preview().json()
        self.assertEqual(report['preview'][0]['units_sold'],18)
        self.assertEqual(report['poster']['unmapped'],[dict(product_id='999',modification_id='0')])
        self.assertFalse(report['can_apply'])
        self.assertIsNone(report['proposal_sha256'])
        self.assertEqual(self.saved_count(),0)

    def test_partial_family_of_modifiers_stays_unknown_until_all_counts_are_observed(self):
        self.vendor = [fixture.product(count='18')]
        partial = self.preview().json()
        self.assertFalse(partial['can_apply'])
        self.assertIsNone(partial['proposal_sha256'])
        self.assertIn('missing_mapped_variant',[r['reason'] for r in partial['poster']['unsupported']])
        self.vendor.append(fixture.product(modifier='2',count=0))
        complete = self.preview().json()
        self.assertTrue(complete['can_apply'])
        self.assertEqual(complete['preview'][0]['units_sold'],18)

    def test_fully_absent_separate_meal_is_left_unfilled(self):
        from apps.api.importing import insert_rows
        with self.factory() as db:
            insert_rows(db,'fixture','meals',[dict(meal_id='second-dish',meal_name='Unreported dish',base_price_kzt='230',data_origin='REAL')])
            db.commit()
        self.binding['products'].append(dict(product_id='99',modification_id='0',meal_id='second-dish'))
        self.config.write_text(json.dumps(self.binding),encoding='utf-8')
        complete = self.preview().json()
        self.assertTrue(complete['can_apply'])
        saved = self.apply(complete)
        self.assertEqual(saved.status_code,200,saved.text)
        self.assertIsNone(next(row for row in saved.json()['meals'] if row['meal_id']=='second-dish')['entry'])
