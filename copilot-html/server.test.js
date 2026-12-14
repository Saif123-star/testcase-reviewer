const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { EventEmitter, once } = require("node:events");
const { existsSync, mkdirSync, promises, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { createInterface } = require("node:readline");
const { PassThrough, Readable } = require("node:stream");
const { after, before, mock, test } = require("node:test");

const maxWorkbookBytes = 10 * 1024 * 1024;
const schema = {
    type: "object",
    properties: {
        paging: { type: "string", title: "Paging scope", enum: ["In scope", "Out of scope"] },
        message: { type: "string", title: "Save message" }
    }
};
let askOnNextRun = false;
let askPermissionOnNextRun = false;
let lastRun;
let nextRegister;
let rejectFinalize = false;
let nextComparisonOutputs = [];
let reviewCommands = [];

const reviewRegister = {
    confirmed_journeys: ["Save creates a record (DR > Save)."],
    evidence_limits: [],
    questions: [
        {
            id: "CONFLICT-001", topic: "Save button state",
            evidence_a: "DR > Save: enabled on entry.",
            evidence_b: "save.png: disabled on entry.",
            impact: "Determines where submission starts.",
            question: "When is Save enabled?"
        },
        {
            id: "DECISION-001", topic: "Post-save destination",
            evidence_a: "DR > Save: navigate after saving.",
            evidence_b: "No destination stated in the DR or shown in the mockup.",
            impact: "Determines the expected post-save state.",
            question: "Where does Save navigate?"
        }
    ]
};
const syntheticPdf = Buffer.from("%PDF-1.7\nsynthetic PDF body\n%%EOF\n");
const workbookPreview = {
    testcase_count: 1,
    testcase_ids: ["TC-001"],
    sheets: {
        Cases: {
            headers: ["Test Case ID", "Remarks"],
            rows: [{ "Test Case ID": "TC-001", Remarks: "Add the missing testcase." }]
        }
    }
};
const workbookPreviewBytes = Buffer.from(JSON.stringify(workbookPreview));
const functionKey = `DRTEST-${randomUUID().replaceAll("-", "").slice(0, 20)}`;
const savedDr = join(__dirname, "..", "run", functionKey);
const defaultDr = { version: 1, image: "save.png" };
let nextDr = defaultDr;

const execFile = mock.method(childProcess, "execFile", (command, args, options, callback) => {
    assert.equal(command, "python");
    const [, , script, operation, ...flags] = args;
    reviewCommands.push(operation);
    if (script.endsWith("fetch_confluence.py")) {
        assert.deepEqual(flags, ["--out", flags[1], "--download-images"]);
        const dr = flags[1];
        const { version, image } = nextDr;
        nextDr = defaultDr;
        const images = join(dr, "images");
        const title = `[${functionKey}] Synthetic DR`;
        mkdirSync(images, { recursive: true });
        writeFileSync(join(dr, "page.md"), `# Synthetic DR v${version}`);
        writeFileSync(join(dr, "page.json"), JSON.stringify({ title, body: { storage: { value: `<p>DR v${version}</p>` } } }));
        writeFileSync(join(dr, "meta.json"), JSON.stringify({ title, id: "123", version }));
        writeFileSync(join(images, image), `Synthetic UI v${version}`);
        writeFileSync(join(images, "manifest.json"), JSON.stringify({ images: [image], missing_images: [] }));
    } else if (operation === "extract-workbook") {
        const [workbookPath, outFlag, out] = flags;
        assert.equal(outFlag, "--out");
        assert.deepEqual(readFileSync(workbookPath), workbookBytes(4));
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, JSON.stringify({ testcase_count: 1, testcase_ids: ["TC-001"], sheets: {} }));
    } else if (operation === "finalize") {
        const [, root, , key, workbookFlag, workbookPath] = flags;
        assert.equal(key, functionKey);
        assert.equal(workbookFlag, "--reviewed-xlsx");
        assert.equal(workbookPath, join(lastRun.directory, "selected-workbook.xlsx"));
        const artifact = join(root, key, "artifact");
        assert.ok(existsSync(join(artifact, "gap_report.json")));
        if (rejectFinalize) return callback(new Error("PDF failed."), "", "Invalid gap report.");
        writeFileSync(join(artifact, "report.pdf"), syntheticPdf);
        writeFileSync(join(artifact, "reviewed_testcases_with_remarks.xlsx"), workbookBytes(16));
        writeFileSync(join(artifact, "workbook_preview.json"), workbookPreviewBytes);
    } else {
        assert.fail(`Unexpected operation: ${operation}`);
    }
    callback(null, "", "");
});

