"""Independently verify the Stuttgart benchmark. Standard library only, with no model fitting."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STUDY = ROOT / "artifacts/research/stuttgart-external-20261204"
CACHE = ROOT / ".cache/stuttgart-public-research"
FROZEN = "368a6478abfcd956e575ed2ddeb2a6a010a85dbc"
SOURCE_SHA = "eb7d66f029043e000016015666410ab0b6921d268b20c290a01b1c8949673e8b"
TARGET_SHA = "998be290ff70c5d3ebb2bc6a18fbb3de3fe61f3623c4c4d389fa399689173205"
PROTOCOL_SHA = "c99abf1ff98c8e58cc7fdc3e9f8ba126c50c0f7e5fc3209aa720480f1693e50b"
CODES = ("CALAMARI", "FISCH", "GARNELEN", "HAEHNCHEN", "KOEFTE", "LAMM", "STEAK")
METHODS = ("seasonal_naive_7", "rolling_mean_28", "hist_gradient_boosting")
TOLERANCE = Decimal("0.000000000001")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fingerprint(data):
    return hashlib.sha256(data).hexdigest()


def close_decimal(left, right, description):
    require(abs(left - right) <= TOLERANCE, description)


def raw_projection(raw: bytes):
    require(fingerprint(raw) == SOURCE_SHA, "Original author file SHA-256 mismatch")
    mapped = {}
    for row in csv.DictReader(io.StringIO(raw.decode("utf-8")), delimiter=";"):
        month, day, year = map(int, row["DEMAND_DATE"].split("."))
        for code in CODES:
            key = (date(year, month, day), code)
            require(key not in mapped, "Duplicate original key")
            mapped[key] = int(row[code])
    return mapped


def verified_errors(keys, rows, truth):
    errors = {code: {method: Decimal(0) for method in METHODS} for code in CODES}
    for (day, code), row in zip(keys, rows, strict=True):
        actual = truth[day, code]
        require(int(row["actual"]) == actual, "Incorrect test observation")
        point = {method: Decimal(row[method]) for method in METHODS}
        require(all(v.is_finite() and v >= 0 for v in point.values()), "Invalid point forecast")
        weekly = truth[day - timedelta(days=7), code]
        prior = [truth[day - timedelta(days=k), code] for k in range(1, 29)]
        close_decimal(point[METHODS[0]], Decimal(weekly), f"Weekly reference differs: {day} {code}")
        close_decimal(point[METHODS[1]], Decimal(sum(prior)) / 28, f"Rolling reference differs: {day} {code}")
        for method in METHODS:
            errors[code][method] += abs(point[method] - actual)
    return errors


def verify(directory, raw_path=None):
    report = json.loads((STUDY / "results.json").read_text(encoding="utf8"), parse_float=Decimal)
    data = (directory / "targets.csv").read_bytes()
    forecasts = (directory / "predictions.csv").read_bytes()
    protocol = (STUDY / "PREREGISTRATION_RU.md").read_text(encoding="utf8").encode("utf8")
    require(report["protocol_commit"] == FROZEN and report["protocol_sha256"] == fingerprint(protocol) == PROTOCOL_SHA,
            "Different registered protocol or commit")
    require(fingerprint(data) == report["targets_sha256"] == TARGET_SHA, "Normalized targets SHA-256 mismatch")
    require(report["source_sha256"] == SOURCE_SHA, "Source SHA-256 mismatch")
    require(fingerprint(forecasts) == report["predictions_sha256"], "Forecast export SHA-256 mismatch")
    truth = {}
    for entry in csv.DictReader(io.StringIO(data.decode("utf-8"))):
        key = (date.fromisoformat(entry["date"]), entry["product_id"])
        require(key not in truth, "Duplicate normalized key")
        truth[key] = int(entry["units_sold"])
    if raw_path:
        require(raw_projection(raw_path.read_bytes()) == truth, "Raw-to-target quantities differ")
    recorded = {key[0] for key in truth}
    total_dates = {date(2013, 10, 4) + timedelta(days=i) for i in range(765)}
    absent = {date.fromisoformat(s) for s in ("2013-12-25", "2014-12-24", "2014-12-25", "2014-12-26", "2014-12-31")}
    require(recorded == total_dates - absent and set(truth) == {(d, c) for d in recorded for c in CODES},
            "Dates, gaps or product coverage differs")
    days = [date(2015, 9, 13) + timedelta(days=i) for i in range(56)]
    expected = [(day, code) for day in days for code in CODES]
    rows = list(csv.DictReader(io.StringIO(forecasts.decode("utf8"))))
    keys = [(date.fromisoformat(row["date"]), row["product_id"]) for row in rows]
    require(keys == expected, "Forecast dates, products, order or total coverage differs")
    require(report["products"] == list(CODES) and (report["history_start"], report["first_target"], report["last_target"])
            == ("2015-01-01", "2015-09-13", "2015-11-07"), "Published study scope differs")
    require(len(report["refits"]) == 56, "Missing refit trace")
    for index, (day, evidence) in enumerate(zip(days, report["refits"], strict=True)):
        require(evidence == {"target": day.isoformat(), "cutoff": (day - timedelta(days=1)).isoformat(),
                             "first_training_label": "2015-01-29", "training_rows": 1589 + index * 7},
                "Invalid refit cutoff or number of training examples")
    observed_total = sum(truth[key] for key in keys)
    errors = verified_errors(keys, rows, truth)
    require(set(report["overall"]) == set(METHODS) and set(report["mae_by_product"]) == set(CODES),
            "Inconsistent metric coverage")
    for method in METHODS:
        overall = report["overall"][method]
        require(overall["observations"] == len(keys) and overall["observed_portions"] == observed_total,
                "Incorrect denominator")
        error = sum(errors[c][method] for c in CODES)
        close_decimal(error / len(keys), overall["mae"], "Incorrect overall MAE")
        if observed_total == 0:
            require(overall["wape"] is None, "WAPE must be null if actual total is zero")
        else:
            close_decimal(error / observed_total, overall["wape"], "Incorrect overall WAPE")
        for code in CODES:
            close_decimal(errors[code][method] / len(days), report["mae_by_product"][code][method],
                          f"Incorrect per-product MAE: {method} {code}")
    return {"products": len(CODES), "test_days": len(days), "verified_observations": len(keys),
            "verified_forecasts": len(keys) * len(METHODS), "verified_baseline_forecasts": len(keys) * 2,
            "verified_per_product_maes": len(CODES) * len(METHODS), "observed_portions": observed_total,
            "raw_compared": raw_path is not None, "predictions_sha256": fingerprint(forecasts)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=CACHE, help="Directory containing the two local CSV files")
    parser.add_argument("--raw", type=Path, help="Additionally compare every published quantity to its original")
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.directory, args.raw), indent=2))
    except (ValueError, KeyError, OSError, InvalidOperation) as exc:
        parser.exit(1, f"Verification failed: {exc}\n")


if __name__ == "__main__":
    main()
