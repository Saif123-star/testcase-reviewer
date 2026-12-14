const express = require("express");
const { randomUUID } = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runCopilot } = require("./copilot-acp");
const { REVIEW_AGENT, parseReviewAnswers, runReview } = require("./review");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const AGENTS_DIR = path.join(PROJECT_ROOT, ".github", "agents");
const REPORTS_DIR = path.join(PROJECT_ROOT, "reports");
const PDF_ASSETS = path.dirname(require.resolve("pdfjs-dist/package.json"));
const MAX_WORKBOOK_BYTES = 10 * 1024 * 1024;
let activeRun;

app.use(express.json({ limit: "14mb" }));

function frontmatterValue(frontmatter, field) {
    const match = frontmatter.match(new RegExp(`^${field}:\\s*(.*?)\\s*$`, "m"));
    if (!match) {
        return "";
    }

    return match[1].replace(/^(['"])(.*)\1$/, "$2");
}

function getCustomAgents() {
    const files = fs.readdirSync(AGENTS_DIR)
        .filter(file => file.endsWith(".agent.md"))
        .sort((left, right) => left.localeCompare(right));

    return files.map(file => {
        const content = fs.readFileSync(path.join(AGENTS_DIR, file), "utf8");
        const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
        if (!match) {
            return null;
        }

        const name = frontmatterValue(match[1], "name");
        if (!name) {
            return null;
        }

        return {
            name,
            description: frontmatterValue(match[1], "description"),
            argumentHint: frontmatterValue(match[1], "argument-hint")
        };
    }).filter(Boolean);
}

function sameOrigin(req, res, next) {
    const origin = req.get("origin");
    const host = req.get("host") || "";
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host) || (origin && origin !== `${req.protocol}://${host}`)) {
        return res.status(403).json({ error: "Requests must come from this local page." });
    }
    next();
}

function parseConfluenceUrl(value) {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error("Confluence URL is required.");
    }

    let url;
    try {
        url = new URL(value.trim());
    } catch {
        throw new Error("Enter a valid Confluence URL.");
    }

    if (url.protocol !== "https:" || url.username || url.password) {
        throw new Error("Use an HTTPS Confluence URL without embedded credentials.");
    }

    return url.toString();
}

function parseWorkbook(name, encoded) {
    if (typeof name !== "string" || !name.trim()) {
        throw new Error("Choose an .xlsx workbook.");
    }

    const fileName = path.basename(name.replace(/\\/g, "/"));
    if (!fileName.toLowerCase().endsWith(".xlsx")) {
        throw new Error("The selected file must have an .xlsx extension.");
    }

    if (typeof encoded !== "string" || !encoded || encoded.length > 14 * 1024 * 1024) {
        throw new Error("The workbook is missing or exceeds the 10 MiB upload limit.");
    }

    const contents = Buffer.from(encoded, "base64");
    // Buffer decoding is permissive, so require a canonical round trip.
    if (contents.toString("base64") !== encoded) {
        throw new Error("The workbook upload is not valid base64 data.");
    }

    if (contents.length > MAX_WORKBOOK_BYTES) {
        throw new Error("The workbook exceeds the 10 MiB upload limit.");
    }

    if (contents.length < 4 || contents.subarray(0, 4).toString("binary") !== "PK\u0003\u0004") {
        throw new Error("The selected file does not appear to be an .xlsx workbook.");
    }

    return { fileName, contents };
}

function createPrompt({ agent, confluenceUrl, workbookPath, workbookName, additionalContext }) {
    const lines = [
        `URL=${confluenceUrl}`,
        `WORKBOOK=${workbookPath}`,
        `Confluence URL: ${confluenceUrl}`,
        `User-selected workbook: ${workbookName}`,
        `Explicit local workbook path: ${workbookPath}`,
        "Use this exact local workbook; do not substitute another workbook or overwrite the project input folder.",
        "Follow the selected custom agent's instructions. If additional staged inputs are required but not provided, report that blocker instead of guessing.",
        "This browser can answer structured ask_user forms. Use ask_user for blocking questions, including any unresolved questions returned by a worker. Wait for the user's exact answers and resume the workflow in this run. A skipped or unanswered question is not approval."
    ];

    if (additionalContext) {
        lines.push("", "Additional user instructions:", additionalContext);
    }

    return lines.join("\n");
}

function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

const answerTypes = {
    string: value => typeof value === "string" && value.trim().length > 0 && value.length <= 8000,
    boolean: value => typeof value === "boolean",
    number: Number.isFinite,
    integer: Number.isSafeInteger,
    array: value => Array.isArray(value) && value.length <= 100 && value.every(item => answerTypes.string(item))
};