const spawn = mock.method(childProcess, "spawn", (command, args) => {
    const directory = args[args.indexOf("--add-dir") + 1];
    const workbookPath = join(directory, "selected-workbook.xlsx");
    const isReview = args.includes("--no-ask-user");
    const register = nextRegister;
    const comparisonOutputs = nextComparisonOutputs;
    nextRegister = undefined;
    nextComparisonOutputs = [];
    const run = { command, args, directory, workbookPath, answers: [], turns: [] };
    const images = join(directory, "dr", "images");
    const imagePaths = isReview ? JSON.parse(readFileSync(join(images, "manifest.json"), "utf8"))
        .images.map(name => join(images, name)) : [];
    if (!isReview) run.contents = readFileSync(workbookPath);
    const shouldAsk = askOnNextRun;
    const shouldAskPermission = askPermissionOnNextRun;
    askOnNextRun = false;
    askPermissionOnNextRun = false;
    lastRun = run;
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => child.stdin.end();
    child.stdin.once("end", () => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0);
    });

    let promptId;
    const sessionId = "test-session";
    const send = message => child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const output = text => send({
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } }
    });
    const finish = text => {
        output(text);
        send({ id: promptId, result: { stopReason: "end_turn" } });
    };
    createInterface({ input: child.stdin }).on("line", line => {
        const { method, params, id, result } = JSON.parse(line);
        switch (method) {
            case "initialize":
                run.capabilities = params.clientCapabilities;
                send({ id, result: { protocolVersion: 1 } });
                break;
            case "session/new":
                send({ id, result: {
                    sessionId,
                    configOptions: isReview ? [
                        { id: "agent", currentValue: args[args.indexOf("--agent") + 1] },
                        { id: "model", currentValue: "claude-sonnet-5.5", options: [
                            { value: "claude-sonnet-5.5", name: "Claude Sonnet 5.5", _meta: { copilotEnablement: "enabled" } },
                            { value: "claude-haiku-5.5", name: "Claude Haiku 5.5", _meta: { copilotEnablement: "enabled" } }
                        ] }
                    ] : [{ id: "agent", currentValue: args[args.indexOf("--agent") + 1] }]
                } });
                break;
            case "session/set_config_option":
                assert.equal(params.configId, "model");
                run.selectedModel = params.value;
                send({ id, result: { configOptions: [
                    { id: "model", currentValue: params.value }
                ] } });
                break;
            case "session/prompt":
                promptId = id;
                run.prompt = params.prompt[0].text;
                run.turns.push({ sessionId: params.sessionId, prompt: run.prompt });
                if (isReview) {
                    if (run.turns.length === 1) {
                        assert.match(run.prompt, /PHASE=model-selection/);
                        for (const imagePath of imagePaths) assert.ok(run.prompt.includes(imagePath));
                        assert.equal(existsSync(workbookPath), false);
                        writeFileSync(join(directory, "model-selection.json"), JSON.stringify({
                            complexity: "high", model: "claude-haiku-5.5",
                            rationale: "The mock DR is a small, single-screen workflow."
                        }));
                        finish("Model selected.");
                    } else if (run.turns.length === 2) {
                        assert.match(run.prompt, /PHASE=requirements/);
                        for (const imagePath of imagePaths) assert.ok(run.prompt.includes(imagePath));
                        assert.equal(existsSync(workbookPath), false);
                        writeFileSync(join(directory, "requirements-register.json"), JSON.stringify(register));
                        finish("Requirements reviewed.");
                    } else {
                        assert.match(run.prompt, /PHASE=testcases/);
                        run.submitted = JSON.parse(readFileSync(join(directory, "review-answers.json"), "utf8"));
                        const nextOutput = comparisonOutputs.shift();
                        if (nextOutput === null) {
                            finish("Testcases compared.");
                        } else if (nextOutput !== undefined) {
                            const file = join(directory, "clarification-requests.json");
                            assert.ok(args.includes(`--allow-tool=write(${file})`));
                            writeFileSync(file, JSON.stringify(nextOutput), { flag: "wx" });
                            finish("Clarification needed.");
                        } else {
                            writeFileSync(join(directory, functionKey, "artifact", "gap_report.json"), "{}");
                            finish(run.turns.length === 3 ? "Testcases compared." : "Gap report written.");
                        }
                    }
                    break;
                }
                if (shouldAskPermission) {
                    send({
                        method: "session/update",
                        params: { sessionId, update: {
                            sessionUpdate: "tool_call",
                            toolCallId: "permission-tool-call",
                            title: "Fetch Confluence requirement attachments",
                            name: "shell",
                            kind: "execute",
                            rawInput: "npm run feature:fetch -- --url <page-url>"
                        } }
                    });
                    send({
                        id: "permission-rpc",
                        method: "session/request_permission",
                        params: {
                            sessionId,
                            toolCall: { toolCallId: "permission-tool-call" },
                            options: [
                                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                                { optionId: "reject-once", name: "Reject", kind: "reject_once" }
                            ]
                        }
                    });
                    break;
                }
                if (!shouldAsk) {
                    finish("Synthetic review complete.");
                    break;
                }
                output("The review needs a decision.");
                send({ id: "question-rpc", method: "elicitation/create", params: {
                    sessionId, mode: "form", message: "Resolve these decisions.", requestedSchema: schema
                } });
                break;
            case "session/cancel":
                run.cancelledSession = params.sessionId;
                break;
            default:
                if (id === "question-rpc") {
                    run.answers.push(result);
                    run.workbookPresentAtAnswer = existsSync(workbookPath);
                    finish(result.action === "accept" ? "Continued with the answers." : "Review remains blocked.");
                } else if (id === "permission-rpc") {
                    run.permissions = result;
                    run.workbookPresentAtAnswer = existsSync(workbookPath);
                    finish(result.outcome.optionId === "allow-once" ? "Permission was allowed once." : "Permission was rejected once.");
                }
        }
    });
    return child;
});
const app = require("./server");
spawn.mock.restore();
execFile.mock.restore();

