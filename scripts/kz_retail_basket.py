"""Reproduce the 2025 Kyzylorda retail basket using only the Python standard library."""

import argparse
import csv
import hashlib
import json
import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen
from xml.etree import ElementTree as ET
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "packages/reference-data/kz-bns-retail-2025/source_extract.csv"
CACHE = ROOT / ".cache/kz-bns-retail-2025"
MONTHS_RU = "январе феврале марте апреле мае июне июле августе сентябре октябре ноябре декабре".split()
TITLE = "1. Розничные цены на основные продовольственные товары в Республике Казахстан"
SS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
RID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


@dataclass(frozen=True)
class Ingredient:
    key: str
    label: str
    row: int
    unit: str
    quantity: int  # In the exact unit of the source row; eggs use tens, not individual eggs.


def read_basket(path):
    definition = json.loads(path.read_text(encoding="utf-8"))
    if definition["city_ru"] != "Кызылорда" or definition["currency"] != "KZT":
        raise ValueError("Expected Kyzylorda city and prices in KZT")
    products = []
    for data in definition["products"]:
        item = Ingredient(data["code"], data["label_ru"], data["source_row"], data["unit"], data["quantity"])
        if (type(item.quantity) is not int or item.quantity <= 0
                or type(item.row) is not int or item.row < 5):
            raise ValueError(f"{item.key}: invalid basket quantity or source row")
        source_unit = "kg"
        if item.label.endswith(", литр"):
            source_unit = "L"
        elif item.label.endswith(", десяток"):
            source_unit = "10_pcs"
        if item.unit != source_unit:
            raise ValueError(f"{item.key}: unit differs from workbook row or default heading")
        products.append(item)
    if len({p.key for p in products}) != 5 or len({p.row for p in products}) != 5 or len(products) != 5:
        raise ValueError("Expected five distinct products and source rows")
    return tuple(products)


BASKET = read_basket(EVIDENCE.with_name("basket.json"))


@dataclass(frozen=True)
class Release:
    month: str
    published_on: date
    url: str
    sha256: str
    unit_cell: str
    prices: tuple[int, ...]

    @property
    def total(self):
        return sum(item.quantity * price for item, price in zip(BASKET, self.prices, strict=True))


def read_extract(path=EVIDENCE):
    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        expected = ["month", "published_on", "workbook_url", "xlsx_sha256", "unit_heading_cell"]
        if reader.fieldnames != expected + [item.key for item in BASKET]:
            raise ValueError("Unexpected extract columns")
        rows = list(reader)
    if [row["month"] for row in rows] != [f"2025-{month:02}" for month in range(1, 13)]:
        raise ValueError("Expected exactly one release for each month of 2025 in date order")
    result = []
    for row in rows:
        month = row["month"]
        released = date.fromisoformat(row["published_on"])
        if released.strftime("%Y-%m") <= month or (result and released <= result[-1].published_on):
            raise ValueError(f"{month}: impossible publication order")
        if (not re.fullmatch(r"https://stat\.gov\.kz/api/iblock/element/\d+/file/ru/", row["workbook_url"])
                or not re.fullmatch("[0-9a-f]{64}", row["xlsx_sha256"])
                or row["unit_heading_cell"] not in {"A3", "S3"}):
            raise ValueError(f"{month}: invalid source locator")
        if None in row or any(not re.fullmatch(r"[1-9][0-9]*", row[item.key] or "") for item in BASKET):
            raise ValueError(f"{month}: expected five positive observed prices in whole tenge")
        result.append(Release(month, released, row["workbook_url"], row["xlsx_sha256"],
                              row["unit_heading_cell"], tuple(int(row[item.key]) for item in BASKET)))
    return result


def verify_digest(content, release):
    if hashlib.sha256(content).hexdigest() != release.sha256:
        raise ValueError(f"{release.month}: workbook SHA-256 differs from the documented release")


def read_sheet(archive, member, strings, wanted):
    cells = {}
    for cell in ET.fromstring(archive.read(member)).iter(SS + "c"):
        address = cell.attrib["r"]
        if address not in wanted:
            continue
        raw = cell.findtext(SS + "v")
        kind = cell.get("t", "n")
        if address in cells or cell.find(SS + "f") is not None or raw is None:
            raise ValueError(f"{member}!{address}: expected one published literal")
        if kind == "s":
            cells[address] = strings[int(raw)]
        elif kind == "n":
            cells[address] = Decimal(raw)
        else:
            raise ValueError(f"{member}!{address}: unexpected cell type {kind}")
    return cells


