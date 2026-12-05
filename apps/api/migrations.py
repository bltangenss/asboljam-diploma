"""Explicit, transactional schema history for SQLite and PostgreSQL.

0001 retains its original table allowlist. Later models never silently enter that
migration. 0002 materializes tenant metadata once from pre-existing scoped rows;
normal startup never invents organizations for subsequently orphaned records.
0003 adds import evidence, revisions and receipts without fabricating legacy provenance.
0004 explicitly adds a real-only policy and operator source registration, without activation.
0005 adds a nullable job heartbeat; started_at remains the immutable claim fence.
0006 adds empty stock journal tables, without asserting existing stock or movements.
0007 adds empty dated recipe activations; imported CSV recipes are never activated implicitly.
0008 adds empty counted stock anchors; neither baseline nor movement history is changed.
0009 adds empty immutable cooking variants and receipts; forecasts remain unchanged.
0010 adds empty branch profiles (city, establishment type); no branch gets a city implicitly.
0011 adds empty day closures; no day is closed or sales row written implicitly.
0012 adds empty working-plan choices, comparison snapshots and notification receipts.
0013 adds empty REAL service-day finalizations; historical closures are not finalized.
0014 adds optional paid receipt prices without assigning a price to earlier movements.
0015 adds empty confirmed meal reservations; no orders are inferred from sales or forecasts.
0016 records an explicitly declared receipt basis. Historical receipts keep NULL.
0017 adds an empty revision ledger for operator-entered aggregate till reports.
0018 adds explicit links from newly posted receipts to approved supplier orders.
0019 adds operator-entered delivery-platform statements and their matched bank transfers.
0020 adds explicitly saved shift workload sheets based on immutable cooking variants.
0021 adds empty post-shift forecast notes. No observation is inferred from prior shifts.
0022 adds empty physical till count revisions. No drawer balance is inferred from all-tender receipts.
0023 preserves named external invoice numbers separately from unique stock movement references.
0024 stores private holdout evidence for future forecasts, without backfilling historical forecasts.
0025 adds explicit kitchen progress events; existing working plans acquire no implicit marks.
0026 records manual supplier delivery expectations without changing historical orders or receipts.
0027 adds an empty branch-specific supplier contact directory.
0028 permits a purchase based on one immutable manager-entered menu instead of a forecast.
"""
from sqlalchemy import CheckConstraint, Column, Float, ForeignKey, Integer, JSON, MetaData, String, Table, Text, case, inspect, literal, select, text, union

from .db import Base, now


VERSIONS = ('0001', '0002', '0003', '0004', '0005', '0006', '0007', '0008', '0009', '0010', '0011', '0012', '0013', '0014', '0015', '0016', '0017', '0018', '0019', '0020', '0021', '0022', '0023', '0024', '0025', '0026', '0027', '0028')
LEGACY_TABLE_NAMES = (
    'users', 'auth_sessions', 'refresh_tokens', 'login_attempts',
    'operational_records', 'import_batches', 'jobs', 'forecasts',
    'plans', 'audit_events', 'idempotency_keys',
)
ORGANIZATION_TABLE_NAMES = (
    'users', 'operational_records', 'import_batches', 'jobs',
    'forecasts', 'plans', 'audit_events', 'idempotency_keys',
)
IMPORT_TABLE_NAMES = ('import_evidence', 'record_revisions', 'import_receipts')
SOURCE_TABLE_NAMES = ('organization_sources',)
STOCK_TABLE_NAMES = ('stock_ledgers', 'stock_movements', 'stock_command_receipts')
RECIPE_TABLE_NAMES = ('recipe_activations', 'recipe_command_receipts')
COUNT_ANCHOR_TABLE_NAMES = ('stock_count_anchors',)
PRODUCTION_TABLE_NAMES = ('production_plans', 'production_plan_receipts')
PROFILE_TABLE_NAMES = ('branch_profiles',)
CLOSURE_TABLE_NAMES = ('day_closures',)
WORKDAY_TABLE_NAMES = ('working_plan_selections', 'reconciliation_snapshots', 'notification_receipts')
FINALIZATION_TABLE_NAMES = ('day_finalizations',)
RECEIPT_PRICE_TABLE_NAMES = ('stock_receipt_prices',)
RESERVATION_TABLE_NAMES = ('meal_reservations',)
CASH_DAY_TABLE_NAMES = ('cash_day_revisions',)
STOCK_ORDER_TABLE_NAMES = ('stock_receipt_orders',)
SETTLEMENT_TABLE_NAMES = ('platform_settlement_revisions',)
WORKLOAD_TABLE_NAMES = ('production_workload_sheets',)
DEBRIEF_TABLE_NAMES = ('forecast_debrief_notes',)
CASH_DRAWER_TABLE_NAMES = ('cash_drawer_revisions',)
# Stable per-database PostgreSQL transaction lock shared by API/worker/migration CLI.
_MIGRATION_LOCK = 0x4153424F4C4A414D


