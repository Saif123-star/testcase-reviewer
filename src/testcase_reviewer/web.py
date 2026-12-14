"""Loopback HTTP server for the local testcase review UI."""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import math
import os
import re
import tempfile
from collections.abc import Awaitable, Callable, Sequence
from contextlib import closing
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path, PurePosixPath
from threading import Lock
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

import pypdfium2
from aiohttp import web

from .copilot_acp import Emit, Event, record, run_copilot
from .review import REPORT_FILES, REVIEW_AGENT, parse_review_answers, remove_staging, run_review
from .review_artifacts import PROJECT_ROOT

MAX_WORKBOOK_BYTES = 10 * 1024 * 1024
MAX_REQUEST_BYTES = 14 * 1024 * 1024
MAX_BATCH_REVIEWS = 3
RUN_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
LOCAL_HOST = re.compile(r"(?:127\.0\.0\.1|localhost)(?::[0-9]+)?", re.IGNORECASE)
_PDF_LOCK = Lock()
log = logging.getLogger(__name__)


@dataclass
class Interaction:
    kind: str
    details: Any
    answer: asyncio.Future[Event]


@dataclass
class Run:
    batch_id: str | None = None
    id: str = field(default_factory=lambda: str(uuid4()))
    questions: dict[str, Interaction] = field(default_factory=dict)

    async def wait_for_answer(self, emit: Emit, kind: str, details: Any, event: Event) -> Event:
        question_id = str(uuid4())
        answer: asyncio.Future[Event] = asyncio.get_running_loop().create_future()
        self.questions[question_id] = Interaction(kind, details, answer)
        try:
            await emit({**event, ("interactionId" if kind == "permission" else "questionId"): question_id})
            return await answer
        finally:
            self.questions.pop(question_id, None)


def custom_agents(project_root: Path) -> list[dict[str, str]]:
    def value(frontmatter: str, key: str) -> str:
        match = re.search(rf"^{key}:[ \t]*(.*)$", frontmatter, flags=re.MULTILINE)
        text = match[1].strip() if match else ""
        if quoted := re.fullmatch(r"""(['"])(.*)\1""", text):
            return quoted[2]
        return text

    agents = []
    for path in sorted((project_root / ".github" / "agents").glob("*.agent.md")):
        if match := re.match(r"\A---\n(.*?)\n---(?:\n|$)", path.read_text(encoding="utf-8-sig"), flags=re.DOTALL):
            frontmatter = match[1]
            if name := value(frontmatter, "name"):
                agents.append({
                    "name": name, "description": value(frontmatter, "description"),
                    "argumentHint": value(frontmatter, "argument-hint"),
                })
    return agents