def compare_cells(food_cells, cover_cells, release):
    month_idx = int(release.month[5:]) - 1
    expected = {
        "A2": f"{TITLE} в {MONTHS_RU[month_idx]} 2025 года",
        "N4": "Кызылорда",
        release.unit_cell: "в тенге за килограмм",
    }
    for item, price in zip(BASKET, release.prices, strict=True):
        expected[f"A{item.row}"] = item.label
        expected[f"N{item.row}"] = price
    for address, value in expected.items():
        if food_cells.get(address) != value:
            raise ValueError(f"{release.month}: sheet '1' cell {address} differs from documented source")
    if cover_cells.get("A8") != f"Дата опубликования: {release.published_on:%d.%m.%Y}":
        raise ValueError(f"{release.month}: publication date differs from cover A8")


def verify_workbook(content, release):
    verify_digest(content, release)
    with ZipFile(BytesIO(content)) as book:
        strings = ["".join(n.text or "" for n in item.iter(SS + "t"))
                   for item in ET.fromstring(book.read("xl/sharedStrings.xml"))]
        relations = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
        targets = {r.attrib["Id"]: r.attrib["Target"] for r in relations}
        workbook = ET.fromstring(book.read("xl/workbook.xml"))
        members = {sheet.attrib["name"]: "xl/" + targets[sheet.attrib[RID]]
                   for sheet in workbook.iter(SS + "sheet")}
        addresses = {"A2", "N4", release.unit_cell}
        for item in BASKET:
            addresses.update((f"A{item.row}", f"N{item.row}"))
        cells = read_sheet(book, members["1"], strings, addresses)
        cover = read_sheet(book, members["Обложка"], strings, {"A8"})
        compare_cells(cells, cover, release)


def verify_originals(releases, cache, download):
    if download:
        cache.mkdir(parents=True, exist_ok=True)
    for release in releases:
        path = cache / f"{release.month}.xlsx"
        if path.exists():
            verify_workbook(path.read_bytes(), release)
        elif download:
            with urlopen(release.url, timeout=45) as response:
                content = response.read(2_000_001)
            verify_workbook(content, release)
            path.write_bytes(content)
        else:
            raise ValueError(f"{release.month}: missing {path}; use --download to obtain the original")


def describe(releases, as_of):
    history = [release for release in releases if release.published_on <= as_of]
    if not history:
        return [f"{as_of}: no published release from the 2025 study as of this date."]
    lines = [f"As of {as_of} (release dates inclusive). Source: Kazakhstan BNS, Kyzylorda city.",
             "month    published    basket_KZT   change_KZT   change_pct"]
    previous = None
    for release in history:
        difference = "           -            -"
        if previous:
            change = release.total - previous.total
            pct = Decimal(change * 100) / previous.total
            difference = f"{change:+12d} {pct:+12.2f}"
        lines.append(f"{release.month}  {release.published_on} {release.total:10d} {difference}")
        previous = release
    latest = history[-1]
    oil, unit_price = next((item, price) for item, price in zip(BASKET, latest.prices, strict=True)
                           if item.key == "sunflower_oil_l")
    extra = Decimal(oil.quantity * unit_price) / 10
    lines.append(f"What-if: oil unit price +10% in {latest.month}, other prices fixed: "
                 f"+{extra:.2f} KZT, total {latest.total + extra:.2f} KZT "
                 f"({extra * 100 / latest.total:+.2f}%).")
    if len(history) >= 2:
        older, newer = history[-2:]
        lines.append(f"Contributions to {older.month} -> {newer.month} change (KZT):")
        for item, old, new in zip(BASKET, older.prices, newer.prices, strict=True):
            lines.append(f"  {item.key}: {item.quantity * (new - old):+d}")
    return lines


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", type=date.fromisoformat, default=date(2026, 1, 1),
                        help="Inclusive publication cutoff (default 2026-01-01)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify-workbooks", action="store_true", help="Verify all 12 cached originals offline")
    mode.add_argument("--download", action="store_true", help="Fetch missing originals and verify all 12")
    parser.add_argument("--cache", type=Path, default=CACHE)
    args = parser.parse_args()
    try:
        releases = read_extract()
        if args.download or args.verify_workbooks:
            verify_originals(releases, args.cache, args.download)
            print("Verified all 12 workbook hashes, publication dates, city, row labels, units and 60 prices.")
        print("\n".join(describe(releases, args.as_of)))
    except (OSError, ValueError) as error:
        parser.exit(1, f"Verification failed: {error}\n")


if __name__ == "__main__":
    main()
