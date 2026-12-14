"""Run the browser's DR-and-UI review and publish its validated artifacts."""

from __future__ import annotations

import asyncio
import errno
import json
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any

from .copilot_acp import PROCESS_FLAGS, Ask, Emit, Event, Prompt, record, run_copilot
from .function_keys import extract_function_key
from .review_artifacts import REMARKS_WORKBOOK_NAME, WORKBOOK_PREVIEW_NAME, write_json
from .review_parallel import compare_in_parallel

REVIEW_AGENT = "Review Testcase Gaps"
DR_PAGE_FILES = ("page.md", "page.json", "meta.json")
REPORT_FILES = {
    "preview": ("pdf", "report.pdf", "testcase-gap-report.pdf", "application/pdf", False),
    "download": ("pdf", "report.pdf", "testcase-gap-report.pdf", "application/pdf", True),
    "workbook": ("xlsx", REMARKS_WORKBOOK_NAME, "reviewed-testcases-with-remarks.xlsx",
                 "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", True),
    "workbook-preview": ("json", WORKBOOK_PREVIEW_NAME, "reviewed-testcases-preview.json", "application/json", False),
}
Answers = Callable[[Event, bool], Awaitable[dict[str, str]]]
_QUESTION_ID = r"(?:CONFLICT|DECISION)-[0-9]{3,}"
_ANSWER_LINE = re.compile(rf"({_QUESTION_ID})\s*:\s*(.*)", re.IGNORECASE | re.ASCII)


async def run_python(cwd: Path, label: str, script: str, *args: str | Path) -> None:
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-X", "utf8", str(cwd / "scripts" / script), *map(str, args),
        cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
        creationflags=PROCESS_FLAGS,
    )
    communicate = asyncio.create_task(process.communicate())
    try:
        _, stderr = await asyncio.shield(communicate)
    except asyncio.CancelledError:
        if process.returncode is None:
            process.kill()
        await communicate
        raise
    if process.returncode != 0:
        detail = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"{label}: {detail or f'Python exited with code {process.returncode}.'}")


def has_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def is_text_list(value: Any) -> bool:
    return isinstance(value, list) and all(has_text(item) for item in value)


def read_json(path: Path, label: str) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"{label} is not valid JSON.") from exc


def require_json(path: Path, label: str) -> Any:
    try:
        return read_json(path, label)
    except FileNotFoundError as exc:
        raise ValueError(f"{label} was not produced.") from exc


def parse_turn_json(text: str, label: str) -> Any:
    try:
        return json.loads(text.strip())
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError(f"{label} was not written and Copilot did not return valid JSON.") from exc


def real_entry(mode: int, path: Path) -> bool:
    info = path.lstat()
    attributes = getattr(info, "st_file_attributes", 0)
    return stat.S_IFMT(info.st_mode) == mode and not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT


def dr_evidence_files(directory: Path) -> list[Path] | None:
    conflict = f"Cannot replace DR evidence in {directory}: move unrelated files or folders out of this location first."
    try:
        if not real_entry(stat.S_IFDIR, directory):
            raise ValueError(conflict)
    except FileNotFoundError:
        return None

    entries = list(directory.iterdir())
    if not entries:
        return []
    image_dir = directory / "images"
    if image_dir not in entries or not real_entry(stat.S_IFDIR, image_dir):
        raise ValueError(conflict)
    page_files = [entry for entry in entries if entry != image_dir]
    if any(entry.name not in DR_PAGE_FILES or not real_entry(stat.S_IFREG, entry) for entry in page_files):
        raise ValueError(conflict)
    images = list(image_dir.iterdir())
    if not page_files and not images:
        return []
    manifest_path = image_dir / "manifest.json"
    if manifest_path not in images or not real_entry(stat.S_IFREG, manifest_path):
        raise ValueError(conflict)
    manifest = record(read_json(manifest_path, "The saved UI image manifest"))
    if not is_text_list(manifest.get("images")):
        raise ValueError(f"Invalid UI image manifest in {image_dir}.")
    expected = {"manifest.json", *manifest["images"]}
    if any(entry.name not in expected or not real_entry(stat.S_IFREG, entry) for entry in images):
        raise ValueError(conflict)
    return [entry.relative_to(directory) for entry in [*page_files, *images]]


