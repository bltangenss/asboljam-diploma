"""Comparable historical exposure, including real-mode service-day attestations."""

import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch

import test_day_finalization as fixture
from sqlalchemy import event, func, select

from apps.api.day_finalization import revoke_finalization
from apps.api.importing import insert_rows
from apps.api.db import (
    Audit,
    DayClosure,
    DayFinalization,
    Organization,
    OrganizationSource,
    Record,
    StockMovement,
    User,
)
from apps.api.kitchen_loss_comparison import (
    calendar_pairs,
    dates,
    inspect_day,
    summarize,
)

OLD = '2026-05-27'
NEW = fixture.DAY


def kitchen(sold, waste):
    return {
        'opening_portions': 0,
        'prepared_portions': sold + waste,
        'leftover_portions': 0,
        'waste_portions': waste,
        'staff_portions': 0,
        'other_out_portions': 0,
        'waste_reason': 'overproduction' if waste else None,
    }


class ComparisonMathTests(unittest.TestCase):
    def test_same_food_and_weekday_mix_cannot_change_the_adjusted_result(self):
        observation = {
            OLD: ('verified', {'A': (100, 40), 'B': (10, 0)}),
            NEW: ('verified', {'A': (10, 4), 'B': (100, 0)}),
        }
        report = summarize([(OLD, NEW)], observation)
        self.assertEqual(report['baseline']['waste_per_100_sold'], '36.36')
        self.assertEqual(report['comparison']['waste_per_100_sold'], '3.64')
        self.assertEqual(report['common_exposure_sold'], 20)
        self.assertEqual(
            report['standardized'],
            {'baseline_per_100': '20.00', 'comparison_per_100': '20.00', 'difference_per_100': '0.00'},
        )

    def test_unavailable_week_is_not_repaired_by_selecting_a_more_favorable_day(self):
        report_dates = calendar_pairs(
            dates(date(2026, 5, 13), date(2026, 5, 20)), dates(date(2026, 5, 27), date(2026, 6, 3))
        )
        self.assertIn(('2026-05-13', OLD), report_dates)
        self.assertIn(('2026-05-20', NEW), report_dates)
        observations = {day: ('missing_closure', {}) for row in report_dates for day in row}
        observations['2026-05-20'] = ('verified', {'a': (15, 0)})
        observations[OLD] = ('verified', {'a': (18, 1)})
        report = summarize(report_dates, observations)
        self.assertEqual(report['status'], 'no_comparable_pairs')
        self.assertIsNone(report['baseline']['waste_portions'])
        other = calendar_pairs([date(2026, 5, 26)], [date(2026, 6, 3)])
        self.assertEqual(other, [('2026-05-26', None), (None, NEW)])

    def test_zero_waste_counts_but_zero_sales_stockouts_and_absent_measurements_do_not(self):
        context = {'data_origin': 'SYNTHETIC'}

        def shift(obs):
            lines = [
                {
                    'meal_id': m,
                    'state': 'sold',
                    'units_sold': s,
                    'available_portions': 30,
                    'stockout_flag': out,
                    'promo': 0,
                    'price_kzt': '500',
                    'kitchen': kitchen(s, w) if w is not None else None,
                }
                for m, s, w, out in obs
            ]
            closed = SimpleNamespace(status='closed', data_origin='SYNTHETIC', is_open=1, lines=lines)
            records = {
                l['meal_id']: SimpleNamespace(
                    data={
                        'is_open': 1,
                        'data_origin': 'SYNTHETIC',
                        **{
                            k: l[k]
                            for k in (
                                'units_sold',
                                'available_portions',
                                'stockout_flag',
                                'promo',
                                'price_kzt',
                            )
                        },
                    }
                )
                for l in lines
            }
            return inspect_day(closed, records, context, None, None)

        first = shift([('A', 10, 0, 0), ('B', 0, 2, 0), ('C', 7, 0, 1), ('D', 4, None, 0)])
        other = shift([('A', 10, 1, 0), ('B', 8, 0, 0), ('C', 8, 0, 0), ('X', 5, 0, 0)])
        report = summarize([(OLD, NEW)], {OLD: first, NEW: other})
        self.assertEqual(report['coverage']['matched_meal_days'], 1)
        self.assertEqual(report['coverage']['excluded_meal_pairs'], 4)
        self.assertEqual(report['baseline']['waste_per_100_sold'], '0.00')
        self.assertEqual(report['comparison']['waste_per_100_sold'], '10.00')
        causes = {v['reason']: (v['baseline'], v['comparison']) for v in report['exclusions']}
        self.assertEqual(
            causes,
            {'absent_meal': (1, 1), 'missing_kitchen': (1, 0), 'stockout': (1, 0), 'zero_sales': (1, 0)},
        )