class MigrationError(RuntimeError):
    """Migration history cannot safely be applied by this application version."""


def _organization_definition(name, *, allow_real=False):
    """Freeze the original eight columns instead of using the evolving ORM model."""
    policy = "data_policy IN ('synthetic_only', 'unconfigured'" + (", 'real_only')" if allow_real else ")")
    return Table(name, MetaData(),
        Column('id', String(64), primary_key=True),
        Column('name', String(200), nullable=True),
        Column('timezone', String(64), nullable=True),
        Column('currency', String(3), nullable=False, server_default='KZT'),
        Column('status', String(16), nullable=False, server_default='active'),
        Column('data_policy', String(32), nullable=False, server_default='unconfigured'),
        Column('provenance', String(32), nullable=False),
        Column('created_at', String(64), nullable=False),
        CheckConstraint("status IN ('active', 'suspended')", name='ck_organization_status'),
        CheckConstraint(policy, name='ck_organization_data_policy'))


_ORGANIZATION_V2 = _organization_definition('organizations')

# Preserve the original job columns even when the current ORM gains lease fields.
_JOB_V1 = Table('jobs', MetaData(),
    Column('id', String(64), primary_key=True),
    Column('organization_id', String(64), nullable=False, index=True),
    Column('branch_id', String(64), nullable=False),
    Column('actor_id', String(64), nullable=False),
    Column('kind', String(32), nullable=False),
    Column('status', String(32), nullable=False, index=True),
    Column('payload', JSON, nullable=False), Column('snapshot', JSON, nullable=False),
    Column('result_id', String(64), nullable=True), Column('error', Text, nullable=True),
    Column('created_at', String(64), nullable=False),
    Column('started_at', Float, nullable=True), Column('finished_at', String(64), nullable=True))


_PLAN_V1 = Table('plans', MetaData(),
    Column('id', String(64), primary_key=True),
    Column('organization_id', String(64), nullable=False, index=True),
    Column('branch_id', String(64), nullable=False), Column('forecast_id', String(64), nullable=False),
    Column('version', Integer, nullable=False), Column('status', String(32), nullable=False),
    Column('result', JSON, nullable=False), Column('created_at', String(64), nullable=False))


def _initial_schema(connection):
    Base.metadata.create_all(connection, tables=[Base.metadata.tables[name] for name in LEGACY_TABLE_NAMES if name not in ('jobs','plans')])
    _JOB_V1.create(connection)
    _PLAN_V1.create(connection)


def _backfill_organizations(connection):
    legacy_ids = union(*[
        select(Base.metadata.tables[name].c.organization_id)
        for name in ORGANIZATION_TABLE_NAMES
    ]).subquery()
    identifier = legacy_ids.c.organization_id
    statement = _ORGANIZATION_V2.insert().from_select(
        ['id', 'name', 'timezone', 'currency', 'status', 'data_policy', 'provenance', 'created_at'],
        select(identifier,
               case((identifier == 'demo', literal('AsBoljam Demo')), else_=None),
               case((identifier == 'demo', literal('Asia/Qyzylorda')), else_=None),
               literal('KZT'), literal('active'), literal('synthetic_only'),
               literal('legacy_migration'), literal(now())),
    )
    connection.execute(statement)


def _tenant_schema(connection):
    # An unexpected pre-existing table is an error; never stamp an unknown shape.
    _ORGANIZATION_V2.create(connection, checkfirst=False)
    _backfill_organizations(connection)


