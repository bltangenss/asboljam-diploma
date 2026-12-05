"""Persistent SQLAlchemy store shared by API and a separate worker process."""
import os
from datetime import datetime, timezone
from pathlib import Path
from sqlalchemy import BigInteger, Boolean, CheckConstraint, Float, ForeignKey, ForeignKeyConstraint, Index, Integer, JSON, String, Text, UniqueConstraint, create_engine, event
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

ROOT = Path(__file__).resolve().parents[2]
def now():
    return datetime.now(timezone.utc).isoformat()
class Base(DeclarativeBase):
    pass
class Organization(Base):
    __tablename__ = 'organizations'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    timezone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    currency: Mapped[str] = mapped_column(String(3), default='KZT', server_default='KZT')
    status: Mapped[str] = mapped_column(String(16), default='active', server_default='active')
    data_policy: Mapped[str] = mapped_column(String(32), default='unconfigured', server_default='unconfigured')
    provenance: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint("status IN ('active', 'suspended')", name='ck_organization_status'),
        CheckConstraint("data_policy IN ('synthetic_only', 'unconfigured', 'real_only')", name='ck_organization_data_policy'),
    )
class OrganizationSource(Base):
    __tablename__ = 'organization_sources'
    organization_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    source_id: Mapped[str] = mapped_column(String(64))
    mapping_version: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    authorization_reference: Mapped[str] = mapped_column(String(128))
    purpose: Mapped[str] = mapped_column(String(32))
    version: Mapped[int] = mapped_column(Integer, default=1, server_default='1')
    actor_id: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint("purpose IN ('pilot', 'test_fixture')", name='ck_organization_source_purpose'),
        CheckConstraint('version >= 1', name='ck_organization_source_version'),
    )
class User(Base):
    __tablename__ = 'users'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True)
    password_hash: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(String(32))
    branch_ids: Mapped[list] = mapped_column(JSON)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
class AuthSession(Base):
    __tablename__ = 'auth_sessions'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    csrf_token: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16), default='web')
    family_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    expires_at: Mapped[float] = mapped_column(Float)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
class RefreshToken(Base):
    __tablename__ = 'refresh_tokens'
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64))
    family_id: Mapped[str] = mapped_column(String(64), index=True)
    expires_at: Mapped[float] = mapped_column(Float)
    used: Mapped[bool] = mapped_column(Boolean, default=False)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
class LoginAttempt(Base):
    __tablename__ = 'login_attempts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    identity: Mapped[str] = mapped_column(String(255), index=True)
    timestamp: Mapped[float] = mapped_column(Float, index=True)
class Record(Base):
    __tablename__ = 'operational_records'
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    kind: Mapped[str] = mapped_column(String(32))
    natural_key: Mapped[str] = mapped_column(String(255))
    branch_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    data: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (UniqueConstraint('organization_id', 'kind', 'natural_key', name='uq_record_natural_key'), Index('ix_record_scope', 'organization_id', 'kind', 'branch_id'))
class ImportBatch(Base):
    __tablename__ = 'import_batches'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    actor_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(32))
    rows: Mapped[list] = mapped_column(JSON)
    errors: Mapped[list] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(32), default='preview')
    created_at: Mapped[str] = mapped_column(String(64), default=now)