class LossComparisonApiTests(unittest.TestCase):
    setUpClass = classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    login = fixture.DayFinalizationTests.login
    command = fixture.DayFinalizationTests.command
    draft = fixture.DayFinalizationTests.draft
    close = fixture.DayFinalizationTests.close

    def setUp(self):
        fixture.DayFinalizationTests.setUp(self)
        clock = patch('apps.api.kitchen_loss_comparison.now', side_effect=lambda: self.instant.isoformat())
        clock.start()
        self.addCleanup(clock.stop)

    def report(self, viewer=None, **changes):
        params = {
            'branch_id': fixture.BRANCH,
            'baseline_from': OLD,
            'baseline_to': OLD,
            'comparison_from': NEW,
            'comparison_to': NEW,
        }
        return (viewer or self.client).get('/api/v1/kitchen-losses/comparison', params=params | changes)

    def pair(self):
        for day, sold, waste in ((OLD, 10, 2), (NEW, 20, 1)):
            self.draft(day=day, units=sold, kitchen=kitchen(sold, waste))
            response = self.close(day=day, declaration=fixture.DECLARATION if day == NEW else None)
            self.assertEqual(response.status_code, 200, response.text)

    def test_real_closed_pair_reads_only_published_measured_quantities_and_is_scoped(self):
        self.pair()
        analyst = self.login('analyst@service.test')
        other = self.login('other@service.test')

        def counts():
            with self.factory() as db:
                return [
                    db.scalar(select(func.count()).select_from(model))
                    for model in (DayClosure, DayFinalization, Record, Audit, StockMovement)
                ]

        before = counts()
        response = self.report(analyst)
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(
            (data['data_origin'], data['usage_mode'], data['status']), ('REAL', 'TEST', 'ready')
        )
        self.assertEqual(
            data['standardized'],
            {'baseline_per_100': '20.00', 'comparison_per_100': '5.00', 'difference_per_100': '-15.00'},
        )
        self.assertEqual(data['common_exposure_sold'], 10)
        self.assertEqual(
            data['date_pairs'],
            [
                {
                    'baseline_date': OLD,
                    'comparison_date': NEW,
                    'baseline_status': 'verified',
                    'comparison_status': 'verified',
                    'matched_meal_days': 1,
                }
            ],
        )
        self.assertEqual(data['meals'][0]['meal_id'], 'test-meal')
        self.assertNotIn('authorization_reference', response.text)
        self.assertEqual(self.report(other).status_code, 403)
        self.assertEqual(self.report(branch_id='other-branch').status_code, 403)
        self.assertEqual(counts(), before)

    def test_revocation_missing_seals_and_different_sources_never_become_measured_zero(self):
        self.draft(day=OLD, units=10, kitchen=kitchen(10, 2))
        with self.factory() as db:
            legacy = db.get(DayClosure, ('fixture', fixture.BRANCH, OLD))
            legacy.status = 'closed'
            legacy.version += 1
            db.commit()
        self.draft(day=NEW, units=20, kitchen=kitchen(20, 1))
        self.assertEqual(self.close(day=NEW).status_code, 200)
        data = self.report().json()
        self.assertEqual(data['date_pairs'][0]['baseline_status'], 'missing_seal')
        self.assertEqual(
            (data['baseline']['sold_portions'], data['comparison']['waste_portions']), (None, None)
        )
        with self.factory() as db:
            self.assertTrue(
                revoke_finalization(
                    db,
                    'fixture',
                    fixture.BRANCH,
                    NEW,
                    actor_id='manager',
                    reason='исправление отчёта смены',
                )
            )
            db.commit()
        self.assertEqual(self.report().json()['date_pairs'][0]['comparison_status'], 'invalid_seal')
        with self.factory() as db:
            db.get(OrganizationSource, 'fixture').mapping_version = 'other-registered-map'
            db.commit()
        self.assertEqual(self.report().json()['date_pairs'][0]['comparison_status'], 'source_mismatch')

    def test_source_identity_matches_settings_and_only_current_seals_and_names_are_used(self):
        self.pair()

        def checked():
            response = self.report()
            self.assertEqual(response.status_code, 200, response.text)
            settings = self.client.get('/api/v1/settings', params={'branch_id': fixture.BRANCH})
            self.assertEqual(settings.status_code, 200, settings.text)
            result = response.json()
            self.assertEqual(result['source'], settings.json()['data_context']['source'])
            self.assertEqual(set(result['source']), {'source_id', 'mapping_version', 'branch_id', 'purpose', 'version'})
            self.assertNotIn('not-enterprise-private-reference', response.text)
            return result

        first = checked()
        self.assertEqual(first['source'], dict(fixture.SOURCE, branch_id=fixture.BRANCH, purpose='test_fixture', version=1))
        self.assertEqual(first['meals'][0]['meal_name'], self.rows['meals'][0]['meal_name'])
        with self.factory.begin() as db:
            meal = db.scalars(select(Record).where(Record.organization_id == 'fixture', Record.kind == 'meals')).one()
            meal.data = dict(meal.data, data_origin='SYNTHETIC', meal_name='Foreign fixture label')
        result = checked()
        self.assertEqual(result['status'], 'ready')
        self.assertIsNone(result['meals'][0]['meal_name'])
        with self.factory.begin() as db:
            db.get(OrganizationSource, 'fixture').source_id = 'another-test-source'
        switched = checked()
        self.assertEqual(switched['source'], dict(first['source'], source_id='another-test-source'))
        self.assertEqual(switched['status'], 'no_comparable_pairs')
        self.assertEqual(switched['date_pairs'][0]['baseline_status'], 'source_mismatch')
        self.assertEqual(switched['date_pairs'][0]['comparison_status'], 'source_mismatch')
        self.assertIsNone(switched['standardized']['difference_per_100'])

    def test_synthetic_source_is_explicitly_null(self):
        with self.factory.begin() as db:
            db.get(Organization, 'fixture').data_policy = 'synthetic_only'
        response = self.report(baseline_from='2025-12-24', baseline_to='2025-12-24',
                               comparison_from='2025-12-31', comparison_to='2025-12-31')
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual((data['data_origin'], data['usage_mode'], data['source']), ('SYNTHETIC', 'DEMO', None))

    def test_sales_row_limit_applies_only_to_the_requested_branch(self):
        baseline, comparison = '2025-12-24', '2025-12-31'
        branch, neighbor = fixture.BRANCH, 'busy-branch'
        with self.factory.begin() as db:
            db.get(Organization, 'fixture').data_policy = 'synthetic_only'
            db.get(User, 'manager').branch_ids = [branch, neighbor]
            insert_rows(db, 'fixture', 'branches', [
                {'branch_id': neighbor, 'branch_name': 'Second fixture branch', 'data_origin': 'SYNTHETIC'},
            ])
            for day in (baseline, comparison):
                line = dict(meal_id='test-meal', units_sold=10, available_portions=12,
                            stockout_flag=0, promo=0, price_kzt='500')
                sale = dict(line, date=day, is_open=1, data_origin='SYNTHETIC')
                insert_rows(db, 'fixture', 'daily_sales', [
                    dict(sale, branch_id=neighbor),
                    dict(sale, branch_id=neighbor, meal_id='second-meal'),
                    dict(sale, branch_id=branch),
                ])
                db.add(DayClosure(organization_id='fixture', branch_id=branch, business_date=day,
                                  status='closed', version=2, is_open=1, data_origin='SYNTHETIC',
                                  created_by='manager', updated_by='manager', batch_ids=[],
                                  lines=[dict(line, state='sold', kitchen=kitchen(10, 2))]))

        periods = dict(baseline_from=baseline, baseline_to=baseline,
                       comparison_from=comparison, comparison_to=comparison)
        with patch('apps.api.kitchen_loss_comparison.MAX_MEAL_DAYS', 2):
            small = self.report(branch_id=branch, **periods)
            busy = self.report(branch_id=neighbor, **periods)
        self.assertEqual(small.status_code, 200, small.text)
        report = small.json()
        self.assertEqual((report['branch_id'], report['status'], report['coverage']['matched_meal_days']),
                         (branch, 'ready', 1))
        self.assertEqual((report['baseline']['sold_portions'], report['comparison']['waste_portions']), (10, 2))
        # The second branch has no closure lines, so only the sales-row guard can produce this rejection.
        self.assertEqual(busy.status_code, 422, busy.text)
        self.assertEqual(busy.json()['detail']['code'], 'KITCHEN_COMPARISON_LIMIT')

    def test_published_kitchen_or_sales_changed_after_closing_is_excluded(self):
        self.pair()
        with self.factory() as db:
            closure = db.get(DayClosure, ('fixture', fixture.BRANCH, OLD))
            closure.lines = [dict(r, kitchen=kitchen(r['units_sold'], 7)) for r in closure.lines]
            sale = db.scalars(
                select(Record).where(
                    Record.organization_id == 'fixture',
                    Record.kind == 'daily_sales',
                    Record.branch_id == fixture.BRANCH,
                    Record.data['date'].as_string() == NEW,
                )
            ).one()
            sale.data = dict(sale.data, units_sold=15)
            db.commit()
        report = self.report().json()
        self.assertEqual(report['status'], 'no_comparable_pairs')
        self.assertEqual(
            [report['date_pairs'][0][k] for k in ('baseline_status', 'comparison_status')],
            ['invalid_seal', 'invalid_seal'],
        )

    def test_bounds_overlap_future_and_missing_day(self):
        for query in (
            {'baseline_from': '2026-04-01'},
            {'comparison_from': OLD},
            {'comparison_to': '2026-06-04'},
        ):
            self.assertEqual(self.report(**query).status_code, 422)
        report = self.report().json()
        self.assertEqual(
            report['coverage'],
            {
                'calendar_pairs': 1,
                'eligible_calendar_pairs': 0,
                'matched_meal_days': 0,
                'unpaired_dates': 0,
                'excluded_meal_pairs': 0,
            },
        )
        self.assertTrue(all(v is None for v in report['standardized'].values()))

    def test_bulk_query_count_does_not_scale_with_calendar_and_large_comparisons_stop(self):
        self.pair()
        queries = []

        def count_selects(connection, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith('SELECT'):
                queries.append(statement)

        engine = self.app.state.engine
        event.listen(engine, 'before_cursor_execute', count_selects)
        self.addCleanup(event.remove, engine, 'before_cursor_execute', count_selects)
        self.assertEqual(self.report().json()['status'], 'ready')
        short_request = len(queries)
        queries.clear()
        long_request = self.report(
            baseline_from='2026-04-09',
            baseline_to='2026-05-06',
            comparison_from='2026-05-07',
            comparison_to=NEW,
        )
        self.assertEqual(long_request.status_code, 200, long_request.text)
        self.assertLessEqual(len(queries), short_request)
        self.assertGreater(short_request, 0)
        with patch('apps.api.kitchen_loss_comparison.MAX_MEAL_DAYS', 1):
            capped = self.report()
        self.assertEqual(capped.status_code, 422)
        self.assertIn('KITCHEN_COMPARISON_LIMIT', capped.text)
        with self.factory() as db:
            db.add(
                User(
                    id='warehouse',
                    organization_id='fixture',
                    role='warehouse',
                    branch_ids=[fixture.BRANCH],
                    email='warehouse@service.test',
                    password_hash=self.password_hash,
                )
            )
            db.commit()
        self.assertEqual(self.report(self.login('warehouse@service.test')).status_code, 403)