let server;
before(async () => {
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
});
after(async () => {
    const closed = once(server, "close");
    server.close();
    await closed;
    await promises.rm(savedDr, { recursive: true, force: true });
});

function workbookBytes(size) {
    const bytes = Buffer.alloc(size, 0x41);
    bytes.write("PK\u0003\u0004", "binary");
    return bytes;
}

function submitWorkbook(base64, signal = AbortSignal.timeout(10_000), agentName = "Requirement Analyst") {
    return fetch(`http://127.0.0.1:${server.address().port}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            agentName,
            confluenceUrl: "https://example.test/",
            workbook: { name: "reviewed.xlsx", base64 }
        }),
        signal
    });
}

function submitAnswer(runId, questionId, answer, headers = {}) {
    return fetch(`http://127.0.0.1:${server.address().port}/ask/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ runId, questionId, ...answer }),
        signal: AbortSignal.timeout(10_000)
    });
}

async function* readEvents(response) {
    const lines = createInterface({ input: Readable.fromWeb(response.body) });
    for await (const line of lines) yield JSON.parse(line);
}

async function startQuestionRun(signal) {
    askOnNextRun = true;
    const response = await submitWorkbook(workbookBytes(4).toString("base64"), signal);
    assert.equal(response.status, 200);
    const stream = readEvents(response);
    const { value: start } = await stream.next();
    assert.equal(start.type, "start");
    const { value: progress } = await stream.next();
    assert.equal(progress.type, "output");
    const { value: question } = await stream.next();
    assert.equal(question.type, "question");
    return { start, question, stream };
}

async function startPermissionRun() {
    askPermissionOnNextRun = true;
    const response = await submitWorkbook(workbookBytes(4).toString("base64"));
    assert.equal(response.status, 200);
    const stream = readEvents(response);
    const { value: start } = await stream.next();
    assert.equal(start.type, "start");
    const { value: progress } = await stream.next();
    assert.equal(progress.type, "permission");
    return { start, permission: progress, stream };
}

