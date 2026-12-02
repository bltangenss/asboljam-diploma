"""The SQL read model must preserve the original full-history diagnostics and inbox keys."""

import random
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import test_stock_api as http_fixture
from database_fixture import isolated_database_url
from sqlalchemy import event, insert
from sqlalchemy.orm import sessionmaker

from apps.api.db import NotificationReceipt, Organization, Record, make_engine, migrate
from apps.api.engine import history_coverage
from apps.api.importing import insert_rows, rows_for
from apps.api.workday_history import history_for_workday, monthly_sales
from apps.api.workday_tasks import workday_tasks


class WorkdayCalendarTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='workday-query-')
        self.addCleanup(folder.cleanup)
        self.engine = make_engine(
            isolated_database_url('sqlite:///' + (Path(folder.name) / 'test.sqlite').as_posix())
        )
        self.addCleanup(self.engine.dispose)
        migrate(self.engine)
        self.sessions = sessionmaker(self.engine)
        self.user = SimpleNamespace(
            id='viewer', organization_id='org', branch_ids=['001'], role='manager'
        )
        with self.sessions.begin() as db:
            db.add(
                Organization(
                    id='org',
                    name='Artificial workday',
                    timezone='Asia/Qyzylorda',
                    currency='KZT',
                    data_policy='synthetic_only',
                    provenance='fixture',
                )
            )
            insert_rows(
                db,
                'org',
                'meals',
                [
                    {
                        'meal_id': 'continuous',
                        'meal_name': 'M',
                        'base_price_kzt': '5',
                        'data_origin': 'SYNTHETIC',
                    }
                ],
            )

    def add(self, db, meal_days, branch='001', organization='org', prefix='facts', json_branch=None):
        db.execute(
            insert(Record),
            [
                {
                    'organization_id': organization,
                    'kind': 'daily_sales',
                    'branch_id': branch,
                    'natural_key': f'{prefix}-{j}',
                    'data': {
                        'branch_id': json_branch or branch,
                        'meal_id': meal,
                        'date': day,
                        'units_sold': 0,
                        'available_portions': 2,
                        'stockout_flag': 0,
                        'promo': 0,
                        'is_open': 1,
                        'price_kzt': '5',
                        'data_origin': 'SYNTHETIC',
                    },
                }
                for j, (meal, day) in enumerate(meal_days)
            ],
        )

    def test_month_masks_match_engine_with_leap_days_gaps_ended_and_bad_input_dates(self):
        rng = random.Random(5180)
        first = date(2023, 11, 17)
        scope = [(first + timedelta(days=d)).isoformat() for d in range(804)]
        facts = [('continuous', d) for d in scope] + [('short', d) for d in scope[-25:]]
        facts += [
            ('retired', scope[0]),
            ('retired', scope[284]),
            ('leap', '2024-02-29'),
            ('century', '1900-02-29'),
        ]
        facts += [(f'random-{i}', d) for i in range(6) for d in scope if rng.random() > 0.035]
        facts += [
            ('continuous', scope[10]),
            ('bad', '2024-02-30'),
            ('bad', '2025-00-08'),
            ('bad', '2025-12-00'),
            ('bad', '2025-12-1,'),
            ('bad', '20250101'),
            ('bad', '0000-02-11'),
            ('bad', '2025-02-29'),
        ]
        with self.sessions.begin() as db:
            self.add(db, facts)
            self.add(db, [('wrong-json', scope[0])], prefix='bad-branch', json_branch='002')
            self.add(db, [('other-org', scope[0])], organization='other')
            self.add(db, [('other-branch', scope[0])], branch='2', prefix='other-branch')
        with self.sessions() as db:
            raw = rows_for(db, 'org', 'daily_sales', '001')
            # First day, 83/84 day threshold, leap day, fractional months and the fixed demo origin.
            for cutoff in (
                scope[0],
                scope[82],
                scope[83],
                '2024-02-29',
                '2024-03-01',
                '2025-12-31',
                scope[-1],
            ):
                self.assertEqual(
                    history_for_workday(db, 'org', '001', cutoff),
                    history_coverage(raw, '001', cutoff),
                    cutoff,
                )
            projected = list(monthly_sales(db, 'org', '001', scope[-1]))
            self.assertLess(len(projected), len(raw) // 15)

    def test_query_count_is_constant_and_old_lots_receipts_and_sources_do_not_create_tasks(self):
        statements = []

        def trace(conn, cursor, sql, params, ctx, many):
            if sql.lstrip().upper().startswith('SELECT'):
                statements.append(sql)

        event.listen(self.engine, 'before_cursor_execute', trace)
        self.addCleanup(event.remove, self.engine, 'before_cursor_execute', trace)
        with self.sessions() as db:
            workday_tasks(db, self.user, '001')
        small = len(statements)
        with self.sessions.begin() as db:
            start = date(2024, 1, 1)
            self.add(
                db,
                [
                    (str(meal), (start + timedelta(days=d)).isoformat())
                    for d in range(731)
                    for meal in range(7)
                ],
            )
            lots = [
                {
                    'ingredient_id': 'rice',
                    'lot_id': str(n),
                    'branch_id': '001',
                    'snapshot_date': (start + timedelta(days=n)).isoformat(),
                    'expiry_date': '2025-01-01',
                    'on_hand_qty': '2',
                    'unit': 'kg',
                    'data_origin': 'SYNTHETIC',
                }
                for n in range(700)
            ]
            insert_rows(db, 'org', 'inventory_lots', lots)
            db.execute(
                insert(NotificationReceipt),
                [
                    {
                        'id': str(i),
                        'organization_id': 'org',
                        'branch_id': '001',
                        'user_id': 'viewer',
                        'notification_key': f'{i:064x}',
                    }
                    for i in range(750)
                ],
            )
        statements.clear()
        with self.sessions() as db:
            result = workday_tasks(db, self.user, '001')
            self.assertEqual(len(statements), small)
            self.assertNotIn('LOTS_EXPIRING', [t['code'] for t in result['items']])
            self.assertFalse(any(t['viewed'] for t in result['items']))

            def legacy(session, org, branch, origin):
                return history_coverage(rows_for(session, org, 'daily_sales', branch), branch, origin)

            with patch('apps.api.workday_tasks.history_for_workday', side_effect=legacy):
                self.assertEqual(workday_tasks(db, self.user, '001'), result)


class WorkdaySnapshotTests(unittest.TestCase):
    setUp = http_fixture.StockApiTests.setUp
    client = http_fixture.StockApiTests.client

    def test_read_and_its_history_cannot_observe_different_commits(self):
        client = self.client('Aanalyst')
        path = '/api/v1/workday-tasks?branch_id=001'
        before = client.get(path).json()

        def publish(db, org, branch, cutoff):
            with self.factory.begin() as writer:
                insert_rows(
                    writer,
                    org,
                    'daily_sales',
                    [
                        {
                            'branch_id': branch,
                            'date': cutoff,
                            'meal_id': 'extra-retired',
                            'units_sold': 0,
                            'available_portions': 0,
                            'stockout_flag': 0,
                            'is_open': 1,
                            'promo': 0,
                            'price_kzt': '4',
                            'data_origin': 'SYNTHETIC',
                        }
                    ],
                )
            return history_for_workday(db, org, branch, cutoff)

        with patch('apps.api.workday_tasks.history_for_workday', side_effect=publish):
            middle = client.get(path)
        self.assertEqual(middle.status_code, 200, middle.text)
        self.assertEqual(middle.json(), before)
        after = client.get(path).json()
        self.assertIn('extra-retired', {m['meal_id'] for m in after['readiness']['history']['meals']})
        self.assertNotEqual(after['items'], before['items'])
