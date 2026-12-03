"""Recalculate the published synthetic procurement decisions from the source CSVs, without a solver."""
import argparse
import csv
from collections import defaultdict
from decimal import Decimal, localcontext
import hashlib
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MODELS = ('seasonal_naive_7', 'rolling_mean_28', 'hist_gradient_boosting')
SCENARIOS = {
    'budget_zero': ('point', '0'), 'budget_limited': ('point', '75000'), 'budget_standard': ('point', '200000'),
    'median': ('p50', '200000'), 'stress': ('p90_stress', '200000'), 'unavailable_suppliers': ('point', '200000'),
}
INPUTS = ('daily_sales', 'ingredients', 'recipes', 'inventory_lots', 'suppliers', 'supplier_offers')
DAY = '2026-01-01'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    amount = Decimal(str(value))
    require(amount.is_finite() and amount >= 0, 'Expected a finite nonnegative quantity')
    return amount


def indexed(rows, *columns):
    result = {}
    for row in rows:
        key = tuple(row[column] for column in columns)
        require(key not in result, 'Repeated row for ' + repr(key))
        result[key] = row
    return result


def read_inputs(folder, provenance):
    inputs = {}
    for kind in INPUTS:
        path = folder / (kind + '.csv')
        with path.open(encoding='utf-8-sig', newline='') as stream:
            rows = list(csv.DictReader(stream))
        require(rows and all(row.get('data_origin') == 'SYNTHETIC' for row in rows), f'{kind}: expected synthetic inputs')
        expected = provenance['input_files'][path.name]
        require(len(rows) == expected['rows'] and hashlib.sha256(path.read_bytes()).hexdigest() == expected['sha256'],
                f'{kind}: source bytes or row count differ from provenance')
        inputs[kind] = rows
    return inputs


def audit_plan(plan, forecast, inputs):
    branch, scenario = plan['branch_id'], plan['scenario']
    strategy, budget = SCENARIOS[scenario]
    require(plan['target_date'] == DAY and plan['strategy'] == strategy and number(plan['budget']) == Decimal(budget),
            'Wrong scenario, strategy, budget or inventory date')
    field = {'point': 'point_forecast', 'p50': 'p50', 'p90_stress': 'p90'}[strategy]
    predictions = indexed(forecast['predictions'], 'meal_id')
    catalog = indexed(inputs['ingredients'], 'ingredient_id')
    recipes = indexed(inputs['recipes'], 'meal_id', 'ingredient_id')
    offers = indexed(inputs['supplier_offers'], 'supplier_id', 'ingredient_id')
    suppliers = indexed(inputs['suppliers'], 'supplier_id')
    require(all(any(m == meal for m, _ in recipes) for meal, in predictions), 'Missing recipe for a forecast meal')
    net, usable, purchased = (defaultdict(Decimal) for _ in range(3))
    for (meal, ingredient), recipe in recipes.items():
        if (meal,) in predictions:
            require((ingredient,) in catalog, 'Recipe ingredient absent from catalog')
            net[ingredient] += number(recipe['net_qty_per_portion']) * number(predictions[(meal,)][field])
    inventory = [lot for lot in inputs['inventory_lots'] if lot['branch_id'] == branch and lot['snapshot_date'] == DAY]
    require(inventory, 'Missing dated inventory')
    expired = []
    for (ingredient, lot_id), lot in indexed(inventory, 'ingredient_id', 'lot_id').items():
        require(lot['unit'] == catalog[(ingredient,)]['unit'], 'Inventory unit mismatch')
        if lot['expiry_date'] >= DAY:
            usable[ingredient] += number(lot['on_hand_qty'])
        else:
            expired.append(lot_id)
    require(sorted(plan['expired_lot_ids']) == sorted(expired), 'Expired lot IDs differ')
    cost = Decimal(0)
    for (supplier, ingredient), line in indexed(plan['lines'], 'supplier_id', 'ingredient_id').items():
        offer = offers[(supplier, ingredient)]
        require(scenario != 'unavailable_suppliers' and (supplier,) in suppliers and int(offer['lead_time_days']) == 0,
                'Ineligible supplier or lead time')
        packs = line['packs']
        require(type(packs) is int and max(1, int(offer['min_packs'])) <= packs <= int(offer['max_packs']),
                'Noninteger quantity or pack bounds exceeded')
        require(line['unit'] == catalog[(ingredient,)]['unit'] and line['supplier_name'] == suppliers[(supplier,)]['supplier_name'],
                'Published unit or supplier differs from source')
        for key in ('pack_qty', 'unit_cost_kzt', 'min_packs', 'max_packs', 'lead_time_days'):
            require(number(line[key]) == number(offer[key]), f'Supplier term differs: {key}')
        qty = packs * number(offer['pack_qty'])
        value = qty * number(offer['unit_cost_kzt'])
        require(number(line['purchased_qty']) == qty and number(line['line_cost_kzt']) == value, 'Line quantity or cost differs')
        purchased[ingredient] += qty
        cost += value
    require(cost <= Decimal(budget) and number(plan['total_cost']) == cost and number(plan['remaining_budget']) == Decimal(budget) - cost,
            'Budget, total cost or remaining budget differs')
    rows = indexed(plan['requirements'], 'ingredient_id')
    require(rows.keys() == catalog.keys(), 'Missing or unexpected ingredient in the published synthetic plan')
    shortages = 0
    for (ingredient,), item in catalog.items():
        row = rows[(ingredient,)]
        require(row['unit'] == item['unit'] and row['ingredient_name'] == item['ingredient_name'], 'Ingredient identity differs')
        yield_factor, capacity = number(item['yield_factor']), number(item['storage_capacity'])
        require(0 < yield_factor <= 1 and number(row['yield_factor']) == yield_factor and number(row['storage_capacity']) == capacity,
                'Yield or receiving capacity differs')
        gross = net[ingredient] / yield_factor
        received = usable[ingredient] + purchased[ingredient]
        require(received <= capacity + Decimal('0.000001'), 'Receiving capacity exceeded')
        shortage = max(Decimal(0), gross - received)
        surplus = max(Decimal(0), received - gross)
        expected = {'net_required': net[ingredient], 'gross_required': gross, 'required_purchase': max(Decimal(0), gross - usable[ingredient]),
                    'usable_stock': usable[ingredient], 'purchased_qty': purchased[ingredient],
                    'shortage_qty': shortage, 'ending_stock': surplus, 'excess_qty': surplus}
        for key, reference in expected.items():
            # The engine serializes Decimal division at 28 significant digits. Recalculate at 55.
            require(abs(number(row[key]) - reference) <= Decimal('1e-22') * max(Decimal(1), gross, received),
                    f'{ingredient}: {key} does not reconcile')
        shortages += shortage > Decimal('0.000001')
    require(plan['shortage_count'] == shortages and plan['constraints_valid'] is True and not plan['constraint_errors'],
            'Shortage or feasibility summary differs')
    return len(rows), len(plan['lines']), shortages


