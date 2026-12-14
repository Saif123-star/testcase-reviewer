"""Talk to the installed Copilot CLI over its line-delimited ACP transport."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any

Event = dict[str, Any]
Emit = Callable[[Event], Awaitable[None]]
Ask = Callable[[Event], Awaitable[Event]]
Prompt = Callable[[str], Awaitable[str]]
SelectModel = Callable[[str, list[Event], Prompt], Awaitable[Event]]
NextPrompt = Callable[[], Awaitable[str | None]]
TurnOutput = Callable[[str, str], Awaitable[None]]

PROCESS_FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
log = logging.getLogger(__name__)


def record(value: Any) -> Event:
    return value if isinstance(value, dict) else {}


def config_option(message: Event, field: str) -> Event:
    options = message.get("configOptions")
    if not isinstance(options, list):
        return {}
    return next((option for option in options if record(option).get("id") == field), {})


def model_catalog(option: Event) -> dict[str, Event]:
    models: dict[str, Event] = {}
    options = option.get("options")
    if not isinstance(options, list):
        return models
    for raw in options:
        item = record(raw)
        value = raw if isinstance(raw, str) else item.get("value")
        name = raw if isinstance(raw, str) else item.get("name")
        if (
            isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}", value)
            and isinstance(name, str)
            and (value == "auto" or record(item.get("_meta")).get("copilotEnablement") == "enabled")
        ):
            description = item.get("description")
            models.setdefault(value, {
                "value": value,
                "name": name,
                "description": description if isinstance(description, str) else "",
            })
    return models


def tool_flags(cwd: Path, write_paths: Sequence[Path] | None) -> list[str]:
    if write_paths is not None:
        return [
            "--available-tools", "view", "glob", "grep", *(("create", "edit") if write_paths else ()),
            "--no-ask-user", "--disable-builtin-mcps",
            "--deny-tool=read(.env*)", "--deny-tool=read(*.xlsx)",
            f"--deny-tool=read({cwd / 'specs' / '**'})",
            *(f"--allow-tool=write({path})" for path in write_paths),
        ]
    return [
        f"--allow-tool=shell(python {cwd / 'scripts' / 'review_artifacts.py'})",
        f"--allow-tool=shell(python {cwd / 'scripts' / 'requirements_workflow.py'})",
        f"--allow-tool=write({cwd / 'specs' / '**'})",
        f"--allow-tool=write({cwd / 'WCRM*' / 'artifact' / 'gap_report.json'})",
    ]


async def run_copilot(
    *,
    cwd: Path,
    agent: str,
    directory: Path,
    prompt: str,
    emit: Emit,
    ask: Ask,
    next_prompt: NextPrompt | None = None,
    write_paths: Sequence[Path] | None = None,
    select_model: SelectModel | None = None,
    model: str | None = None,
    turn_output: TurnOutput | None = None,
    command: Sequence[str] | None = None,
) -> str:
    if command is None:
        executable = shutil.which("copilot.exe" if os.name == "nt" else "copilot")
        if executable is None:
            raise RuntimeError("Copilot CLI not found. Install the standalone Copilot CLI and add it to PATH.")
        command = (executable,)
    try:
        process = await asyncio.create_subprocess_exec(
            *command, "--acp", "--agent", agent, "--add-dir", str(directory), *tool_flags(cwd, write_paths),
            cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            limit=8 * 1024 * 1024, creationflags=PROCESS_FLAGS,
        )
    except OSError as exc:
        raise RuntimeError(f"Could not start Copilot CLI: {exc}") from exc

    stdin, stdout, stderr = process.stdin, process.stdout, process.stderr
    assert stdin is not None and stdout is not None and stderr is not None
    loop = asyncio.get_running_loop()
    request_id = 0
    pending: asyncio.Future[Event] | None = None
    session_id: str | None = None
    turn_ended = False
    active_turn_output: list[str] | None = None
    tool_calls: dict[str, Event] = {}
    interactions: set[asyncio.Task[None]] = set()
    interaction_error: asyncio.Future[BaseException] = loop.create_future()

    async def send(message: Event) -> None:
        stdin.write((json.dumps({"jsonrpc": "2.0", **message}) + "\n").encode("utf-8"))
        try:
            await stdin.drain()
        except (BrokenPipeError, ConnectionResetError) as exc:
            raise RuntimeError("Could not send data to Copilot CLI.") from exc

    async def request(method: str, params: Event) -> Event:
        nonlocal pending, request_id
        request_id += 1
        reply = loop.create_future()
        pending = reply
        try:
            await send({"id": request_id, "method": method, "params": params})
            return await reply
        finally:
            pending = None
            reply.cancel()

    async def respond(rpc_id: Any, params: Event, *, permission: bool = False) -> None:
        answer = await ask(params)
        await send({"id": rpc_id, "result": {"outcome": answer} if permission else answer})

    def interaction_done(task: asyncio.Task[None]) -> None:
        interactions.discard(task)
        if not task.cancelled() and (error := task.exception()) and not interaction_error.done():
            interaction_error.set_result(error)

    def start_interaction(rpc_id: Any, params: Event, *, permission: bool = False) -> None:
        task = asyncio.create_task(respond(rpc_id, params, permission=permission))
        interactions.add(task)
        task.add_done_callback(interaction_done)

    async def receive() -> None:
        while raw := await stdout.readline():
            if not raw.strip():
                continue
            try:
                message = record(json.loads(raw))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise RuntimeError("Copilot CLI returned invalid ACP data.") from exc
            if message.get("jsonrpc") != "2.0":
                raise RuntimeError("Copilot CLI returned an invalid ACP message.")

            rpc_id = message.get("id")
            method = message.get("method")
            params = record(message.get("params"))
            if method == "session/update":
                if session_id is None or params.get("sessionId") != session_id:
                    continue
                update = record(params.get("update"))
                event = update.get("sessionUpdate")
                if event == "agent_message_chunk":
                    content = record(update.get("content"))
                    if content.get("type") == "text" and isinstance(content.get("text"), str):
                        if active_turn_output is not None:
                            active_turn_output.append(content["text"])
                        await emit({"type": "output", "text": content["text"]})
                elif event in ("tool_call", "tool_call_update") and isinstance(update.get("toolCallId"), str):
                    metadata = tool_calls.setdefault(update["toolCallId"], {})
                    metadata.update({
                        key: update[key] for key in ("title", "name", "kind", "rawInput")
                        if update.get(key) is not None
                    })
            elif method == "elicitation/create" and rpc_id is not None:
                if params.get("mode", "form") == "form" and params.get("sessionId", session_id) == session_id:
                    start_interaction(rpc_id, params)
                else:
                    await send({"id": rpc_id, "error": {"code": -32602, "message": "Only question forms for this session are supported."}})
            elif method == "session/request_permission" and rpc_id is not None:
                if session_id is None or params.get("sessionId") != session_id:
                    await send({"id": rpc_id, "result": {"outcome": {"outcome": "cancelled"}}})
                    continue
                call = record(params.get("toolCall"))
                call_id = call.get("toolCallId")
                previous = tool_calls.get(call_id, {}) if isinstance(call_id, str) else {}
                start_interaction(rpc_id, {
                    "type": "permission",
                    "message": "Copilot is requesting permission to run this operation.",
                    "options": params.get("options"),
                    "toolCall": {**previous, **call},
                }, permission=True)
            elif method and rpc_id is not None:
                await send({"id": rpc_id, "error": {"code": -32601, "message": "ACP client method is not supported."}})
            elif rpc_id == request_id and pending is not None and not pending.done():
                if "error" in message:
                    error = record(message["error"])
                    pending.set_exception(RuntimeError(error.get("message") or "Copilot CLI rejected the request."))
                else:
                    pending.set_result(record(message.get("result")))
        detail = f" (code {process.returncode})" if process.returncode is not None else ""
        raise RuntimeError(f"Copilot CLI closed before completing the request{detail}.")

    async def diagnostics() -> None:
        while chunk := await stderr.readline():
            await emit({"type": "diagnostic", "text": chunk.decode("utf-8", errors="replace")})

    async def initialize() -> Event:
        nonlocal session_id
        initialized = await request("initialize", {
            "protocolVersion": 1,
            "clientInfo": {"name": "Testcase Reviewer"},
            "clientCapabilities": {"elicitation": {"form": {}}},
        })
        if initialized.get("protocolVersion") != 1:
            raise RuntimeError("This Copilot CLI does not support ACP version 1.")
        session = await request("session/new", {"cwd": str(cwd), "mcpServers": []})
        new_id = session.get("sessionId")
        if not isinstance(new_id, str) or not new_id or config_option(session, "agent").get("currentValue") != agent:
            raise RuntimeError(f'Copilot CLI could not start the "{agent}" custom agent. Check the CLI version and agent configuration.')
        session_id = new_id
        return session

    async def prompt_turn(text: str) -> str:
        nonlocal active_turn_output, turn_ended
        turn_ended = False
        active_turn_output = []
        try:
            result = await request("session/prompt", {
                "sessionId": session_id, "prompt": [{"type": "text", "text": text}],
            })
            output = "".join(active_turn_output)
        finally:
            active_turn_output = None
        stop_reason = result.get("stopReason")
        if not isinstance(stop_reason, str):
            raise RuntimeError("Copilot CLI did not report how the turn ended.")
        turn_ended = True
        if turn_output is not None:
            await turn_output(text, output)
        return stop_reason

    async def dialogue() -> str:
        try:
            session = await asyncio.wait_for(initialize(), 30)
        except asyncio.TimeoutError as exc:
            raise RuntimeError("Copilot CLI did not initialize within 30 seconds.") from exc
        if select_model is not None or model is not None:
            model_option = config_option(session, "model")
            models = model_catalog(model_option)
            current = model_option.get("currentValue")
            chosen = model
            if select_model is not None:
                if not isinstance(current, str) or current not in models:
                    raise RuntimeError("Copilot did not provide an available model catalog for this session.")
                selected = record(await select_model(current, list(models.values()), prompt_turn))
                chosen = selected.get("model")
                complexity = selected.get("complexity")
                rationale = selected.get("rationale")
                if complexity not in ("low", "moderate", "high") or not isinstance(rationale, str) or not rationale.strip():
                    raise RuntimeError("The DR complexity assessment did not provide a valid model-selection rationale.")
            if not isinstance(chosen, str) or chosen not in models:
                raise RuntimeError("The model selected for this DR is unavailable in this Copilot session.")
            if current != chosen or select_model is not None:
                updated = await request("session/set_config_option", {
                    "sessionId": session_id, "configId": "model", "value": chosen,
                })
                if config_option(updated, "model").get("currentValue") != chosen:
                    raise RuntimeError("Copilot did not apply the model selected for this DR.")
            if select_model is not None:
                await emit({
                    "type": "model", "name": models[chosen]["name"], "model": chosen,
                    "complexity": complexity, "rationale": rationale.strip(),
                })
                await emit({"type": "phase", "phase": "reviewing"})

        stop_reason = await prompt_turn(prompt)
        while stop_reason == "end_turn" and next_prompt is not None:
            follow_up = await next_prompt()
            if follow_up is None:
                break
            stop_reason = await prompt_turn(follow_up)
        return stop_reason

    reader = asyncio.create_task(receive())
    messages = asyncio.create_task(diagnostics())
    workflow = asyncio.create_task(dialogue())
    try:
        done, _ = await asyncio.wait((reader, workflow, interaction_error), return_when=asyncio.FIRST_COMPLETED)
        if interaction_error in done:
            raise interaction_error.result()
        if reader in done:
            reader.result()
        return workflow.result()
    finally:
        tasks = [reader, messages, workflow, *interactions]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        interaction_error.cancel()
        if session_id and not turn_ended and process.returncode is None and not stdin.is_closing():
            try:
                await asyncio.wait_for(send({"method": "session/cancel", "params": {"sessionId": session_id}}), 1)
            except (RuntimeError, asyncio.TimeoutError):
                log.debug("Copilot CLI did not accept the cancellation notification.", exc_info=True)
        stdin.close()
        drain = asyncio.create_task(process.communicate())
        try:
            await asyncio.wait_for(asyncio.shield(drain), 3)
        except asyncio.TimeoutError:
            if process.returncode is None:
                process.kill()
            await drain