class ImportEvidence(Base):
    __tablename__ = 'import_evidence'
    batch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    actor_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(32))
    contract_version: Mapped[str] = mapped_column(String(32), default='app-import-v1', server_default='app-import-v1')
    source: Mapped[dict] = mapped_column(JSON)
    received_text_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    canonical_rows_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    summary: Mapped[dict] = mapped_column(JSON)
    expected_state: Mapped[dict] = mapped_column(JSON)
    mode: Mapped[str] = mapped_column(String(16), default='append', server_default='append')
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    corrects_batch_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    committed_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    receipt: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    __table_args__ = (CheckConstraint("mode IN ('append', 'correction')", name='ck_import_evidence_mode'),)
class RecordRevision(Base):
    __tablename__ = 'record_revisions'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(32))
    natural_key: Mapped[str] = mapped_column(String(255))
    branch_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    revision: Mapped[int] = mapped_column(Integer)
    record_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    before_data: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    after_data: Mapped[dict] = mapped_column(JSON)
    before_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    after_sha256: Mapped[str] = mapped_column(String(64))
    batch_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    recorded_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('revision >= 1', name='ck_record_revision_positive'),
        UniqueConstraint('organization_id', 'kind', 'natural_key', 'revision', name='uq_record_revision'),
        Index('ix_record_revision_scope', 'organization_id', 'kind', 'branch_id'),
        Index('ix_record_revision_batch', 'organization_id', 'batch_id'),
    )
class ImportReceipt(Base):
    __tablename__ = 'import_receipts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    key: Mapped[str] = mapped_column(String(128))
    payload_hash: Mapped[str] = mapped_column(String(64))
    batch_id: Mapped[str] = mapped_column(String(64))
    response: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (UniqueConstraint('organization_id', 'actor_id', 'key', name='uq_import_receipt_key'),)
class StockLedger(Base):
    """Explicitly opened stock journal; migration never fabricates a baseline."""
    __tablename__ = 'stock_ledgers'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    baseline_date: Mapped[str] = mapped_column(String(10))
    baseline_rows: Mapped[list] = mapped_column(JSON)
    baseline_lineage: Mapped[dict] = mapped_column(JSON)
    data_context: Mapped[dict] = mapped_column(JSON)
    version: Mapped[int] = mapped_column(Integer, default=1, server_default='1')
    created_by: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('version >= 1', name='ck_stock_ledger_version'),
        UniqueConstraint('organization_id', 'branch_id', name='uq_stock_ledger_scope'),
    )
class StockMovement(Base):
    __tablename__ = 'stock_movements'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ledger_id: Mapped[str] = mapped_column(String(64), ForeignKey('stock_ledgers.id'))
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    sequence: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(32))
    business_date: Mapped[str] = mapped_column(String(10))
    reason: Mapped[str] = mapped_column(Text)
    source_reference: Mapped[str] = mapped_column(String(128))
    entries: Mapped[list] = mapped_column(JSON)
    recipe_evidence: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)
    reverses_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    actor_id: Mapped[str] = mapped_column(String(64))
    recorded_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('sequence >= 1', name='ck_stock_movement_sequence'),
        CheckConstraint("kind IN ('receipt', 'recipe_usage', 'waste', 'adjustment', 'reversal')", name='ck_stock_movement_kind'),
        UniqueConstraint('ledger_id', 'sequence', name='uq_stock_movement_sequence'),
        UniqueConstraint('ledger_id', 'source_reference', name='uq_stock_movement_source'),
        UniqueConstraint('ledger_id', 'reverses_id', name='uq_stock_movement_reversal'),
        Index('ix_stock_movement_scope', 'organization_id', 'branch_id', 'business_date'),
    )
class StockReceiptPrice(Base):
    """Optional invoice evidence, posted atomically alongside its immutable receipt."""
    __tablename__ = 'stock_receipt_prices'
    movement_id: Mapped[str] = mapped_column(String(64), ForeignKey('stock_movements.id'), primary_key=True)
    supplier_name: Mapped[str | None] = mapped_column(String(128), nullable=True)
    receipt_basis: Mapped[str | None] = mapped_column(String(32), nullable=True)
    invoice_ledger_id: Mapped[str | None] = mapped_column(String(64), ForeignKey('stock_ledgers.id'))
    supplier_invoice_number: Mapped[str | None] = mapped_column(String(128))
    # Rows carry source ingredient and lot IDs and the explicit KZT price per ledger unit.
    priced_lines: Mapped[list] = mapped_column(JSON)
    __table_args__ = (
        CheckConstraint("receipt_basis IN ('external_invoice', 'internal_market_record')", name='ck_receipt_basis'),
        CheckConstraint("(supplier_invoice_number IS NULL AND invoice_ledger_id IS NULL) OR "
                        "(supplier_invoice_number IS NOT NULL AND invoice_ledger_id IS NOT NULL AND supplier_name IS NOT NULL "
                        "AND receipt_basis IS NOT NULL AND receipt_basis='external_invoice')", name='ck_receipt_invoice_identity'),
        Index('uq_receipt_supplier_invoice', 'invoice_ledger_id', 'supplier_name', 'supplier_invoice_number', unique=True),
    )


