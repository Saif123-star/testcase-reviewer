const { execFile } = require("node:child_process");
const { constants, promises: fs } = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { runCopilot } = require("./copilot-acp");

const REVIEW_AGENT = "Review Testcase Gaps";
const DR_PAGE_FILES = ["page.md", "page.json", "meta.json"];
const STAGING_CLEANUP_RETRIES = 3;
const RETRYABLE_CLEANUP_CODES = new Set(["EBUSY", "EACCES", "EPERM", "ENOTEMPTY"]);
const ANSWER_LIMIT = 16_000;
const questionIdPattern = "(?:CONFLICT|DECISION)-[0-9]{3,}";
const questionId = new RegExp(`^${questionIdPattern}$`);
const answerLine = new RegExp(`^(${questionIdPattern})\\s*:\\s*(.*)$`, "i");
const hasText = value => typeof value === "string" && value.trim().length > 0;

function runPython(cwd, signal, label, script, ...args) {
    return new Promise((resolve, reject) => {
        execFile("python", ["-X", "utf8", path.join(cwd, "scripts", script), ...args],
            { cwd, signal, windowsHide: true }, (error, _stdout, stderr) => {
                if (error) reject(signal.aborted ? signal.reason : new Error(`${label}: ${stderr?.trim() || error.message}`));
                else resolve();
            });
    });
}

async function readJson(file, label, { optional = false } = {}) {
    try {
        return JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") {
            if (optional) return undefined;
            throw new Error(`${label} was not produced.`);
        }
        if (error instanceof SyntaxError) throw new Error(`${label} is not valid JSON.`);
        throw error;
    }
}

async function hasGapReport(file) {
    try {
        if (!(await fs.stat(file)).isFile()) throw new Error("The gap report path is not a file.");
        return true;
    } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
    }
}

function isTextList(value) {
    return Array.isArray(value) && value.every(hasText);
}

async function listDrEvidenceFiles(directory) {
    let stat;
    try {
        stat = await fs.lstat(directory);
    } catch (error) {
        if (error.code === "ENOENT") return undefined;
        throw error;
    }

    const conflict = () => new Error(`Cannot replace DR evidence in ${directory}: move unrelated files or folders out of this location first.`);
    if (!stat.isDirectory()) throw conflict();
    const entries = await fs.readdir(directory, { withFileTypes: true });
    if (!entries.length) return [];
    const imageFolder = entries.find(entry => entry.name === "images");
    const pageFiles = entries.filter(entry => entry !== imageFolder);
    if (!imageFolder?.isDirectory() || pageFiles.some(entry => !entry.isFile() || !DR_PAGE_FILES.includes(entry.name))) {
        throw conflict();
    }

    const imageDirectory = path.join(directory, "images");
    const imageFiles = await fs.readdir(imageDirectory, { withFileTypes: true });
    if (!pageFiles.length && !imageFiles.length) return [];
    if (!imageFiles.some(entry => entry.name === "manifest.json" && entry.isFile())) throw conflict();
    const manifest = await readJson(path.join(imageDirectory, "manifest.json"), "The saved UI image manifest");
    if (!isTextList(manifest?.images)) throw new Error(`Invalid UI image manifest in ${imageDirectory}.`);
    const expectedImages = new Set(["manifest.json", ...manifest.images]);
    if (imageFiles.some(entry => !entry.isFile() || !expectedImages.has(entry.name))) throw conflict();
    return [...pageFiles.map(entry => entry.name), ...imageFiles.map(entry => path.join("images", entry.name))];
}

async function removeDrStaging(directory) {
    for (let attempt = 0; ; attempt += 1) {
        try {
            await fs.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
            return;
        } catch (error) {
            if (!RETRYABLE_CLEANUP_CODES.has(error.code) || attempt >= STAGING_CLEANUP_RETRIES) {
                throw new Error(`Could not clean temporary DR staging folder ${directory}: ${error.message}`, { cause: error });
            }
            await delay(100 * (attempt + 1));
        }
    }
}

