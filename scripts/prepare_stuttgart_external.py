"""Reproduce the CC BY 4.0 targets-only extract of Taigel (2019), DOI 10.17632/xv5kp6mxv7.1."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / "artifacts/research/stuttgart-external-20261204"
CACHE = ROOT / ".cache/stuttgart-public-research"
RAW = CACHE / "data_preprocessed.csv"
SOURCE_URL = ("https://data.mendeley.com/public-files/datasets/xv5kp6mxv7/"
              "files/e5a09515-e549-472b-bf6c-93bd05c59f67/file_downloaded")
RAW_SHA = "eb7d66f029043e000016015666410ab0b6921d268b20c290a01b1c8949673e8b"
TARGET_SHA = "998be290ff70c5d3ebb2bc6a18fbb3de3fe61f3623c4c4d389fa399689173205"
PRODUCTS = ("CALAMARI", "FISCH", "GARNELEN", "HAEHNCHEN", "KOEFTE", "LAMM", "STEAK")
WEEKDAYS = ("Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag")
MISSING = {date(2013, 12, 25), date(2014, 12, 24), date(2014, 12, 25),
           date(2014, 12, 26), date(2014, 12, 31)}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def extract(raw: bytes) -> bytes:
    if len(raw) != 962803 or digest(raw) != RAW_SHA:
        raise ValueError("Unexpected bytes for Mendeley Data V1")
    source = csv.DictReader(io.StringIO(raw.decode("utf-8")), delimiter=";")
    records = {}
    for row in source:
        day = datetime.strptime(row["DEMAND_DATE"], "%m.%d.%Y").date()
        if day in records or any(row[col] != str(int(i == day.weekday())) for i, col in enumerate(WEEKDAYS)):
            raise ValueError(f"Duplicate date or inconsistent source weekday: {day}")
        if any(not re.fullmatch(r"[0-9]+", row[code]) for code in PRODUCTS):
            raise ValueError(f"Invalid number of recorded portions: {day}")
        records[day] = tuple(int(row[code]) for code in PRODUCTS)
    all_days = {date(2013, 10, 4) + timedelta(days=i) for i in range(765)}
    if set(records) != all_days - MISSING:
        raise ValueError("Published date coverage differs from the registered study")
    text = io.StringIO(newline="")
    output = csv.writer(text, lineterminator="\n")
    output.writerow(("date", "product_id", "units_sold"))
    for day, values in sorted(records.items()):
        for code, portions in zip(PRODUCTS, values, strict=True):
            output.writerow((day.isoformat(), code, portions))
    data = text.getvalue().encode("utf-8")
    if digest(data) != TARGET_SHA or len(data) != 112112:
        raise ValueError("The normalized extract differs from the registered study")
    return data


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", type=Path, default=RAW, help="Cache location of the published original file")
    parser.add_argument("--output", type=Path, default=CACHE / "targets.csv")
    parser.add_argument("--download", action="store_true", help="Retrieve the pinned file from the author repository")
    args = parser.parse_args()
    if args.download:
        request = Request(SOURCE_URL, headers={"User-Agent": "Predas research reproducibility/1.0", "Accept": "*/*"})
        with urlopen(request, timeout=60) as response:
            raw = response.read(962804)
    else:
        raw = args.raw.read_bytes()
    data = extract(raw)
    if args.download:
        args.raw.parent.mkdir(parents=True, exist_ok=True)
        args.raw.write_bytes(raw)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(data)
    print(f"760 dates, 5320 product-days, 5 absent dates. targets SHA-256 {TARGET_SHA}")


if __name__ == "__main__":
    main()