class StockCountAnchor(Base):
    """An explicitly accepted counted opening; previous stock history is retained."""
    __tablename__ = 'stock_count_anchors'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ledger_id: Mapped[str] = mapped_column(String(64), ForeignKey('stock_ledgers.id'))
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    sequence: Mapped[int] = mapped_column(Integer)
    ledger_version: Mapped[int] = mapped_column(Integer)
    through_movement_sequence: Mapped[int] = mapped_column(Integer)
    count_date: Mapped[str] = mapped_column(String(10))
    counted_rows: Mapped[list] = mapped_column(JSON)
    count_lineage: Mapped[dict] = mapped_column(JSON)
    data_context: Mapped[dict] = mapped_column(JSON)
    differences: Mapped[list] = mapped_column(JSON)
    previous_fingerprint: Mapped[str] = mapped_column(String(64))
    reason: Mapped[str] = mapped_column(Text)
    actor_id: Mapped[str] = mapped_column(String(64))
    recorded_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('sequence >= 1', name='ck_stock_count_anchor_sequence'),
        CheckConstraint('ledger_version >= 2', name='ck_stock_count_anchor_version'),
        CheckConstraint('through_movement_sequence >= 0', name='ck_stock_count_anchor_watermark'),
        CheckConstraint('ledger_version = sequence + through_movement_sequence + 1', name='ck_stock_count_anchor_counters'),
        UniqueConstraint('ledger_id', 'sequence', name='uq_stock_count_anchor_sequence'),
        UniqueConstraint('ledger_id', 'ledger_version', name='uq_stock_count_anchor_version'),
        UniqueConstraint('ledger_id', 'count_date', name='uq_stock_count_anchor_date'),
        Index('ix_stock_count_anchor_scope', 'organization_id', 'branch_id', 'count_date'),
    )
class StockCommandReceipt(Base):
    __tablename__ = 'stock_command_receipts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    key: Mapped[str] = mapped_column(String(128))
    payload_hash: Mapped[str] = mapped_column(String(64))
    ledger_id: Mapped[str] = mapped_column(String(64))
    response: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        UniqueConstraint('organization_id', 'actor_id', 'key', name='uq_stock_command_receipt_key'),
        Index('ix_stock_command_receipt_ledger', 'organization_id', 'ledger_id'),
    )
class RecipeActivation(Base):
    """Immutable complete recipe effective from a business date in one branch."""
    __tablename__ = 'recipe_activations'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    meal_id: Mapped[str] = mapped_column(String(64))
    sequence: Mapped[int] = mapped_column(Integer)
    recipe_version: Mapped[str] = mapped_column(String(255))
    effective_date: Mapped[str] = mapped_column(String(10))
    rows: Mapped[list] = mapped_column(JSON)
    snapshot_sha256: Mapped[str] = mapped_column(String(64))
    data_context: Mapped[dict] = mapped_column(JSON)
    reason: Mapped[str] = mapped_column(Text)
    actor_id: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('sequence >= 1', name='ck_recipe_activation_sequence'),
        UniqueConstraint('organization_id', 'branch_id', 'meal_id', 'sequence', name='uq_recipe_activation_sequence'),
        UniqueConstraint('organization_id', 'branch_id', 'meal_id', 'effective_date', name='uq_recipe_activation_date'),
        UniqueConstraint('organization_id', 'branch_id', 'meal_id', 'recipe_version', name='uq_recipe_activation_label'),
        Index('ix_recipe_activation_scope', 'organization_id', 'branch_id', 'effective_date'),
    )
