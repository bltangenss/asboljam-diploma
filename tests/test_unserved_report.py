"""Observed staff counts, closed day coverage and source isolation on generated REAL/TEST data."""
import unittest
from sqlalchemy import event, select

from apps.api.db import DayClosure, Organization, OrganizationSource, Record, User
from apps.api.importing import insert_rows
import test_day_finalization as fixture
from apps.api.unserved_report import _stockouts


class UnservedReportTests(unittest.TestCase):
    setUpClass = classmethod(fixture.DayFinalizationTests.setUpClass.__func__)
    setUp = fixture.DayFinalizationTests.setUp
    login = fixture.DayFinalizationTests.login
    command = fixture.DayFinalizationTests.command
    close = fixture.DayFinalizationTests.close

    def add_menu(self, extra_meals=('only-unknown', 'known-zero')):
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'meals', [dict(self.rows['meals'][0], meal_id=mid, meal_name=mid)
                                                 for mid in extra_meals])

    def write(self, day, observations, *, version=0, finish=True, menu=('test-meal', 'only-unknown', 'known-zero'), times=None):
        lines = []
        if observations is not None:
            for meal in menu:
                if meal not in observations:
                    lines.append(dict(meal_id=meal, state='not_offered'))
                    continue
                line = dict(meal_id=meal, state='sold', units_sold=2, available_portions=2,
                            stockout_flag=1, promo=0, price_kzt='100')
                if observations[meal] is not None:
                    line['unserved_portions'] = observations[meal]
                if times and meal in times:
                    line['stockout_time'], line['replenished_time'] = times[meal]
                lines.append(line)
        saved = self.command('', dict(branch_id=fixture.BRANCH, business_date=day, expected_version=version,
                                      is_open=int(observations is not None), lines=lines), method='PUT')
        self.assertEqual(saved.status_code, 200, saved.text)
        if finish:
            closed = self.close(day=day, version=version+1, declaration=None)
            self.assertEqual(closed.status_code, 200, closed.text)

    def get(self, start='2026-05-29', end='2026-06-03', *, actor=None, branch=fixture.BRANCH, **extra):
        return (actor or self.client).get('/api/v1/kitchen-losses/unserved',params={
            'branch_id':branch,'date_from':start,'date_to':end, **extra})

    def test_distinct_days_zero_unknown_partial_pagination_csv_isolation_and_reopen(self):
        self.add_menu()
        self.write('2026-05-29', {'test-meal':None, 'only-unknown':None, 'known-zero':0})
        self.write('2026-05-30', {'test-meal':0, 'only-unknown':None})
        self.write('2026-05-31', {'test-meal':7})
        self.write('2026-06-01', None)
        self.write('2026-06-02', {'test-meal':99}, finish=False)
        with self.factory.begin() as db:
            insert_rows(db, 'fixture', 'daily_sales', [dict(self.rows['daily_sales'][0], date=fixture.DAY,stockout_flag=1)])
            for org, branch in [('fixture','another-branch'), ('other',fixture.BRANCH)]:
                db.add(DayClosure(organization_id=org, branch_id=branch, business_date=fixture.DAY,
                                  is_open=1, status='closed', version=2, data_origin='REAL', created_by='fixture',
                                  updated_by='fixture', batch_ids=[], lines=[dict(meal_id='other-only',state='sold',
                                  stockout_flag=1,unserved_portions=999)]))
        first = self.get(limit=1).json()
        self.assertEqual(first['coverage'], dict(calendar_days=6,closed_service_days=3,closed_without_service_days=1,
                         missing_days=1,draft_days=1,excluded_closed_days=0,distinct_stockout_days=3))
        self.assertEqual(first['totals'], dict(cases=6,counted_cases=3,zero_cases=2,unknown_cases=3,unserved_from_counted=7))
        self.assertEqual((first['total_meals'],first['next_cursor']),(3,1))
        meal = first['meals'][0]
        self.assertEqual((meal['meal_id'],meal['stockout_days'],meal['counted_cases'],meal['unknown_cases'],
                          meal['unserved_from_counted']),('test-meal',3,2,1,7))
        self.assertEqual(meal['zero_cases'],1)
        self.assertEqual([item['unserved_portions'] for item in meal['observations']],[7,0,None])
        self.assertTrue(all(item['closure_version']==2 for item in meal['observations']))
        rest = self.get(cursor=1,limit=2).json()
        self.assertEqual(rest['totals'],first['totals'])
        self.assertIsNone(rest['next_cursor'])
        self.assertEqual([(r['meal_id'],r['unserved_from_counted']) for r in rest['meals']],
                         [('only-unknown',None),('known-zero',0)])
        reopened = self.command('/reopen', dict(branch_id=fixture.BRANCH, business_date='2026-05-31',
                                    expected_version=2, reason='Staff observation correction'))
        self.assertEqual(reopened.status_code,200,reopened.text)
        pending = self.get().json()
        self.assertEqual(pending['coverage']['draft_days'],2)
        self.assertEqual(pending['totals'],dict(cases=5,counted_cases=2,zero_cases=2,unknown_cases=3,unserved_from_counted=0))
        self.write('2026-05-31', {'test-meal':4}, version=3)
        updated = self.get().json()
        self.assertEqual(updated['coverage'],first['coverage'])
        self.assertEqual(updated['totals'],dict(cases=6,counted_cases=3,zero_cases=2,unknown_cases=3,unserved_from_counted=4))
        self.assertEqual(updated['meals'][0]['observations'][0],
                         dict(business_date='2026-05-31',closure_version=5,unserved_portions=4))

    def test_privacy_source_remap_limits_and_unknown_facts(self):
        self.add_menu()
        self.write('2026-06-02', {'test-meal':None})
        analyst = self.login('analyst@service.test')
        response = self.get(actor=analyst)
        self.assertEqual(response.status_code,200,response.text)
        self.assertNotIn('authorization_reference',response.text)
        self.assertIsNone(response.json()['totals']['unserved_from_counted'])
        self.assertEqual(self.get(actor=analyst,branch='another-branch').status_code,403)
        self.assertEqual(self.get(actor=self.login('other@service.test')).status_code,403)
        with self.factory.begin() as db:
            source = db.get(OrganizationSource,'fixture')
            source.mapping_version = 'different-reference'
            db.add(User(id='stock-only',organization_id='fixture',email='stock-only@unit.test',role='warehouse',
                        password_hash=self.password_hash,branch_ids=[fixture.BRANCH]))
        self.assertEqual(self.get(actor=self.login('stock-only@unit.test')).status_code,403)
        remapped = self.get().json()
        self.assertEqual(remapped['coverage']['excluded_closed_days'],1)
        self.assertEqual(remapped['meals'],[])
        self.assertIsNone(remapped['totals']['unserved_from_counted'])
        for args in [('2026-06-02','2026-06-01'),('2026-01-01','2026-05-01'),('2026-06-01','2026-06-04')]:
            with self.subTest(args=args): self.assertEqual(self.get(*args).status_code,422)
        for bounds in [dict(limit=0),dict(limit=51),dict(cursor=-1)]:
            self.assertEqual(self.get(**bounds).status_code,422)
        self.assertEqual(_stockouts([dict(meal_id='a',state='sold',stockout_flag=1)]*2),None)
        for count in ('7',-1,True,1_000_000_001):
            self.assertIsNone(_stockouts([dict(meal_id='a',state='sold',stockout_flag=1,unserved_portions=count)]))

    def test_planning_filters_exact_dish_and_current_closures_before_plan(self):
        menu = ('test-meal', '001', '1')
        self.add_menu(menu[1:])
        self.write('2026-05-05', {'001': 77}, menu=menu)  # before the 28-day interval
        self.write('2026-05-06', {'1': 42}, menu=menu)
        self.write('2026-05-30', {'001': 0, '1': 9}, menu=menu)
        self.write('2026-06-01', {'001': None}, menu=menu)
        self.write('2026-06-02', {'001': 7}, menu=menu)
        base = dict(start='2026-05-06', end='2026-06-02', before_plan_date='2026-06-03', limit=1)
        scoped = self.get(meal_id='001', **base)
        self.assertEqual(scoped.status_code, 200, scoped.text)
        doc = scoped.json()
        self.assertEqual((doc['meal_id'], doc['before_plan_date'], doc['total_meals'], doc['next_cursor']),
                         ('001', '2026-06-03', 1, None))
        self.assertEqual(doc['coverage']['closed_service_days'], 4)
        self.assertEqual(doc['coverage']['distinct_stockout_days'], 3)
        self.assertEqual(doc['totals'], dict(cases=3,counted_cases=2,zero_cases=1,unknown_cases=1,unserved_from_counted=7))
        self.assertEqual([row['meal_id'] for row in doc['meals']], ['001'])
        self.assertEqual([(row['units_sold'], row['unserved_portions']) for row in doc['meals'][0]['observations']],
                         [(2, 7), (2, None), (2, 0)])
        for invalid in [None, -1, '2', True, 1_000_000_001]:
            legacy = dict(meal_id='001', state='sold', stockout_flag=1, unserved_portions=7, units_sold=invalid)
            self.assertIsNone(_stockouts([legacy], include_sales=True)[0][1]['units_sold'])
        self.assertEqual(self.get(meal_id='1', **base).json()['totals']['unserved_from_counted'], 51)
        empty = self.get(meal_id='0001', **base).json()
        self.assertEqual((empty['total_meals'],empty['meals'],empty['totals']['unserved_from_counted']), (0,[],None))
        self.assertEqual(empty['coverage']['distinct_stockout_days'], 0)
        self.assertNotIn('meal_id', self.get().json())
        self.assertNotIn('before_plan_date', self.get().json())
        self.assertEqual(self.get(meal_id='001', **dict(base, before_plan_date='2026-06-02')).status_code,422)
        self.assertEqual(self.get(meal_id='001', **dict(base, start='2026-05-07')).status_code,422)
        self.assertEqual(self.get(**base).status_code,422)
        late = self.get('2026-05-07','2026-06-03',meal_id='001',before_plan_date='2026-07-01')
        self.assertEqual(late.status_code,200,late.text)  # Business date is June 3 at the fixture's clock.
        self.assertEqual(self.get(branch='other-branch', meal_id='001', **base).status_code,403)

    def test_signed_time_marks_keep_only_a_same_day_recorded_interval(self):
        self.add_menu()
        self.write('2026-05-29', {'test-meal':7,'known-zero':0},
                   times={'test-meal':('13:30','13:55'),'known-zero':('00:00','00:00')})
        self.write('2026-05-30', {'test-meal':None,'known-zero':0},
                   times={'test-meal':('23:50','00:10'),'known-zero':('09:05',None)})
        self.write('2026-05-31', {'test-meal':None,'known-zero':None},times={'test-meal':(None,'18:45')})
        report = self.get().json()
        marks = {(row['meal_id'],obs['business_date']):obs for row in report['meals'] for obs in row['observations']}
        for key, expected in {
            ('test-meal','2026-05-29'): ('13:30','13:55',25), ('known-zero','2026-05-29'): ('00:00','00:00',0),
            ('test-meal','2026-05-30'): ('23:50','00:10',None), ('known-zero','2026-05-30'): ('09:05',None,None),
            ('test-meal','2026-05-31'): (None,'18:45',None),
        }.items():
            with self.subTest(key=key):
                self.assertEqual(tuple(marks[key][k] for k in ('stockout_time','replenished_time','recorded_interval_minutes')),expected)
        self.assertNotIn('recorded_interval_minutes',marks['known-zero','2026-05-31'])
        self.assertEqual(report['totals']['unserved_from_counted'],7)
        for invalid in ('25:00','1:04','12:60','13:30\n','١٣:٣٠',1355):
            old = _stockouts([dict(meal_id='m',state='sold',stockout_flag=1,stockout_time=invalid,replenished_time='14:50')])[0][1]
            self.assertEqual((old['stockout_time'],old['replenished_time'],old['recorded_interval_minutes']), (None,'14:50',None))
        with self.factory.begin() as db:
            closure = db.get(DayClosure, ('fixture',fixture.BRANCH,'2026-05-29'))
            closure.lines = [dict(row,stockout_time='12:10') if row['meal_id']=='test-meal' else row for row in closure.lines]
        amended = self.get('2026-05-29','2026-05-29').json()
        self.assertEqual((amended['coverage']['excluded_closed_days'],amended['meals']),(1,[]))

    def test_range_increase_does_not_add_per_day_or_per_meal_queries(self):
        self.add_menu()
        for day in ('2026-05-30','2026-05-31','2026-06-02'):
            self.write(day, {'test-meal':1,'known-zero':0})
        def reads(start):
            statements = []
            def before(conn,cursor,sql,params,ctx,many):
                if sql.lstrip().upper().startswith('SELECT'): statements.append(sql)
            event.listen(self.app.state.engine,'before_cursor_execute',before)
            try:
                response = self.get(start,'2026-06-02')
                self.assertEqual(response.status_code,200,response.text)
            finally:
                event.remove(self.app.state.engine,'before_cursor_execute',before)
            return statements
        short,long=reads('2026-06-02'),reads('2026-03-03')
        self.assertEqual(len(short),len(long))
        self.assertEqual(sum('FROM day_closures' in sql for sql in long),1)
        self.assertTrue(any('JOIN day_finalizations' in sql for sql in long))

    def test_changed_signature_and_legacy_evidence_use_only_the_current_origin(self):
        self.add_menu()
        self.write('2026-06-01', {'test-meal':7})
        with self.factory.begin() as db:
            meal = db.scalars(select(Record).where(Record.organization_id == 'fixture', Record.kind == 'meals',
                                                    Record.data['meal_id'].as_string() == 'test-meal')).one()
            meal.data = dict(meal.data, data_origin='SYNTHETIC', meal_name='Other source name')
        self.assertIsNone(self.get().json()['meals'][0]['meal_name'])
        with self.factory.begin() as db:
            closed = db.get(DayClosure, ('fixture', fixture.BRANCH, '2026-06-01'))
            closed.lines = [dict(row, unserved_portions=99) if row['meal_id']=='test-meal' else row
                            for row in closed.lines]
            db.add(DayClosure(organization_id='fixture', branch_id=fixture.BRANCH, business_date='2025-12-31',
                              is_open=1, status='closed', version=2, data_origin='REAL', created_by='fixture',
                              updated_by='fixture', batch_ids=[], lines=[dict(meal_id='legacy', state='sold', stockout_flag=1)]))
        for day in ['2026-06-01','2025-12-31']:
            report = self.get(day, day).json()
            self.assertEqual(report['coverage']['excluded_closed_days'], 1)
            self.assertEqual(report['meals'], [])
        with self.factory.begin() as db:
            db.get(Organization, 'fixture').data_policy = 'synthetic_only'
            db.get(DayClosure, ('fixture', fixture.BRANCH, '2025-12-31')).data_origin = 'SYNTHETIC'
        legacy = self.get('2025-12-31', '2025-12-31').json()
        self.assertEqual((legacy['data_origin'],legacy['source']), ('SYNTHETIC',None))
        self.assertEqual(legacy['coverage']['distinct_stockout_days'], 1)
        self.assertEqual(legacy['totals'], dict(cases=1,counted_cases=0,zero_cases=0,unknown_cases=1,unserved_from_counted=None))