async function saveDrEvidence(cwd, functionKey, source, signal) {
    const root = path.join(cwd, "run");
    const destination = path.join(root, functionKey);
    signal.throwIfAborted();
    await fs.mkdir(root, { recursive: true });
    if (!(await fs.lstat(root)).isDirectory()) throw new Error(`DR evidence location is not a real directory: ${root}`);

    const staging = await fs.mkdtemp(path.join(root, ".dr-"));
    const snapshot = path.join(staging, "snapshot");
    const previous = path.join(staging, "previous");
    const backedUp = [];
    const installed = [];
    let keepBackup = false;
    let operationError;
    try {
        await fs.mkdir(snapshot);
        for (const name of DR_PAGE_FILES) {
            await fs.copyFile(path.join(source, name), path.join(snapshot, name));
        }
        await fs.cp(path.join(source, "images"), path.join(snapshot, "images"), { recursive: true });
        const nextFiles = await listDrEvidenceFiles(snapshot);
        const oldFiles = await listDrEvidenceFiles(destination);
        signal.throwIfAborted();
        if (oldFiles === undefined) {
            await fs.rename(snapshot, destination);
            return;
        }
        await fs.mkdir(path.join(destination, "images"), { recursive: true });
        await fs.mkdir(path.join(previous, "images"), { recursive: true });
        for (const name of oldFiles) {
            await fs.rename(path.join(destination, name), path.join(previous, name));
            backedUp.push(name);
        }
        for (const name of nextFiles) {
            await fs.rename(path.join(snapshot, name), path.join(destination, name));
            installed.push(name);
        }
    } catch (error) {
        try {
            for (const name of installed) await fs.unlink(path.join(destination, name));
            for (const name of backedUp) await fs.rename(path.join(previous, name), path.join(destination, name));
        } catch (restoreError) {
            keepBackup = true;
            operationError = new Error(`Could not save DR evidence: ${error.message}. Could not restore all files from ${staging}: ${restoreError.message}`, { cause: error });
            throw operationError;
        }
        operationError = error;
        throw error;
    } finally {
        if (!keepBackup) {
            try {
                await removeDrStaging(staging);
            } catch (cleanupError) {
                if (operationError) {
                    throw new Error(
                        `${operationError.message}. ${cleanupError.message}`,
                        { cause: new AggregateError([operationError, cleanupError]) }
                    );
                }
                throw cleanupError;
            }
        }
    }
}

function validateRegister(register) {
    if (!isTextList(register?.confirmed_journeys) || !isTextList(register.evidence_limits) ||
        !Array.isArray(register.questions)) {
        throw new Error("Copilot did not produce a valid requirements register.");
    }
    const ids = new Set();
    for (const row of register.questions) {
        if (!hasText(row?.id) || !questionId.test(row.id) || ids.has(row.id) ||
            !["topic", "evidence_a", "evidence_b", "impact", "question"].every(field => hasText(row[field]))) {
            throw new Error("The requirements register contains an invalid or duplicate conflict or decision.");
        }
        ids.add(row.id);
    }
    return register;
}

function getClarificationQuestions(request, questions) {
    if (!Array.isArray(request?.questions) || !request.questions.length) {
        throw new Error("Copilot did not list any decisions to clarify.");
    }
    const knownIds = new Set(questions.map(row => row.id));
    const requested = new Map();
    for (const row of request.questions) {
        if (!knownIds.has(row?.id) || requested.has(row.id) || !hasText(row.question)) {
            throw new Error("Clarifications must use unique IDs from the review and include a specific question for each.");
        }
        requested.set(row.id, row.question.trim());
    }
    return questions.filter(row => requested.has(row.id)).map(({ answer, clarifications, ...row }) => ({
        ...row,
        question: requested.get(row.id),
        previous_answer: [answer, ...clarifications.map(item => item.answer)].join("\n\n")
    }));
}