def _import_schema(connection):
    # Old operational rows/batches remain untouched; their missing source evidence is unknown.
    for name in IMPORT_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _real_source_schema(connection):
    if connection.dialect.name == 'sqlite':
        # SQLite cannot replace a CHECK in place. Its enclosing BEGIN IMMEDIATE
        # makes the copy, replacement, new table and marker one reversible unit.
        schema = inspect(connection)
        triggers = connection.execute(text("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='organizations'")).first()
        inbound_keys = any(key.get('referred_table') == 'organizations'
                           for table in schema.get_table_names() for key in schema.get_foreign_keys(table))
        if schema.get_indexes('organizations') or triggers or inbound_keys:
            raise MigrationError('Unsupported organization schema extensions; preserve and reconcile them before migration')
        replacement = _organization_definition('organizations_v0004', allow_real=True)
        replacement.create(connection, checkfirst=False)
        columns = list(_ORGANIZATION_V2.c.keys())
        connection.execute(replacement.insert().from_select(
            columns, select(*[_ORGANIZATION_V2.c[name] for name in columns])))
        connection.exec_driver_sql('DROP TABLE organizations')
        connection.exec_driver_sql('ALTER TABLE organizations_v0004 RENAME TO organizations')
    else:
        connection.exec_driver_sql('ALTER TABLE organizations DROP CONSTRAINT ck_organization_data_policy')
        connection.exec_driver_sql("ALTER TABLE organizations ADD CONSTRAINT ck_organization_data_policy "
                                   "CHECK (data_policy IN ('synthetic_only', 'unconfigured', 'real_only'))")
    for name in SOURCE_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _job_heartbeat_schema(connection):
    # Existing runs keep a null heartbeat; no worker activity is invented.
    connection.exec_driver_sql('ALTER TABLE jobs ADD COLUMN heartbeat_at FLOAT')


def _stock_journal_schema(connection):
    # Foundation only: existing snapshots, calculations and approvals stay intact.
    # An operator must explicitly open a ledger from evidenced stock later.
    for name in STOCK_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _dated_recipes_schema(connection):
    # An imported label is not an operator's dated activation decision.
    for name in RECIPE_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _stock_count_anchor_schema(connection):
    # An anchor is an explicit operator decision, not an inferred correction.
    for name in COUNT_ANCHOR_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _production_plan_schema(connection):
    # No forecast is implicitly accepted as a cooking decision.
    for name in PRODUCTION_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _branch_profile_schema(connection):
    # A city is chosen by an administrator or at registration, never inferred from names.
    for name in PROFILE_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _day_closure_schema(connection):
    # A day is closed only by an explicit person; existing sales stay as imported.
    for name in CLOSURE_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _workday_schema(connection):
    # Existing variants are not silently selected and no historical facts are invented.
    for name in WORKDAY_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _day_finalization_schema(connection):
    # Completion evidence is an explicit action, never inferred from older closures.
    for name in FINALIZATION_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _receipt_price_schema(connection):
    # Freeze v14: provenance cannot be assigned before migration 0016.
    metadata = MetaData()
    Table('stock_movements', metadata, Column('id', String(64), primary_key=True))
    Table('stock_receipt_prices', metadata,
          Column('movement_id', String(64), ForeignKey('stock_movements.id'), primary_key=True),
          Column('supplier_name', String(128)),
          Column('priced_lines', JSON, nullable=False)).create(connection, checkfirst=False)


def _meal_reservation_schema(connection):
    for name in RESERVATION_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _receipt_basis_schema(connection):
    connection.exec_driver_sql('ALTER TABLE stock_receipt_prices ADD COLUMN receipt_basis VARCHAR(32) CONSTRAINT ck_receipt_basis '
        "CHECK (receipt_basis IN ('external_invoice', 'internal_market_record'))")


def _cash_day_schema(connection):
    for name in CASH_DAY_TABLE_NAMES:
        Base.metadata.tables[name].create(connection, checkfirst=False)


def _stock_order_schema(connection):
    # Old receipts are never attributed based on supplier text or physical quantities.
    from .stock_order_model import StockReceiptOrder
    StockReceiptOrder.__table__.create(connection, checkfirst=False)