async def remove_staging(directory: Path) -> None:
    for attempt in range(4):
        try:
            shutil.rmtree(directory)
            return
        except FileNotFoundError:
            if not directory.exists():
                return
            raise
        except OSError as exc:
            retryable = (
                exc.errno in {errno.EBUSY, errno.EACCES, errno.EPERM, errno.ENOTEMPTY}
                or getattr(exc, "winerror", None) in {5, 32, 33, 145}
            )
            if not retryable or attempt == 3:
                raise OSError(f"Could not clean temporary staging folder {directory}: {exc}") from exc
            await asyncio.sleep(0.1 * (attempt + 1))


async def save_dr_evidence(cwd: Path, function_key: str, source: Path) -> None:
    root = cwd / "run"
    destination = root / function_key
    root.mkdir(exist_ok=True)
    if not real_entry(stat.S_IFDIR, root):
        raise ValueError(f"DR evidence location is not a real directory: {root}")
    staging = Path(tempfile.mkdtemp(prefix=".dr-", dir=root))
    snapshot, backup = staging / "snapshot", staging / "previous"
    backed_up: list[Path] = []
    installed: list[Path] = []
    keep_backup = False
    try:
        snapshot.mkdir()
        for name in DR_PAGE_FILES:
            shutil.copyfile(source / name, snapshot / name)
        shutil.copytree(source / "images", snapshot / "images", symlinks=True)
        next_files = dr_evidence_files(snapshot)
        assert next_files is not None
        old_files = dr_evidence_files(destination)
        if old_files is None:
            snapshot.rename(destination)
            return
        # Refresh the files rather than renaming a folder an editor may hold open.
        (destination / "images").mkdir(exist_ok=True)
        (backup / "images").mkdir(parents=True)
        for path in old_files:
            (destination / path).rename(backup / path)
            backed_up.append(path)
        for path in next_files:
            (snapshot / path).rename(destination / path)
            installed.append(path)
    except (OSError, ValueError) as exc:
        try:
            for path in installed:
                (destination / path).unlink()
            for path in backed_up:
                (backup / path).rename(destination / path)
        except OSError as restore_error:
            keep_backup = True
            raise OSError(f"Could not save DR evidence: {exc}. Could not restore all files from {staging}: {restore_error}") from restore_error
        raise
    finally:
        if not keep_backup:
            await remove_staging(staging)


def validate_register(value: Any) -> Event:
    register = record(value)
    questions = register.get("questions")
    if not is_text_list(register.get("confirmed_journeys")) or not is_text_list(register.get("evidence_limits")) or not isinstance(questions, list):
        raise ValueError("Copilot did not produce a valid requirements register.")
    ids: set[str] = set()
    for row in questions:
        key = record(row).get("id")
        if (
            not isinstance(key, str) or not re.fullmatch(_QUESTION_ID, key) or key in ids
            or not all(has_text(row.get(field)) for field in ("topic", "evidence_a", "evidence_b", "impact", "question"))
        ):
            raise ValueError("The requirements register contains an invalid or duplicate conflict or decision.")
        ids.add(key)
    return register


def clarification_questions(request: Any, questions: list[Event]) -> list[Event]:
    rows = record(request).get("questions")
    if not isinstance(rows, list) or not rows:
        raise ValueError("Copilot did not list any decisions to clarify.")
    known = {row["id"] for row in questions}
    requested: dict[str, str] = {}
    for raw in rows:
        row = record(raw)
        key = row.get("id")
        if not isinstance(key, str) or key not in known or key in requested or not has_text(row.get("question")):
            raise ValueError("Clarifications must use unique IDs from the review and include a specific question for each.")
        requested[key] = row["question"].strip()
    return [
        {
            **{field: value for field, value in row.items() if field not in ("answer", "clarifications")},
            "question": requested[row["id"]],
            "previous_answer": "\n\n".join([row["answer"], *(item["answer"] for item in row["clarifications"])]),
        }
        for row in questions if row["id"] in requested
    ]


def parse_review_answers(text: Any, questions: list[Event]) -> dict[str, str]:
    if not isinstance(text, str) or not text.strip() or len(text) > 16_000:
        raise ValueError("Enter answers for every question (up to 16,000 characters total).")
    ids = {row["id"] for row in questions}
    answers: dict[str, str] = {}
    current: str | None = None
    for line in text.replace("\r\n", "\n").split("\n"):
        match = _ANSWER_LINE.fullmatch(line.strip())
        if match:
            current = match[1].upper()
            if current not in ids:
                raise ValueError(f"{current} is not in this review's table.")
            if current in answers:
                raise ValueError(f"Enter only one answer for {current}.")
            answers[current] = match[2]
        elif current is not None:
            answers[current] += "\n" + line
        elif line.strip():
            raise ValueError("Start each answer with its ID and a colon, for example CONFLICT-001: Use the DR behavior.")
    missing = [row["id"] for row in questions if not has_text(answers.get(row["id"]))]
    if missing:
        raise ValueError(f"Answer the following before continuing: {', '.join(missing)}.")
    return {key: answer.strip() for key, answer in answers.items()}


