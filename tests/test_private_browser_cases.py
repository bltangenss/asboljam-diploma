"""Verify fixture variants and containment for existing scenarios with relative files."""
from contextlib import redirect_stdout
from datetime import date
import io
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from scripts.legacy_browser_cases import PRIVATE
from scripts.prepare_operating_day_e2e import manual_count
from scripts import verify_pilot_browser as runner


class PrivateBrowserCaseTests(unittest.TestCase):
    def test_production_bundle_shared_by_two_cases_is_removed_after_the_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ('node_modules/vite/package.json', 'node_modules/@playwright/test/cli.js'):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
            report = root / 'production.json'
            argv = ['verify_pilot_browser', '--production-web', '--suite', 'operations',
                    '--case', 'kitchen_workload', '--case', 'kitchen_capacity', '--report', str(report)]
            bundles = []
            def build(node, output):
                output.mkdir()
                (output/'index.html').write_text('Release fixture')
                return True
            def run(name, node, channel, folder, *, built_web):
                self.assertEqual((built_web/'index.html').read_text(), 'Release fixture')
                self.assertNotEqual(built_web.parent, folder)
                bundles.append(built_web)
                return {'status':'passed', 'passed_tests':1, 'skipped_tests':0}
            with patch.object(runner, 'ROOT', root), patch.object(runner.shutil, 'which', return_value='node'), \
                    patch.object(runner.sys, 'argv', argv), patch.object(runner, 'build_production_web', side_effect=build) as builder, \
                    patch.object(runner, 'run_case', side_effect=run), redirect_stdout(io.StringIO()):
                self.assertEqual(runner.main(), 0)
            builder.assert_called_once()
            self.assertEqual(len(bundles), 2)
            self.assertEqual(bundles[0], bundles[1])
            self.assertFalse(bundles[0].exists())
            self.assertEqual(json.loads(report.read_bytes())['web_mode'], 'production')

    def test_preexisting_or_external_workspace_is_refused_before_any_process_or_files_are_touched(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            existing = root / ".cache" / "already-in-use"
            existing.mkdir(parents=True)
            unrelated = root / "unrelated"
            unrelated.mkdir()
            marker = existing / "keep.txt"
            marker.write_text("existing bytes", encoding="utf8")
            with patch.object(runner, "ROOT", root), patch.object(runner, "process") as launch:
                for folder in (existing, unrelated, root / ".cache"):
                    with self.subTest(folder=folder.name), self.assertRaisesRegex(runner.CaseFailure, "new_private"):
                        runner.run_case("poster_draft", "node", "chrome", folder)
                launch.assert_not_called()
            self.assertEqual(marker.read_text(encoding="utf8"), "existing bytes")
            self.assertEqual(list(unrelated.iterdir()), [])

    def test_every_declared_local_case_names_exactly_the_existing_tests(self):
        root = Path(__file__).resolve().parents[1]
        for name, profile in PRIVATE.items():
            with self.subTest(name=name):
                case = profile.case
                self.assertTrue((root / "scripts" / profile.prepare).is_file())
                text = (root / "tests/e2e" / ((case.spec_name or name) + "_live.spec.ts")).read_text(encoding="utf8")
                self.assertTrue(case.expected_titles)
                self.assertEqual(tuple(re.findall(r"\btest\(\s*'([^'\n]+)'\s*,", text)), case.expected_titles)
                self.assertTrue(case.fixture_variable)
                self.assertIn("process.env." + case.fixture_variable, text)
        self.assertEqual([name for name, p in PRIVATE.items() if p.use_poster_fixture_reader], ["poster_draft"])

    def test_existing_count_and_first_count_are_distinct_scenarios(self):
        today = date(2026, 12, 4)
        for first, dates in ((True, ["2026-12-03"]), (False, ["2026-12-03", "2026-12-04"])):
            with self.subTest(first_count=first):
                branch, _, data, details = manual_count(today, first_count=first)
                self.assertEqual(branch, "001")
                self.assertEqual([(row["ingredient_id"],row["unit"]) for row in data["ingredients"]],
                                 [("0007", "kg"), ("0008", "L")])
                self.assertEqual([row["snapshot_date"] for row in data["inventory_lots"]], dates)
                self.assertEqual(details["baseline_inventory_rows"], len(dates))
                self.assertEqual(details["only_prior_baseline"], first)

    def test_requested_pause_preserves_completed_cases_and_leaves_next_check_pending(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            marker, report = root / "pause", root / "progress.json"
            for name in ("node_modules/vite/package.json", "node_modules/@playwright/test/cli.js"):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
            def finish_case(name, node, channel, folder):
                self.assertEqual(name, "kitchen_workload")
                snapshot = json.loads(report.read_text(encoding="utf8"))
                self.assertEqual(snapshot["pending_cases"], ["kitchen_workload", "kitchen_capacity"])
                marker.touch()
                return dict(status="passed", passed_tests=1, skipped_tests=0)
            arguments = ["tool", "--suite", "operations", "--case", "kitchen_workload", "--case", "kitchen_capacity",
                         "--report", str(report), "--pause-file", str(marker)]
            with patch.object(runner, "ROOT", root), patch.object(runner.shutil, "which", return_value="node"), \
                    patch.object(runner, "run_case", side_effect=finish_case) as launch, patch.object(runner.sys, "argv", arguments):
                with redirect_stdout(io.StringIO()):
                    self.assertEqual(runner.main(), 2)
                self.assertEqual(launch.call_count, 1)
            snapshot = json.loads(report.read_text(encoding="utf8"))
            self.assertEqual(snapshot["status"], "paused")
            self.assertEqual(snapshot["pending_cases"], ["kitchen_capacity"])
            self.assertEqual([case["case"] for case in snapshot["cases"]], ["kitchen_workload"])

    def test_failure_report_keeps_action_coordinates_and_discards_field_values(self):
        file = "forecast_meal_reliability_live.spec.ts"
        error = {"message": "TimeoutError: locator.fill: Timeout 15000ms exceeded. private-field-value",
                 "location": {"file": "/private/directory/" + file, "line": 17, "column": 42}}
        attempt = {"status": "failed", "errors": [error]}
        test = {"status": "unexpected", "expectedStatus": "passed", "results": [attempt]}
        case = {"file": file, "title": "synthetic contract test", "tests": [test]}
        report = json.dumps({"suites": [{"specs": [case]}], "errors": []}).encode()
        result = runner.test_results(report, file, 1, ("synthetic contract test",))
        self.assertEqual((result["reason"], result["operation"], result["spec_line"], result["spec_column"]),
                         ("browser_step_timeout", "locator.fill", 17, 42))
        self.assertNotIn("private", json.dumps(result))