def _platform_settlement_schema(connection):
    from .platform_settlements import PlatformSettlementRevision
    PlatformSettlementRevision.__table__.create(connection, checkfirst=False)


def _production_workload_schema(connection):
    from .production_workload import WorkloadSheet
    WorkloadSheet.__table__.create(connection, checkfirst=False)


def _forecast_debrief_schema(connection):
    from .forecast_debrief import DebriefNote
    DebriefNote.__table__.create(connection, checkfirst=False)


def _cash_drawer_schema(connection):
    from .cash_drawer import CashDrawerRevision
    CashDrawerRevision.__table__.create(connection, checkfirst=False)


def _supplier_invoice_schema(connection):
    connection.exec_driver_sql('ALTER TABLE stock_receipt_prices ADD COLUMN invoice_ledger_id VARCHAR(64) REFERENCES stock_ledgers(id)')
    connection.exec_driver_sql('ALTER TABLE stock_receipt_prices ADD COLUMN supplier_invoice_number VARCHAR(128) '
        'CONSTRAINT ck_receipt_invoice_identity CHECK ((supplier_invoice_number IS NULL AND invoice_ledger_id IS NULL) OR '
        '(supplier_invoice_number IS NOT NULL AND invoice_ledger_id IS NOT NULL AND supplier_name IS NOT NULL '
        "AND receipt_basis IS NOT NULL AND receipt_basis='external_invoice'))")
    # Only receipts explicitly entered as a named supplier invoice had a known external number.
    connection.exec_driver_sql('UPDATE stock_receipt_prices SET invoice_ledger_id=m.ledger_id, supplier_invoice_number=m.source_reference '
        "FROM stock_movements AS m WHERE m.id=stock_receipt_prices.movement_id AND m.kind='receipt' "
        "AND stock_receipt_prices.receipt_basis='external_invoice' AND stock_receipt_prices.supplier_name IS NOT NULL")
    connection.exec_driver_sql('CREATE UNIQUE INDEX uq_receipt_supplier_invoice ON stock_receipt_prices '
                               '(invoice_ledger_id,supplier_name,supplier_invoice_number)')


def _forecast_portion_schema(connection):
    from .portion_adjustment import ForecastPortionEvidence
    ForecastPortionEvidence.__table__.create(connection, checkfirst=False)


def _cooking_queue_schema(connection):
    from .cooking_queue import KitchenTaskEvent
    KitchenTaskEvent.__table__.create(connection, checkfirst=False)


def _supplier_contact_schema(connection):
    Base.metadata.tables['supplier_contacts'].create(connection, checkfirst=False)