def verify_csv_table(path, expected, keys):
    with path.open(encoding='utf-8-sig', newline='') as stream:
        table = indexed(csv.DictReader(stream), *keys)
    reference = indexed(expected, *keys)
    require(table.keys() == reference.keys(), path.name + ': missing, repeated or unexpected export rows')
    for key, row in reference.items():
        for column, value in row.items():
            exported = table[key].get(column)
            if isinstance(value, Decimal):
                matches = exported is not None and exported != '' and Decimal(exported) == value
            else:
                matches = exported == ('' if value is None else str(value))
            require(matches, f'{path.name} {key} {column}: export differs from calculated document')


def verify_exports(folder, forecasts, plans):
    predictions, requirements, lines, summaries = [], [], [], []
    for (branch, model), forecast in forecasts.items():
        predictions.extend({'branch_id': branch, 'model': model, 'target_date': DAY, **row} for row in forecast['predictions'])
    for plan in plans.values():
        identity = {k: plan[k] for k in ('experiment_id', 'branch_id')}
        requirements.extend({**identity, **row} for row in plan['requirements'])
        lines.extend({**identity, **row} for row in plan['lines'])
        summary = {k: plan[k] for k in ('model', 'scenario', 'strategy', 'budget', 'total_cost', 'remaining_budget',
                                         'shortage_count', 'solver_status', 'constraints_valid')}
        summaries.append({**identity, **summary, 'supplier_line_count': len(plan['lines']), 'input_hash': plan['metadata']['input_hash']})
    verify_csv_table(folder/'forecast_predictions.csv', predictions, ('branch_id', 'model', 'meal_id'))
    verify_csv_table(folder/'procurement_requirements.csv', requirements, ('experiment_id', 'ingredient_id'))
    verify_csv_table(folder/'procurement_lines.csv', lines, ('experiment_id', 'supplier_id', 'ingredient_id'))
    verify_csv_table(folder/'procurement_scenarios.csv', summaries, ('experiment_id',))


def verify(research, data):
    provenance = json.loads((research/'provenance.json').read_bytes())
    inputs = read_inputs(data, provenance)
    require(provenance['data_origin'] == 'SYNTHETIC' and provenance['forecast_target'] == provenance['inventory_snapshot'] == DAY,
            'Expected the January synthetic scenario')
    branches = set(provenance['branches'])
    require(branches and branches <= {row['branch_id'] for row in inputs['daily_sales']} and set(provenance['models']) == set(MODELS),
            'Unrecognized study branches or models')
    evidence = json.loads((research/'runs.json').read_bytes(), parse_float=Decimal)
    forecasts = indexed(evidence['forecasts'], 'branch_id', 'model')
    plans = indexed(evidence['procurement'], 'branch_id', 'model', 'scenario')
    require(set(forecasts) == {(b, m) for b in branches for m in MODELS}, 'Missing or unexpected forecast')
    expected = {(b, m, s) for b, m in forecasts for s in SCENARIOS if m == MODELS[-1] or s.startswith('budget_')}
    require(set(plans) == expected, 'Missing or unexpected procurement experiment')
    verify_exports(research, forecasts, plans)
    requirement_rows = lines = shortages = 0
    with localcontext() as ctx:
        ctx.prec = 55
        for (branch, model, scenario), plan in plans.items():
            identifier = f'branch-{branch}-{model}-{scenario}'
            forecast = forecasts[(branch, model)]
            require(plan['experiment_id'] == identifier and forecast['origin'] == '2025-12-31' and forecast['target_date'] == DAY,
                    'Incorrect experiment identity or forecast date')
            try:
                count, orders, short = audit_plan(plan, forecast, inputs)
            except (ValueError, KeyError, ArithmeticError) as error:
                raise ValueError(f'{identifier}: {error}') from error
            requirement_rows += count
            lines += orders
            shortages += short
    return dict(branches=sorted(branches), forecasts=len(forecasts), plans=len(plans), ingredient_rows=requirement_rows,
                purchased_lines=lines, shortage_rows=shortages, scope='feasibility_and_reconciliation')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--research-dir', type=Path, default=ROOT/'artifacts/research')
    parser.add_argument('--data-dir', type=Path, default=ROOT/'data/raw')
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.research_dir, args.data_dir), indent=2))
    except (OSError, ValueError, KeyError, ArithmeticError) as error:
        parser.exit(1, f'Verification failed: {error}\n')
