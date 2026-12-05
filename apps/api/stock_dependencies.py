"""Period-scoped stock/recipe evidence for immutable procurement results."""
from copy import deepcopy

from sqlalchemy import select

from .db import RecipeActivation, StockCountAnchor, StockLedger, StockMovement
from .stock import day, fingerprint, identifier, reject
from .stock_recipes import active_on_date


def capture_dependencies(db, organization_id, branch_id, target_date, meal_ids):
    identifier(branch_id); day(target_date)
    meals = sorted({identifier(meal) for meal in meal_ids})
    ledger = db.scalar(select(StockLedger).where(StockLedger.organization_id == organization_id,
        StockLedger.branch_id == branch_id, StockLedger.baseline_date <= target_date))
    stock = None
    if ledger is not None:
        from .lineage import input_freshness
        anchor = db.scalar(select(StockCountAnchor).where(
            StockCountAnchor.ledger_id == ledger.id, StockCountAnchor.count_date <= target_date)
            .order_by(StockCountAnchor.count_date.desc()).limit(1))
        if anchor is not None and (anchor.organization_id != organization_id or anchor.branch_id != branch_id):
            reject('STOCK_HISTORY_INVALID', 'Count anchor scope is inconsistent.', 409)
        baseline_date = anchor.count_date if anchor is not None else ledger.baseline_date
        baseline_rows = anchor.counted_rows if anchor is not None else ledger.baseline_rows
        baseline_lineage = anchor.count_lineage if anchor is not None else ledger.baseline_lineage
        context = anchor.data_context if anchor is not None else ledger.data_context
        watermark = anchor.through_movement_sequence if anchor is not None else 0
        movements = list(db.scalars(select(StockMovement).where(
            StockMovement.ledger_id == ledger.id, StockMovement.business_date < target_date,
            StockMovement.sequence > watermark)
            .order_by(StockMovement.sequence)))
        if any(row.organization_id != organization_id or row.branch_id != branch_id for row in movements):
            reject('STOCK_HISTORY_INVALID', 'Journal scope is inconsistent.', 409)
        stock = dict(id=ledger.id, baseline_date=baseline_date,
            baseline_sha256=fingerprint(baseline_rows),
            baseline_lineage_sha256=fingerprint(baseline_lineage),
            baseline_freshness=input_freshness(db, organization_id, baseline_lineage),
            context_sha256=fingerprint(context),
            movements=[dict(id=row.id, sequence=row.sequence, business_date=row.business_date,
                sha256=fingerprint(dict(kind=row.kind, entries=row.entries,
                    recipe_evidence=row.recipe_evidence, reverses_id=row.reverses_id))) for row in movements])
        # Preserve the pre-anchor payload exactly for already saved plans. A later
        # count anchor/version is irrelevant to targets before its opening date.
        if anchor is not None:
            stock['count_anchor'] = dict(id=anchor.id, sequence=anchor.sequence,
                count_date=anchor.count_date, through_movement_sequence=watermark,
                previous_fingerprint=anchor.previous_fingerprint,
                differences_sha256=fingerprint(anchor.differences))
    recipes = []
    activations = active_on_date(db, organization_id, branch_id, target_date, meals)
    for meal_id in meals:
        row = activations.get(meal_id)
        recipes.append(dict(meal_id=meal_id, activation=None if row is None else dict(id=row.id,
            sequence=row.sequence, effective_date=row.effective_date, recipe_version=row.recipe_version,
            rows_sha256=fingerprint(row.rows), context_sha256=fingerprint(row.data_context))))
    return dict(version='stock-dependencies-v1', organization_id=organization_id,
                branch_id=branch_id, target_date=target_date, meal_ids=meals, stock=stock, recipes=recipes)


def dependency_freshness(db, organization_id, evidence):
    if (not isinstance(evidence, dict) or evidence.get('version') != 'stock-dependencies-v1'
            or evidence.get('organization_id') != organization_id):
        return 'unknown'
    try:
        actual = capture_dependencies(db, organization_id, evidence['branch_id'],
                                      evidence['target_date'], evidence['meal_ids'])
        return 'unchanged' if actual == evidence else 'changed'
    except (KeyError, TypeError, ValueError):
        return 'unknown'


def legacy_dependencies_present(db, organization_id, selectors):
    """A legacy snapshot plan predating a now-active journal needs recomputation."""
    for selector in selectors:
        if selector.get('kind') != 'inventory_lots' or not selector.get('branch_id') or not selector.get('snapshot_date'):
            continue
        branch, target = selector['branch_id'], selector['snapshot_date']
        if db.scalar(select(StockLedger.id).where(StockLedger.organization_id == organization_id,
                StockLedger.branch_id == branch, StockLedger.baseline_date <= target).limit(1)):
            return True
        if db.scalar(select(RecipeActivation.id).where(RecipeActivation.organization_id == organization_id,
                RecipeActivation.branch_id == branch, RecipeActivation.effective_date <= target).limit(1)):
            return True
    return False