async function submitBrowserReview(register = reviewRegister, signal) {
    nextRegister = register;
    reviewCommands = [];
    const response = await submitWorkbook(workbookBytes(4).toString("base64"), signal, "Review Testcase Gaps");
    assert.equal(response.status, 200);
    return readEvents(response);
}

async function startBrowserReview(register, signal) {
    const events = await submitBrowserReview(register, signal);
    const { value: start } = await events.next();
    assert.equal(start.type, "start");
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "fetching" });
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "selecting-model", imageCount: 1 });
    assert.equal((await events.next()).value.type, "output");
    assert.deepEqual((await events.next()).value, {
        type: "model",
        model: "claude-haiku-5.5",
        name: "Claude Haiku 5.5",
        complexity: "high",
        rationale: "The mock DR is a small, single-screen workflow."
    });
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "reviewing" });
    assert.equal((await events.next()).value.type, "output");
    const { value: review } = await events.next();
    assert.equal(review.type, "review");
    return { start, review, events };
}

test("chooses a model from the signed-in catalog, then serves both reports and previews the workbook", async t => {
    const { start, review, events } = await startBrowserReview();
    t.after(async () => {
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.pdf`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.xlsx`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.json`), { force: true });
    });
    assert.deepEqual(review.register, reviewRegister);
    assert.equal(lastRun.turns.length, 2);
    assert.equal(lastRun.selectedModel, "claude-haiku-5.5");
    assert.equal(lastRun.args.includes("--model"), false);
    assert.equal(lastRun.args.some(arg => arg.includes("shell")), false);
    assert.equal(existsSync(lastRun.workbookPath), false);
    assert.deepEqual(reviewCommands, ["https://example.test/"]);

    const send = answers => submitAnswer(start.runId, review.questionId, { action: "accept", content: { answers } });
    for (const [invalid, error] of [
        ["CONFLICT-001: After fields are entered", /DECISION-001/],
        ["CONFLICT-001: After fields are entered\nDECISION-001:   ", /DECISION-001/],
        ["CONFLICT-001: A\nCONFLICT-001: B\nDECISION-001: C", /only one/],
        ["CONFLICT-999: A\nCONFLICT-001: B\nDECISION-001: C", /not in this review/]
    ]) {
        const response = await send(invalid);
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, error);
    }
    assert.equal(lastRun.turns.length, 2);
    assert.equal(existsSync(lastRun.workbookPath), false);

    const answers = "CONFLICT-001: Enable once required fields are filled.\r\nDECISION-001: Return to the results list.\r\nKeep the original filter.";
    assert.equal((await send(answers)).status, 204);
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "comparing" });
    assert.equal((await events.next()).value.type, "output");
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "rendering" });
    const { value: report } = await events.next();
    assert.equal(report.type, "report");
    assert.equal(report.functionKey, functionKey);
    assert.deepEqual((await events.next()).value, { type: "done", stopReason: "end_turn" });
    assert.equal((await events.next()).done, true);
    assert.deepEqual(lastRun.turns.map(turn => turn.sessionId), ["test-session", "test-session", "test-session"]);
    assert.deepEqual(lastRun.submitted.questions.map(row => row.answer), [
        "Enable once required fields are filled.", "Return to the results list.\nKeep the original filter."
    ]);
    assert.deepEqual(reviewCommands, ["https://example.test/", "extract-workbook", "finalize"]);
    assert.equal(existsSync(lastRun.directory), false);

    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const [url, disposition, contentType, fileName, expectedContent] of [
        [report.url, "inline", /application\/pdf/, "testcase-gap-report.pdf", syntheticPdf],
        [report.downloadUrl, "attachment", /application\/pdf/, "testcase-gap-report.pdf", syntheticPdf],
        [report.workbookUrl, "attachment", /spreadsheetml\.sheet/, "reviewed-testcases-with-remarks.xlsx", workbookBytes(16)],
        [report.workbookPreviewUrl, "inline", /application\/json/, "reviewed-testcases-preview.json", workbookPreviewBytes]
    ]) {
        assert.ok(url.includes(start.runId));
        const response = await fetch(origin + url);
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type"), contentType);
        assert.equal(response.headers.get("content-disposition"), `${disposition}; filename="${fileName}"`);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), expectedContent);
    }
    const unknown = await fetch(`${origin}/reports/00000000-0000-0000-0000-000000000000/preview`);
    assert.equal(unknown.status, 404);
    await unknown.json();
});

test("keeps the latest complete DR and UI images by key after the run ends", async t => {
    const register = { ...reviewRegister, questions: [] };
    for (const [version, image] of [[1, "original.png"], [2, "revised.png"]]) {
        nextDr = { version, image };
        const { start, events } = await startBrowserReview(register);
        t.after(async () => {
            await promises.rm(join(__dirname, "..", "reports", `${start.runId}.pdf`), { force: true });
            await promises.rm(join(__dirname, "..", "reports", `${start.runId}.xlsx`), { force: true });
            await promises.rm(join(__dirname, "..", "reports", `${start.runId}.json`), { force: true });
        });
        const output = await Array.fromAsync(events);
        assert.equal(output.at(-2).type, "report");
        assert.deepEqual(output.at(-1), { type: "done", stopReason: "end_turn" });
        assert.equal(existsSync(lastRun.directory), false);
        assert.deepEqual((await promises.readdir(savedDr)).sort(), ["images", "meta.json", "page.json", "page.md"]);
        assert.equal(await promises.readFile(join(savedDr, "page.md"), "utf8"), `# Synthetic DR v${version}`);
        const rawPage = JSON.parse(await promises.readFile(join(savedDr, "page.json"), "utf8"));
        assert.equal(rawPage.body.storage.value, `<p>DR v${version}</p>`);
        assert.deepEqual((await promises.readdir(join(savedDr, "images"))).sort(), ["manifest.json", image]);
        assert.equal(await promises.readFile(join(savedDr, "images", image), "utf8"), `Synthetic UI v${version}`);
        assert.deepEqual(reviewCommands, ["https://example.test/", "extract-workbook", "finalize"]);
    }

    nextDr = { version: 3, image: "next.png" };
    const rename = promises.rename;
    t.mock.method(promises, "rename", async (from, to) => {
        if (to === join(savedDr, "images", "next.png")) throw new Error("Cannot install new snapshot.");
        await rename(from, to);
    });
    const failed = await Array.fromAsync(await submitBrowserReview(register));
    assert.deepEqual(failed.at(-1), { type: "error", message: "Cannot install new snapshot." });
    assert.equal(await promises.readFile(join(savedDr, "page.md"), "utf8"), "# Synthetic DR v2");
    assert.deepEqual((await promises.readdir(join(savedDr, "images"))).sort(), ["manifest.json", "revised.png"]);
});

test("retries temporary evidence cleanup when Windows reports a busy folder", async t => {
    const rm = promises.rm;
    let stagingCleanupAttempts = 0;
    let stagingPath;
    t.mock.method(promises, "rm", async (target, options) => {
        if (typeof target === "string" && target.startsWith(join(__dirname, "..", "run", ".dr-"))) {
            stagingPath = target;
            stagingCleanupAttempts += 1;
            assert.equal(options.maxRetries, 3);
            assert.equal(options.retryDelay, 100);
            if (stagingCleanupAttempts < 3) {
                const error = new Error("Temporary lock");
                error.code = "EBUSY";
                throw error;
            }
        }
        return rm(target, options);
    });

    nextDr = { version: 4, image: "cleanup-retry.png" };
    const { start, events } = await startBrowserReview({ ...reviewRegister, questions: [] });
    t.after(async () => {
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.pdf`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.xlsx`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.json`), { force: true });
    });
    const output = await Array.fromAsync(events);
    assert.equal(output.at(-2).type, "report");
    assert.deepEqual(output.at(-1), { type: "done", stopReason: "end_turn" });
    assert.equal(stagingCleanupAttempts, 3);
    assert.equal(await promises.readFile(join(savedDr, "page.md"), "utf8"), "# Synthetic DR v4");
    assert.equal(existsSync(stagingPath), false);
});

test("refuses to overwrite a DR evidence folder containing unrelated files", async t => {
    await promises.mkdir(savedDr, { recursive: true });
    const note = join(savedDr, "notes.txt");
    await promises.writeFile(note, "Keep these notes.", { flag: "wx" });
    t.after(() => promises.unlink(note));

    const events = await Array.fromAsync(await submitBrowserReview());
    assert.equal(events.at(-1).type, "error");
    assert.match(events.at(-1).message, /move unrelated files or folders out of this location first/);
    assert.equal(await promises.readFile(note, "utf8"), "Keep these notes.");
    assert.deepEqual(reviewCommands, ["https://example.test/"]);
});

test("continues without answers when no conflicts exist and does not expose failed reports", async () => {
    rejectFinalize = true;
    try {
        const { review, events } = await startBrowserReview({ ...reviewRegister, questions: [] });
        assert.equal(review.questionId, undefined);
        assert.equal((await events.next()).value.phase, "comparing");
        assert.equal((await events.next()).value.type, "output");
        assert.equal((await events.next()).value.phase, "rendering");
        assert.deepEqual((await events.next()).value, {
            type: "error", message: "Could not generate the validated PDF and workbook: Invalid gap report."
        });
        assert.equal((await events.next()).done, true);
    } finally {
        rejectFinalize = false;
    }
});

test("retries once when the agent ends without writing the gap report", async t => {
    nextComparisonOutputs = [null];
    const { start, events } = await startBrowserReview({ ...reviewRegister, questions: [] });
    t.after(async () => {
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.pdf`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.xlsx`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.json`), { force: true });
    });

    assert.deepEqual((await events.next()).value, { type: "phase", phase: "comparing" });
    assert.deepEqual((await events.next()).value, { type: "output", text: "Testcases compared." });
    assert.deepEqual((await events.next()).value, { type: "output", text: "Gap report written." });
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "rendering" });
    assert.equal((await events.next()).value.type, "report");
    assert.deepEqual((await events.next()).value, { type: "done", stopReason: "end_turn" });
    assert.equal(lastRun.turns.length, 4);
    assert.match(lastRun.prompt, /PHASE=testcases OUTPUT_RETRY/);
    assert.deepEqual(reviewCommands, ["https://example.test/", "extract-workbook", "finalize"]);
});

