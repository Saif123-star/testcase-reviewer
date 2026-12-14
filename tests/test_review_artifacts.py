import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

from openpyxl import Workbook

from testcase_reviewer.confluence import main as fetch_confluence
from testcase_reviewer.review_artifacts import (
    fetch_and_stage_inputs,
    finalize_report,
    parse_workbook,
    resolve_reviewed_workbook,
    stage_inputs,
)


class ReviewArtifactsTests(unittest.TestCase):
    def make_workbook(self, path: Path) -> None:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Functional"
        sheet.append(["Test Case ID", "Test Case Title", "Expected Result"])
        sheet.append(["FUN-001", "Valid submission", "Record is saved"])
        sheet.append(["FUN-002", "Required field", "Validation is displayed"])
        summary = workbook.create_sheet("Summary")
        summary.append(["Metric", "Value"])
        summary.append(["Cases", 2])
        workbook.save(path)

    def make_report(self, function_key: str) -> dict:
        return {
            "function_key": function_key,
            "dr_title": "Example function - ตัวอย่าง",
            "overall_assessment": "The reviewed cases cover the main flow with one requirement gap. ตรวจสอบเพิ่มเติม",
            "summary": {
                "requirements_reviewed": 1,
                "requirements_covered": 0,
                "gap_count": 1,
            },
            "coverage": [
                {
                    "requirement": "The record can be searched by its identifier.",
                    "source": "dr-page, Search behavior",
                    "status": "missing",
                    "testcase_ids": [],
                }
            ],
            "gaps": [
                {
                    "id": "GAP-001",
                    "severity": "High",
                    "category": "Functional",
                    "description": "No testcase verifies lookup by identifier.",
                    "requirement_evidence": "DR page, Search behavior states identifier lookup.",
                    "testcase_evidence": "No matching case in the reviewed workbook.",
                    "affected_testcase_ids": [],
                    "recommendation": "Add a positive lookup testcase and verify the returned record.",
                }
            ],
        }

    def test_parse_workbook_extracts_sheets_and_case_count(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = Path(temp_dir) / "reviewed.xlsx"
            self.make_workbook(workbook_path)

            parsed = parse_workbook(workbook_path)

            self.assertEqual(parsed["testcase_count"], 2)
            self.assertEqual(len(parsed["sheets"]["Functional"]["rows"]), 2)
            self.assertEqual(parsed["sheets"]["Functional"]["rows"][0]["Test Case ID"], "FUN-001")

    def test_parse_workbook_recognizes_test_traceability_id(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = Path(temp_dir) / "reviewed.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.append(["Test Traceability Id", "Summary"])
            sheet.append(["TC_WCRM030104_001", "Open vehicle detail"])
            workbook.save(workbook_path)

            parsed = parse_workbook(workbook_path)

            self.assertEqual(parsed["testcase_count"], 1)
            self.assertEqual(parsed["testcase_ids"], ["TC_WCRM030104_001"])

    def test_stage_inputs_creates_requested_folder_layout_and_rejects_overwrite(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            raw_dir = root / "raw"
            raw_dir.mkdir()
            (raw_dir / "page.md").write_text("# DR", encoding="utf-8")
            grill = root / "grill.md"
            grill.write_text("# Grill", encoding="utf-8")
            grill_json = root / "grill.json"
            grill_json.write_text(json.dumps({"status": "agreed"}), encoding="utf-8")
            workbook = root / "reviewed.xlsx"
            self.make_workbook(workbook)

            run_dir = stage_inputs(
                workspace_root=root,
                function_key="WCRM010203",
                raw_dir=raw_dir,
                grill_md=grill,
                grill_json=grill_json,
                reviewed_xlsx=workbook,
            )

            self.assertTrue((run_dir / "input" / "dr" / "page.md").is_file())
            self.assertTrue((run_dir / "input" / "reviewed_testcases.json").is_file())
            self.assertTrue((run_dir / "artifact" / "grill.md").is_file())
            self.assertEqual(
                json.loads((run_dir / "artifact" / "grill.json").read_text(encoding="utf-8"))["status"],
                "agreed",
            )
            with self.assertRaises(FileExistsError):
                stage_inputs(
                    workspace_root=root,
                    function_key="WCRM010203",
                    raw_dir=raw_dir,
                    grill_md=grill,
                    grill_json=grill_json,
                    reviewed_xlsx=workbook,
                )
            previous_report = run_dir / "artifact" / "gap_report.json"
            previous_report.write_text("stale", encoding="utf-8")
            stage_inputs(
                workspace_root=root,
                function_key="WCRM010203",
                raw_dir=raw_dir,
                grill_md=grill,
                grill_json=grill_json,
                reviewed_xlsx=workbook,
                overwrite=True,
            )
            self.assertFalse(previous_report.exists())

    def test_stage_inputs_uses_only_workbook_in_project_input_inbox(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            raw_dir = root / "raw"
            raw_dir.mkdir()
            (raw_dir / "page.md").write_text("# DR", encoding="utf-8")
            grill = root / "grill.md"
            grill.write_text("# Grill", encoding="utf-8")
            grill_json = root / "grill.json"
            grill_json.write_text(json.dumps({"status": "agreed"}), encoding="utf-8")
            inbox = root / "input"
            inbox.mkdir()
            workbook = inbox / "reviewed.xlsx"
            self.make_workbook(workbook)

            run_dir = stage_inputs(
                workspace_root=root,
                function_key="WCRM010203",
                raw_dir=raw_dir,
                grill_md=grill,
                grill_json=grill_json,
            )

            staged_workbook = run_dir / "input" / "reviewed_testcases.xlsx"
            self.assertTrue(staged_workbook.is_file())
            self.assertEqual(
                json.loads((run_dir / "input" / "reviewed_testcases.json").read_text(encoding="utf-8"))["source_file"],
                "reviewed.xlsx",
            )

    def test_default_workbook_selection_rejects_missing_or_ambiguous_inbox(self):
        for filenames, error in (([], FileNotFoundError), (["one.xlsx", "two.xlsx"], ValueError)):
            with self.subTest(filenames=filenames), tempfile.TemporaryDirectory() as temp_dir:
                inbox = Path(temp_dir) / "input"
                inbox.mkdir()
                for filename in filenames:
                    (inbox / filename).touch()
                with self.assertRaises(error):
                    resolve_reviewed_workbook(Path(temp_dir), None)

    def test_stage_inputs_rejects_pending_grill(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            raw_dir = root / "raw"
            raw_dir.mkdir()
            grill = root / "grill.md"
            grill.write_text("# Grill", encoding="utf-8")
            grill_json = root / "grill.json"
            grill_json.write_text(json.dumps({"status": "pending_review"}), encoding="utf-8")
            workbook = root / "reviewed.xlsx"
            self.make_workbook(workbook)

            with self.assertRaisesRegex(ValueError, "status 'agreed'"):
                stage_inputs(
                    workspace_root=root,
                    function_key="WCRM010203",
                    raw_dir=raw_dir,
                    grill_md=grill,
                    grill_json=grill_json,
                    reviewed_xlsx=workbook,
                )

    def test_fetch_and_stage_uses_configured_confluence_fetcher(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            fetch_project = root / "testcases_creation_agent"
            fetch_project.mkdir()
            fetch_script = fetch_project / "fetch_confluence.py"
            fetch_script.write_text("# test fetch script", encoding="utf-8")
            raw_dir = root / "top-specs" / "WCRM010203" / "raw"
            raw_dir.mkdir(parents=True)
            grill = root / "grill.md"
            grill.write_text("# Grill", encoding="utf-8")
            grill_json = root / "grill.json"
            grill_json.write_text(json.dumps({"status": "agreed"}), encoding="utf-8")
            workbook = root / "reviewed.xlsx"
            self.make_workbook(workbook)
            fetched_paths = []

            def fake_fetch(command, cwd, check):
                out_dir = Path(command[command.index("--out") + 1])
                out_dir.mkdir(parents=True, exist_ok=True)
                fetched_paths.append(out_dir)
                (out_dir / "page.md").write_text("# DR", encoding="utf-8")
                self.assertEqual(cwd, fetch_project.resolve())
                self.assertFalse(check)
                self.assertIn(str(fetch_script.resolve()), command)
                self.assertIn("--download-images", command)
                self.assertIn("--download-attachments", command)
                return type("Result", (), {"returncode": 0})()

            with patch("testcase_reviewer.review_artifacts.subprocess.run", side_effect=fake_fetch):
                run_dir = fetch_and_stage_inputs(
                    workspace_root=root,
                    function_key="WCRM010203",
                    url="https://example.atlassian.net/wiki/pages/123",
                    grill_md=grill,
                    grill_json=grill_json,
                    reviewed_xlsx=workbook,
                    fetch_script=fetch_script,
                    fetch_project_root=fetch_project,
                )

            self.assertTrue((run_dir / "input" / "dr" / "page.md").is_file())
            self.assertEqual(len(fetched_paths), 1)
            self.assertFalse(fetched_paths[0].exists())

    def test_images_only_fetch_does_not_request_dr_spreadsheets_or_other_attachments(self):
        base = "https://example.atlassian.net/wiki"
        url = f"{base}/pages/123"
        page = Mock(status_code=200)
        page.json.return_value = {
            "id": "123", "title": "Synthetic DR",
            "body": {"storage": {"value": """
                <h2>UX Design</h2><ac:image><ri:attachment ri:filename="save.png"/></ac:image>
                <ac:image><ri:attachment ri:filename="missing.png"/></ac:image>
                <ri:attachment ri:filename="Item_Desc.XLSX"/>
                <ri:attachment ri:filename="Notes.docx"/>
            """}},
        }
        listing = Mock(status_code=200)
        listing.json.return_value = {"results": [
            {"title": "save.png", "_links": {"download": "/wiki/download/attachments/123/save.png"}},
            {"title": "older.png", "_links": {"download": "/download/attachments/123/older.png"}},
            {
                "title": "Item_Desc.XLSX",
                "metadata": {"mediaType": "image/png"},
                "_links": {"download": "/download/attachments/123/Item_Desc.XLSX"},
            },
            {"title": "Notes.docx", "_links": {"download": "/download/attachments/123/Notes.docx"}},
        ]}
        image = Mock(status_code=200, headers={"Content-Type": "image/png"}, content=b"synthetic-image")
        session = Mock()
        session.get.side_effect = [page, listing, image]

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            with (
                patch("testcase_reviewer.confluence.load_dotenv"),
                patch("testcase_reviewer.confluence.confluence_session", return_value=(session, base)),
                patch("sys.argv", ["fetch_confluence.py", url, "--out", temp_dir, "--download-images"]),
            ):
                self.assertEqual(fetch_confluence(), 0)

            self.assertEqual(session.get.call_args_list, [
                call(f"{base}/rest/api/content/123", params={"expand": "body.storage,version,space,metadata.labels"}),
                call(f"{base}/rest/api/content/123/child/attachment", params={"start": 0, "limit": 100}),
                call(f"{base}/download/attachments/123/save.png"),
            ])
            self.assertTrue((root / "page.md").is_file())
            self.assertEqual((root / "images" / "save.png").read_bytes(), b"synthetic-image")
            self.assertFalse((root / "attachments").exists())
            manifest = json.loads((root / "images" / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["images"], ["save.png"])
            self.assertEqual(manifest["missing_images"], ["missing.png"])

    def test_finalize_renders_pdf_and_checks_case_count_from_workbook(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            run_dir = root / "WCRM010203"
            input_dir = run_dir / "input"
            artifact_dir = run_dir / "artifact"
            input_dir.mkdir(parents=True)
            artifact_dir.mkdir()
            workbook_path = root / "reviewed.xlsx"
            self.make_workbook(workbook_path)
            self.make_workbook(input_dir / "reviewed_testcases.xlsx")
            (input_dir / "reviewed_testcases.json").write_text(
                json.dumps(parse_workbook(workbook_path)),
                encoding="utf-8",
            )
            (artifact_dir / "gap_report.json").write_text(
                json.dumps(self.make_report("WCRM010203")),
                encoding="utf-8",
            )

            pdf_path = finalize_report(root, "WCRM010203")

            self.assertTrue(pdf_path.is_file())
            self.assertTrue(pdf_path.read_bytes().startswith(b"%PDF-"))
            report = json.loads((artifact_dir / "gap_report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["summary"]["testcase_count"], 2)
            self.assertTrue((artifact_dir / "reviewed_testcases_with_remarks.xlsx").is_file())

    def test_finalize_reconciles_requirement_summary_from_coverage(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            run_dir = root / "WCRM010203"
            input_dir = run_dir / "input"
            artifact_dir = run_dir / "artifact"
            input_dir.mkdir(parents=True)
            artifact_dir.mkdir()
            workbook_path = input_dir / "reviewed_testcases.xlsx"
            self.make_workbook(workbook_path)
            (input_dir / "reviewed_testcases.json").write_text(
                json.dumps(parse_workbook(workbook_path)),
                encoding="utf-8",
            )
            report = self.make_report("WCRM010203")
            report["summary"].update(requirements_reviewed=1, requirements_covered=7)
            report["coverage"].append(
                {
                    "requirement": "The record can be updated.",
                    "source": "dr-page, Update behavior",
                    "status": "covered",
                    "testcase_ids": [],
                }
            )
            (artifact_dir / "gap_report.json").write_text(json.dumps(report), encoding="utf-8")

            pdf_path = finalize_report(root, "WCRM010203")

            self.assertTrue(pdf_path.read_bytes().startswith(b"%PDF-"))
            finalized_report = json.loads(
                (artifact_dir / "gap_report.json").read_text(encoding="utf-8")
            )
            self.assertEqual(finalized_report["summary"]["requirements_reviewed"], 2)
            self.assertEqual(finalized_report["summary"]["requirements_covered"], 1)

    def test_finalize_adds_recommendations_to_affected_testcase_rows_without_changing_input(self):
        from openpyxl import load_workbook

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            run_dir = root / "WCRM010203"
            input_dir = run_dir / "input"
            artifact_dir = run_dir / "artifact"
            input_dir.mkdir(parents=True)
            artifact_dir.mkdir()
            source_workbook = input_dir / "reviewed_testcases.xlsx"
            self.make_workbook(source_workbook)
            original_bytes = source_workbook.read_bytes()
            (input_dir / "reviewed_testcases.json").write_text(
                json.dumps(parse_workbook(source_workbook)),
                encoding="utf-8",
            )
            report = self.make_report("WCRM010203")
            report["gaps"][0]["affected_testcase_ids"] = ["FUN-001"]
            report["gaps"].append(
                {
                    "id": "GAP-002",
                    "severity": "Medium",
                    "category": "Functional",
                    "description": "No testcase verifies lookup errors.",
                    "requirement_evidence": "DR page, Search behavior.",
                    "testcase_evidence": "No matching case.",
                    "affected_testcase_ids": ["FUN-001", "FUN-002"],
                    "recommendation": "Add a testcase for an unknown identifier.",
                }
            )
            report["summary"]["gap_count"] = 2
            (artifact_dir / "gap_report.json").write_text(json.dumps(report), encoding="utf-8")

            finalize_report(root, "WCRM010203")

            output_path = artifact_dir / "reviewed_testcases_with_remarks.xlsx"
            output = load_workbook(output_path, data_only=True)
            try:
                sheet = output["Functional"]
                self.assertEqual(sheet.cell(1, 4).value, "Remarks")
                self.assertEqual(
                    sheet.cell(2, 4).value,
                    "Add a positive lookup testcase and verify the returned record.\n"
                    "Add a testcase for an unknown identifier.",
                )
                self.assertEqual(sheet.cell(3, 4).value, "Add a testcase for an unknown identifier.")
                self.assertEqual(output["Summary"].max_column, 2)
            finally:
                output.close()
            self.assertEqual(source_workbook.read_bytes(), original_bytes)
            preview = json.loads((artifact_dir / "workbook_preview.json").read_text(encoding="utf-8"))
            self.assertEqual(
                preview["sheets"]["Functional"]["rows"][0]["Remarks"],
                "Add a positive lookup testcase and verify the returned record.\n"
                "Add a testcase for an unknown identifier.",
            )
            self.assertEqual(preview["sheets"]["Summary"]["headers"], ["Metric", "Value"])

    def test_finalize_rejects_mismatched_gap_count(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            run_dir = root / "WCRM010203"
            input_dir = run_dir / "input"
            artifact_dir = run_dir / "artifact"
            input_dir.mkdir(parents=True)
            artifact_dir.mkdir()
            (input_dir / "reviewed_testcases.json").write_text(
                json.dumps({"testcase_count": 0, "testcase_ids": []}),
                encoding="utf-8",
            )
            report = self.make_report("WCRM010203")
            report["summary"]["gap_count"] = 0
            (artifact_dir / "gap_report.json").write_text(json.dumps(report), encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "gap_count"):
                finalize_report(root, "WCRM010203")

    def test_finalize_rejects_testcase_ids_missing_from_workbook(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            run_dir = root / "WCRM010203"
            input_dir = run_dir / "input"
            artifact_dir = run_dir / "artifact"
            input_dir.mkdir(parents=True)
            artifact_dir.mkdir()
            (input_dir / "reviewed_testcases.json").write_text(
                json.dumps({"testcase_count": 0, "testcase_ids": []}),
                encoding="utf-8",
            )
            report = self.make_report("WCRM010203")
            report["summary"].update(requirements_reviewed=1, requirements_covered=1, gap_count=0)
            report["coverage"][0].update(status="covered", testcase_ids=["FUN-999"])
            report["gaps"] = []
            (artifact_dir / "gap_report.json").write_text(json.dumps(report), encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "absent from the workbook"):
                finalize_report(root, "WCRM010203")


if __name__ == "__main__":
    unittest.main()