def parse_confluence_url(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Confluence URL is required.")
    value = value.strip()
    try:
        parts = urlsplit(value)
        if not parts.hostname or parts.port == 0 or re.search(r"[\s\\]", parts.netloc):
            raise ValueError
    except ValueError as exc:
        raise ValueError("Enter a valid Confluence URL.") from exc
    if parts.scheme != "https" or parts.username is not None or parts.password is not None:
        raise ValueError("Use an HTTPS Confluence URL without embedded credentials.")
    return value


def parse_upload(value: Any) -> tuple[str, bytes]:
    workbook = record(value)
    name = workbook.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("Choose an .xlsx workbook.")
    filename = PurePosixPath(name.replace("\\", "/")).name
    if not filename.lower().endswith(".xlsx"):
        raise ValueError("The selected file must have an .xlsx extension.")
    encoded = workbook.get("base64")
    if not isinstance(encoded, str) or not encoded or len(encoded) > MAX_REQUEST_BYTES:
        raise ValueError("The workbook is missing or exceeds the 10 MiB upload limit.")
    try:
        contents = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("The workbook upload is not valid base64 data.") from exc
    if base64.b64encode(contents).decode("ascii") != encoded:
        raise ValueError("The workbook upload is not valid base64 data.")
    if len(contents) > MAX_WORKBOOK_BYTES:
        raise ValueError("The workbook exceeds the 10 MiB upload limit.")
    if not contents.startswith(b"PK\x03\x04"):
        raise ValueError("The selected file does not appear to be an .xlsx workbook.")
    return filename, contents


def create_prompt(agent: str, url: str, workbook_path: Path, workbook_name: str, context: str) -> str:
    return "\n".join((
        f"URL={url}", f"WORKBOOK={workbook_path}", f"Confluence URL: {url}",
        f"User-selected workbook: {workbook_name}", f"Explicit local workbook path: {workbook_path}",
        "Use this exact local workbook; do not substitute another workbook or overwrite the project input folder.",
        f"Follow the {agent} instructions. If additional staged inputs are required but not provided, report that blocker instead of guessing.",
        "This browser can answer structured ask_user forms. Use ask_user for blocking questions, including any unresolved questions returned by a worker. Wait for the user's exact answers and resume the workflow in this run. A skipped or unanswered question is not approval.",
        *(["", "Additional user instructions:", context] if context else []),
    ))


def string_answer(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip()) and len(value) <= 8_000


def numeric_answer(value: Any) -> bool:
    return type(value) is int or (type(value) is float and math.isfinite(value))


ANSWER_TYPES = {
    "string": string_answer,
    "boolean": lambda value: isinstance(value, bool),
    "number": numeric_answer,
    "integer": lambda value: numeric_answer(value) and abs(value) <= 2**53 - 1 and int(value) == value,
    "array": lambda value: isinstance(value, list) and len(value) <= 100 and all(map(string_answer, value)),
}
PERMISSION_KINDS = ("allow_once", "allow_always", "reject_once", "reject_always")


async def ask_for_interaction(run: Run, emit: Emit, params: Event) -> Event:
    if params.get("type") == "permission":
        options = params.get("options")
        tool_call = params.get("toolCall")
        if not isinstance(options, list) or not 1 <= len(options) <= 10 or not isinstance(tool_call, dict) or any(
            not isinstance(option, dict) or not isinstance(option.get("optionId"), str)
            or not isinstance(option.get("name"), str) or option.get("kind") not in PERMISSION_KINDS
            for option in options
        ):
            raise ValueError("Copilot requested an unsupported permission decision.")
        return await run.wait_for_answer(emit, "permission", options, {
            "type": "permission", "message": params.get("message"), "options": options, "toolCall": tool_call,
        })

    schema = record(params.get("requestedSchema"))
    properties = schema.get("properties")
    if (
        not isinstance(params.get("message"), str) or schema.get("type") != "object" or not isinstance(properties, dict)
        or any(record(item).get("type") not in tuple(ANSWER_TYPES) for item in properties.values())
        or ("required" in schema and (
            not isinstance(schema["required"], list)
            or any(not isinstance(name, str) or name not in properties for name in schema["required"])
        ))
    ):
        raise ValueError("Copilot requested an unsupported question form.")
    return await run.wait_for_answer(emit, "question", schema, {
        "type": "question", "message": params["message"], "schema": schema,
    })


def answer_interaction(interaction: Interaction, body: Event) -> Event:
    action, content = body.get("action"), body.get("content")
    if interaction.kind == "permission":
        option_id = body.get("optionId")
        if action != "permission" or not any(option["optionId"] == option_id for option in interaction.details):
            raise ValueError("Choose one of the listed permission options.")
        return {"outcome": "selected", "optionId": option_id}
    if interaction.kind == "review":
        if action != "accept":
            raise ValueError("Submit all answers to continue, or cancel the run.")
        return parse_review_answers(record(content).get("answers"), interaction.details)
    if action == "decline":
        return {"action": "decline"}
    schema = interaction.details
    fields = schema["properties"]
    if action != "accept" or not isinstance(content, dict) or not (
        all(name in content for name in schema.get("required", fields))
        and all(name in fields and ANSWER_TYPES[fields[name]["type"]](value) for name, value in content.items())
    ):
        raise ValueError("Fill in the requested answers before continuing.")
    return {"action": "accept", "content": content}


def pdf_preview(path: Path, page_number: int | None) -> int | bytes | None:
    # PDFium calls from concurrent requests must not overlap.
    with _PDF_LOCK, closing(pypdfium2.PdfDocument(str(path))) as document:
        if page_number is None:
            return len(document)
        if not 1 <= page_number <= len(document):
            return None
        with closing(document.get_page(page_number - 1)) as page:
            scale = min(2, 1600 / max(page.get_size()))
            with closing(page.render(scale=scale)) as bitmap, BytesIO() as data:
                bitmap.to_pil().save(data, format="PNG")
                return data.getvalue()


def error_response(status: int, message: str) -> web.Response:
    return web.json_response({"error": message}, status=status)


@web.middleware
async def local_requests(
    request: web.Request, handler: Callable[[web.Request], Awaitable[web.StreamResponse]],
) -> web.StreamResponse:
    origin = request.headers.get("Origin")
    host = request.headers.get("Host", "")
    if not LOCAL_HOST.fullmatch(host) or (origin and origin != f"{request.scheme}://{host}"):
        return error_response(403, "Requests must come from this local page.")
    return await handler(request)


async def json_body(request: web.Request) -> Event | web.Response:
    try:
        if request.content_type == "application/json":
            body = await request.json()
            if isinstance(body, dict):
                return body
    except web.HTTPRequestEntityTooLarge:
        return error_response(413, "Request is too large.")
    except (ValueError, LookupError):
        return error_response(400, "Request body must be a JSON object.")
    return error_response(400, "Request body must be a JSON object.")


def create_app(
    project_root: Path = PROJECT_ROOT, command: Sequence[str] | None = None, *, parallel: bool = False,
) -> web.Application:
    project_root = project_root.resolve()
    reports = project_root / "reports"
    active: dict[str, Run] = {}

    async def index(_request: web.Request) -> web.StreamResponse:
        return web.FileResponse(project_root / "copilot-html" / "index.html")

    async def agents(_request: web.Request) -> web.Response:
        try:
            options = custom_agents(project_root)
        except (OSError, UnicodeDecodeError) as exc:
            return error_response(500, f"Could not read custom agents: {exc}")
        if not options:
            return error_response(500, f"No custom agents found in {project_root / '.github' / 'agents'}.")
        return web.json_response({"agents": options, "imageOnlyReview": True, "maxBatchReviews": MAX_BATCH_REVIEWS})

    async def ask(request: web.Request) -> web.StreamResponse:
        body = await json_body(request)
        if isinstance(body, web.Response):
            return body
        agent = body.get("agentName")
        batch_id = body.get("batchId")
        if batch_id is not None and (
            not isinstance(batch_id, str) or RUN_ID.fullmatch(batch_id) is None or agent != REVIEW_AGENT
        ):
            return error_response(400, "Batch inputs must use the Review Testcase Gaps workflow and a valid batch ID.")
        if active and (batch_id is None or any(run.batch_id != batch_id for run in active.values())):
            return error_response(409, "A Copilot review is already in progress.")
        if len(active) >= MAX_BATCH_REVIEWS:
            return error_response(409, f"A batch can run up to {MAX_BATCH_REVIEWS} reviews at a time.")
        if not isinstance(agent, str):
            return error_response(400, "Select a custom agent.")
        try:
            available = custom_agents(project_root)
        except (OSError, UnicodeDecodeError) as exc:
            return error_response(500, f"Could not read custom agents: {exc}")
        if not any(item["name"] == agent for item in available):
            return error_response(400, "The selected custom agent is not available.")
        try:
            url = parse_confluence_url(body.get("confluenceUrl"))
            workbook_name, workbook = parse_upload(body.get("workbook"))
        except ValueError as exc:
            return error_response(400, str(exc))
        context = body.get("additionalContext", "")
        if not isinstance(context, str) or len(context) > 8_000:
            return error_response(400, "Additional context must be 8,000 characters or fewer.")
        try:
            directory = Path(tempfile.mkdtemp(prefix="copilot-html-"))
        except OSError as exc:
            return error_response(500, f"Could not stage the uploaded workbook: {exc}")

        run = Run(batch_id=batch_id)
        active[run.id] = run
        stream = web.StreamResponse(headers={"Content-Type": "application/x-ndjson", "Cache-Control": "no-store"})

        async def emit(event: Event) -> None:
            await stream.write((json.dumps(event) + "\n").encode("utf-8"))

        async def ask_copilot(params: Event) -> Event:
            return await ask_for_interaction(run, emit, params)

        async def review_answers(register: Event, follow_up: bool) -> dict[str, str]:
            event = {"type": "review", "register": register, "followUp": follow_up}
            questions = register["questions"]
            if not questions:
                await emit(event)
                return {}
            return await run.wait_for_answer(emit, "review", questions, event)

        try:
            await stream.prepare(request)
            await emit({"type": "start", "runId": run.id})
            if agent == REVIEW_AGENT:
                reason = await run_review(
                    cwd=project_root, directory=directory, report_directory=reports, run_id=run.id,
                    confluence_url=url, workbook_name=workbook_name, workbook=workbook,
                    additional_context=context.strip(), emit=emit, ask=ask_copilot, get_answers=review_answers,
                    command=command, parallel=parallel and batch_id is None,
                )
            else:
                workbook_path = directory / "selected-workbook.xlsx"
                with workbook_path.open("xb") as file:
                    file.write(workbook)
                reason = await run_copilot(
                    cwd=project_root, agent=agent, directory=directory, emit=emit, ask=ask_copilot,
                    prompt=create_prompt(agent, url, workbook_path, workbook_name, context.strip()), command=command,
                )
            result = {"type": "done", "stopReason": reason}
        except ConnectionResetError:
            return stream
        except (OSError, RuntimeError, ValueError) as exc:
            if not stream.prepared:
                return error_response(500, str(exc))
            result = {"type": "error", "message": str(exc)}
        finally:
            try:
                for interaction in run.questions.values():
                    interaction.answer.cancel()
                run.questions.clear()
                await remove_staging(directory)
            except OSError as exc:
                log.error("Could not remove temporary upload: %s", exc)
                if stream.prepared and request.transport is not None:
                    await emit({"type": "diagnostic", "text": f"Could not remove temporary upload: {exc}\n"})
            finally:
                active.pop(run.id, None)
        await emit(result)
        await stream.write_eof()
        return stream

    async def answer(request: web.Request) -> web.Response:
        body = await json_body(request)
        if isinstance(body, web.Response):
            return body
        run_id = body.get("runId")
        run = active.get(run_id) if isinstance(run_id, str) else None
        question_id = body.get("questionId") or body.get("interactionId")
        if run is None or not isinstance(question_id, str):
            return error_response(409, "This question is no longer waiting for an answer.")
        interaction = run.questions.get(question_id)
        if interaction is None or interaction.answer.done():
            return error_response(409, "This question is no longer waiting for an answer.")
        try:
            result = answer_interaction(interaction, body)
        except ValueError as exc:
            return error_response(400, str(exc))
        interaction.answer.set_result(result)
        return web.Response(status=204)

    def report_path(run_id: str, extension: str) -> Path | None:
        if not RUN_ID.fullmatch(run_id):
            return None
        path = reports / f"{run_id}.{extension}"
        return path if path.is_file() and not path.is_symlink() else None

    def report_headers() -> dict[str, str]:
        return {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN"}

    async def report(request: web.Request) -> web.StreamResponse:
        mode = request.match_info["mode"]
        if mode not in REPORT_FILES:
            return error_response(404, "Review report not found.")
        extension, _, filename, content_type, attachment = REPORT_FILES[mode]
        path = report_path(request.match_info["run_id"], extension)
        if path is None:
            return error_response(404, "Review report not found.")
        disposition = "attachment" if attachment else "inline"
        return web.FileResponse(path, headers={
            **report_headers(), "Content-Disposition": f'{disposition}; filename="{filename}"',
            "Content-Type": content_type,
        })

    async def pdf(request: web.Request) -> web.Response:
        path = report_path(request.match_info["run_id"], "pdf")
        if path is None:
            return error_response(404, "Review report not found.")
        page = request.match_info.get("page")
        try:
            page_number = int(page) if page is not None else None
            rendered = await asyncio.to_thread(pdf_preview, path, page_number)
        except (OSError, ValueError, pypdfium2.PdfiumError) as exc:
            log.error("Could not render report preview: %s", exc)
            return error_response(500, "Could not render the PDF preview.")
        if rendered is None:
            return error_response(404, "PDF page not found.")
        if isinstance(rendered, int):
            return web.json_response({"pageCount": rendered}, headers=report_headers())
        return web.Response(body=rendered, content_type="image/png", headers=report_headers())

    app = web.Application(client_max_size=MAX_REQUEST_BYTES, middlewares=[local_requests])
    app.add_routes([
        web.get("/", index), web.get("/index.html", index), web.get("/agents", agents),
        web.post("/ask", ask), web.post("/ask/answer", answer),
        web.get("/reports/{run_id}/pdf-pages", pdf),
        web.get(r"/reports/{run_id}/pdf-pages/{page:[0-9]{1,6}}", pdf),
        web.get("/reports/{run_id}/{mode}", report),
    ])
    return app


def main() -> None:
    port = os.getenv("PORT", "3000")
    if not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise SystemExit("PORT must be an integer from 1 to 65535.")
    workers = os.environ.get("REVIEW_WORKERS", "1")
    if workers not in {"1", "3"}:
        raise SystemExit("REVIEW_WORKERS must be 1 or 3.")
    web.run_app(create_app(parallel=workers == "3"), host="127.0.0.1", port=int(port), handler_cancellation=True)


if __name__ == "__main__":
    main()
