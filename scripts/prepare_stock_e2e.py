"""Create a NEW ignored SQLite and fully artificial browser stock fixture.

Never opens the application's configured/default database. Prints no credentials.
The immutable demo sales cutoff stays 2025-12-31; operational journal movements
and a separately counted next-day fixture do not extend forecast sales history.
An explicit --real-test creates generated REAL/TEST contract records in a new
organization only. It is never a real enterprise dataset or pilot attestation.
"""
import argparse
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import secrets
import sys
import uuid
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from apps.api.db import make_engine, migrate, sessions, User
from apps.api.importing import insert_rows, validate_rows
from apps.api.tenants import bootstrap_tenant, configure_real_source


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True, help='New SQLite path strictly under .cache')
    parser.add_argument('--credentials-file', type=Path, help='New fixture login JSON under .cache (isolated parallel runs)')
    parser.add_argument('--menu-launch', action='store_true', help='Include a new dish and two comparable recipes with sales history')
    parser.add_argument('--real-test', action='store_true', help='Generated REAL contract with visible TEST purpose; no enterprise records')
    parser.add_argument('--day-close-transfer', action='store_true', help='End generated REAL/TEST history yesterday so today can be closed through the UI')
    parser.add_argument('--manual-first-shift', action='store_true', help='First REAL/TEST shift with menu, zero counted stock and one same-day offer, without sales')
    parser.add_argument('--count-bridge', action='store_true', help='Add a third physical count and a newly discovered liquid lot')
    parser.add_argument('--portion-history', action='store_true', help='Include a known zero, not-offered day and stockout among the last eight comparable weekdays')
    parser.add_argument('--auto-history', action='store_true', help='Include 112 days repeating a fixed weekly sales pattern')
    parser.add_argument('--demand-outlook', action='store_true', help='Include 154 days for the two-week HGB outlook and four historical tests')
    parser.add_argument('--supplier-order', action='store_true', help='Require a small rice order and include unplanned cooking oil for receiving tests')
    parser.add_argument('--lead-time-options', action='store_true', help='Include delayed and unavailable supplier offers for a dated shortage')
    parser.add_argument('--expiry-review', action='store_true', help='Include a counted expired lot and an ingredient with no count')
    args = parser.parse_args()
    if (args.day_close_transfer or args.manual_first_shift) and not args.real_test:
        parser.error('--day-close-transfer and --manual-first-shift require --real-test')
    path = Path(args.database).resolve()
    output = ROOT / '.cache' / 'stock-e2e-login.json'
    if args.credentials_file:
        output = args.credentials_file.resolve()
        if not output.is_relative_to((ROOT/'.cache').resolve()) or output.suffix != '.json' or output.exists():
            raise SystemExit('Require a new fixture credentials JSON under this workspace .cache.')
    if not path.is_relative_to((ROOT / '.cache').resolve()) or path.suffix != '.sqlite' or path.exists():
        raise SystemExit('Require a new .sqlite file under this workspace .cache; existing stores are never changed.')
    path.parent.mkdir(parents=True, exist_ok=True)
    # Reserve the filename exclusively before SQLite opens it.
    with path.open('x'):
        pass
    engine = make_engine('sqlite:///' + path.as_posix()); migrate(engine)
    factory = sessions(engine)
    organization_id = 'stock-browser-' + uuid.uuid4().hex[:12]
    email, password = organization_id + '@fixture.invalid', secrets.token_urlsafe(24)
    branch, meal, ingredient, lot = 'stock-test-branch', 'stock-test-meal', 'stock-test-ingredient', 'stock-test-lot'
    cutoff = date(2026, 9, 1) if args.real_test else date(2025, 12, 31)
    if args.day_close_transfer or args.manual_first_shift:
        cutoff = datetime.now(ZoneInfo('Asia/Qyzylorda')).date() - timedelta(days=1)
    # Two consecutive REAL test origins both need the API's 84-day history.
    history_days = 154 if args.demand_outlook else 112 if args.auto_history else (85 if args.real_test else 84)
    baseline = cutoff if args.real_test else cutoff + timedelta(days=1)
    next_count = baseline + timedelta(days=1)
    expiry = baseline + timedelta(days=2 if args.expiry_review else 5)
    data_origin = 'REAL' if args.real_test else 'SYNTHETIC'
    source = dict(source_id='artificial-stock-browser', mapping_version='generated-test-v1') if args.real_test else None
    data = {
        'branches': [dict(branch_id=branch, branch_name=('REAL TEST' if args.real_test else 'SYNTHETIC') + ' artificial stock browser fixture')],
        'meals': [dict(meal_id=meal, meal_name='Artificial stock meal', base_price_kzt='1500')],
        'ingredients': [dict(ingredient_id=ingredient, ingredient_name='Artificial stock ingredient', unit='kg', reference_cost_kzt='1000', shelf_life_days=7, yield_factor='0.8', storage_capacity='100')],
        'recipes': [dict(meal_id=meal, ingredient_id=ingredient, net_qty_per_portion='0.08', recipe_version='legacy_fixture')],
        'suppliers': [dict(supplier_id='stock-test-supplier', supplier_name='Artificial supplier', lead_time_days=0)],
        'supplier_offers': [dict(supplier_id='stock-test-supplier', ingredient_id=ingredient, pack_qty='1', unit_cost_kzt='1000', min_packs=1, max_packs=100, lead_time_days=0)],
        'calendar': [dict(date=day.isoformat(), branch_id=branch, weekday=day.weekday(), temperature_forecast_c='10', synthetic_event=0, is_open=1) for day in ([baseline,next_count] if args.real_test else [baseline])],
        'daily_sales': [dict(date=(cutoff-timedelta(days=history_days-1-index)).isoformat(), branch_id=branch, meal_id=meal, units_sold=20+index%7, available_portions=50, stockout_flag=0, is_open=1, promo=0, price_kzt='1500') for index in range(history_days)],
        'inventory_lots': [dict(branch_id=branch, ingredient_id=ingredient, lot_id=lot, snapshot_date=day.isoformat(), expiry_date=expiry.isoformat(), on_hand_qty=qty, unit='kg') for day, qty in [(baseline,'10'),(next_count,'12')]],
    }
    if args.expiry_review:
        data['inventory_lots'].append(dict(data['inventory_lots'][0], lot_id='expired-generated-lot',
            expiry_date=(baseline-timedelta(days=1)).isoformat(), on_hand_qty='2'))
        data['ingredients'].append(dict(data['ingredients'][0], ingredient_id='unknown-generated-stock',
            ingredient_name='Unknown generated stock', unit='L'))
    if args.menu_launch:
        for meal_id, meal_name in [('launch-new', 'New pilaf'), ('launch-analogue', 'Pilaf with carrot'), ('launch-unmapped', 'New soup'),
                                   ('launch-single', 'New oat bowl'), ('launch-oat', 'Oat bowl with berries')]:
            data['meals'].append(dict(meal_id=meal_id, meal_name=meal_name, base_price_kzt='1500'))
        for meal_id in ('launch-new', 'launch-analogue'):
            data['recipes'].append(dict(data['recipes'][0], meal_id=meal_id))
        data['ingredients'].append(dict(data['ingredients'][0], ingredient_id='launch-oats', ingredient_name='Rolled oats'))
        for meal_id in ('launch-single', 'launch-oat'):
            data['recipes'].append(dict(data['recipes'][0], meal_id=meal_id, ingredient_id='launch-oats'))
        base_sales = list(data['daily_sales'])
        data['daily_sales'].extend(dict(row, meal_id='launch-oat', units_sold=14) for row in base_sales)
        data['daily_sales'].extend(dict(row, meal_id='launch-analogue', units_sold=36) for row in base_sales)
    if args.count_bridge:
        final_count = (next_count + timedelta(days=1)).isoformat()
        data['ingredients'].append(dict(data['ingredients'][0], ingredient_id='bridge-liquid',
            ingredient_name='Fixture liquid', unit='L'))
        data['inventory_lots'].extend([
            dict(data['inventory_lots'][0], snapshot_date=final_count, on_hand_qty='9.625'),
            dict(data['inventory_lots'][0], snapshot_date=final_count, ingredient_id='bridge-liquid',
                 lot_id='LIQ-007', unit='L', on_hand_qty='0.500001')])
    if args.portion_history:
        target = cutoff + timedelta(days=1)
        historical = {row['date']:row for row in data['daily_sales'] if row['meal_id'] == meal}
        for weeks, sold, offered, stockout in [(1,24,50,0),(2,8,8,1),(3,0,50,0),(4,0,0,0)]:
            historical[(target - timedelta(weeks=weeks)).isoformat()].update(units_sold=sold,
                available_portions=offered, stockout_flag=stockout)
    supplier_fixture = {}
    if args.supplier_order:
        oil = 'stock-test-unordered-oil'
        data['ingredients'].append(dict(data['ingredients'][0], ingredient_id=oil,
            ingredient_name='Artificial cooking oil', unit='L'))
        data['supplier_offers'][0]['pack_qty'] = '0.5'
        for row in data['daily_sales']:
            if row['meal_id'] == meal:
                row['units_sold'] = 24
        data['inventory_lots'][0]['on_hand_qty'] = '0.4'
        supplier_fixture = {'supplier_order': {'supplier_id':'stock-test-supplier', 'extra_ingredient_id':oil}}
    if args.lead_time_options:
        for counted_lot in data['inventory_lots']:
            if counted_lot['ingredient_id'] == ingredient:
                counted_lot['on_hand_qty'] = '0.4'
        for supplier, name, days, maximum in (
            ('early-two', 'Two-day test supplier', 2, 8),
            ('early-five', 'Five-day test supplier', 5, 10),
            ('unavailable', 'Unavailable test supplier', 7, 0),
        ):
            data['suppliers'].append(dict(supplier_id=supplier, supplier_name=name, lead_time_days=1))
            data['supplier_offers'].append(dict(supplier_id=supplier, ingredient_id=ingredient, pack_qty='1',
                unit_cost_kzt='800', min_packs=0, max_packs=maximum, lead_time_days=days))
    if args.manual_first_shift:
        data['daily_sales'] = []
        data['recipes'] = []
        data['calendar'] = []
        data['inventory_lots'] = [dict(data['inventory_lots'][-1], on_hand_qty='0')]
        data['supplier_offers'][0].update(pack_qty='0.5', unit_cost_kzt='100')
    data = {kind:[dict(row, data_origin=data_origin) for row in rows] for kind,rows in data.items()}
    with factory.begin() as db:
        created = bootstrap_tenant(db, organization_id=organization_id, name='ARTIFICIAL ' + ('REAL TEST' if args.real_test else 'SYNTHETIC') + ' stock browser fixture',
            timezone='Asia/Qyzylorda', data_policy='unconfigured' if args.real_test else 'synthetic_only', email=email, password=password,
            operator_id='stock_browser_fixture', reason='Isolated artificial browser verification, not business evidence')
        if args.real_test:
            configure_real_source(db, organization_id=organization_id, **source, branch_id=branch,
                authorization_reference='generated-test-fixture-only', purpose='test_fixture',
                operator_id='stock_browser_fixture', reason='Generated contract test only; no enterprise authorization or pilot claim')
        for kind, rows in data.items():
            errors = validate_rows(db, organization_id, kind, rows)
            if errors:
                raise ValueError(f'Artificial fixture validation failed for {kind}: {errors}')
            insert_rows(db, organization_id, kind, rows); db.flush()
        db.get(User, created['admin_user_id']).branch_ids = [branch]
    engine.dispose()
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('x' if args.credentials_file else 'w', encoding='utf-8') as handle:
        json.dump(dict(database=str(path), email=email, password=password, organization_id=organization_id,
        branch_id=branch, meal_id=meal, ingredient_id=ingredient, lot_id=lot, data_origin=data_origin,
        usage_mode='TEST' if args.real_test else 'DEMO', source=source, baseline_date=baseline.isoformat(),
        next_count_date=next_count.isoformat(), forecast_origin=cutoff.isoformat(), expiry_date=expiry.isoformat(),
        **({'business_date': next_count.isoformat(), 'meal_name': data['meals'][0]['meal_name']} if args.day_close_transfer or args.manual_first_shift else {}),
        **supplier_fixture), handle, ensure_ascii=False)
    print('New isolated ' + ('REAL/TEST artificial contract' if args.real_test else 'SYNTHETIC') + ' stock fixture prepared. Credentials: ' + str(output.relative_to(ROOT)))


if __name__ == '__main__':
    main()