function isValidAnswer(content, schema) {
    return isRecord(content) &&
        (schema.required ?? Object.keys(schema.properties)).every(name => Object.hasOwn(content, name)) &&
        Object.entries(content).every(([name, value]) => Object.hasOwn(schema.properties, name) &&
            answerTypes[schema.properties[name].type](value));
}

function getReviewAnswers(run, register, emit, signal, followUp) {
    signal.throwIfAborted();
    const { questions } = register;
    const event = { type: "review", register, followUp };
    if (!questions.length) {
        emit(event);
        return {};
    }

    const questionId = randomUUID();
    return new Promise((resolve, reject) => {
        const cancel = () => {
            run.questions.delete(questionId);
            reject(signal.reason);
        };
        signal.addEventListener("abort", cancel, { once: true });
        run.questions.set(questionId, {
            type: "review",
            questions,
            resolve: answers => {
                signal.removeEventListener("abort", cancel);
                resolve(answers);
            }
        });
        emit({ ...event, questionId });
    });
}

app.get("/agents", (req, res) => {
    try {
        const agents = getCustomAgents();
        if (!agents.length) {
            return res.status(500).json({ error: `No custom agents found in ${AGENTS_DIR}.` });
        }
        res.json({ agents, imageOnlyReview: true });
    } catch (error) {
        res.status(500).json({ error: `Could not read custom agents: ${error.message}` });
    }
});

app.post("/ask", sameOrigin, async (req, res) => {
    if (activeRun) {
        return res.status(409).json({ error: "A Copilot run is already in progress." });
    }

    const { agentName, confluenceUrl: submittedUrl, workbook, additionalContext = "" } = req.body || {};
    if (typeof agentName !== "string") {
        return res.status(400).json({ error: "Select a custom agent." });
    }

    let agent;
    try {
        agent = getCustomAgents().find(candidate => candidate.name === agentName);
    } catch (error) {
        return res.status(500).json({ error: `Could not read custom agents: ${error.message}` });
    }
    if (!agent) {
        return res.status(400).json({ error: "The selected custom agent is not available." });
    }

    let confluenceUrl;
    let selectedWorkbook;
    try {
        confluenceUrl = parseConfluenceUrl(submittedUrl);
        selectedWorkbook = parseWorkbook(workbook?.name, workbook?.base64);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }

    if (typeof additionalContext !== "string" || additionalContext.length > 8000) {
        return res.status(400).json({ error: "Additional context must be 8,000 characters or fewer." });
    }

    const run = { id: randomUUID(), questions: new Map(), controller: new AbortController() };
    activeRun = run;
    res.once("close", () => {
        if (!res.writableEnded) run.controller.abort();
    });
    const emit = event => {
        if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };

    let uploadDirectory;
    let stopReason;
    let runError;
    try {
        uploadDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "copilot-html-"));
        if (run.controller.signal.aborted) return;

        res.type("application/x-ndjson").set("Cache-Control", "no-store");
        emit({ type: "start", runId: run.id });
        const options = {
            cwd: PROJECT_ROOT,
            agent: agent.name,
            directory: uploadDirectory,
            signal: run.controller.signal,
            emit,
            async ask(params) {
                if (params?.type === "permission") {
                    if (!Array.isArray(params.options) || params.options.length === 0 ||
                        params.options.length > 10 || params.options.some(option =>
                            !isRecord(option) ||
                            typeof option.optionId !== "string" ||
                            typeof option.name !== "string" ||
                            !["allow_once", "allow_always", "reject_once", "reject_always"].includes(option.kind)) ||
                        !isRecord(params.toolCall)) {
                        throw new Error("Copilot requested an unsupported permission decision.");
                    }

                    const interactionId = randomUUID();
                    return new Promise(resolve => {
                        run.questions.set(interactionId, {
                            type: "permission",
                            options: params.options,
                            resolve
                        });
                        emit({
                            type: "permission",
                            interactionId,
                            message: params.message,
                            toolCall: params.toolCall,
                            options: params.options
                        });
                    });
                }

                const schema = params?.requestedSchema;
                if (typeof params?.message !== "string" || schema?.type !== "object" ||
                    !isRecord(schema.properties) ||
                    !Object.values(schema.properties).every(field => field && Object.hasOwn(answerTypes, field.type)) ||
                    (schema.required !== undefined && (!Array.isArray(schema.required) ||
                        !schema.required.every(name => typeof name === "string" && Object.hasOwn(schema.properties, name))))) {
                    throw new Error("Copilot requested an unsupported question form.");
                }
                if (run.controller.signal.aborted) return { action: "cancel" };

                const questionId = randomUUID();
                return new Promise(resolve => {
                    run.questions.set(questionId, { schema, resolve });
                    emit({ type: "question", questionId, message: params.message, schema });
                });
            }
        };
        if (agent.name === REVIEW_AGENT) {
            stopReason = await runReview({
                ...options,
                runId: run.id,
                reportDirectory: REPORTS_DIR,
                workbook: selectedWorkbook,
                confluenceUrl,
                additionalContext: additionalContext.trim(),
                getAnswers: (register, signal, followUp = false) => getReviewAnswers(run, register, emit, signal, followUp)
            });
        } else {
            const workbookPath = path.join(uploadDirectory, "selected-workbook.xlsx");
            await fs.promises.writeFile(workbookPath, selectedWorkbook.contents, { flag: "wx" });
            stopReason = await runCopilot({
                ...options,
                prompt: createPrompt({
                    agent, confluenceUrl, workbookPath, workbookName: selectedWorkbook.fileName,
                    additionalContext: additionalContext.trim()
                })
            });
        }
    } catch (error) {
        runError = res.headersSent ? error.message : `Could not stage the uploaded workbook: ${error.message}`;
    } finally {
        for (const question of run.questions.values()) {
            question.resolve({ action: "cancel" });
        }
        run.questions.clear();
        if (uploadDirectory) {
            try {
                await fs.promises.rm(uploadDirectory, { recursive: true, force: true });
            } catch (error) {
                const text = `Could not remove temporary upload: ${error.message}`;
                if (res.headersSent && !res.destroyed) emit({ type: "diagnostic", text: `${text}\n` });
                else console.error(text);
            }
        }
        activeRun = undefined;
    }

    if (res.destroyed) return;
    if (!res.headersSent) return res.status(500).json({ error: runError });
    emit(runError ? { type: "error", message: runError } : { type: "done", stopReason });
    res.end();
});

