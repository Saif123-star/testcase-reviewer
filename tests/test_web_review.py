import asyncio
import base64
import json
import os
import shutil
import sys
import tempfile
import unittest
from contextlib import ExitStack, closing
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import pypdfium2
from aiohttp.test_utils import TestClient, TestServer
from openpyxl import load_workbook

from testcase_reviewer.review_artifacts import PROJECT_ROOT
from testcase_reviewer.web import MAX_WORKBOOK_BYTES, create_app, parse_upload

from workflow_fixture import KEY, PAGE_URL, reviewed_workbook, serve_confluence

RECOMMENDATION = "Verify the saved record after submitting."


def fixture_app(
    project: Path, *, register_as_output: bool = False, parallel: bool = False, flags: tuple[str, ...] = (),
):
    for folder, names in (
        ("scripts", ["fetch_confluence.py", "review_artifacts.py"]),
        (".github/agents", ["review-testcase-gaps.agent.md", "requirement-analyst.agent.md"]),
        ("copilot-html", ["index.html"]),
    ):
        (project / folder).mkdir(parents=True, exist_ok=True)
        for name in names:
            shutil.copyfile(PROJECT_ROOT / folder / name, project / folder / name)
    fixture = Path(__file__).parent / "fixtures" / "copilot_acp_fixture.py"
    command = (sys.executable, str(fixture), str(project / "acp-staging.txt"))
    if register_as_output:
        command += ("--register-as-output",)
    return create_app(project, command + flags, parallel=parallel)


class BrowserWorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        resources = ExitStack()
        self.addCleanup(resources.close)
        self.project = Path(resources.enter_context(tempfile.TemporaryDirectory()))
        base, self.evidence = resources.enter_context(serve_confluence())
        resources.enter_context(patch.dict(os.environ, {
            "CONFLUENCE_BASE_URL": base, "CONFLUENCE_EMAIL": "test@example.invalid",
            "CONFLUENCE_API_TOKEN": "synthetic-token", "PYTHON_DOTENV_DISABLED": "1",
        }))
        self.client = TestClient(TestServer(
            fixture_app(self.project, register_as_output=True), handler_cancellation=True,
        ))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.workbook = reviewed_workbook()

    async def start(self, agent="Review Testcase Gaps"):
        response = await self.client.post("/ask", json={
            "agentName": agent, "confluenceUrl": PAGE_URL,
            "workbook": {"name": "reviewed.xlsx", "base64": base64.b64encode(self.workbook).decode()},
        })
        self.assertEqual(response.status, 200)
        return response

    async def event(self, stream, event_type):
        seen = []
        while raw := await asyncio.wait_for(stream.content.readline(), timeout=15):
            event = json.loads(raw)
            if event["type"] == event_type:
                return event
            seen.append(event)
            if event["type"] in ("done", "error"):
                break
        self.fail(f"No {event_type!r} event. Received: {seen!r}")

    async def answer(self, start, review, text, expected=204):
        async with self.client.post("/ask/answer", json={
            "runId": start["runId"], "questionId": review["questionId"],
            "action": "accept", "content": {"answers": text},
        }) as response:
            self.assertEqual(response.status, expected, await response.text())

    def staging(self):
        return Path((self.project / "acp-staging.txt").read_text(encoding="utf-8"))

    async def use_parallel(self, *flags):
        await self.client.close()
        self.client = TestClient(TestServer(
            fixture_app(self.project, parallel=True, flags=flags), handler_cancellation=True,
        ))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def send_parallel_answers(self, stream):
        start = await self.event(stream, "start")
        review = await self.event(stream, "review")
        await self.answer(start, review, "CONFLICT-001: Save.\nDECISION-001: The detail page.")
        follow_up = await self.event(stream, "review")
        self.assertTrue(follow_up["followUp"])
        self.assertFalse(list(self.staging().rglob("*.xlsx")))
        await self.answer(start, follow_up, "DECISION-001: The saved record.")
        return start

    async def test_three_parallel_workers_retry_and_refresh_dependent_batches(self):
        await self.use_parallel()
        async with await self.start() as stream:
            start = await self.send_parallel_answers(stream)
            self.assertEqual((await self.event(stream, "workers"))["workers"], [1, 2, 3])
            follow_up = await self.event(stream, "review")
            self.assertEqual(follow_up["register"]["questions"][0]["question"], "Which value identifies it?")
            await self.answer(start, follow_up, "DECISION-001: The generated identifier.")
            self.assertEqual((await self.event(stream, "workers"))["workers"], [1, 2])
            report = await self.event(stream, "report")
            self.assertEqual((await self.event(stream, "done"))["stopReason"], "end_turn")
        self.assertEqual(
            [len(list(self.project.glob(f"worker-{number}-*.started"))) for number in (1, 2, 3)], [2, 3, 1],
        )
        self.assertFalse(self.staging().exists())
        async with self.client.get(report["downloadUrl"]) as response:
            with closing(pypdfium2.PdfDocument(await response.read())) as pdf:
                with closing(pdf[0]) as first_page, closing(first_page.get_textpage()) as text:
                    self.assertIn("Full testcase coverage for 34 of 35 reviewed requirements", text.get_text_range())
                with closing(pdf[len(pdf) - 1]) as last_page, closing(last_page.get_textpage()) as text:
                    gaps = text.get_text_range()
                    self.assertIn("GAP-001", gaps)
                    self.assertNotIn("GAP-002", gaps)
        async with self.client.get(report["workbookPreviewUrl"]) as response:
            data = await response.json()
            rows = data["sheets"]["Functional"]["rows"]
            self.assertEqual(rows[0]["Remarks"], RECOMMENDATION)
            self.assertIsNone(rows[1]["Remarks"])

    async def test_small_parallel_review_starts_two_cross_checks(self):
        await self.use_parallel("--small-plan")
        async with await self.start() as stream:
            start = await self.send_parallel_answers(stream)
            self.assertEqual((await self.event(stream, "workers"))["workers"], [1, 2, 3])
            follow_up = await self.event(stream, "review")
            await self.answer(start, follow_up, "DECISION-001: The generated identifier.")
            report = await self.event(stream, "report")
            self.assertEqual((await self.event(stream, "done"))["stopReason"], "end_turn")
        async with self.client.get(report["downloadUrl"]) as response:
            self.assertTrue((await response.read()).startswith(b"%PDF-"))

    async def test_parallel_worker_failure_does_not_publish_a_report(self):
        await self.use_parallel("--fail-worker")
        async with await self.start() as stream:
            await self.send_parallel_answers(stream)
            error = await self.event(stream, "error")
            self.assertIn("Review worker 2 failed after two attempts", error["message"])
        self.assertEqual(len(list(self.project.glob("worker-2-*.started"))), 2)
        self.assertFalse(self.staging().exists())
        self.assertFalse((self.project / "reports").exists())

    async def test_closing_the_stream_cancels_all_three_parallel_sessions(self):
        await self.use_parallel("--pause-workers")
        async with await self.start() as stream:
            await self.send_parallel_answers(stream)
            self.assertEqual((await self.event(stream, "workers"))["workers"], [1, 2, 3])
            staging = self.staging()
            for _ in range(100):
                if len(list(self.project.glob("worker-*-1.started"))) == 3:
                    break
                await asyncio.sleep(0.05)
            self.assertEqual(len(list(self.project.glob("worker-*-1.started"))), 3)
        for _ in range(100):
            if not staging.exists():
                break
            await asyncio.sleep(0.05)
        self.assertFalse(staging.exists(), "The disconnected parallel run did not clean up.")
        self.assertEqual(len(list(self.project.glob("worker-*.cancelled"))), 3)
        self.assertFalse((self.project / "reports").exists())

    async def test_batch_runs_three_independent_reviews_with_separate_reports(self):
        await self.use_parallel()
        batch_id = str(uuid4())
        payload = {
            "agentName": "Review Testcase Gaps", "confluenceUrl": PAGE_URL,
            "batchId": batch_id, "workbook": {"base64": base64.b64encode(self.workbook).decode()},
        }
        async with self.client.get("/agents") as response:
            self.assertEqual((await response.json())["maxBatchReviews"], 3)
        with ExitStack() as streams:
            pending = []
            for index in range(3):
                stream = streams.enter_context(closing(await self.client.post("/ask", json={
                    **payload, "workbook": {**payload["workbook"], "name": f"pair-{index + 1}.xlsx"},
                })))
                self.assertEqual(stream.status, 200)
                pending.append((stream, await self.event(stream, "start"), await self.event(stream, "review")))

            async with self.client.post("/ask", json=payload) as response:
                self.assertEqual(response.status, 409)
            report_ids = set()
            await self.answer(pending[0][1], pending[1][2], "CONFLICT-001: Save.", expected=409)
            for stream, start, review in reversed(pending):
                await self.answer(start, review, "CONFLICT-001: Save.\nDECISION-001: The detail page.")
                for answer in ("The saved record.", "The generated identifier."):
                    follow_up = await self.event(stream, "review")
                    await self.answer(start, follow_up, f"DECISION-001: {answer}")
                report = await self.event(stream, "report")
                self.assertIn(start["runId"], report["downloadUrl"])
                self.assertEqual((await self.event(stream, "done"))["stopReason"], "end_turn")
                report_ids.add(start["runId"])
                async with self.client.get(report["downloadUrl"]) as response:
                    self.assertTrue((await response.read()).startswith(b"%PDF-"))
                async with self.client.get(report["workbookPreviewUrl"]) as response:
                    data = await response.json()
                    self.assertEqual(data["sheets"]["Functional"]["rows"][0]["Remarks"], RECOMMENDATION)
            self.assertEqual(len(report_ids), 3)
            self.assertFalse(list(self.project.glob("worker-*-1.started")))

    async def test_disconnecting_one_batch_pair_leaves_other_pair_active(self):
        batch_id = str(uuid4())
        payload = {
            "agentName": "Review Testcase Gaps", "confluenceUrl": PAGE_URL, "batchId": batch_id,
            "workbook": {"name": "reviewed.xlsx", "base64": base64.b64encode(self.workbook).decode()},
        }
        async with await self.client.post("/ask", json=payload) as first:
            start = await self.event(first, "start")
            review = await self.event(first, "review")
            async with await self.client.post("/ask", json=payload) as second:
                second_start = await self.event(second, "start")
                second_review = await self.event(second, "review")
            await self.answer(start, review, "CONFLICT-001: Save.\nDECISION-001: The detail page.")
            await self.event(first, "review")
        for _ in range(60):
            response = await self.client.post("/ask/answer", json={
                "runId": second_start["runId"], "questionId": second_review["questionId"], "action": "accept",
                "content": {"answers": "CONFLICT-001: Save."},
            })
            async with response:
                if response.status == 409:
                    break
            await asyncio.sleep(0.05)
        self.assertEqual(response.status, 409)

    async def test_register_output_fallback_follow_ups_and_downloadable_reports(self):
        async with await self.start() as stream:
            start = await self.event(stream, "start")
            model = await self.event(stream, "model")
            self.assertEqual(model["model"], "synthetic-light")
            review = await self.event(stream, "review")
            self.assertFalse(review["followUp"])
            self.assertFalse(list(self.staging().rglob("*.xlsx")))
            await self.answer(start, review, "CONFLICT-001: Save.", expected=400)
            await self.answer(start, review, "CONFLICT-001: Save.\nDECISION-001: The detail page.")

            for expected, answer in (
                ("The detail page.", "The saved record."),
                ("The detail page.\n\nThe saved record.", "The generated identifier."),
            ):
                follow_up = await self.event(stream, "review")
                self.assertTrue(follow_up["followUp"])
                questions = follow_up["register"]["questions"]
                self.assertEqual([row["id"] for row in questions], ["DECISION-001"])
                self.assertEqual(questions[0]["previous_answer"], expected)
                await self.answer(start, follow_up, f"DECISION-001: {answer}")
            report = await self.event(stream, "report")
            self.assertEqual((await self.event(stream, "done"))["stopReason"], "end_turn")

        self.assertFalse(self.staging().exists())
        dr = self.project / "run" / KEY
        self.assertTrue((dr / "page.md").is_file())
        self.assertTrue((dr / "images" / "save.png").is_file())
        self.assertEqual([path for path in self.evidence.requests if "download/attachments" in path],
                         ["/wiki/download/attachments/123/save.png"])

        async with self.client.get(report["pdfPagesUrl"]) as response:
            self.assertEqual(response.status, 200)
            page_count = (await response.json())["pageCount"]
            self.assertGreaterEqual(page_count, 2)
        for page in (1, page_count):
            async with self.client.get(f'{report["pdfPagesUrl"]}/{page}') as response:
                self.assertEqual(response.content_type, "image/png")
                self.assertTrue((await response.read()).startswith(b"\x89PNG\r\n\x1a\n"))
        async with self.client.get(f'{report["pdfPagesUrl"]}/{page_count + 1}') as response:
            self.assertEqual(response.status, 404)
        for url, mode in ((report["url"], "inline"), (report["downloadUrl"], "attachment")):
            async with self.client.get(url) as response:
                self.assertEqual(response.content_type, "application/pdf")
                self.assertTrue(response.headers["Content-Disposition"].startswith(mode))
                self.assertTrue((await response.read()).startswith(b"%PDF-"))
        async with self.client.get(report["workbookUrl"]) as response:
            self.assertIn(".xlsx", response.headers["Content-Disposition"])
            with closing(load_workbook(BytesIO(await response.read()), read_only=True)) as output:
                self.assertEqual(output.sheetnames, ["Functional", "Summary"])
                self.assertEqual(output["Functional"]["D1"].value, "Remarks")
                self.assertEqual(output["Functional"]["D2"].value, RECOMMENDATION)
                self.assertIsNone(output["Functional"]["D3"].value)
        async with self.client.get(report["workbookPreviewUrl"]) as response:
            data = await response.json()
            self.assertEqual(data["sheets"]["Functional"]["rows"][0]["Remarks"], RECOMMENDATION)
            self.assertEqual(data["sheets"]["Summary"]["headers"], ["Metric", "Value"])

    async def test_closing_the_stream_while_waiting_does_not_stage_the_workbook(self):
        async with await self.start() as stream:
            start = await self.event(stream, "start")
            review = await self.event(stream, "review")
            staging = self.staging()
            self.assertFalse(list(staging.rglob("*.xlsx")))
        for _ in range(60):
            if not staging.exists():
                break
            await asyncio.sleep(0.05)
        self.assertFalse(staging.exists(), "The disconnected run did not clean up.")
        await self.answer(start, review, "CONFLICT-001: Save.\nDECISION-001: The detail page.", expected=409)
        self.assertFalse((self.project / "reports").exists())

    async def test_permission_and_question_are_answered_in_same_acp_session(self):
        async with await self.start("Requirement Analyst") as stream:
            start = await self.event(stream, "start")
            permission = await self.event(stream, "permission")
            self.assertEqual(permission["toolCall"]["rawInput"], {"path": "synthetic.md"})
            async with self.client.post("/ask/answer", json={
                "runId": start["runId"], "interactionId": permission["interactionId"],
                "action": "permission", "optionId": "reject",
            }) as response:
                self.assertEqual(response.status, 204, await response.text())
            question = await self.event(stream, "question")
            async with self.client.post("/ask/answer", json={
                "runId": start["runId"], "questionId": question["questionId"],
                "action": "accept", "content": {"source": "DR"},
            }) as response:
                self.assertEqual(response.status, 204, await response.text())
            self.assertEqual((await self.event(stream, "done"))["stopReason"], "end_turn")
        self.assertFalse(self.staging().exists())


class WorkbookUploadTests(unittest.TestCase):
    def test_exact_upload_limit(self):
        contents = b"PK\x03\x04" + bytes(MAX_WORKBOOK_BYTES - 4)
        upload = {"name": "book.xlsx", "base64": base64.b64encode(contents).decode()}
        self.assertEqual(parse_upload(upload), ("book.xlsx", contents))
        upload["base64"] = base64.b64encode(contents + b"x").decode()
        with self.assertRaisesRegex(ValueError, "10 MiB upload limit"):
            parse_upload(upload)
