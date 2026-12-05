"""HTTP adapters for explicit stock documents; services own invariants, caller commits."""
from typing import Annotated, Literal

from fastapi import Depends, Header, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.exc import IntegrityError

from .data_policy import ensure_rows, metadata, policy_context
from .importing import rows_for
from .stock import StockError
from .meal_reservations import CommandKey, clean_text


SourceId = Annotated[str, Field(pattern=r'^[A-Za-z0-9_-]{1,64}$')]
BusinessDate = Annotated[str, Field(pattern=r'^\d{4}-\d{2}-\d{2}$')]
Fingerprint = Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]
Version = Annotated[int, Field(strict=True, ge=0)]
Portions = Annotated[int, Field(strict=True, ge=1, le=1000000000)]
ReceiptBasis = Literal['external_invoice', 'internal_market_record']
ReceiptBasisFilter = Literal['external_invoice', 'internal_market_record', 'unspecified']


class StockInput(BaseModel):
    model_config = ConfigDict(extra='forbid')


class StockOpen(StockInput):
    branch_id: SourceId
    baseline_date: BusinessDate
    reason: str = Field(min_length=3, max_length=1000)


class StockOpenCommit(StockOpen):
    expected_fingerprint: Fingerprint


class StockCountAnchorInput(StockInput):
    branch_id: SourceId
    count_date: BusinessDate
    expected_version: Annotated[int, Field(strict=True, ge=1)]
    reason: str = Field(min_length=3, max_length=1000)


class StockCountAnchorCommit(StockCountAnchorInput):
    expected_fingerprint: Fingerprint
    acknowledge_differences: Annotated[bool, Field(strict=True)]


class StockLine(StockInput):
    ingredient_id: SourceId
    lot_id: SourceId
    unit: Literal['kg', 'L']
    expiry_date: BusinessDate
    quantity: str = Field(min_length=1, max_length=128)
    unit_cost_kzt: str | None = Field(default=None, pattern=r'^[0-9]{1,12}(?:\.[0-9]{1,2})?$')


class RecipeUsage(StockInput):
    portions: dict[SourceId, Portions] = Field(min_length=1, max_length=200)


class PurchaseOrderLink(StockInput):
    plan_id: SourceId
    plan_version: Annotated[int, Field(strict=True, ge=1)]
    supplier_id: SourceId


class OrderExpectationInput(PurchaseOrderLink):
    branch_id: SourceId
    as_of: BusinessDate
    expected_version: Version
    expected_basis: Fingerprint
    state: Literal['stopped', 'resumed']
    reason: str = Field(min_length=3, max_length=1000)
    _reason = field_validator('reason', mode='before')(clean_text)


class StockMovementInput(StockInput):
    branch_id: SourceId
    expected_version: Annotated[int, Field(strict=True, ge=1)]
    kind: Literal['receipt', 'waste', 'adjustment', 'reversal', 'recipe_usage']
    business_date: BusinessDate
    source_reference: str | None = Field(default=None, min_length=1, max_length=128)
    supplier_invoice_number: str | None = Field(default=None, min_length=1, max_length=128)
    supplier_name: str | None = Field(default=None, min_length=1, max_length=128)
    receipt_basis: ReceiptBasis | None = None
    purchase_order: PurchaseOrderLink | None = None
    reason: str = Field(min_length=3, max_length=1000)
    lines: list[StockLine] | None = Field(default=None, min_length=1, max_length=500)
    reverses_id: SourceId | None = None
    recipe_usage: RecipeUsage | None = None


class StockMovementCommit(StockMovementInput):
    expected_fingerprint: Fingerprint
    confirm_internal_receipt: Annotated[bool, Field(strict=True)] | None = None


class RecipeRequirementsInput(RecipeUsage):
    branch_id: SourceId
    business_date: BusinessDate


class RecipeRow(StockInput):
    ingredient_id: SourceId
    net_qty_per_portion: str = Field(min_length=1, max_length=128)


class RecipeActivationInput(StockInput):
    branch_id: SourceId
    meal_id: SourceId
    recipe_version: str = Field(min_length=1, max_length=255)
    effective_date: BusinessDate
    expected_version: Version
    reason: str = Field(min_length=3, max_length=1000)
    rows: list[RecipeRow] = Field(min_length=1, max_length=500)


class RecipeActivationCommit(RecipeActivationInput):
    expected_fingerprint: Fingerprint


