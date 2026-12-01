const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

async function runCopilot({ cwd, agent, directory, prompt, signal, emit, ask, nextPrompt, writePaths, selectModel }) {
    const toolFlags = writePaths ? [
        "--available-tools", "view", "glob", "grep", "create", "edit",
        "--no-ask-user",
        "--disable-builtin-mcps",
        "--deny-tool=read(.env*)",
        "--deny-tool=read(*.xlsx)",
        `--deny-tool=read(${join(cwd, "specs", "**")})`,
        ...writePaths.map(file => `--allow-tool=write(${file})`)
    ] : [
        "--allow-tool=shell(npm run)",
        `--allow-tool=shell(python ${join(cwd, "scripts", "review_artifacts.py")})`,
        `--allow-tool=write(${join(cwd, "specs", "**")})`,
        `--allow-tool=write(${join(cwd, "WCRM*", "artifact", "gap_report.json")})`
    ];
    const child = spawn("copilot", [
        "--acp",
        "--agent", agent,
        "--add-dir", directory,
        ...toolFlags
    ], { cwd, windowsHide: true });

    const disconnected = new AbortController();
    let requestId = 0;
    let pending;
    let failure;
    let sessionId;
    let turnEnded = false;
    let closing = false;
    const toolCalls = new Map();

    function fail(error) {
        failure ??= error;
        if (pending) {
            pending.reject(failure);
            pending = undefined;
        }
        disconnected.abort(failure);
    }

    const closed = new Promise(resolve => {
        child.once("close", (code, exitSignal) => {
            if (!closing) {
                fail(new Error(`Copilot CLI exited before completing the request (${exitSignal || `code ${code}`}).`));
            }
            resolve();
        });
    });
    child.once("error", error => fail(new Error(`Could not start Copilot CLI: ${error.message}`)));
    child.stdin.on("error", error => {
        if (!closing) fail(new Error(`Could not send data to Copilot CLI: ${error.message}`));
    });
    child.stderr.setEncoding("utf8").on("data", text => emit({ type: "diagnostic", text }));

    function send(message) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    }

    function request(method, params) {
        if (failure) return Promise.reject(failure);
        const id = ++requestId;
        return new Promise((resolve, reject) => {
            pending = { id, resolve, reject };
            send({ id, method, params });
        });
    }

    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
        if (closing || !line.trim()) return;

        let message;
        try {
            message = JSON.parse(line);
        } catch {
            fail(new Error("Copilot CLI returned invalid ACP data."));
            return;
        }
        if (message?.jsonrpc !== "2.0") {
            fail(new Error("Copilot CLI returned an invalid ACP message."));
            return;
        }

        const { id, method, params } = message;
        if (method === "session/update") {
            const update = params?.update;
            if (params?.sessionId === sessionId) {
                if (update?.sessionUpdate === "agent_message_chunk" &&
                    update.content?.type === "text" && typeof update.content.text === "string") {
                    emit({ type: "output", text: update.content.text });
                } else if ((update?.sessionUpdate === "tool_call" || update?.sessionUpdate === "tool_call_update") &&
                    typeof update.toolCallId === "string") {
                    const existing = toolCalls.get(update.toolCallId) || {};
                    toolCalls.set(update.toolCallId, {
                        ...existing,
                        title: update.title ?? existing.title,
                        name: update.name ?? existing.name,
                        kind: update.kind ?? existing.kind,
                        rawInput: update.rawInput ?? existing.rawInput
                    });
                }
            }
        } else if (method === "elicitation/create" && id != null) {
            if ((params?.mode ?? "form") !== "form") {
                send({ id, error: { code: -32602, message: "Only question forms are supported." } });
                return;
            }
            ask(params).then(result => {
                if (!closing && !failure) send({ id, result });
            }, fail);
        } else if (method === "session/request_permission" && id != null) {
            if (params?.sessionId !== sessionId) {
                send({ id, result: { outcome: { outcome: "cancelled" } } });
                return;
            }
            const toolCallId = params?.toolCall?.toolCallId;
            const toolCall = typeof toolCallId === "string" ? toolCalls.get(toolCallId) : undefined;
            ask({
                type: "permission",
                message: "Copilot is requesting permission to run this operation.",
                options: params?.options,
                toolCall: { ...(toolCall || {}), ...params.toolCall, toolCallId }
            }).then(result => {
                if (!closing && !failure) send({ id, result: { outcome: result } });
            }, fail);
        } else if (method && id != null) {
            send({ id, error: { code: -32601, message: "ACP client method is not supported." } });
        } else if (pending && id === pending.id) {
            const { resolve, reject } = pending;
            pending = undefined;
            if (message.error) {
                reject(new Error(message.error.message || "Copilot CLI rejected the request."));
            } else {
                resolve(message.result);
            }
        }
    });
    const cancel = () => fail(new Error("Run cancelled."));
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    const startupTimer = setTimeout(() => fail(new Error("Copilot CLI did not initialize within 30 seconds.")), 30_000);

    try {
        const initialized = await request("initialize", {
            protocolVersion: 1,
            clientInfo: { name: "Testcase Reviewer" },
            clientCapabilities: { elicitation: { form: {} } }
        });
        if (initialized?.protocolVersion !== 1) {
            throw new Error("This Copilot CLI does not support ACP version 1.");
        }
        const session = await request("session/new", { cwd, mcpServers: [] });
        sessionId = session?.sessionId;
        if (!sessionId || !session.configOptions?.some(option => option.id === "agent" && option.currentValue === agent)) {
            throw new Error(`Copilot CLI could not start the "${agent}" custom agent. Check your CLI version and agent configuration.`);
        }
        clearTimeout(startupTimer);

        async function promptTurn(text) {
            turnEnded = false;
            const result = await request("session/prompt", {
                sessionId,
                prompt: [{ type: "text", text }]
            });
            if (typeof result?.stopReason !== "string") {
                throw new Error("Copilot CLI did not report how the turn ended.");
            }
            turnEnded = true;
            return result.stopReason;
        }

        if (selectModel) {
            const modelOption = session.configOptions?.find(option => option.id === "model");
            const uniqueOptions = new Map();
            for (const option of modelOption?.options ?? []) {
                const value = typeof option === "string" ? option : option?.value;
                const name = typeof option === "string" ? option : option?.name;
                if (typeof value === "string" &&
                    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value) &&
                    typeof name === "string" &&
                    (value === "auto" || option?._meta?.copilotEnablement === "enabled")) {
                    if (!uniqueOptions.has(value)) uniqueOptions.set(value, {
                        value,
                        name,
                        description: typeof option.description === "string" ? option.description : ""
                    });
                }
            }
            if (!uniqueOptions.size || !uniqueOptions.has(modelOption.currentValue)) {
                throw new Error("Copilot did not provide an available model catalog for this session.");
            }

            const availableModels = [...uniqueOptions.values()];
            const selected = await selectModel({
                currentModel: modelOption.currentValue,
                availableModels,
                prompt: promptTurn
            });
            if (!selected || !availableModels.some(option => option.value === selected.model)) {
                throw new Error("The DR complexity assessment selected a model unavailable in this Copilot session.");
            }
            if (!["low", "moderate", "high"].includes(selected.complexity) ||
                typeof selected.rationale !== "string" || !selected.rationale.trim()) {
                throw new Error("The DR complexity assessment did not provide a valid model-selection rationale.");
            }

            const updated = await request("session/set_config_option", {
                sessionId,
                configId: "model",
                value: selected.model
            });
            const applied = updated?.configOptions?.find(option => option.id === "model")?.currentValue;
            if (applied !== selected.model) {
                throw new Error("Copilot did not apply the model selected for this DR.");
            }
            emit({
                type: "model",
                name: availableModels.find(option => option.value === selected.model).name,
                model: selected.model,
                complexity: selected.complexity,
                rationale: selected.rationale.trim()
            });
            emit({ type: "phase", phase: "reviewing" });
        }

        let stopReason = await promptTurn(prompt);
        const nextSignal = AbortSignal.any([signal, disconnected.signal]);
        while (stopReason === "end_turn" && nextPrompt) {
            nextSignal.throwIfAborted();
            const followUp = await nextPrompt(nextSignal);
            nextSignal.throwIfAborted();
            if (followUp === undefined) break;
            stopReason = await promptTurn(followUp);
        }
        return stopReason;
    } finally {
        closing = true;
        clearTimeout(startupTimer);
        signal.removeEventListener("abort", cancel);
        if (sessionId && !turnEnded && child.stdin.writable) {
            send({ method: "session/cancel", params: { sessionId } });
        }
        child.stdin.end();
        const killTimer = setTimeout(() => child.kill(), 3_000);
        await closed;
        clearTimeout(killTimer);
        lines.close();
    }
}

module.exports = { runCopilot };
