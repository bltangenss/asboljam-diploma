"""The measured-loss report checks whole periods against the latest frozen evidence."""
from copy import deepcopy
from datetime import date, timedelta
import unittest
from uuid import uuid4

from sqlalchemy import delete, event, select, update

from apps.api.day_finalization import _closure_document, _digest, sales_digest
from apps.api.db import DayClosure, DayFinalization, Record
from apps.api.importing import insert_rows
from apps.api.kitchen_losses import kitchen_loss_report
import test_day_finalization as fixture
import test_kitchen_losses as historical


class PeriodEvidenceTests(unittest.TestCase):
    setUpClass = classmethod(historical.RealKitchenEvidenceTests.setUpClass.__func__)
    setUp = historical.RealKitchenEvidenceTests.setUp
    login = historical.RealKitchenEvidenceTests.login
    command = historical.RealKitchenEvidenceTests.command
    draft = historical.RealKitchenEvidenceTests.draft
    close = historical.RealKitchenEvidenceTests.close
    measured_close = historical.RealKitchenEvidenceTests.measured_close

    def fill_period(self):
        self.measured_close()
        last = date.fromisoformat(fixture.DAY)
        with self.factory.begin() as db:
            current = db.get(DayClosure, ('fixture', fixture.BRANCH, fixture.DAY))
            signature = db.scalars(select(DayFinalization)).one()
            for offset in range(1, 93):
                day = (last - timedelta(days=offset)).isoformat()
                closure = DayClosure(organization_id='fixture', branch_id=fixture.BRANCH,
                    business_date=day, is_open=1, status='closed', version=2, lines=deepcopy(current.lines),
                    created_by='manager', updated_by='manager', data_origin='REAL', batch_ids=[])
                sales = [dict(row, date=day) for row in signature.sealed_sales]
                if offset == 1:  # A day with a reset sequence and multiple historical versions.
                    old = _closure_document(closure)
                    db.add(DayFinalization(id=uuid4().hex, organization_id='fixture', branch_id=fixture.BRANCH,
                        business_date=day, closure_version=2, mode='calendar_elapsed', declared_by='manager',
                        declared_at_utc=signature.declared_at_utc, timezone=signature.timezone, source_context=signature.source_context,
                        sealed_sales=sales, sealed_closure=old, sales_sha256=sales_digest(sales), closure_sha256=_digest(old),
                        revoked_at=signature.declared_at_utc, revoked_by='manager', revoked_reason='previous closure'))
                    closure.version = 5
                frozen = _closure_document(closure)
                db.add(closure)
                db.add(DayFinalization(id=uuid4().hex, organization_id='fixture', branch_id=fixture.BRANCH,
                    business_date=day, closure_version=closure.version, mode='calendar_elapsed', declared_by='manager',
                    declared_at_utc=signature.declared_at_utc, timezone=signature.timezone, source_context=signature.source_context,
                    sealed_sales=sales, sealed_closure=frozen, sales_sha256=sales_digest(sales), closure_sha256=_digest(frozen)))
                insert_rows(db,'fixture','daily_sales',sales)
        return last - timedelta(days=92), last

    def read(self, start, end, function=kitchen_loss_report):
        statements = []
        def count(conn, cursor, sql, params, context, many):
            if sql.lstrip().upper().startswith('SELECT'):
                statements.append(sql)
        engine = self.app.state.engine
        event.listen(engine, 'before_cursor_execute', count)
        try:
            with self.factory() as db:
                report = function(db, 'fixture', fixture.BRANCH, start, end)
        finally:
            event.remove(engine, 'before_cursor_execute', count)
        return report, len(statements)

    def test_all_93_signed_days_use_two_reads_per_week(self):
        first, last = self.fill_period()
        one, short_count = self.read(last,last)
        full, full_count = self.read(first,last)
        self.assertEqual(full['coverage']['measured_meal_days'], 93)
        self.assertEqual(full['issue_count'], 0)
        self.assertEqual(full['totals'], {field: value*93 for field,value in one['totals'].items()})
        self.assertEqual(full_count-short_count, (14-1)*2)
        self.assertLessEqual(full_count, 36)

    def test_mixed_archive_keeps_seal_and_legacy_fact_failures_distinct(self):
        first, last = self.fill_period()
        days = [(last - timedelta(days=offset)).isoformat() for offset in range(9)]
        with self.factory.begin() as db:
            def latest_on(day):
                return db.scalars(select(DayFinalization).where(DayFinalization.business_date == day)
                                  .order_by(DayFinalization.closure_version.desc())).first()
            def corrupt_seal(day, **changed):
                # Simulate a corrupted archive without using the immutable application's write path.
                db.execute(update(DayFinalization).where(DayFinalization.id == latest_on(day).id).values(**changed))
            def sale_on(day):
                return db.scalars(select(Record).where(Record.kind == 'daily_sales',
                                  Record.data['date'].as_string() == day)).one()
            corrupt_seal(days[1], revoked_at=self.instant.isoformat(), revoked_by='manager', revoked_reason='revoked')
            db.execute(delete(DayFinalization).where(DayFinalization.business_date.in_([days[2], days[3], days[6]])))
            sale_on(days[3]).natural_key = 'legacy invalid day/branch prefix'
            sale_on(days[4]).natural_key = 'signed row with invalid day/branch prefix'
            altered = sale_on(days[5])
            altered.data = dict(altered.data, units_sold=999)
            sale_on(days[6]).branch_id = 'sibling'
            corrupt_seal(days[7], declared_at_utc=(self.instant+timedelta(minutes=10)).isoformat())
            corrupt_seal(days[8], sales_sha256='0'*64)
        report, _ = self.read(first,last)
        errors = {row['business_date']:row['code'] for row in report['issues']}
        self.assertEqual(errors, {days[n]:'KITCHEN_FINALIZATION_INVALID' for n in (1,5,7,8)}
                         | {days[n]:'KITCHEN_SALES_CHANGED' for n in (3,4,6)})
        self.assertEqual(report['coverage']['measured_meal_days'], 86)
        self.assertEqual(report['totals']['waste_portions'], 172)

    def test_read_checks_persisted_signature_even_when_the_session_loaded_it_earlier(self):
        self.measured_close()
        day = date.fromisoformat(fixture.DAY)
        with self.factory.begin() as db:
            cached = db.scalars(select(DayFinalization)).one()
            db.execute(update(DayFinalization).where(DayFinalization.id == cached.id)
                       .values(revoked_at=self.instant.isoformat(), revoked_by='manager', revoked_reason='correction')
                       .execution_options(synchronize_session=False))
            self.assertIsNone(cached.revoked_at)
            report = kitchen_loss_report(db, 'fixture', fixture.BRANCH, day, day)
            self.assertEqual(report['issues'][0]['code'], 'KITCHEN_FINALIZATION_INVALID')
            self.assertIsNone(report['totals'])