def register_stock_routes(app, *, current, get_db, roles, branch_access):
    from . import stock_service as service
    from . import stock_recipes as recipes
    from . import purchase_prices
    from . import stock_order_receipts as orders
    from .order_expectations import record_expectation
    from .stock_order_register import OrderReceiptRegister, receipt_register
    from .stock_count_sheet import register_count_sheet
    from .supplier_price_comparison import SupplierPriceComparison, compare_suppliers
    from .receipt_impact import receipt_impact

    def access(request, db, user, branch_id, *, write=False, elevated=False):
        if request.state.auth.kind != 'web':
            raise StockError('NATIVE_STOCK_UNSUPPORTED', 'Use the web stock workflow.', 403)
        roles(user, *(['admin', 'manager'] if elevated else
                      ['admin', 'manager', 'warehouse'] if write else
                      ['admin', 'manager', 'warehouse', 'analyst']))
        branch_access(db, user, branch_id)

    def commit(db, function, user, body, key):
        try:
            result = function(db, user, **body.model_dump(), idempotency_key=key)
            db.commit()
            return result
        except IntegrityError:
            db.rollback()
            raise StockError('STOCK_CONCURRENT_WRITE', 'Reload stock and retry the same request key.', 409) from None

    @app.get('/api/v1/stock/catalog')
    def catalog(request: Request, branch_id: SourceId, user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        context = policy_context(db, user.organization_id)
        ingredients = rows_for(db, user.organization_id, 'ingredients')
        meals = rows_for(db, user.organization_id, 'meals')
        ensure_rows(context, ingredients + meals)
        return {**metadata(db, user.organization_id), 'ingredients': ingredients, 'meals': meals}

    def read_snapshot(db=Depends(get_db)):
        if db.get_bind().dialect.name == 'sqlite':
            connection = db.connection()
            if not connection.connection.driver_connection.in_transaction:
                connection.exec_driver_sql('BEGIN')
        else:
            db.connection(execution_options={'isolation_level': 'REPEATABLE READ'})
        return db

    register_count_sheet(app, current=current, snapshot=read_snapshot, access=access)

    @app.get('/api/v1/stock/receivable-orders')
    def receivable_orders(request: Request, branch_id: SourceId, business_date: BusinessDate, limit: int = Query(25, ge=1, le=100),
                          cursor: str = Query('0', min_length=1, max_length=500), db=Depends(read_snapshot), user=Depends(current)):
        access(request, db, user, branch_id)
        return orders.receivable_orders(db, user, branch_id, business_date, limit, cursor)

    @app.get('/api/v1/stock/order-reconciliation')
    def order_reconciliation(request: Request, branch_id: SourceId, as_of: BusinessDate, plan_id: SourceId, supplier_id: SourceId,
                             plan_version: int = Query(ge=1), db=Depends(read_snapshot), user=Depends(current)):
        access(request, db, user, branch_id)
        return orders.order_reconciliation(db, user, branch_id, as_of,
            dict(plan_id=plan_id, supplier_id=supplier_id, plan_version=plan_version))

    @app.get('/api/v1/stock/order-receipt-register', response_model=OrderReceiptRegister)
    def registered_orders(request: Request, branch_id: SourceId, as_of: BusinessDate, days: int = Query(7, ge=1, le=28),
                          db=Depends(read_snapshot), user=Depends(current)):
        access(request, db, user, branch_id)
        return receipt_register(db, user, branch_id, as_of, days)

    @app.post('/api/v1/stock/order-expectation', status_code=201)
    def set_expectation(data: OrderExpectationInput, request: Request, key: CommandKey,
                        user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, write=True, elevated=True)
        return commit(db, record_expectation, user, data, key)

    @app.get('/api/v1/stock/ledger')
    def position(request: Request, branch_id: SourceId, opening_date: BusinessDate,
                 user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        return service.get_position(db, user, branch_id=branch_id, opening_date=opening_date)

    @app.post('/api/v1/stock/open/preview')
    def preview_open(data: StockOpen, request: Request, user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, write=True)
        return service.preview_open(db, user, **data.model_dump())

    @app.post('/api/v1/stock/open')
    def open_ledger(data: StockOpenCommit, request: Request,
                    key: str = Header(alias='Idempotency-Key', min_length=1, max_length=128),
                    user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, write=True)
        return commit(db, service.open_ledger, user, data, key)

    @app.post('/api/v1/stock/movements/preview')
    def preview_movement(data: StockMovementInput, request: Request, user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, write=True, elevated=data.kind in {'adjustment', 'reversal'})
        return service.preview_movement(db, user, **data.model_dump())

    @app.post('/api/v1/stock/count-anchors/preview')
    def preview_count_anchor(data: StockCountAnchorInput, request: Request,
                             user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, elevated=True)
        return service.preview_count_anchor(db, user, **data.model_dump())

    @app.post('/api/v1/stock/count-anchors')
    def post_count_anchor(data: StockCountAnchorCommit, request: Request,
                          key: str = Header(alias='Idempotency-Key', min_length=1, max_length=128),
                          user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, elevated=True)
        return commit(db, service.post_count_anchor, user, data, key)

    @app.get('/api/v1/stock/count-anchors')
    def count_anchors(request: Request, branch_id: SourceId, limit: int = Query(20, ge=1, le=100),
                      cursor: int = Query(0, ge=0), user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        return service.list_count_anchors(db, user, branch_id=branch_id, limit=limit, cursor=cursor)

    @app.post('/api/v1/stock/movements')
    def post_movement(data: StockMovementCommit, request: Request,
                      key: str = Header(alias='Idempotency-Key', min_length=1, max_length=128),
                      user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, write=True, elevated=data.kind in {'adjustment', 'reversal'})
        return commit(db, service.post_movement, user, data, key)

    @app.get('/api/v1/stock/movements')
    def movements(request: Request, branch_id: SourceId, limit: int = Query(20, ge=1, le=100),
                  cursor: int = Query(0, ge=0), receipt_basis: ReceiptBasisFilter | None = None,
                  user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        return service.list_movements(db, user, branch_id=branch_id, limit=limit, cursor=cursor,
                                      receipt_basis=receipt_basis)

    @app.get('/api/v1/stock/reconciliation')
    def reconcile(request: Request, branch_id: SourceId, count_date: BusinessDate,
                  user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        result = service.reconcile(db, user, branch_id=branch_id, count_date=count_date)
        return {key: value for key, value in result.items() if key != 'stock_evidence'}

    @app.get('/api/v1/stock/supplier-price-comparison', response_model=SupplierPriceComparison)
    def supplier_prices(request: Request, branch_id: SourceId, ingredient_id: SourceId, as_of: BusinessDate,
                        days: int = Query(7, json_schema_extra={'enum': [7, 14, 28]}),
                        receipt_basis: Literal['external_invoice', 'internal_market_record', 'legacy', 'unspecified'] | None = None,
                        cursor: int = Query(0, ge=0), limit: int = Query(25, ge=1, le=100),
                        db=Depends(read_snapshot), user=Depends(current)):
        access(request, db, user, branch_id)
        return compare_suppliers(db, user, branch_id, ingredient_id, as_of, days, receipt_basis, cursor, limit)

    @app.get('/api/v1/stock/purchase-prices')
    def price_history(request: Request, branch_id: SourceId, as_of: BusinessDate,
                      ingredient_id: SourceId | None = None,
                      supplier_name: str | None = Query(default=None, min_length=1, max_length=128),
                      receipt_basis: ReceiptBasisFilter | None = None,
                      limit: int = Query(25, ge=1, le=100), cursor: int = Query(0, ge=0),
                      user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        return purchase_prices.price_history(db, user, branch_id, as_of, ingredient_id,
                                             supplier_name, limit, cursor, receipt_basis=receipt_basis)

    @app.get('/api/v1/stock/receipt-impact')
    def document_impact(request: Request, branch_id: SourceId, movement_id: SourceId,
                        user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        return receipt_impact(db, user, branch_id, movement_id)

    @app.post('/api/v1/stock/recipe-requirements')
    def requirements(data: RecipeRequirementsInput, request: Request, user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id)
        return service.recipe_requirements_view(db, user, **data.model_dump())

    @app.get('/api/v1/stock/recipes')
    def history(request: Request, branch_id: SourceId, meal_id: SourceId | None = None,
                limit: int = Query(100, ge=1, le=100), offset: int = Query(0, ge=0),
                user=Depends(current), db=Depends(get_db)):
        access(request, db, user, branch_id)
        return recipes.list_activations(db, user, branch_id=branch_id, meal_id=meal_id, limit=limit, offset=offset)

    @app.post('/api/v1/stock/recipes/preview')
    def preview_recipe(data: RecipeActivationInput, request: Request, user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, elevated=True)
        return recipes.preview_activation(db, user, **data.model_dump())

    @app.post('/api/v1/stock/recipes')
    def activate_recipe(data: RecipeActivationCommit, request: Request,
                        key: str = Header(alias='Idempotency-Key', min_length=1, max_length=128),
                        user=Depends(current), db=Depends(get_db)):
        access(request, db, user, data.branch_id, elevated=True)
        return commit(db, recipes.activate_recipe, user, data, key)