test("repeats clarification for unresolved decisions only, then renders with all answers", async t => {
    const id = "DECISION-001";
    const rounds = [
        { question: "After returning to the list, which filters should remain applied?", answer: "Keep all active filters." },
        { question: "With those filters applied, what should the list show when no rows remain?", answer: "Show No Data Found." }
    ];
    nextComparisonOutputs = rounds.map(({ question }) => ({ questions: [{ id, question }] }));
    const { start, review, events } = await startBrowserReview();
    t.after(async () => {
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.pdf`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.xlsx`), { force: true });
        await promises.rm(join(__dirname, "..", "reports", `${start.runId}.json`), { force: true });
    });
    const send = (questionId, answers) => submitAnswer(start.runId, questionId, { action: "accept", content: { answers } });
    const resolved = "Enable Save once required fields are filled.";
    const partial = "Return to the results list. Filter behavior needs a stakeholder decision.";
    assert.equal((await send(review.questionId, `CONFLICT-001: ${resolved}\n${id}: ${partial}`)).status, 204);

    const previousAnswers = [partial];
    let previousQuestionId = review.questionId;
    for (const { question, answer } of rounds) {
        assert.deepEqual((await events.next()).value, { type: "phase", phase: "comparing" });
        assert.deepEqual((await events.next()).value, { type: "output", text: "Clarification needed." });
        const { value: followUp } = await events.next();
        assert.equal(followUp.type, "review");
        assert.equal(followUp.followUp, true);
        assert.ok(followUp.questionId);
        assert.notEqual(followUp.questionId, previousQuestionId);
        assert.deepEqual(followUp.register.questions, [{
            ...reviewRegister.questions[1], question, previous_answer: previousAnswers.join("\n\n")
        }]);
        assert.deepEqual(reviewCommands, ["https://example.test/", "extract-workbook"]);

        const stale = await send(previousQuestionId, `${id}: ${answer}`);
        assert.equal(stale.status, 409);
        await stale.json();
        const extra = await send(followUp.questionId, `CONFLICT-001: Change the accepted answer\n${id}: ${answer}`);
        assert.equal(extra.status, 400);
        assert.match((await extra.json()).error, /CONFLICT-001 is not in this review's table/);
        assert.equal((await send(followUp.questionId, `${id}: ${answer}`)).status, 204);
        previousAnswers.push(answer);
        previousQuestionId = followUp.questionId;
    }

    assert.deepEqual((await events.next()).value, { type: "phase", phase: "comparing" });
    assert.deepEqual((await events.next()).value, { type: "output", text: "Gap report written." });
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "rendering" });
    assert.equal((await events.next()).value.type, "report");
    assert.deepEqual((await events.next()).value, { type: "done", stopReason: "end_turn" });
    assert.equal((await events.next()).done, true);
    assert.deepEqual(lastRun.turns.map(turn => turn.sessionId), Array(5).fill("test-session"));
    assert.deepEqual(lastRun.submitted.questions.map(({ answer, clarifications }) => ({ answer, clarifications })), [
        { answer: resolved, clarifications: [] },
        { answer: partial, clarifications: rounds }
    ]);
    assert.deepEqual(reviewCommands, ["https://example.test/", "extract-workbook", "finalize"]);
});

