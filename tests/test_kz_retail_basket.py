import csv
import json
import tempfile
import unittest
from dataclasses import replace
from datetime import date
from decimal import Decimal
from pathlib import Path

from scripts import kz_retail_basket as study


class KyzylordaRetailBasketTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.releases = study.read_extract()

    def test_release_inclusive_boundary_and_no_future_leak(self):
        def shown(day, releases=None):
            return "\n".join(study.describe(releases or self.releases, date.fromisoformat(day)))

        self.assertIn("no published release", shown("2025-02-09"))
        self.assertIn("2025-01  2025-02-10", shown("2025-02-10"))
        january = shown("2026-01-01")
        self.assertIn("2025-11  2025-12-09", january)
        self.assertNotIn("2025-12  2026-01-09", shown("2026-01-08"))
        self.assertIn("2025-12  2026-01-09", shown("2026-01-09"))
        future_with_other_prices = replace(self.releases[-1], prices=(9999,) * 5)
        self.assertEqual(january, shown("2026-01-01", self.releases[:-1] + [future_with_other_prices]))

    def test_documented_basket_reconciles_units_deltas_and_what_if(self):
        self.assertEqual([r.total for r in self.releases],
                         [9619, 9752, 9736, 9936, 10044, 10027, 9916, 9875, 9797, 9782, 9862, 9894])
        october, november, december = self.releases[-3:]
        self.assertEqual(november.total, 10 * 267 + 5 * 498 + 10 * 198 + 2 * 828 + 2 * 533)
        for start, end, expected in [(october, november, [60, -60, 80, 60, -60]),
                                     (november, december, [0, 10, 10, 2, 10])]:
            changes = [p.quantity * (b - a) for p, a, b in zip(study.BASKET, start.prices, end.prices)]
            self.assertEqual(changes, expected)
            self.assertEqual(sum(changes), end.total - start.total)
        self.assertIn("total 10027.60 KZT (+1.68%)",
                      "\n".join(study.describe(self.releases, date(2026, 1, 1))))

    def test_missing_prices_and_duplicate_months_are_not_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "extract.csv"
            with study.EVIDENCE.open(encoding="utf-8", newline="") as stream:
                rows = list(csv.reader(stream))
            for row, index, new_value in [(1, 5, ""), (1, 5, "..."), (2, 0, "2025-01")]:
                with self.subTest(row=row, value=new_value):
                    changed = [line.copy() for line in rows]
                    changed[row][index] = new_value
                    with source.open("w", newline="", encoding="utf-8") as stream:
                        csv.writer(stream).writerows(changed)
                    with self.assertRaises(ValueError):
                        study.read_extract(source)

    def test_wrong_workbook_hash_or_geography_units_and_release_date_fail(self):
        release = self.releases[-1]
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            study.verify_workbook(b"changed bytes", release)
        cells = {"A2": f"{study.TITLE} в декабре 2025 года", "N4": "Кызылорда", "A3": "в тенге за килограмм"}
        for item, price in zip(study.BASKET, release.prices):
            cells[f"A{item.row}"] = item.label
            cells[f"N{item.row}"] = Decimal(price)
        cover = {"A8": "Дата опубликования: 09.01.2026"}
        study.compare_cells(cells, cover, release)
        for address, value in [("N4", "Кызылординская область"), ("A3", "за 100 г"), ("A17", "Яйца, шт."),
                               ("N17", "538"), ("N17", Decimal(0)), ("N17", None)]:
            with self.subTest(address=address, value=value), self.assertRaisesRegex(ValueError, address):
                study.compare_cells(dict(cells, **{address: value}), cover, release)
        with self.assertRaisesRegex(ValueError, "publication date"):
            study.compare_cells(cells, {"A8": "Дата опубликования: 01.01.2026"}, release)

    def test_basket_amount_uses_reported_selling_unit(self):
        definition = json.loads(study.EVIDENCE.with_name("basket.json").read_text(encoding="utf-8"))
        eggs = next(row for row in definition["products"] if row["code"] == "eggs_10")
        eggs["unit"] = "kg"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "basket.json"
            path.write_text(json.dumps(definition), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unit differs"):
                study.read_basket(path)


if __name__ == "__main__":
    unittest.main()