class RecipeCommandReceipt(Base):
    __tablename__ = 'recipe_command_receipts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    key: Mapped[str] = mapped_column(String(128))
    payload_hash: Mapped[str] = mapped_column(String(64))
    activation_id: Mapped[str] = mapped_column(String(64), ForeignKey('recipe_activations.id'))
    response: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (UniqueConstraint('organization_id', 'actor_id', 'key', name='uq_recipe_command_receipt_key'),)
class Job(Base):
    __tablename__ = 'jobs'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    branch_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32), default='queued', index=True)
    payload: Mapped[dict] = mapped_column(JSON)
    snapshot: Mapped[dict] = mapped_column(JSON)
    result_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    started_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    heartbeat_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    finished_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
class Forecast(Base):
    __tablename__ = 'forecasts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    branch_id: Mapped[str] = mapped_column(String(64))
    result: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
class ManualProcurementBasis(Base):
    __tablename__ = 'manual_procurement_bases'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(ForeignKey('organizations.id'))
    branch_id: Mapped[str] = mapped_column(String(64))
    target_date: Mapped[str] = mapped_column(String(10))
    actor_id: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[str] = mapped_column(String(64))
    document: Mapped[dict] = mapped_column(JSON)
    document_sha256: Mapped[str] = mapped_column(String(64))
    input_lineage: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (
        Index('ix_manual_procurement_day', 'organization_id', 'branch_id', 'target_date', 'created_at'),
        UniqueConstraint('id','organization_id','branch_id',name='uq_manual_procurement_basis_scope'),
    )


@event.listens_for(ManualProcurementBasis, 'before_update')
@event.listens_for(ManualProcurementBasis, 'before_delete')
def _immutable_manual_procurement_basis(_mapper, _connection, _row):
    raise ValueError('A saved manual procurement basis is immutable.')


class Plan(Base):
    __tablename__ = 'plans'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    branch_id: Mapped[str] = mapped_column(String(64))
    forecast_id: Mapped[str | None] = mapped_column(String(64))
    manual_basis_id: Mapped[str | None] = mapped_column(String(64))
    version: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(32), default='ready')
    result: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('(forecast_id IS NOT NULL AND manual_basis_id IS NULL) OR '
                        '(forecast_id IS NULL AND manual_basis_id IS NOT NULL)', name='ck_plan_one_demand_basis'),
        ForeignKeyConstraint(['manual_basis_id','organization_id','branch_id'],
            ['manual_procurement_bases.id','manual_procurement_bases.organization_id','manual_procurement_bases.branch_id'],
            name='fk_plan_manual_basis_scope'),
    )
class ProductionPlan(Base):
    __tablename__ = 'production_plans'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    forecast_id: Mapped[str] = mapped_column(String(64), ForeignKey('forecasts.id'))
    target_date: Mapped[str] = mapped_column(String(10))
    actor_id: Mapped[str] = mapped_column(String(64))
    document: Mapped[dict] = mapped_column(JSON)
    input_lineage: Mapped[dict] = mapped_column(JSON)
    forecast_sha256: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (Index('ix_production_plan_scope', 'organization_id', 'branch_id', 'forecast_id', 'created_at'),)
class ProductionPlanReceipt(Base):
    __tablename__ = 'production_plan_receipts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    key: Mapped[str] = mapped_column(String(128))
    payload_hash: Mapped[str] = mapped_column(String(64))
    production_plan_id: Mapped[str] = mapped_column(String(64), ForeignKey('production_plans.id'))
    response: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (UniqueConstraint('organization_id', 'actor_id', 'key', name='uq_production_plan_receipt'),)