test("rejects a clarification for an ID outside the requirements register", async () => {
    nextComparisonOutputs = [{ questions: [{ id: "DECISION-999", question: "Which behavior applies?" }] }];
    const { events } = await startBrowserReview({ ...reviewRegister, questions: [] });
    assert.deepEqual((await events.next()).value, { type: "phase", phase: "comparing" });
    assert.deepEqual((await events.next()).value, { type: "output", text: "Clarification needed." });
    const { value: error } = await events.next();
    assert.equal(error.type, "error");
    assert.match(error.message, /unique IDs from the review/);
    assert.equal((await events.next()).done, true);
    assert.deepEqual(reviewCommands, ["https://example.test/", "extract-workbook"]);
});

test("cancels a browser review while waiting for answers without opening the workbook", { timeout: 10_000 }, async t => {
    const controller = new AbortController();
    const { events } = await startBrowserReview(reviewRegister, controller.signal);
    const run = lastRun;
    const { promise: removed, resolve } = Promise.withResolvers();
    const rm = promises.rm;
    t.mock.method(promises, "rm", async (directory, options) => {
        await rm(directory, options);
        if (directory === run.directory) resolve();
    });
    controller.abort();
    await assert.rejects(events.next(), { name: "AbortError" });
    await removed;
    assert.equal(run.turns.length, 2);
    assert.deepEqual(reviewCommands, ["https://example.test/"]);
    assert.equal(existsSync(run.directory), false);
    assert.equal(await promises.readFile(join(savedDr, "images", "save.png"), "utf8"), "Synthetic UI v1");
});

