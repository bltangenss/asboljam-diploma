"""Run the preregistered external next-day point-forecast study for Stuttgart."""
from __future__ import annotations

import argparse
import ast
import csv
import hashlib
import importlib.metadata
import io
import json
import math
import platform
import sys
from datetime import date, timedelta
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.prepare_stuttgart_external import CACHE, DIRECTORY, PRODUCTS, RAW_SHA, TARGET_SHA


MODELS = ("seasonal_naive_7", "rolling_mean_28", "hist_gradient_boosting")
TRAIN_START = date(2015, 1, 1)
TEST_START = date(2015, 9, 13)
TEST_END = date(2015, 11, 7)
DAY = timedelta(days=1)
PROTOCOL = DIRECTORY / "PREREGISTRATION_RU.md"
PROTOCOL_COMMIT = "368a6478abfcd956e575ed2ddeb2a6a010a85dbc"
PROTOCOL_SHA = "c99abf1ff98c8e58cc7fdc3e9f8ba126c50c0f7e5fc3209aa720480f1693e50b"
FUNCTION_SHA = {
    "_features": "301b651bd895cfa3b0246d7c4a5fd673b1fc2e75111942b3f3553e7ca4320e9b",
    "_fit_hgb": "3e26009f804b8fc835ee39efb3ccd0f9ba828fbccce1f090db1911ed198d632d",
}
EXPECTED_RUNTIME = {"python": "3.13.9", "numpy": "2.4.2", "scipy": "1.17.0",
                    "scikit-learn": "1.8.0", "threadpoolctl": "3.6.0"}


def sha256(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def days_between(start, end):
    return (start + i * DAY for i in range((end - start).days + 1))


def read_targets(path: Path) -> dict:
    data = path.read_bytes()
    if sha256(data) != TARGET_SHA:
        raise ValueError("Targets differ from the registered extract; regenerate with prepare_stuttgart_external.py")
    observations = {}
    for row in csv.DictReader(io.StringIO(data.decode("utf8"))):
        observations.setdefault(date.fromisoformat(row["date"]), {})[row["product_id"]] = int(row["units_sold"])
    return observations


def frozen_protocol(commit: str) -> str:
    if commit != PROTOCOL_COMMIT or sha256(PROTOCOL.read_text(encoding="utf8").encode("utf8")) != PROTOCOL_SHA:
        raise ValueError("Protocol content or commit differs from the preregistration published before fitting")
    return PROTOCOL_SHA


def function_hashes():
    source = (ROOT / "apps/api/engine.py").read_text(encoding="utf8")
    hashes = {node.name: sha256(ast.get_source_segment(source, node).encode("utf8"))
              for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name in FUNCTION_SHA}
    if hashes != FUNCTION_SHA:
        raise ValueError("Forecast functions have changed since registration; reproduce in the frozen checkout")
    return hashes


def forecast_prefix(history: list, target: date) -> dict:
    """Receive just the completed days since the last gap, in order, through target minus one."""
    import numpy as np
    from threadpoolctl import threadpool_limits
    from apps.api.engine import _features, _fit_hgb, HISTORY_MODELS, SEED

    if [day for day, _ in history] != list(days_between(TRAIN_START, target - DAY)) or len(history) < 84:
        raise ValueError("Expected an uninterrupted registered history ending strictly before target")
    if any(set(values) != set(PRODUCTS) for _, values in history):
        raise ValueError("All products need an actual observation on every input date")
    if tuple(HISTORY_MODELS) != MODELS or SEED != 42:
        raise ValueError("Current forecast model set or seed differs from registration")
    dates = [day for day, _ in history]
    x_train, y_train, x_next = [], [], []
    result = {}
    for category, product in enumerate(PRODUCTS):
        units = np.array([values[product] for _, values in history], dtype=float)
        for i in range(28, len(units)):
            x_train.append(_features(units[:i], dates[i], category))
            y_train.append(units[i])
        x_next.append(_features(units, target, category))
        result[product] = {MODELS[0]: float(units[-7]), MODELS[1]: float(np.mean(units[-28:]))}
    with threadpool_limits(limits=1):
        hgb = _fit_hgb(np.asarray(x_train), np.asarray(y_train), None)
        points = hgb.predict(np.asarray(x_next))
    for product, point in zip(PRODUCTS, points, strict=True):
        if not math.isfinite(point):
            raise ValueError("Invalid point prediction")
        result[product][MODELS[2]] = max(0.0, float(point))
    return result


def predict_at(observations, target, predict=forecast_prefix):
    history = [(day, observations[day]) for day in days_between(TRAIN_START, target - DAY)]
    return predict(history, target)


def evaluate(observations):
    matrix, fits = [], []
    for target in days_between(TEST_START, TEST_END):
        predicted = predict_at(observations, target)
        fits.append({"target": target.isoformat(), "cutoff": (target - DAY).isoformat(),
                     "first_training_label": (TRAIN_START + 28 * DAY).isoformat(),
                     "training_rows": ((target - TRAIN_START).days - 28) * len(PRODUCTS)})
        for product in PRODUCTS:
            matrix.append({"date": target.isoformat(), "product_id": product,
                           "actual": observations[target][product], **predicted[product]})
    return matrix, fits


def metrics(matrix, model):
    observations = len(matrix)
    actual = sum(row["actual"] for row in matrix)
    absolute = math.fsum(abs(row[model] - row["actual"]) for row in matrix)
    return {"observations": observations, "observed_portions": actual, "mae": absolute / observations,
            "wape": absolute / actual if actual else None}


def matrix_bytes(matrix):
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=("date", "product_id", "actual", *MODELS), lineterminator="\n")
    writer.writeheader()
    writer.writerows(matrix)
    return output.getvalue().encode("utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--protocol-commit", required=True)
    parser.add_argument("--targets", type=Path, default=CACHE / "targets.csv")
    parser.add_argument("--output-dir", type=Path, default=CACHE)
    args = parser.parse_args()
    protocol_sha = frozen_protocol(args.protocol_commit)
    engine_shas = function_hashes()
    runtime = {"python": platform.python_version(), **{name: importlib.metadata.version(name)
               for name in EXPECTED_RUNTIME if name != "python"}}
    if runtime != EXPECTED_RUNTIME:
        raise ValueError(f"Reproduce with the versions in the registration: {EXPECTED_RUNTIME}. Observed: {runtime}")
    observations = read_targets(args.targets)
    matrix, fits = evaluate(observations)
    data = matrix_bytes(matrix)
    report = {
        "study": "stuttgart-external-20261204", "dataset_doi": "10.17632/xv5kp6mxv7.1",
        "protocol_commit": args.protocol_commit, "protocol_sha256": protocol_sha,
        "source_sha256": RAW_SHA, "targets_sha256": TARGET_SHA, "predictions_sha256": sha256(data),
        "engine_function_sha256": engine_shas, "runtime": runtime, "seed": 42, "threads": 1,
        "history_start": TRAIN_START.isoformat(), "first_target": TEST_START.isoformat(),
        "last_target": TEST_END.isoformat(), "products": list(PRODUCTS), "refits": fits,
        "overall": {model: metrics(matrix, model) for model in MODELS},
        "mae_by_product": {code: {model: metrics([row for row in matrix if row["product_id"] == code], model)["mae"]
                                  for model in MODELS} for code in PRODUCTS},
    }
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "predictions.csv").write_bytes(data)
    (args.output_dir / "results.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")
    print(json.dumps(report["overall"], indent=2))


if __name__ == "__main__":
    main()
