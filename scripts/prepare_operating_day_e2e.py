"""New generated REAL/TEST fixtures for evening forecast cutoffs and hand-entered counts."""
import argparse
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import secrets
import sys
import uuid
from zoneinfo import ZoneInfo


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def evening(today):
    from scripts.pilot_fixture import BRANCH, SOURCE, dataset

    previous = today - timedelta(days=1)
    tomorrow = today + timedelta(days=1)
    tables = dataset(previous.isoformat())
    tables["calendar"].append(dict(tables["calendar"][0], date=tomorrow.isoformat(), weekday=tomorrow.weekday()))
    details = dict(forecast_origin=previous.isoformat(), target_date=tomorrow.isoformat(),
                   meal_id="test-meal", ingredient_id="test-ingredient")
    return BRANCH, SOURCE, tables, details


def manual_count(today, *, first_count):
    previous = (today - timedelta(days=1)).isoformat()
    near = (today + timedelta(days=1)).isoformat()
    existing_expiry = (today + timedelta(days=3)).isoformat()
    branch = "001"
    ingredients = [dict(ingredient_id=code, ingredient_name=name, unit=unit, reference_cost_kzt=price,
                        shelf_life_days=days, yield_factor="1", storage_capacity="1000")
                   for code, name, unit, price, days in (
                       ("0007", "Artificial flour 0007", "kg", "100", 30),
                       ("0008", "Artificial milk 0008", "L", "200", 7))]
    lots = [dict(branch_id=branch, ingredient_id="0007", lot_id="LOT-PREV", snapshot_date=previous,
                 expiry_date=today.isoformat(), on_hand_qty="99.125", unit="kg")]
    if not first_count:
        lots.append(dict(branch_id=branch, ingredient_id="0007", lot_id="LOT-EXIST", snapshot_date=today.isoformat(),
                         expiry_date=existing_expiry, on_hand_qty="5", unit="kg"))
    tables = {
        "branches": [dict(branch_id=branch, branch_name="ARTIFICIAL stock count 001")],
        "ingredients": ingredients,
        "meals": [dict(meal_id="0001", meal_name="Artificial fixture bread", base_price_kzt="500")],
        "recipes": [dict(meal_id="0001", ingredient_id="0007", net_qty_per_portion="0.1", recipe_version="fixture-v1")],
        "inventory_lots": lots,
    }
    details = dict(previous_date=previous, near_expiry_date=near, existing_expiry_date=existing_expiry,
                   zero_expiry_date=(today + timedelta(days=7)).isoformat(), flour_id="0007", milk_id="0008",
                   baseline_inventory_rows=len(lots), only_prior_baseline=first_count)
    if first_count:
        details.update(conflict_lot_id="LOT-NEW001", conflict_expiry_date=near)
    return branch, dict(source_id="generated-stock-count-fixture", mapping_version="canonical-v1"), tables, details


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kind", choices=("evening", "manual-count", "first-count"), required=True)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--credentials-file", required=True, type=Path)
    args = parser.parse_args()
    database, login = args.database.resolve(), args.credentials_file.resolve()
    cache = (ROOT / ".cache").resolve()
    if (database.parent == cache or not database.is_relative_to(cache) or login.parent != database.parent
            or database.suffix != ".sqlite" or login.suffix != ".json" or database.exists() or login.exists()):
        parser.error("Use new SQLite and fixture files inside the same private .cache subdirectory")
    database.parent.mkdir(exist_ok=True, parents=True)
    database.open("xb").close()
    os.environ["DATABASE_URL"] = "sqlite:///" + database.as_posix()
    from apps.api.db import User, make_engine, migrate, sessions
    from apps.api.importing import insert_rows, validate_rows
    from apps.api.tenants import bootstrap_tenant, configure_real_source

    today = datetime.now(ZoneInfo("Asia/Qyzylorda")).date()
    if args.kind == "evening":
        branch, source, tables, details = evening(today)
    else:
        branch, source, tables, details = manual_count(today, first_count=args.kind == "first-count")
    org = "operating-day-test-" + uuid.uuid4().hex[:12]
    email, password = org + "@fixture.invalid", secrets.token_urlsafe(24)
    engine = make_engine(os.environ["DATABASE_URL"])
    try:
        migrate(engine)
        with sessions(engine).begin() as db:
            user = bootstrap_tenant(db, organization_id=org, name="Generated REAL/TEST operational fixture",
                timezone="Asia/Qyzylorda", data_policy="unconfigured", email=email, password=password,
                operator_id="browser_fixture", reason="New isolated artificial operating-day test")
            configure_real_source(db, organization_id=org, branch_id=branch, **source, purpose="test_fixture",
                authorization_reference="generated-fixture-only", operator_id="browser_fixture",
                reason="Artificial records for local verification")
            for kind, original in tables.items():
                rows = [dict(row, data_origin="REAL") for row in original]
                if validate_rows(db, org, kind, rows):
                    raise ValueError("Invalid generated fixture table: " + kind)
                insert_rows(db, org, kind, rows)
                db.flush()
            db.get(User, user["admin_user_id"]).branch_ids = [branch]
    finally:
        engine.dispose()
    with login.open("x", encoding="utf8") as stream:
        json.dump(dict(database=str(database), email=email, password=password, organization_id=org, branch_id=branch,
                       data_origin="REAL", usage_mode="TEST", business_date=today.isoformat(), source=source,
                       **details), stream)
    print("Created an isolated artificial REAL/TEST operating day.")


if __name__ == "__main__":
    main()