test("stages every workbook byte at the 10 MiB upload limit", async () => {
    const workbook = workbookBytes(maxWorkbookBytes);
    const response = await submitWorkbook(workbook.toString("base64"));
    const body = await response.text();

    assert.equal(response.status, 200, body);
    assert.match(response.headers.get("content-type"), /application\/x-ndjson/);
    const messages = body.trimEnd().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(messages.at(-1), { type: "done", stopReason: "end_turn" });
    assert.ok(workbook.equals(lastRun.contents));
    assert.equal(existsSync(lastRun.workbookPath), false);
});

test("rejects a workbook one byte over the 10 MiB limit", async () => {
    const response = await submitWorkbook(workbookBytes(maxWorkbookBytes + 1).toString("base64"));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "The workbook exceeds the 10 MiB upload limit." });
});

test("rejects malformed or noncanonical base64 that Buffer would decode", async () => {
    const canonical = workbookBytes(4).toString("base64");
    for (const encoded of [`${canonical}\n`, canonical.slice(0, -2), "UEsDBB=="]) {
        const response = await submitWorkbook(encoded);
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { error: "The workbook upload is not valid base64 data." });
    }
});

test("pauses for a structured answer and resumes the same run with the uploaded workbook", async () => {
    const { start, question, stream } = await startQuestionRun();
    const run = lastRun;
    assert.equal(run.command, "copilot");
    assert.ok(run.args.includes("--acp"));
    assert.deepEqual(run.capabilities, { elicitation: { form: {} } });
    assert.ok(run.prompt.includes(run.workbookPath));
    assert.deepEqual(question.schema, schema);
    assert.equal(existsSync(run.workbookPath), true);

    const invalid = await submitAnswer(start.runId, question.questionId, { action: "accept", content: { paging: "In scope" } });
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /Fill in/);
    const content = { paging: "Use server-side paging", message: "Saved." };
    const answer = { action: "accept", content };
    const crossOrigin = await submitAnswer(start.runId, question.questionId, answer, { Origin: "https://example.test" });
    assert.equal(crossOrigin.status, 403);
    await crossOrigin.json();
    assert.deepEqual(run.answers, []);

    const accepted = await submitAnswer(start.runId, question.questionId, answer);
    assert.equal(accepted.status, 204);
    assert.deepEqual((await stream.next()).value, { type: "output", text: "Continued with the answers." });
    assert.deepEqual((await stream.next()).value, { type: "done", stopReason: "end_turn" });
    assert.equal((await stream.next()).done, true);
    assert.equal(lastRun, run);
    assert.deepEqual(run.answers, [answer]);
    assert.equal(run.workbookPresentAtAnswer, true);
    assert.equal(existsSync(run.workbookPath), false);
    const stale = await submitAnswer(start.runId, question.questionId, answer);
    assert.equal(stale.status, 409);
    await stale.json();
});