def _manual_procurement_schema(connection):
    schema = inspect(connection)
    old_columns = list(_PLAN_V1.c.keys())
    columns = schema.get_columns('plans')
    if [c['name'] for c in columns] != old_columns or next(c for c in columns if c['name']=='forecast_id')['nullable']:
        raise MigrationError('Unrecognized purchase plan schema at 0027')
    Base.metadata.tables['manual_procurement_bases'].create(connection, checkfirst=False)
    if connection.dialect.name == 'postgresql':
        connection.exec_driver_sql('ALTER TABLE plans ALTER COLUMN forecast_id DROP NOT NULL, '
            'ADD COLUMN manual_basis_id VARCHAR(64), ADD CONSTRAINT fk_plan_manual_basis_scope '
            'FOREIGN KEY (manual_basis_id,organization_id,branch_id) REFERENCES manual_procurement_bases(id,organization_id,branch_id), '
            'ADD CONSTRAINT ck_plan_one_demand_basis CHECK ((forecast_id IS NULL) <> (manual_basis_id IS NULL))')
        return
    if connection.dialect.name != 'sqlite':
        raise MigrationError('Unsupported purchase plan migration dialect')

    # Foreign keys remain enabled. These two leaf tables refer to the parent
    # being rebuilt. Copy and restore their raw rows in this same transaction.
    children = ('stock_receipt_orders', 'stock_order_expectations')
    guarded = {'plans', *children}
    for table in schema.get_table_names():
        for fk in schema.get_foreign_keys(table):
            target = fk['referred_table']
            if target in guarded and not (target == 'plans' and table in children and fk['constrained_columns'] == ['plan_id']):
                raise MigrationError('Unknown dependent of the purchase plan history')
    if (schema.get_foreign_keys('plans') or schema.get_unique_constraints('plans') or schema.get_check_constraints('plans')
            or {(i['name'],tuple(i['column_names']),i['unique']) for i in schema.get_indexes('plans')}
                != {('ix_plans_organization_id', ('organization_id',), 0)}
            or connection.exec_driver_sql("SELECT 1 FROM sqlite_master WHERE type='trigger' AND "
                "tbl_name IN ('plans','stock_receipt_orders','stock_order_expectations') LIMIT 1").first()):
        raise MigrationError('Unknown purchase schema extensions require an explicit migration')
    if connection.exec_driver_sql('PRAGMA foreign_key_check').first():
        raise MigrationError('Existing foreign key errors prevent a verified purchase plan migration')
    for table in ('plans', *children):
        connection.exec_driver_sql(f'CREATE TEMP TABLE copy_0028_{table} AS SELECT * FROM {table}')
    for table in children:
        connection.exec_driver_sql(f'DELETE FROM {table}')
    connection.exec_driver_sql('DROP TABLE plans')
    Base.metadata.tables['plans'].create(connection, checkfirst=False)
    for table in ('plans', *children):
        names = old_columns if table == 'plans' else [column['name'] for column in schema.get_columns(table)]
        fields = ', '.join(connection.dialect.identifier_preparer.quote(name) for name in names)
        original = f'SELECT {fields} FROM copy_0028_{table}'
        current = f'SELECT {fields} FROM {table}'
        connection.exec_driver_sql(f'INSERT INTO {table} ({fields}) {original}')
        if (connection.exec_driver_sql(f'{original} EXCEPT {current} LIMIT 1').first() or
                connection.exec_driver_sql(f'{current} EXCEPT {original} LIMIT 1').first()):
            raise MigrationError('Purchase plan migration did not preserve historical rows')
        connection.exec_driver_sql(f'DROP TABLE temp.copy_0028_{table}')
    if connection.exec_driver_sql('PRAGMA foreign_key_check').first():
        raise MigrationError('Purchase plan migration did not preserve foreign keys')


def _order_expectation_schema(connection):
    from .order_expectations import OrderExpectation
    OrderExpectation.__table__.create(connection, checkfirst=False)


def migrate(engine):
    if engine.dialect.name not in {'sqlite', 'postgresql'}:
        raise MigrationError('Unsupported database backend for schema migrations')
    with engine.connect() as connection:
        try:
            if engine.dialect.name == 'sqlite':
                # sqlite3 legacy transaction mode does not begin a transaction for DDL.
                # An explicit write transaction both serializes runners and rolls DDL back.
                connection.exec_driver_sql('BEGIN IMMEDIATE')
            else:
                connection.begin()
                connection.execute(text('SELECT pg_advisory_xact_lock(:key)'), {'key': _MIGRATION_LOCK})
            connection.execute(text('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(32) PRIMARY KEY)'))
            applied = tuple(connection.execute(text('SELECT version FROM schema_migrations ORDER BY version')).scalars())
            if applied != VERSIONS[:len(applied)]:
                raise MigrationError('Unsupported or incomplete migration history; use a compatible application version')
            completed = []
            for version, operation in zip(VERSIONS, (_initial_schema, _tenant_schema, _import_schema, _real_source_schema, _job_heartbeat_schema, _stock_journal_schema, _dated_recipes_schema, _stock_count_anchor_schema, _production_plan_schema, _branch_profile_schema, _day_closure_schema, _workday_schema, _day_finalization_schema, _receipt_price_schema, _meal_reservation_schema, _receipt_basis_schema, _cash_day_schema, _stock_order_schema, _platform_settlement_schema, _production_workload_schema, _forecast_debrief_schema, _cash_drawer_schema, _supplier_invoice_schema, _forecast_portion_schema, _cooking_queue_schema, _order_expectation_schema, _supplier_contact_schema, _manual_procurement_schema)):
                if version not in applied:
                    operation(connection)
                    connection.execute(text('INSERT INTO schema_migrations (version) VALUES (:version)'), {'version': version})
                    completed.append(version)
            connection.commit()
            return tuple(completed)
        except Exception:
            connection.rollback()
            raise
