"""Fences specific to jobs created from a manager's saved menu."""
from decimal import Decimal, InvalidOperation


def manual_binding(payload, snapshot, branch_id):
    from apps.api.manual_procurement import validate_manual_evidence
    context = snapshot.get('execution_context')
    if (not isinstance(context, dict) or payload.get('branch_id') != branch_id
            or payload.get('strategy') != 'point' or payload.get('forecast_id') is not None
            or payload.get('production_plan_id') is not None or 'forecast_result' in snapshot
            or 'production_plan_evidence' in snapshot):
        raise ValueError('Invalid manual procurement binding')
    validate_manual_evidence(snapshot.get('manual_basis_evidence'), payload.get('manual_basis_id'),
                             branch_id, context=context)


def result_matches(job, result):
    from apps.api.engine import procurement_input_hash
    from apps.api.manual_procurement import validate_manual_evidence
    from apps.worker.calculation_process import snapshot_sha256
    snapshot, payload = job.snapshot, job.payload
    document, context = snapshot['manual_basis_evidence'], snapshot['execution_context']
    try:
        validate_manual_evidence(result.get('manual_basis_evidence'), payload['manual_basis_id'],
                                 job.branch_id, context=context)
        expected_hash = procurement_input_hash({'manual_basis': document}, snapshot['ingredients'],
            snapshot['recipes'], snapshot['inventory_lots'], snapshot['supplier_offers'], snapshot['suppliers'],
            job.branch_id, context['target_date'], payload['budget'], 'point')
        # Only counted ingredients have a row. Any counted but unused ingredient
        # has zero demand. Positive demand must equal the reviewed kg/L exactly.
        gross = {r['ingredient_id']: (r['unit'], '0') for r in snapshot['inventory_lots']}
        gross.update({r['ingredient_id']: (r['unit'], r['gross_required']) for r in document['requirements']})
        requirements = result['requirements']
        actual = {r['ingredient_id']: (r['unit'], r['gross_required']) for r in requirements}
        return (actual == gross and len(requirements) == len(gross)
                and result.get('constraints_valid') is True and result.get('constraint_errors') == []
                and Decimal(result['budget']) == Decimal(payload['budget'])
                and result.get('manual_basis_id') == payload['manual_basis_id']
                and result.get('manual_basis_evidence') == document and result.get('demand_basis') == 'manual_portions'
                and result.get('strategy') == 'point' and result.get('input_snapshot_sha256') == snapshot_sha256(snapshot)
                and result.get('input_lineage') == snapshot.get('input_lineage')
                and result.get('metadata', {}).get('input_hash') == expected_hash
                and result.get('recipe_versions') == sorted({r['recipe_version'] for r in snapshot['recipes']})
                and all(result.get(key) == snapshot.get(key) for key in ('stock_evidence', 'recipe_evidence'))
                and not any(key in result for key in ('forecast_id', 'forecast_result', 'predictions',
                                                     'production_plan_id', 'production_plan_evidence')))
    except (AttributeError, InvalidOperation, KeyError, TypeError, ValueError):
        return False