test("skips a question without supplying a default answer", async () => {
    const { start, question, stream } = await startQuestionRun();
    const response = await submitAnswer(start.runId, question.questionId, { action: "decline" });
    assert.equal(response.status, 204);
    assert.equal((await stream.next()).value.text, "Review remains blocked.");
    assert.equal((await stream.next()).value.type, "done");
    assert.equal((await stream.next()).done, true);
    assert.deepEqual(lastRun.answers, [{ action: "decline" }]);
});

test("shows the requested command, requires explicit permission, and runs only when approved", async () => {
    const { start, permission, stream } = await startPermissionRun();
    const run = lastRun;
    assert.equal(permission.toolCall.title, "Fetch Confluence requirement attachments");
    assert.equal(permission.toolCall.name, "shell");
    assert.equal(permission.toolCall.kind, "execute");
    assert.match(permission.toolCall.rawInput, /feature:fetch/);
    assert.deepEqual(permission.options.map(option => option.optionId), ["allow-once", "reject-once"]);

    const invalid = await submitAnswer(start.runId, undefined, {
        interactionId: permission.interactionId,
        action: "permission",
        optionId: "invented"
    });
    assert.equal(invalid.status, 400);
    await invalid.json();
    assert.deepEqual(run.permissions, undefined);

    const approved = await submitAnswer(start.runId, undefined, {
        interactionId: permission.interactionId,
        action: "permission",
        optionId: "allow-once"
    });
    assert.equal(approved.status, 204);
    assert.equal((await stream.next()).value.text, "Permission was allowed once.");
    assert.equal((await stream.next()).value.type, "done");
    assert.deepEqual(run.permissions, { outcome: { outcome: "selected", optionId: "allow-once" } });
    assert.equal(run.workbookPresentAtAnswer, true);
    assert.equal(existsSync(run.workbookPath), false);
});

test("rejects a permission request without granting tool access", async () => {
    const { start, permission, stream } = await startPermissionRun();
    const response = await submitAnswer(start.runId, undefined, {
        interactionId: permission.interactionId,
        action: "permission",
        optionId: "reject-once"
    });
    assert.equal(response.status, 204);
    assert.equal((await stream.next()).value.text, "Permission was rejected once.");
    assert.equal((await stream.next()).value.type, "done");
    assert.deepEqual(lastRun.permissions, { outcome: { outcome: "selected", optionId: "reject-once" } });
});

test("cancels the Copilot session and removes the workbook when the browser disconnects", { timeout: 10_000 }, async t => {
    const controller = new AbortController();
    const { stream } = await startQuestionRun(controller.signal);
    const run = lastRun;
    const { promise: removed, resolve } = Promise.withResolvers();
    const rm = promises.rm;
    t.mock.method(promises, "rm", async (directory, options) => {
        await rm(directory, options);
        if (directory === dirname(run.workbookPath)) resolve();
    });

    controller.abort();
    await assert.rejects(stream.next(), { name: "AbortError" });
    await removed;
    assert.equal(run.cancelledSession, "test-session");
    assert.deepEqual(run.answers, []);
    assert.equal(existsSync(run.workbookPath), false);
});
