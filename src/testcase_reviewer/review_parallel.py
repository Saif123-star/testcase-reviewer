"""Compare disjoint requirement batches in isolated Copilot sessions."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from .copilot_acp import Ask, Emit, Event, record, run_copilot
from .review_artifacts import report_text, validate_report

WORKER_COUNT = 3
ATTEMPT_TIMEOUT = 600
SEVERITIES = ("Info", "Low", "Medium", "High", "Critical")


@dataclass
class Batch:
    number: int
    requirements: dict[str, Event]


@dataclass
class Findings:
    coverage: list[Event]
    gaps: list[Event]
    decision_ids: set[str]
    questions: list[Event]


def review_batches(requirements: list[Event]) -> list[Batch]:
    journeys: dict[str, list[Event]] = {}
    for number, requirement in enumerate(requirements, 1):
        journey = report_text(requirement.get("journey"), "Requirement journey")
        journeys.setdefault(journey, []).append({
            "id": f"REQ-{number:03}",
            "requirement": report_text(requirement.get("requirement"), "Requirement"),
            "source": report_text(requirement.get("source"), "Requirement source"),
        })
    ordered = [item for journey in journeys.values() for item in journey]
    size, extra = divmod(len(ordered), WORKER_COUNT)
    batches = []
    start = 0
    for index in range(WORKER_COUNT):
        end = start + size + (index < extra)
        batches.append(Batch(index + 1, {item["id"]: item for item in ordered[start:end]}))
        start = end
    return batches


def report_payload(function_key: str, title: str, coverage: list[Event], gaps: list[Event]) -> Event:
    covered = sum(row["status"] == "covered" for row in coverage)
    assessment = (
        f"Full testcase coverage for {covered} of {len(coverage)} reviewed requirements. "
        f"Recorded {len(gaps)} evidence-backed findings."
    )
    return {
        "function_key": function_key, "dr_title": title, "overall_assessment": assessment,
        "summary": {"requirements_reviewed": len(coverage), "requirements_covered": covered, "gap_count": len(gaps)},
        "coverage": coverage, "gaps": gaps,
    }


def parse_findings(
    output: str, batch: Batch, requirements: dict[str, Event], known_decisions: set[str],
    function_key: str, title: str, testcase_count: int, testcase_ids: set[str],
) -> Findings:
    payload = record(json.loads(output))
    questions, decision_ids = payload.get("questions"), payload.get("decision_ids")
    coverage, gaps = payload.get("coverage"), payload.get("gaps")
    if not all(isinstance(rows, list) for rows in (questions, decision_ids, coverage, gaps)):
        raise ValueError("Expected questions, decision_ids, coverage, and gaps arrays.")
    if any(not isinstance(key, str) or key not in known_decisions for key in decision_ids):
        raise ValueError("Worker decision_ids must refer to registered decisions.")
    if questions:
        if coverage or gaps:
            raise ValueError("A worker requesting clarification cannot submit findings in the same turn.")
        seen = set()
        for question in questions:
            key = record(question).get("id")
            if not isinstance(key, str) or key not in known_decisions or key in seen:
                raise ValueError("Worker clarification must refer to a unique registered decision.")
            seen.add(key)
            report_text(question.get("question"), "Worker clarification")
        return Findings([], [], set(decision_ids), questions)

    by_id: dict[str, Event] = {}
    for row in coverage:
        key = record(row).get("requirement_id")
        if not isinstance(key, str) or key not in batch.requirements or key in by_id:
            raise ValueError("Worker coverage must use each assigned requirement ID exactly once.")
        item = batch.requirements[key]
        evidence = report_text(row.get("source"), "Coverage source")
        by_id[key] = {
            "requirement": item["requirement"],
            "source": item["source"] if evidence == item["source"] else f"{item['source']}\n{evidence}",
            "status": row.get("status"), "testcase_ids": row.get("testcase_ids"),
        }
    if by_id.keys() != batch.requirements.keys():
        raise ValueError("Worker coverage is missing assigned requirements.")

    allowed = batch.requirements or requirements
    checked_gaps = []
    for index, gap in enumerate(gaps, 1):
        if not isinstance(gap, dict) or "requirement_id" not in gap:
            raise ValueError("Each worker gap needs a requirement_id or null for a workbook-specific finding.")
        key = gap["requirement_id"]
        if key is not None and (not isinstance(key, str) or key not in allowed):
            raise ValueError("Worker gap references an unassigned requirement.")
        checked_gaps.append({**gap, "id": f"GAP-{index:03}"})

    ordered_coverage = [by_id[key] for key in batch.requirements]
    report = report_payload(function_key, title, ordered_coverage, checked_gaps)
    validate_report(report, function_key, testcase_count, testcase_ids)
    return Findings(ordered_coverage, checked_gaps, set(decision_ids), [])


def merge_findings(
    batches: list[Batch], results: dict[int, Findings], function_key: str, title: str,
    evidence_limits: list[str],
) -> Event:
    def normalized(value: str) -> str:
        return " ".join(value.casefold().split())

    coverage = []
    gaps: dict[tuple, Event] = {}
    for batch in batches:
        result = results[batch.number]
        coverage.extend(zip(batch.requirements, result.coverage))
        for gap in result.gaps:
            case_ids = tuple(sorted(set(gap["affected_testcase_ids"])))
            key = (
                normalized(gap["category"]), normalized(gap["description"]), case_ids,
                gap["requirement_id"] if not case_ids else None,
                normalized(gap["testcase_evidence"]) if gap["requirement_id"] is None and not case_ids else "",
            )
            if key not in gaps:
                gaps[key] = {field: value for field, value in gap.items() if field != "requirement_id"}
            else:
                previous = gaps[key]
                if SEVERITIES.index(gap["severity"]) > SEVERITIES.index(previous["severity"]):
                    previous["severity"] = gap["severity"]
                for field in ("requirement_evidence", "testcase_evidence", "recommendation"):
                    if gap[field] not in previous[field].split("\n\n"):
                        previous[field] += "\n\n" + gap[field]
    for index, gap in enumerate(gaps.values(), 1):
        gap["id"] = f"GAP-{index:03}"
    ordered = sorted(coverage, key=lambda item: int(item[0].removeprefix("REQ-")))
    report = report_payload(function_key, title, [row for _, row in ordered], list(gaps.values()))
    if evidence_limits:
        report["overall_assessment"] += "\nEvidence limits: " + " ".join(evidence_limits)
    return report


async def compare_in_parallel(
    *, cwd: Path, directory: Path, agent: str, command: Sequence[str] | None,
    function_key: str, title: str, model: str, evidence: str, workbook_path: Path, answers_path: Path,
    requirements: list[Event], known_decisions: set[str], evidence_limits: list[str], emit: Emit, ask: Ask,
    clarify: Callable[[list[Event]], Awaitable[None]],
) -> Event:
    workbook = json.loads(workbook_path.read_text(encoding="utf-8"))
    testcase_count, testcase_ids = workbook["testcase_count"], set(workbook["testcase_ids"])
    batches = review_batches(requirements)
    inventory = {key: item for batch in batches for key, item in batch.requirements.items()}
    web_loop = asyncio.get_running_loop()

    async def review_batch(batch: Batch, stop: Future[None]) -> Findings:
        async def send_event(event: Event) -> None:
            await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(
                emit({**event, "worker": batch.number}), web_loop,
            ))

        async def request_permission(params: Event) -> Event:
            if params.get("type") != "permission":
                return {"action": "decline"}
            return await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(ask(params), web_loop))

        async def forward_diagnostics(event: Event) -> None:
            if event["type"] == "diagnostic":
                await send_event(event)

        focus = (
            "Review coverage for every assigned requirement and report gaps against those requirements."
            if batch.requirements else
            "Cross-check the full inventory for missed gaps and testcase assumptions. Return an empty coverage array."
        )
        prompt = "\n".join((
            "MODE=BROWSER_DR_UI PHASE=parallel-testcases",
            evidence,
            f"Reviewed workbook data: {workbook_path}. Resolved decisions and clarifications: {answers_path}.",
            f"Use the method in {cwd / '.github' / 'agents' / 'testcase-gap-analyst.agent.md'}.",
            "Use the output schema below. Read all sheets and relevant images. Check each assigned requirement "
            "against the whole workbook, including cases that span multiple journeys.",
            f"For workbook-wide issues, own the row if its one-based position across all data rows in workbook "
            f"sheet order falls in your share (worker {batch.number} of {WORKER_COUNT}, round-robin). "
            "Cite the sheet and case ID, or identify the row by its contents if it has no ID.",
            focus,
            f"Assigned requirements: {json.dumps(list(batch.requirements.values()), ensure_ascii=False)}",
            *(() if batch.requirements else (
                f"Full inventory for cross-checking: {json.dumps(list(inventory.values()), ensure_ascii=False)}",
            )),
            "Preserve decisions unless explicitly corrected. Include every decision ID whose answer could affect "
            "this batch, including workbook findings, in decision_ids. Include uncertain dependencies as well.",
            "If an existing decision blocks this review, return only its ID and a focused question in questions. "
            "Leave coverage and gaps empty in that case. Do not ask in chat.",
            "Return exactly one JSON object as your final response. Do not write files or use Markdown fences.",
            '{"questions":[{"id":"DECISION-001","question":"Specific clarification"}],"decision_ids":[],'
            '"coverage":[{"requirement_id":"REQ-001","source":"Evidence and any applicable decision ID",'
            '"status":"covered|partial|missing|not_testable","testcase_ids":[]}],'
            '"gaps":[{"requirement_id":"REQ-001","severity":"Critical|High|Medium|Low|Info",'
            '"category":"Functional","description":"Specific gap","requirement_evidence":"Source locator and claim",'
            '"testcase_evidence":"Workbook evidence or no matching case","affected_testcase_ids":[],'
            '"recommendation":"Coverage to add or correct"}]}',
            "Use null requirement_id only for workbook-specific gaps. Empty lists are valid where there are no items.",
        ))

        async def run_attempts() -> Findings:
            feedback = ""
            for attempt in (1, 2):
                await send_event({"type": "worker", "status": "running" if attempt == 1 else "retrying"})
                output = ""

                async def collect(_prompt: str, text: str) -> None:
                    nonlocal output
                    output = text

                try:
                    reason = await asyncio.wait_for(run_copilot(
                        cwd=cwd, agent=agent, directory=directory, command=command, model=model,
                        prompt=prompt + feedback, emit=forward_diagnostics, ask=request_permission,
                        write_paths=(), turn_output=collect,
                    ), ATTEMPT_TIMEOUT)
                    if reason != "end_turn":
                        raise RuntimeError(f"Copilot stopped with {reason}.")
                    result = parse_findings(
                        output, batch, inventory, known_decisions, function_key, title, testcase_count, testcase_ids,
                    )
                except ConnectionResetError:
                    raise
                except (OSError, RuntimeError, ValueError, asyncio.TimeoutError) as exc:
                    detail = "The review timed out." if isinstance(exc, asyncio.TimeoutError) else str(exc)
                    if attempt == 2:
                        raise RuntimeError(f"Review worker {batch.number} failed after two attempts. {detail}") from exc
                    feedback = f"\nThe previous attempt failed validation or did not finish. Correct the result. {detail}"
                else:
                    await send_event({"type": "worker", "status": "needs-clarification" if result.questions else "complete"})
                    return result
            raise AssertionError("Review worker finished without a result.")

        cancellation = asyncio.wrap_future(stop)
        task = asyncio.create_task(run_attempts())
        try:
            await asyncio.wait((task, cancellation), return_when=asyncio.FIRST_COMPLETED)
            if cancellation.done():
                raise asyncio.CancelledError
            return task.result()
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    results: dict[int, Findings] = {}
    pending = batches
    with ThreadPoolExecutor(max_workers=WORKER_COUNT, thread_name_prefix="testcase-review") as executor:
        while pending:
            await emit({"type": "workers", "workers": [batch.number for batch in pending]})
            stops: list[Future[None]] = [Future() for _ in pending]
            futures = [
                web_loop.run_in_executor(executor, asyncio.run, review_batch(batch, stop))
                for batch, stop in zip(pending, stops)
            ]
            group = asyncio.gather(*futures)
            try:
                completed = await asyncio.shield(group)
            finally:
                for stop in stops:
                    stop.set_result(None)
                await asyncio.gather(group, *futures, return_exceptions=True)
            results.update((batch.number, result) for batch, result in zip(pending, completed))

            questions: dict[str, list[str]] = {}
            for result in results.values():
                for row in result.questions:
                    prompts = questions.setdefault(row["id"], [])
                    question = row["question"].strip()
                    if question not in prompts:
                        prompts.append(question)
            if not questions:
                return merge_findings(batches, results, function_key, title, evidence_limits)
            await clarify([{"id": key, "question": "\n".join(prompts)} for key, prompts in questions.items()])
            pending = [
                batch for batch in batches
                if results[batch.number].questions or results[batch.number].decision_ids.intersection(questions)
            ]
    raise AssertionError("Review completed without report findings.")
