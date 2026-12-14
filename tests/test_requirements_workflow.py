import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from testcase_reviewer.review_artifacts import PROJECT_ROOT

from workflow_fixture import API, DATA, ITEM, KEY, PAGE_URL, serve_confluence, xlsx


class RequirementsWorkflowTests(unittest.TestCase):
    def command(self, *args, base, specs, expected=0):
        run = subprocess.run(
            [sys.executable, "-X", "utf8", str(PROJECT_ROOT / "scripts" / "requirements_workflow.py"), *args],
            cwd=PROJECT_ROOT, capture_output=True, encoding="utf-8", timeout=15, env={
                **os.environ, "TOP_SPEC_ROOT": str(specs), "CONFLUENCE_BASE_URL": base,
                "CONFLUENCE_EMAIL": "test@example.invalid", "CONFLUENCE_API_TOKEN": "synthetic-token",
                "PYTHON_DOTENV_DISABLED": "1",
            },
        )
        self.assertEqual(run.returncode, expected, run.stdout + run.stderr)
        return run.stdout + run.stderr

    def test_fetch_agree_cache_and_reopen_on_source_change(self):
        with tempfile.TemporaryDirectory() as directory, serve_confluence() as (base, evidence):
            specs = Path(directory)
            root = specs / KEY
            options = {"base": base, "specs": specs}
            grill = root / "grill.json"
            candidates = root / "raw" / "candidates.json"
            digest = root / "raw" / "digest.md"
            self.command("fetch", KEY, **options)
            first = json.loads(grill.read_text(encoding="utf-8"))
            self.assertEqual(first["status"], "pending_review")
            self.assertEqual(set(first["identified"]["workbooks"].values()), {ITEM, API, DATA})
            self.assertEqual(first["sources"]["attachments"][DATA]["source"], "jira")
            self.assertTrue(any("cursor=2" in request for request in evidence.requests))
            self.assertFalse(any("download" in request and "Item_Desc_Old" in request for request in evidence.requests))
            self.assertIn("UX-001", digest.read_text(encoding="utf-8"))

            rows = json.loads(candidates.read_text(encoding="utf-8"))["candidates"]
            conflict = next(row for row in rows if row["topic"] == 'Mandatory flag of "Customer Name"')
            self.assertIn("Mandatory=Y", conflict["a"])
            self.assertIn("Mandatory=N", conflict["b"])
            first["identified"]["conflicts"] = [{
                "id": "CONFLICT-001", "topic": conflict["topic"], "sourceA": conflict["a"], "sourceB": conflict["b"],
                "impact": "Save may be blocked.", "question": "Is the name mandatory?", "resolution": "",
                "candidate": conflict["id"],
            }]
            grill.write_text(json.dumps(first), encoding="utf-8")
            self.assertIn("Grill review is incomplete", self.command("grill", KEY, "--checked", "all", **options))
            self.assertEqual(json.loads(grill.read_text(encoding="utf-8"))["status"], "pending_review")
            edits = []
            for row in rows:
                edits += ["--candidate", row["id"], "--disposition"]
                edits += (["conflict", "--conflict-id", "CONFLICT-001"] if row == conflict else
                          ["dismissed", "--rationale", "This check is not applicable to the synthetic form."])
            self.command("grill", KEY, *edits, "--resolve", "CONFLICT-001",
                         "--answer", "The name is mandatory.", **options)
            agreed = json.loads(grill.read_text(encoding="utf-8"))
            self.assertEqual(agreed["status"], "agreed")
            self.command("digest", KEY, "--reconvert", **options)
            self.assertEqual(json.loads(grill.read_text(encoding="utf-8")), agreed)
            evidence.requests.clear()
            self.assertIn("sources unchanged", self.command("fetch", "--url", PAGE_URL, **options))
            self.assertFalse(any("download/attachments" in request or "/attachment/content/" in request
                                 for request in evidence.requests))
            self.assertEqual(json.loads(grill.read_text(encoding="utf-8")), agreed)

            evidence.version = 2
            evidence.saved_message = "A confirmation opens after save."
            self.assertIn("page v1 -> v2", self.command("fetch", KEY, **options))
            refreshed = json.loads(grill.read_text(encoding="utf-8"))
            self.assertEqual(refreshed["status"], "pending_review")
            self.assertFalse(refreshed["identified"]["candidateReviews"])
            self.assertEqual(refreshed["identified"]["previousConflicts"]["conflicts"][0]["resolution"],
                             "The name is mandatory.")
            content = digest.read_text(encoding="utf-8")
            self.assertIn("0. Changed since", content)
            self.assertIn("dr-page sections: changed: Customer form", content)
            self.assertIn(evidence.saved_message, content)

    def test_unextractable_workbook_blocks_grill_even_with_other_evidence(self):
        with tempfile.TemporaryDirectory() as directory, serve_confluence() as (base, evidence):
            specs = Path(directory)
            evidence.v2 = False
            evidence.files[ITEM] = b"not an Excel workbook"
            options = {"base": base, "specs": specs}
            output = self.command("fetch", "--url", PAGE_URL, **options)
            self.assertIn("via REST v1", output)
            self.assertIn("Required workbook evidence is incomplete", output)
            self.assertIn(ITEM, output)
            self.assertIn("Cannot review incomplete DR evidence", self.command(
                "grill", KEY, "--checked", "all", expected=2, **options,
            ))
            grill_path = specs / KEY / "grill.json"
            pack = json.loads(grill_path.read_text(encoding="utf-8"))
            self.assertEqual(pack["status"], "pending_review")
            self.assertTrue(all(row["status"] == "pending" for row in pack["identified"]["conflictReview"]))

            raw = specs / KEY / "raw"
            # A user replaces an unreadable workbook locally and reconverts it.
            (raw / "xlsx" / ITEM).write_bytes(xlsx(**{"01_UI_Components": [
                ("Component ID", "Field Name Eng", "Field Type", "Mandatory (Y/N)", "Length"),
                ("COMP-01", "Customer Name", "Text Input", "Y", 30),
            ]}))
            self.command("digest", KEY, "--reconvert", **options)
            repaired = json.loads(grill_path.read_text(encoding="utf-8"))
            self.assertFalse(repaired["identified"]["workbookErrors"])
            self.assertTrue((raw / "sheets" / "Item_Desc.md").is_file())
            self.assertFalse(any(row["topic"].startswith("Mandatory flag") for row in
                                 json.loads((raw / "candidates.json").read_text(encoding="utf-8"))["candidates"]))