function parseReviewAnswers(text, questions) {
    if (!hasText(text) || text.length > ANSWER_LIMIT) {
        throw new Error(`Enter answers for every question (up to ${ANSWER_LIMIT.toLocaleString("en-US")} characters total).`);
    }
    const questionIds = new Set(questions.map(row => row.id));
    const answers = new Map();
    let current;
    for (const line of text.split(/\r?\n/)) {
        const match = answerLine.exec(line.trim());
        if (match) {
            current = match[1].toUpperCase();
            if (!questionIds.has(current)) throw new Error(`${current} is not in this review's table.`);
            if (answers.has(current)) throw new Error(`Enter only one answer for ${current}.`);
            answers.set(current, match[2]);
        } else if (current) {
            answers.set(current, `${answers.get(current)}\n${line}`);
        } else if (line.trim()) {
            throw new Error("Start each answer with its ID and a colon, for example CONFLICT-001: Use the DR behavior.");
        }
    }
    const missing = questions.filter(row => !hasText(answers.get(row.id))).map(row => row.id);
    if (missing.length) throw new Error(`Answer the following before continuing: ${missing.join(", ")}.`);
    return Object.fromEntries([...answers].map(([id, answer]) => [id, answer.trim()]));
}

async function runReview({ cwd, directory, reportDirectory, runId, confluenceUrl, workbook, additionalContext, signal, emit, ask, getAnswers }) {
    const dr = path.join(directory, "dr");
    const page = path.join(dr, "page.md");
    const imageManifest = path.join(dr, "images", "manifest.json");
    emit({ type: "phase", phase: "fetching" });
    await runPython(cwd, signal, "Could not fetch the DR and its images", "fetch_confluence.py",
        confluenceUrl, "--out", dr, "--download-images");
    const metadata = await readJson(path.join(dr, "meta.json"), "DR metadata");
    const images = await readJson(imageManifest, "UI image manifest");
    if (!isTextList(images?.images) || !isTextList(images.missing_images) ||
        !hasText(metadata?.title) || !/^\d+$/.test(metadata.id)) {
        throw new Error("The DR fetch did not produce valid page and image metadata.");
    }
    if (images.missing_images.length) {
        throw new Error(`Could not download referenced UI images: ${images.missing_images.join(", ")}.`);
    }
    const { extractFunctionKey } = await import("../scripts/lib/requirement-ingest.mjs");
    const key = extractFunctionKey({ title: metadata.title, url: confluenceUrl });
    const safeKey = key && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(key) &&
        !/^(?:AUX|CON|NUL|PRN|COM[1-9]|LPT[1-9])$/i.test(key);
    const functionKey = safeKey ? key : `DR-${metadata.id}`;
    await saveDrEvidence(cwd, functionKey, dr, signal);
    const registerPath = path.join(directory, "requirements-register.json");
    const modelSelectionPath = path.join(directory, "model-selection.json");
    const answersPath = path.join(directory, "review-answers.json");
    const clarificationPath = path.join(directory, "clarification-requests.json");
    const stagedWorkbook = path.join(directory, "selected-workbook.xlsx");
    const parsedWorkbook = path.join(directory, functionKey, "input", "reviewed_testcases.json");
    const artifactDir = path.join(directory, functionKey, "artifact");
    const gapReport = path.join(artifactDir, "gap_report.json");
    const imagePaths = images.images.map(name => path.join(dr, "images", name));
    const evidence = [
        `Function Key: ${functionKey}`,
        `DR title: ${metadata.title}`,
        `DR content: ${page}`,
        `For image placement, the original DR markup is in body.storage.value of ${path.join(dr, "page.json")}. Do not follow attachment links.`,
        `UI images from this page: ${imagePaths.length ? `\n${imagePaths.join("\n")}` : "none; record this evidence limit."}`
    ].join("\n");

    function comparisonPrompt(phase = "", context = "") {
        return [
            `MODE=BROWSER_DR_UI PHASE=testcases${phase}`,
            ...(context ? [context] : []),
            evidence,
            `Submitted user answers and any follow-up answers: ${answersPath}. Use the original answer and clarifications in order. Later answers clarify or explicitly correct earlier ones; keep prior decisions that were not changed.`,
            "First check every registered conflict and decision against the user's answers. A placeholder, omission, or contradiction is not a resolution. Do not invent a decision or treat an unresolved question as an evidence limit to proceed.",
            `If any registered item is unresolved, write only ${clarificationPath} using this shape: {"questions":[{"id":"DECISION-001","question":"What exactly still needs to be decided?"}]}. Use existing IDs only, one entry per unresolved item. Explain what is still unclear and ask only for that information. Do not write a gap report or just list these questions in chat.`,
            `Otherwise, compare the reviewed workbook (${workbook.fileName}) from ${parsedWorkbook} using the review method and gap_report.json schema in ${path.join(cwd, ".github", "agents", "testcase-gap-analyst.agent.md")}.`,
            `Write only ${gapReport}. Use the provided Function Key and cite decision IDs wherever the answers affect coverage. Do not fetch anything or modify the workbook. The runner validates the JSON and renders the PDF.`
        ].join("\n");
    }

    let submitted;
    let retriedMissingOutput = false;
    emit({ type: "phase", phase: "selecting-model", imageCount: imagePaths.length });
    const stopReason = await runCopilot({
        cwd,
        agent: REVIEW_AGENT,
        directory,
        writePaths: [modelSelectionPath, registerPath, gapReport, clarificationPath],
        signal,
        emit,
        ask,
        async selectModel({ currentModel, availableModels, prompt }) {
            const stopReason = await prompt([
                "MODE=BROWSER_DR_UI PHASE=model-selection",
                evidence,
                "Assess DR complexity before reviewing conflicts or testcase coverage. Visually inspect each supplied UI image. Consider requirement volume, distinct business journeys and valid variants, cross-screen interactions, validation and integration rules, evidence conflicts, and how much reasoning is needed. Do not treat file length alone as difficulty.",
                `Your current model is ${currentModel}. Select the single best available model for accurately analyzing this DR. Choose an enabled specific model, not auto, unless no specific model is available. Prefer lightweight/low-cost models for genuinely straightforward DRs; use a stronger reasoning model as complexity or ambiguity increases. Minimize cost when capability is sufficient.`,
                `Available models for this signed-in account (choose an exact value):\n${JSON.stringify(availableModels.filter(option => option.value !== "auto"), null, 2)}`,
                `Write only this JSON object to ${modelSelectionPath}: {"complexity":"low|moderate|high","model":"exact-available-model-value","rationale":"Brief evidence-based reason for this choice."}`,
                "Do not review testcases or identify requirement conflicts yet."
            ].join("\n"));
            if (stopReason !== "end_turn") {
                throw new Error(`Copilot stopped before choosing a model (${stopReason}).`);
            }

            return await readJson(modelSelectionPath, "The DR complexity model selection");
        },
        prompt: [
            "MODE=BROWSER_DR_UI PHASE=requirements",
            evidence,
            `Write the requirements register to ${registerPath}.`,
            'Use this exact JSON shape: {"confirmed_journeys":["..."],"evidence_limits":["..."],"questions":[{"id":"CONFLICT-001","topic":"...","evidence_a":"...","evidence_b":"...","impact":"...","question":"..."}]}.',
            "Cite the DR section or UI image and visible state in each evidence cell. For an unstated blocking rule use DECISION-001, etc., and explain what is unstated in evidence_b. Leave questions empty if nothing blocks the review. Do not review the testcase workbook or ask questions in chat during this turn.",
            ...(additionalContext ? ["Additional user context (not a requirements source):", additionalContext] : [])
        ].join("\n"),
        async nextPrompt(nextSignal) {
            if (!submitted) {
                const register = validateRegister(await readJson(registerPath, "The requirements register"));
                const answers = await getAnswers(register, nextSignal);
                nextSignal.throwIfAborted();
                submitted = {
                    ...register,
                    questions: register.questions.map(row => ({ ...row, answer: answers[row.id], clarifications: [] }))
                };
                await fs.writeFile(answersPath, JSON.stringify(submitted, null, 2), { flag: "wx" });

                emit({ type: "phase", phase: "comparing" });
                await fs.writeFile(stagedWorkbook, workbook.contents, { flag: "wx" });
                await runPython(cwd, nextSignal, "Could not read the reviewed workbook", "review_artifacts.py",
                    "extract-workbook", stagedWorkbook, "--out", parsedWorkbook);
                await fs.mkdir(artifactDir);
                return comparisonPrompt();
            }

            const [request, reportExists] = await Promise.all([
                readJson(clarificationPath, "The clarification request", { optional: true }),
                hasGapReport(gapReport)
            ]);
            if (reportExists) {
                if (request !== undefined) throw new Error("Copilot wrote both a gap report and a request for clarification.");
                return undefined;
            }
            if (request === undefined) {
                if (retriedMissingOutput) {
                    throw new Error("Copilot did not write a gap report or a clarification request after a retry. Check the run activity for details.");
                }
                retriedMissingOutput = true;
                return comparisonPrompt(" OUTPUT_RETRY",
                    "Your previous turn did not create an output file. Write the clarification request if any decision remains open; otherwise write the gap report.");
            }

            const questions = getClarificationQuestions(request, submitted.questions);
            const answers = await getAnswers({ ...submitted, questions }, nextSignal, true);
            nextSignal.throwIfAborted();
            const focusedQuestions = new Map(questions.map(row => [row.id, row.question]));
            for (const row of submitted.questions) {
                if (focusedQuestions.has(row.id)) {
                    row.clarifications.push({ question: focusedQuestions.get(row.id), answer: answers[row.id] });
                }
            }
            await fs.writeFile(answersPath, JSON.stringify(submitted, null, 2));
            await fs.unlink(clarificationPath);
            retriedMissingOutput = false;
            emit({ type: "phase", phase: "comparing" });
            return comparisonPrompt(" FOLLOW_UP", "The user submitted follow-up answers. Re-read the updated answers file before continuing.");
        }
    });

    if (stopReason !== "end_turn") return stopReason;
    signal.throwIfAborted();
    emit({ type: "phase", phase: "rendering" });
    await runPython(cwd, signal, "Could not generate the validated PDF and workbook", "review_artifacts.py",
        "finalize", "--workspace-root", directory, "--function-key", functionKey,
        "--reviewed-xlsx", stagedWorkbook);
    await fs.mkdir(reportDirectory, { recursive: true });
    const reportPdf = path.join(reportDirectory, `${runId}.pdf`);
    const reportWorkbook = path.join(reportDirectory, `${runId}.xlsx`);
    const reportWorkbookPreview = path.join(reportDirectory, `${runId}.json`);
    try {
        await fs.copyFile(path.join(artifactDir, "report.pdf"), reportPdf, constants.COPYFILE_EXCL);
        await fs.copyFile(path.join(artifactDir, "reviewed_testcases_with_remarks.xlsx"), reportWorkbook, constants.COPYFILE_EXCL);
        await fs.copyFile(path.join(artifactDir, "workbook_preview.json"), reportWorkbookPreview, constants.COPYFILE_EXCL);
    } catch (error) {
        await Promise.all([
            fs.rm(reportPdf, { force: true }),
            fs.rm(reportWorkbook, { force: true }),
            fs.rm(reportWorkbookPreview, { force: true })
        ]);
        throw error;
    }
    emit({
        type: "report",
        functionKey,
        title: metadata.title,
        url: `/reports/${runId}/preview`,
        downloadUrl: `/reports/${runId}/download`,
        workbookUrl: `/reports/${runId}/workbook`,
        workbookPreviewUrl: `/reports/${runId}/workbook-preview`
    });
    return stopReason;
}

module.exports = { REVIEW_AGENT, parseReviewAnswers, runReview };
