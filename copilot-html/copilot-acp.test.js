const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { mock, test } = require("node:test");
const { PassThrough } = require("node:stream");

let permissionResponse;
let permissionPrompt;
let requestFromWrongSession = false;
const spawn = mock.method(childProcess, "spawn", () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => child.stdin.end();

    const sessionId = "permission-test-session";
    let promptId;
    const send = message => child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const finish = () => send({ id: promptId, result: { stopReason: "end_turn" } });
    const input = child.stdin;
    let buffer = "";
    input.on("data", chunk => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
            if (!line) continue;
            const { id, method, params, result } = JSON.parse(line);
            switch (method) {
                case "initialize":
                    send({ id, result: { protocolVersion: 1 } });
                    break;
                case "session/new":
                    send({ id, result: {
                        sessionId,
                        configOptions: [{ id: "agent", currentValue: "Permission Probe" }]
                    } });
                    break;
                case "session/prompt":
                    promptId = id;
                    send({
                        method: "session/update",
                        params: { sessionId, update: {
                            sessionUpdate: "tool_call",
                            toolCallId: "permission-tool-call",
                            title: "Run the reviewed-workbook staging command",
                            name: "shell",
                            kind: "execute",
                            rawInput: "npm run feature:fetch -- --url <page-url>"
                        } }
                    });
                    send({
                        id: "permission-request",
                        method: "session/request_permission",
                        params: {
                            sessionId: requestFromWrongSession ? "different-session" : sessionId,
                            toolCall: { toolCallId: "permission-tool-call" },
                            options: [
                                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                                { optionId: "reject-once", name: "Reject", kind: "reject_once" }
                            ]
                        }
                    });
                    break;
                case "session/cancel":
                    break;
                default:
                    if (id === "permission-request") {
                        permissionResponse = result;
                        finish();
                    }
            }
        }
    });
    input.once("end", () => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0);
    });
    return child;
});
const { runCopilot } = require("./copilot-acp");
spawn.mock.restore();

test("forwards ACP permission details and returns the selected option to Copilot", async () => {
    permissionResponse = undefined;
    permissionPrompt = undefined;
    requestFromWrongSession = false;
    const emitted = [];
    const result = await runCopilot({
        cwd: "D:\\testcase-reviewer",
        agent: "Permission Probe",
        directory: "C:\\Temp\\selected-workbook",
        prompt: "Run the selected workflow.",
        signal: AbortSignal.timeout(10_000),
        emit: event => emitted.push(event),
        ask: async params => {
            permissionPrompt = params;
            return { outcome: "selected", optionId: "allow-once" };
        }
    });

    assert.equal(result, "end_turn");
    assert.deepEqual(permissionResponse, { outcome: { outcome: "selected", optionId: "allow-once" } });
    assert.equal(permissionPrompt.type, "permission");
    assert.equal(permissionPrompt.toolCall.title, "Run the reviewed-workbook staging command");
    assert.equal(permissionPrompt.toolCall.name, "shell");
    assert.equal(permissionPrompt.toolCall.kind, "execute");
    assert.match(permissionPrompt.toolCall.rawInput, /feature:fetch/);
    assert.deepEqual(permissionPrompt.options.map(option => option.optionId), ["allow-once", "reject-once"]);
    assert.equal(emitted.some(event => event.text?.includes("permission request was not allowed")), false);
});

test("cancels a permission request that targets another ACP session", async () => {
    permissionResponse = undefined;
    permissionPrompt = undefined;
    requestFromWrongSession = true;
    try {
        const result = await runCopilot({
            cwd: "D:\\testcase-reviewer",
            agent: "Permission Probe",
            directory: "C:\\Temp\\selected-workbook",
            prompt: "Run the selected workflow.",
            signal: AbortSignal.timeout(10_000),
            emit() {},
            ask: async params => {
                permissionPrompt = params;
                return { outcome: "selected", optionId: "allow-once" };
            }
        });

        assert.equal(result, "end_turn");
        assert.equal(permissionPrompt, undefined);
        assert.deepEqual(permissionResponse, { outcome: { outcome: "cancelled" } });
    } finally {
        requestFromWrongSession = false;
    }
});