class WorkingPlanSelection(Base):
    """Append-only choice of a saved cooking variant; never a stock/purchase mutation."""
    __tablename__ = 'working_plan_selections'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    target_date: Mapped[str] = mapped_column(String(10))
    production_plan_id: Mapped[str] = mapped_column(String(64), ForeignKey('production_plans.id'))
    forecast_id: Mapped[str] = mapped_column(String(64), ForeignKey('forecasts.id'))
    actor_id: Mapped[str] = mapped_column(String(64))
    selected_at: Mapped[str] = mapped_column(String(64), default=now)
    reason_code: Mapped[str] = mapped_column(String(32))
    reason: Mapped[str] = mapped_column(Text)
    version: Mapped[int] = mapped_column(Integer)
    data_origin: Mapped[str] = mapped_column(String(16))
    usage_mode: Mapped[str] = mapped_column(String(16))
    __table_args__ = (
        UniqueConstraint('organization_id', 'branch_id', 'target_date', 'version', name='uq_working_plan_version'),
        CheckConstraint('version >= 1', name='ck_working_plan_version'),
        CheckConstraint("reason_code IN ('confirmed_order', 'expected_attendance', 'ingredient_shortage', 'kitchen_capacity', 'manager_experience', 'other')", name='ck_working_plan_reason'),
    )
class ReconciliationSnapshot(Base):
    """An immutable daily forecast/fact comparison, including its source version."""
    __tablename__ = 'reconciliation_snapshots'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    target_date: Mapped[str] = mapped_column(String(10))
    version: Mapped[int] = mapped_column(Integer)
    input_sha256: Mapped[str] = mapped_column(String(64))
    document: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        UniqueConstraint('organization_id', 'branch_id', 'target_date', 'version', name='uq_reconciliation_version'),
        UniqueConstraint('organization_id', 'branch_id', 'target_date', 'input_sha256', name='uq_reconciliation_input'),
        CheckConstraint('version >= 1', name='ck_reconciliation_version'),
    )
class NotificationReceipt(Base):
    __tablename__ = 'notification_receipts'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    notification_key: Mapped[str] = mapped_column(String(64))
    viewed_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        UniqueConstraint('organization_id', 'user_id', 'branch_id', 'notification_key', name='uq_notification_receipt'),
    )
class BranchProfile(Base):
    # Where a branch is (city for solar times and weather) and what it is; not operational data.
    __tablename__ = 'branch_profiles'
    organization_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    branch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    city_code: Mapped[str] = mapped_column(String(32))
    establishment_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    updated_by: Mapped[str] = mapped_column(String(64))
    updated_at: Mapped[str] = mapped_column(String(64), default=now)
class DayClosure(Base):
    # One business day of a branch: the facts a manager entered (draft) and, once closed, the
    # sales imports that recorded them. Empty values stay unknown; zero is a confirmed zero.
    __tablename__ = 'day_closures'
    organization_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    branch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    business_date: Mapped[str] = mapped_column(String(10), primary_key=True)
    status: Mapped[str] = mapped_column(String(16))
    version: Mapped[int] = mapped_column(Integer)
    is_open: Mapped[int | None] = mapped_column(Integer, nullable=True)
    lines: Mapped[list] = mapped_column(JSON)
    data_origin: Mapped[str] = mapped_column(String(16))
    created_by: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[str] = mapped_column(String(64), default=now)
    updated_by: Mapped[str] = mapped_column(String(64))
    updated_at: Mapped[str] = mapped_column(String(64), default=now)
    closed_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    closed_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    batch_ids: Mapped[list] = mapped_column(JSON, default=list)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    __table_args__ = (CheckConstraint("status in ('draft','closed')", name='ck_day_closure_status'),
                      CheckConstraint('version >= 1', name='ck_day_closure_version'))