app.post("/ask/answer", sameOrigin, (req, res) => {
    const { runId, questionId, interactionId, action, content, optionId } = req.body || {};
    const run = activeRun;
    const id = questionId ?? interactionId;
    const interaction = run && run.id === runId && !run.controller.signal.aborted && run.questions.get(id);
    if (!interaction) {
        return res.status(409).json({ error: "This question is no longer waiting for an answer." });
    }
    if (interaction.type === "permission") {
        const option = interaction.options.find(item => item.optionId === optionId);
        if (action !== "permission" || !option) {
            return res.status(400).json({ error: "Choose one of the listed permission options." });
        }
        run.questions.delete(id);
        interaction.resolve({ outcome: "selected", optionId: option.optionId });
        return res.sendStatus(204);
    }
    if (interaction.type === "review") {
        if (action !== "accept") {
            return res.status(400).json({ error: "Submit all answers to continue, or cancel the run." });
        }
        let answers;
        try {
            answers = parseReviewAnswers(content?.answers, interaction.questions);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
        run.questions.delete(id);
        interaction.resolve(answers);
        return res.sendStatus(204);
    }

    if (action !== "decline" && (action !== "accept" || !isValidAnswer(content, interaction.schema))) {
        return res.status(400).json({ error: "Fill in the requested answers before continuing." });
    }

    run.questions.delete(id);
    interaction.resolve(action === "accept" ? { action, content } : { action });
    res.sendStatus(204);
});

app.get("/reports/:runId/:mode", sameOrigin, (req, res, next) => {
    const { runId, mode } = req.params;
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(runId) ||
        !["preview", "download", "workbook", "workbook-preview"].includes(mode)) {
        return res.status(404).json({ error: "Review report not found." });
    }
    const isWorkbook = mode === "workbook";
    const isWorkbookPreview = mode === "workbook-preview";
    const extension = isWorkbookPreview ? "json" : isWorkbook ? "xlsx" : "pdf";
    const downloadName = isWorkbookPreview
        ? "reviewed-testcases-preview.json"
        : isWorkbook ? "reviewed-testcases-with-remarks.xlsx" : "testcase-gap-report.pdf";
    res.sendFile(`${runId}.${extension}`, {
        root: REPORTS_DIR,
        cacheControl: false,
        headers: {
            "Cache-Control": "no-store",
            "Content-Disposition": `${mode === "preview" || isWorkbookPreview ? "inline" : "attachment"}; filename="${downloadName}"`,
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "SAMEORIGIN"
        }
    }, error => {
        if (!error) return;
        if (res.headersSent) return next(error);
        if (error.status === 404) return res.status(404).json({ error: "Review report not found." });
        console.error(`Could not serve review report: ${error.message}`);
        res.status(500).json({ error: "Could not open the review report." });
    });
});

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }
    const status = error.status === 413 ? 413 : 400;
    res.status(status).json({
        error: status === 413 ? "Request is too large." : "Request body must be valid JSON."
    });
});

app.use("/pdf-assets", sameOrigin, express.static(PDF_ASSETS));
app.use(express.static(__dirname));

if (require.main === module) {
    app.listen(PORT, "127.0.0.1", () => {
        console.log(`Server running at http://127.0.0.1:${PORT}`);
    });
}

module.exports = app;