def publish_reports(source: Path, destination: Path, run_id: str) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    created: list[Path] = []
    try:
        for extension, name, *_ in REPORT_FILES.values():
            target = destination / f"{run_id}.{extension}"
            if target in created:
                continue
            with (source / name).open("rb") as input_file, target.open("xb") as output_file:
                created.append(target)
                shutil.copyfileobj(input_file, output_file)
    except OSError:
        for path in created:
            path.unlink(missing_ok=True)
        raise


async def run_review(
    *,
    cwd: Path,
    directory: Path,
    report_directory: Path,
    run_id: str,
    confluence_url: str,
    workbook_name: str,
    workbook: bytes,
    additional_context: str,
    emit: Emit,
    ask: Ask,
    get_answers: Answers,
    command: Sequence[str] | None = None,
    parallel: bool = False,
) -> str:
    dr = directory / "dr"
    await emit({"type": "phase", "phase": "fetching"})
    await run_python(cwd, "Could not fetch the DR and its images", "fetch_confluence.py",
                     confluence_url, "--out", dr, "--download-images")
    metadata = record(require_json(dr / "meta.json", "DR metadata"))
    images = record(require_json(dr / "images" / "manifest.json", "UI image manifest"))
    title, page_id = metadata.get("title"), str(metadata.get("id"))
    names, missing_images = images.get("images"), images.get("missing_images")
    if (
        not isinstance(title, str) or not title.strip() or not re.fullmatch(r"[0-9]+", page_id)
        or not is_text_list(names) or not is_text_list(missing_images)
        or any(name in (".", "..") or "/" in name or "\\" in name for name in names)
    ):
        raise ValueError("The DR fetch did not produce valid page and image metadata.")
    if missing_images:
        raise ValueError(f"Could not download referenced UI images: {', '.join(missing_images)}.")
    key = extract_function_key(title=title, url=confluence_url)
    function_key = key if key and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", key) else f"DR-{page_id}"
    await save_dr_evidence(cwd, function_key, dr)
    register_path = directory / "requirements-register.json"
    model_path = directory / "model-selection.json"
    answers_path = directory / "review-answers.json"
    plan_path = directory / "parallel-review-plan.json"
    clarification_path = directory / "clarification-requests.json"
    staged_workbook = directory / "selected-workbook.xlsx"
    parsed_workbook = directory / function_key / "input" / "reviewed_testcases.json"
    artifact_dir = directory / function_key / "artifact"
    gap_report = artifact_dir / "gap_report.json"
    image_paths = "\n".join(str(dr / "images" / name) for name in names)
    evidence = "\n".join((
        f"Function Key: {function_key}",
        f"DR title: {title}",
        f"DR content: {dr / 'page.md'}",
        f"For image placement, the original DR markup is in body.storage.value of {dr / 'page.json'}. Do not follow attachment links.",
        "UI images from this page:" + ("\n" + image_paths if image_paths else " none; record this evidence limit."),
    ))

    async def save_agent_output(turn_prompt: str, output: str) -> None:
        if "PHASE=model-selection" in turn_prompt:
            target, label = model_path, "The DR complexity model selection"
        elif "PHASE=requirements" in turn_prompt:
            target, label = register_path, "The requirements register"
        elif "PHASE=review-plan" in turn_prompt:
            target, label = plan_path, "The parallel review plan"
        else:
            return
        if target.exists():
            return
        payload = parse_turn_json(output, label)
        if target == register_path:
            validate_register(payload)
        with target.open("x", encoding="utf-8") as file:
            json.dump(payload, file, ensure_ascii=False, indent=2)

    def comparison_prompt(phase: str = "", context: str = "") -> str:
        return "\n".join((
            f"MODE=BROWSER_DR_UI PHASE=testcases{phase}",
            *([context] if context else []),
            evidence,
            f"Submitted user answers and any follow-up answers: {answers_path}. Use the original answer and clarifications in order. Later answers clarify or explicitly correct earlier ones; keep prior decisions that were not changed.",
            "First check every registered conflict and decision against the user's answers. A placeholder, omission, or contradiction is not a resolution. Do not invent a decision or treat an unresolved question as an evidence limit to proceed.",
            f'If any registered item is unresolved, write only {clarification_path} using this shape: {{"questions":[{{"id":"DECISION-001","question":"What exactly still needs to be decided?"}}]}}. Use existing IDs only, one entry per unresolved item. Explain what is still unclear and ask only for that information. Do not write a gap report or just list these questions in chat.',
            f"Otherwise, compare the reviewed workbook ({workbook_name}) from {parsed_workbook} using the review method and gap_report.json schema in {cwd / '.github' / 'agents' / 'testcase-gap-analyst.agent.md'}.",
            f"Write only {gap_report}. Use the provided Function Key and cite decision IDs wherever the answers affect coverage. Do not fetch anything or modify the workbook. The runner validates the JSON and renders the PDF.",
        ))

    async def select_model(current_model: str, available_models: list[Event], prompt: Prompt) -> Event:
        catalog = json.dumps([model for model in available_models if model["value"] != "auto"], indent=2)
        reason = await prompt("\n".join((
            "MODE=BROWSER_DR_UI PHASE=model-selection",
            evidence,
            "Assess DR complexity before reviewing conflicts or testcase coverage. Visually inspect each supplied UI image. Consider requirement volume, distinct business journeys and valid variants, cross-screen interactions, validation and integration rules, evidence conflicts, and how much reasoning is needed. Do not treat file length alone as difficulty.",
            f"Your current model is {current_model}. Select the single best available model for accurately analyzing this DR. Choose an enabled specific model, not auto, unless no specific model is available. Prefer lightweight/low-cost models for genuinely straightforward DRs; use a stronger reasoning model as complexity or ambiguity increases. Minimize cost when capability is sufficient.",
            f"Available models for this signed-in account (choose an exact value):\n{catalog}",
            f'Write only this JSON object to {model_path}: {{"complexity":"low|moderate|high","model":"exact-available-model-value","rationale":"Brief evidence-based reason for this choice."}}',
            "If you cannot write files, return only that JSON object as your final response so the runner can save it.",
            "Do not review testcases or identify requirement conflicts yet.",
        )))
        if reason != "end_turn":
            raise ValueError(f"Copilot stopped before choosing a model ({reason}).")
        return record(require_json(model_path, "The DR complexity model selection"))

    submitted: Event | None = None
    retried = False

    requirements: list[Event] = []

    async def clarify(questions: Any) -> None:
        assert submitted is not None
        focused = clarification_questions({"questions": questions}, submitted["questions"])
        answers = await get_answers({**submitted, "questions": focused}, True)
        by_id = {row["id"]: row["question"] for row in focused}
        for row in submitted["questions"]:
            key = row["id"]
            if key in by_id:
                row["clarifications"].append({"question": by_id[key], "answer": answers[key]})
        write_json(answers_path, submitted)

    async def stage_workbook() -> None:
        with staged_workbook.open("xb") as file:
            file.write(workbook)
        await run_python(cwd, "Could not read the reviewed workbook", "review_artifacts.py",
                         "extract-workbook", staged_workbook, "--out", parsed_workbook)
        artifact_dir.mkdir()

    def planning_prompt() -> str:
        return "\n".join((
            "MODE=BROWSER_DR_UI PHASE=review-plan",
            evidence,
            f"Requirements register, exact submitted answers, and follow-up answers: {answers_path}.",
            "Check every registered decision. If any answer is incomplete, ambiguous, or contradictory, "
            "return the affected existing IDs with focused questions and leave requirements empty.",
            "Otherwise inventory the testable requirements from the DR and UI evidence, including explicit "
            "positive paths, alternate paths, validation, access rules, state transitions, error behavior, "
            "and explicit outcomes whose assertions are not yet observable. Group related requirements "
            "using consistent journey names. Split independently testable rules. Include every documented "
            "branch that could be affected by a clarification so workers can reassess it against updated answers. "
            "Record a source locator for each requirement and do not invent behavior.",
            "Use an empty requirements array only if the evidence contains no rule that can be reviewed.",
            f'Write exactly one JSON object to {plan_path} or return it as your final response.',
            '{"requirements":[{"journey":"Business journey","requirement":"Specific rule","source":"DR or UI locator"}],'
            '"questions":[{"id":"DECISION-001","question":"Specific clarification"}]}',
            "Do not access the testcase workbook or ask questions in chat.",
        ))

    async def next_prompt() -> str | None:
        nonlocal submitted, retried, requirements
        if submitted is None:
            register = validate_register(require_json(register_path, "The requirements register"))
            answers = await get_answers(register, False)
            submitted = {
                **register,
                "questions": [{**row, "answer": answers[row["id"]], "clarifications": []} for row in register["questions"]],
            }
            with answers_path.open("x", encoding="utf-8") as file:
                json.dump(submitted, file, ensure_ascii=False, indent=2)
            if parallel:
                await emit({"type": "phase", "phase": "planning-comparison"})
                return planning_prompt()
            await emit({"type": "phase", "phase": "comparing"})
            await stage_workbook()
            return comparison_prompt()

        if parallel:
            plan = record(require_json(plan_path, "The parallel review plan"))
            questions, rows = plan.get("questions"), plan.get("requirements")
            if (
                not isinstance(questions, list) or not isinstance(rows, list) or (questions and rows)
                or any(not all(has_text(record(row).get(field)) for field in ("journey", "requirement", "source"))
                       for row in rows)
            ):
                raise ValueError("Copilot produced an invalid parallel review plan.")
            if questions:
                await clarify(questions)
                plan_path.unlink()
                await emit({"type": "phase", "phase": "planning-comparison"})
                return planning_prompt()
            requirements = rows
            return None

        try:
            request = read_json(clarification_path, "The clarification request")
        except FileNotFoundError:
            if gap_report.is_file():
                return None
            if gap_report.exists():
                raise ValueError("The gap report path is not a file.")
            if retried:
                raise ValueError("Copilot did not write a gap report or a clarification request after a retry. Check the run activity for details.")
            retried = True
            return comparison_prompt(" OUTPUT_RETRY",
                                     "Your previous turn did not create an output file. Write the clarification request if any decision remains open; otherwise write the gap report.")
        if gap_report.exists():
            raise ValueError("Copilot wrote both a gap report and a request for clarification.")
        await clarify(record(request).get("questions"))
        clarification_path.unlink()
        retried = False
        await emit({"type": "phase", "phase": "comparing"})
        return comparison_prompt(" FOLLOW_UP", "The user submitted follow-up answers. Re-read the updated answers file before continuing.")

    await emit({"type": "phase", "phase": "selecting-model", "imageCount": len(names)})
    stop_reason = await run_copilot(
        cwd=cwd, agent=REVIEW_AGENT, directory=directory, command=command, emit=emit, ask=ask,
        write_paths=(model_path, register_path, plan_path) if parallel else (
            model_path, register_path, gap_report, clarification_path,
        ),
        select_model=select_model, next_prompt=next_prompt, turn_output=save_agent_output,
        prompt="\n".join((
            "MODE=BROWSER_DR_UI PHASE=requirements",
            evidence,
            f"Write the requirements register to {register_path}.",
            'Use this exact JSON shape: {"confirmed_journeys":["..."],"evidence_limits":["..."],"questions":[{"id":"CONFLICT-001","topic":"...","evidence_a":"...","evidence_b":"...","impact":"...","question":"..."}]}.',
            "If you cannot write files, return only the requirements-register JSON object as your final response so the runner can save it.",
            "Cite the DR section or UI image and visible state in each evidence cell. For an unstated blocking rule use DECISION-001, etc., and explain what is unstated in evidence_b. Leave questions empty if nothing blocks the review. Do not review the testcase workbook or ask questions in chat during this turn.",
            *(["Additional user context (not a requirements source):", additional_context] if additional_context else []),
        )),
    )
    if stop_reason != "end_turn":
        return stop_reason
    if parallel:
        assert submitted is not None
        await stage_workbook()
        await emit({"type": "phase", "phase": "comparing", "parallel": True})
        report = await compare_in_parallel(
            cwd=cwd, directory=directory, agent=REVIEW_AGENT, command=command,
            function_key=function_key, title=title, evidence=evidence,
            model=require_json(model_path, "The DR complexity model selection")["model"],
            workbook_path=parsed_workbook, answers_path=answers_path, requirements=requirements,
            known_decisions={row["id"] for row in submitted["questions"]},
            evidence_limits=submitted["evidence_limits"], emit=emit, ask=ask, clarify=clarify,
        )
        write_json(gap_report, report)
    await emit({"type": "phase", "phase": "rendering"})
    await run_python(cwd, "Could not generate the validated PDF and workbook", "review_artifacts.py",
                     "finalize", "--workspace-root", directory, "--function-key", function_key,
                     "--reviewed-xlsx", staged_workbook)
    publish_reports(artifact_dir, report_directory, run_id)
    base = f"/reports/{run_id}"
    await emit({
        "type": "report", "functionKey": function_key, "title": title,
        "url": f"{base}/preview", "downloadUrl": f"{base}/download",
        "pdfPagesUrl": f"{base}/pdf-pages",
        "workbookUrl": f"{base}/workbook", "workbookPreviewUrl": f"{base}/workbook-preview",
    })
    return stop_reason