class DayFinalization(Base):
    """Immutable evidence of one REAL closure version; revocation is set only once."""
    __tablename__ = 'day_finalizations'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    business_date: Mapped[str] = mapped_column(String(10))
    closure_version: Mapped[int] = mapped_column(Integer)
    mode: Mapped[str] = mapped_column(String(32))
    declared_by: Mapped[str] = mapped_column(String(64))
    declared_at_utc: Mapped[str] = mapped_column(String(64))
    timezone: Mapped[str] = mapped_column(String(64))
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_context: Mapped[dict] = mapped_column(JSON)
    sealed_sales: Mapped[list] = mapped_column(JSON)
    sealed_closure: Mapped[dict] = mapped_column(JSON)
    sales_sha256: Mapped[str] = mapped_column(String(64))
    closure_sha256: Mapped[str] = mapped_column(String(64))
    revoked_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    revoked_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    revoked_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    __table_args__ = (
        UniqueConstraint('organization_id', 'branch_id', 'business_date', 'closure_version', name='uq_day_finalization_version'),
        Index('ix_day_finalization_scope', 'organization_id', 'branch_id', 'business_date'),
        CheckConstraint('closure_version >= 2', name='ck_day_finalization_version'),
        CheckConstraint("mode IN ('calendar_elapsed','service_end_declared')", name='ck_day_finalization_mode'),
        CheckConstraint("mode != 'service_end_declared' OR (reason IS NOT NULL AND length(reason) >= 3)", name='ck_day_finalization_reason'),
        CheckConstraint('(revoked_at IS NULL AND revoked_by IS NULL AND revoked_reason IS NULL) OR '
                        '(revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoked_reason IS NOT NULL)', name='ck_day_finalization_revocation'),
    )


@event.listens_for(DayFinalization, 'before_update')
def _immutable_finalization(_mapper, _connection, target):
    from sqlalchemy import inspect
    state = inspect(target)
    changed = {key for key in state.attrs.keys() if state.attrs[key].history.has_changes()}
    revocation = {'revoked_at', 'revoked_by', 'revoked_reason'}
    if changed - revocation or changed and (changed != revocation or any(
            state.attrs[key].history.deleted and state.attrs[key].history.deleted[0] is not None
            or getattr(target, key) is None for key in revocation)):
        raise ValueError('Day finalization evidence is immutable; revocation may only be set once')


@event.listens_for(DayFinalization, 'before_delete')
def _retain_finalization(_mapper, _connection, _target):
    raise ValueError('Day finalization evidence cannot be deleted')


class Audit(Base):
    __tablename__ = 'audit_events'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64), index=True)
    branch_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    actor_id: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(64))
    entity_id: Mapped[str] = mapped_column(String(64))
    details: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(64), default=now)
class MealReservation(Base):
    __tablename__ = 'meal_reservations'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    branch_id: Mapped[str] = mapped_column(String(64))
    service_date: Mapped[str] = mapped_column(String(10))
    reference: Mapped[str] = mapped_column(String(120))
    lines: Mapped[list] = mapped_column(JSON)
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    data_origin: Mapped[str] = mapped_column(String(16))
    usage_mode: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16))
    version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(String(64))
    created_by: Mapped[str] = mapped_column(String(64))
    cancelled_at: Mapped[str | None] = mapped_column(String(64), nullable=True)
    cancelled_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    cancellation_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    __table_args__ = (
        UniqueConstraint('organization_id', 'branch_id', 'service_date', 'reference', name='uq_meal_reservation_reference'),
        CheckConstraint("(status='confirmed' AND version=1 AND cancelled_at IS NULL AND cancelled_by IS NULL AND cancellation_reason IS NULL) OR "
                        "(status='cancelled' AND version=2 AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancellation_reason IS NOT NULL)",
                        name='ck_meal_reservation_state'),
    )