def prepare_procurement_stock(db, user, snapshot):
    """Use exact counted target stock; an opened journal must independently agree.

    Never relabel an older opening balance as a newly counted target snapshot.
    Active recipes replace legacy CSV recipes as a complete selection for meals.
    """
    from . import stock_service, stock_recipes
    manual = 'manual_basis_evidence' in snapshot
    if manual:
        from .manual_procurement import validate_manual_evidence
        context = snapshot['execution_context']
        document = snapshot['manual_basis_evidence']
        branch, target = context['branch_id'], context['target_date']
        meals = list(validate_manual_evidence(document, document['id'], branch, context=context))
    else:
        forecast = snapshot['forecast_result']
        branch, target = forecast['branch_id'], forecast['target_date']
        meals = [row['meal_id'] for row in forecast['predictions']]
    dependency = capture_dependencies(db, user.organization_id, branch, target, meals)
    snapshot['stock_dependencies'] = dependency
    active = any(item['activation'] is not None for item in dependency['recipes'])
    if active or manual:
        selection = stock_recipes.resolve_recipes(db, user.organization_id, branch, target, meals)
        snapshot['recipes'] = selection['recipes']
        evidence = deepcopy(selection['evidence'])
        evidence['data_context'] = stock_service.public_context(evidence['data_context'])
        snapshot['recipe_evidence'] = dict(source='dated_activations', **evidence,
                                          fingerprint=selection['fingerprint'])
    else:
        snapshot['recipe_evidence'] = dict(source='canonical_csv', effective_date=target,
            recipe_versions=sorted({row['recipe_version'] for row in snapshot['recipes']}))
    if dependency['stock'] is not None:
        checked = stock_service.reconcile(db, user, branch_id=branch, count_date=target)
        if checked['status'] != 'matched':
            reject('STOCK_RECONCILIATION_REQUIRED', 'Reconcile the journal with the exact target-date count before procurement.', 409)
        snapshot['stock_evidence'] = dict(source='reconciled_counted_snapshot', target_date=target,
            ledger_id=checked['ledger_id'], baseline_date=checked['baseline_date'],
            reconciliation_status='matched', fingerprint=checked['stock_fingerprint'],
            movement_count=len(checked['stock_evidence']['movements']))
        if checked.get('count_anchor') is not None:
            snapshot['stock_evidence']['count_anchor'] = deepcopy(checked['count_anchor'])
        # Preserve complete reconciliation as private enqueue-time evidence.
        snapshot['stock_reconciliation'] = checked['stock_evidence']
    else:
        snapshot['stock_evidence'] = dict(source='counted_snapshot', target_date=target)
    return active


def procurement_collections(snapshot, branch_id, target_date, active_recipes):
    """Scopes used for canonical row capture at enqueue and verification."""
    return [dict(kind=kind, rows=snapshot[kind], **(
        dict(branch_id=branch_id, snapshot_date=target_date) if kind == 'inventory_lots' else {}))
        for kind in ('ingredients', 'recipes', 'inventory_lots', 'supplier_offers', 'suppliers')
        if kind != 'recipes' or not active_recipes]


def manual_snapshot_current(db, actor, snapshot, basis):
    """Compare the captured inputs and their selectors to the scoped durable sources."""
    from .lineage import capture_lineage, input_freshness
    if basis.document != snapshot['manual_basis_evidence'] or basis.document['execution_context'] != snapshot['execution_context']:
        return False
    # Preparation resolves dated recipes and independently reconciles an open stock journal.
    # A claimed job must not publish even when only its in-queue recipe rows were altered.
    verified = {'manual_basis_evidence': basis.document, 'execution_context': snapshot['execution_context']}
    active = prepare_procurement_stock(db, actor, verified)
    if not active or any(verified.get(key) != snapshot.get(key) for key in (
            'stock_dependencies', 'recipes', 'recipe_evidence', 'stock_evidence', 'stock_reconciliation')):
        return False
    lineage = capture_lineage(db, actor.organization_id,
        procurement_collections(snapshot, basis.branch_id, snapshot['execution_context']['target_date'], active),
        inherited=basis.input_lineage, stock_dependencies=verified['stock_dependencies'])
    return lineage == snapshot.get('input_lineage') and input_freshness(db, actor.organization_id, lineage) == 'unchanged'