class CashDayRevision(Base):
    __tablename__ = 'cash_day_revisions'
    organization_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    branch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    business_date: Mapped[str] = mapped_column(String(10), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    status: Mapped[str] = mapped_column(String(16))
    source_kind: Mapped[str | None] = mapped_column(String(32))
    source_reference: Mapped[str | None] = mapped_column(String(80))
    currency: Mapped[str] = mapped_column(String(3))
    sale_receipt_count: Mapped[int | None] = mapped_column(Integer)
    sales_minor: Mapped[int | None] = mapped_column(BigInteger)
    refunds_minor: Mapped[int | None] = mapped_column(BigInteger)
    correction_reason: Mapped[str | None] = mapped_column(String(500))
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    data_origin: Mapped[str] = mapped_column(String(16))
    usage_mode: Mapped[str] = mapped_column(String(16))
    recorded_at: Mapped[str] = mapped_column(String(64), default=now)
    recorded_by: Mapped[str] = mapped_column(String(64))
    __table_args__ = (
        CheckConstraint("version > 0 AND currency='KZT' AND (version=1 OR correction_reason IS NOT NULL)", name='ck_cash_day_version'),
        CheckConstraint("(status='reported' AND source_kind IS NOT NULL AND source_kind IN ('z_report','pos_daily_summary') "
                        "AND source_reference IS NOT NULL AND sale_receipt_count IS NOT NULL AND sale_receipt_count>=0 "
                        "AND sales_minor IS NOT NULL AND sales_minor>=0 AND refunds_minor IS NOT NULL AND refunds_minor>=0 "
                        "AND (sale_receipt_count>0 OR sales_minor=0)) OR (status='voided' AND version>1 AND source_kind IS NULL "
                        "AND source_reference IS NULL AND sale_receipt_count IS NULL AND sales_minor IS NULL AND refunds_minor IS NULL)",
                        name='ck_cash_day_observation'),
    )


class SupplierContact(Base):
    """Current branch address-book entry. Clearing removes the values and retains the version."""
    __tablename__ = 'supplier_contacts'
    organization_id: Mapped[str] = mapped_column(ForeignKey('organizations.id'), primary_key=True)
    branch_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    supplier_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    supplier_record_id: Mapped[int] = mapped_column(Integer)
    source_fingerprint: Mapped[str] = mapped_column(String(64))
    supplier_fingerprint: Mapped[str] = mapped_column(String(64))
    version: Mapped[int] = mapped_column(Integer)
    person: Mapped[str | None] = mapped_column(String(100), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    note: Mapped[str | None] = mapped_column(String(400), nullable=True)
    updated_by: Mapped[str] = mapped_column(String(64))
    updated_at: Mapped[str] = mapped_column(String(64), default=now)
    __table_args__ = (
        CheckConstraint('version >= 1', name='ck_supplier_contact_version'),
        CheckConstraint('phone IS NOT NULL OR email IS NOT NULL OR (person IS NULL AND note IS NULL)', name='ck_supplier_contact_channel'),
    )


class Idempotency(Base):
    __tablename__ = 'idempotency_keys'
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    organization_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64))
    key: Mapped[str] = mapped_column(String(128))
    payload_hash: Mapped[str] = mapped_column(String(64))
    response: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (UniqueConstraint('organization_id', 'actor_id', 'key', name='uq_idempotency'),)
def make_engine(url=None):
    url = url or os.environ.get('DATABASE_URL', 'sqlite:///' + (ROOT / 'data/asboljam.sqlite').as_posix())
    if url.startswith('postgresql://'):
        url = url.replace('postgresql://', 'postgresql+psycopg://', 1)
    engine = create_engine(url, connect_args={'check_same_thread': False, 'timeout': 30} if url.startswith('sqlite') else {}, pool_pre_ping=True)
    if url.startswith('sqlite'):
        data_directory = ROOT / 'data'
        if engine.url.database and Path(engine.url.database).parent == data_directory and not data_directory.is_dir():
            @event.listens_for(engine, 'do_connect')
            def prepare_directory(dialect, connection_record, args, params):
                data_directory.mkdir(exist_ok=True)
        @event.listens_for(engine, 'connect')
        def sqlite_config(connection, _):
            connection.execute('PRAGMA journal_mode=WAL')
            connection.execute('PRAGMA foreign_keys=ON')
    return engine
def sessions(engine):
    return sessionmaker(engine, expire_on_commit=False)
def migrate(engine):
    """Apply explicit migrations under a database-level transaction lock."""
    from .migrations import migrate as apply_migrations
    return apply_migrations(engine)
