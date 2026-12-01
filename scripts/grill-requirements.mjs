#!/usr/bin/env node
/**
 * One requirements review for a fetched DR. UI and API share this grill.
 *
 *   npm run feature:grill -- WCRM020104                                  # re-render grill.md, print register status
 *   npm run feature:grill -- WCRM020104 --checked all                    # mark comparisons checked (or a,b,c)
 *   npm run feature:grill -- WCRM020104 --resolve CONFLICT-001 --answer "<developer's exact words>" [--resolve … --answer …]
 *   npm run feature:grill -- WCRM020104 --decision "<gap question>" --answer "<developer's exact words>"   # -> developer-decision-NNN
 *   npm run feature:grill -- WCRM020104 --candidate CHK-01 --disposition dismissed --rationale "<reason>"
 *   npm run feature:grill -- WCRM020104 --candidate CHK-02 --disposition conflict --conflict-id CONFLICT-001
 *   npm run feature:grill -- WCRM020104 --candidate CHK-03 --disposition gap --blocking false --question "<question>" --rationale "<impact>"
 *   npm run feature:grill -- WCRM020104 --reject --reason "Wrong page"
 *   npm run feature:grill -- WCRM020104 --reopen --reason "<developer's correction request>"   # agreed -> pending_review
 */
import fs from "node:fs";
import path from "node:path";
import { workflowRoot } from "./lib/workspace.mjs";
import {
  featureDir,
  GRILL_JSON,
  GRILL_MD,
  REQUIRED_CONFLICT_COMPARISONS,
  renderGrillMarkdown,
  validateGrillForCompletion,
  writeJson,
  readJson,
} from "./lib/requirement-ingest.mjs";

const SPLIT_FILES = ["ui-grill.json", "ui-grill.md", "api-grill.json", "api-grill.md"];

function parseArgs(argv) {
  const args = {
    functionKey: null,
    reject: false,
    reopen: false,
    notes: "",
    checked: [],
    resolutions: [],
    decisions: [],
    candidateReviews: [],
    candidateLinkClears: [],
  };
  const rest = [];
  let awaitingAnswer = null;
  let currentCandidateReview = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--agree" || a === "--by") {
      fail("Separate grill approval and approver names have been removed. The grill is marked agreed automatically when its reviews and answers are complete.");
    } else if (a === "--reject") args.reject = true;
    else if (a === "--reopen") args.reopen = true;
    else if (a === "--ui" || a === "--api") {
      console.log("[feature:grill] One grill covers the screen and the APIs. Ignoring " + a + ".");
    } else if (a === "--reason") args.notes = argv[++i] || "";
    else if (a === "--checked") args.checked.push(...String(argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean));
    else if (a === "--candidate") {
      currentCandidateReview = { id: argv[++i] || "" };
      args.candidateReviews.push(currentCandidateReview);
    } else if (a === "--disposition") {
      if (!currentCandidateReview) fail("--disposition must follow --candidate <CHK-ID>.");
      currentCandidateReview.disposition = argv[++i] || "";
    } else if (a === "--conflict-id") {
      if (!currentCandidateReview) fail("--conflict-id must follow --candidate <CHK-ID>.");
      currentCandidateReview.conflictId = argv[++i] || "";
    } else if (a === "--blocking") {
      if (!currentCandidateReview) fail("--blocking must follow --candidate <CHK-ID>.");
      const value = String(argv[++i] || "").toLowerCase();
      if (!["true", "false"].includes(value)) fail("--blocking must be true or false.");
      currentCandidateReview.blocking = value === "true";
    } else if (a === "--question") {
      if (!currentCandidateReview) fail("--question must follow --candidate <CHK-ID>.");
      currentCandidateReview.question = argv[++i] || "";
    } else if (a === "--rationale") {
      if (!currentCandidateReview) fail("--rationale must follow --candidate <CHK-ID>.");
      currentCandidateReview.rationale = argv[++i] || "";
    } else if (a === "--decision-id") {
      if (!currentCandidateReview) fail("--decision-id must follow --candidate <CHK-ID>.");
      currentCandidateReview.decisionId = argv[++i] || "";
    } else if (a === "--clear-candidate-link") {
      args.candidateLinkClears.push(argv[++i] || "");
    }
    else if (a === "--resolve") {
      awaitingAnswer = { id: argv[++i] || "", answer: null };
      args.resolutions.push(awaitingAnswer);
    } else if (a === "--decision") {
      awaitingAnswer = { question: argv[++i] || "", answer: null };
      args.decisions.push(awaitingAnswer);
    } else if (a === "--answer") {
      if (!awaitingAnswer) {
        console.error("--answer must follow --resolve <CONFLICT-ID> or --decision \"<gap question>\".");
        process.exit(1);
      }
      awaitingAnswer.answer = argv[++i] || "";
      awaitingAnswer = null;
    } else if (a.startsWith("-")) {
      console.error(`Unknown flag: ${a}`);
      process.exit(1);
    } else rest.push(a);
  }
  args.functionKey = rest[0];
  return args;
}

function removeSplitFiles(root) {
  for (const name of SPLIT_FILES) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

function fail(message) {
  console.error(`[feature:grill] ${message}`);
  process.exit(1);
}

function applyChecked(pack, ids) {
  const known = REQUIRED_CONFLICT_COMPARISONS.map((c) => c.id);
  const targets = ids.includes("all") ? known : ids;
  const unknown = targets.filter((id) => !known.includes(id));
  if (unknown.length) fail(`Unknown comparison id(s): ${unknown.join(", ")}. Use: ${known.join(", ")}, or all.`);
  const identified = (pack.identified ||= {});
  const reviews = new Map((identified.conflictReview || []).map((r) => [r.id, r]));
  identified.conflictReview = known.map((id) => {
    const review = reviews.get(id) || { id, status: "pending" };
    return targets.includes(id) ? { ...review, status: "checked" } : review;
  });
}

function applyResolutions(pack, resolutions) {
  const conflicts = pack.identified?.conflicts || [];
  for (const { id, answer } of resolutions) {
    if (!String(answer ?? "").trim()) fail(`--resolve ${id} needs --answer "<the developer's answer>".`);
    const conflict = conflicts.find((c) => c.id === id);
    if (!conflict) fail(`No conflict ${id} in grill.json. Known: ${conflicts.map((c) => c.id).join(", ") || "(none)"}.`);
    conflict.resolution = answer.trim();
  }
}

function applyCandidateReviews(pack, candidateReviews) {
  const identified = (pack.identified ||= {});
  if (!Array.isArray(identified.candidateIds)) {
    fail("Current digest candidate IDs are missing; run feature:fetch before classifying candidates.");
  }
  const candidateIds = identified.candidateIds;
  const known = new Set(candidateIds);
  const edits = new Map();
  for (const review of candidateReviews) {
    if (!known.has(review.id)) fail(`Unknown candidate ${review.id}. Current digest candidates: ${candidateIds.join(", ") || "(none)"}.`);
    if (edits.has(review.id)) fail(`Candidate ${review.id} is classified more than once in this command.`);
    if (review.disposition === "dismissed") {
      if (!String(review.rationale || "").trim()) fail(`Dismissed candidate ${review.id} needs --rationale "<why this is not a real difference>".`);
    } else if (review.disposition === "conflict") {
      if (!String(review.conflictId || "").trim()) fail(`Conflict candidate ${review.id} needs --conflict-id <CONFLICT-ID>.`);
      if (!(identified.conflicts || []).some((conflict) => conflict.id === review.conflictId)) {
        fail(`Candidate ${review.id} references unknown conflict ${review.conflictId}.`);
      }
    } else if (review.disposition === "gap") {
      if (typeof review.blocking !== "boolean") fail(`Gap candidate ${review.id} needs --blocking true|false.`);
      if (!String(review.question || "").trim()) fail(`Gap candidate ${review.id} needs --question "<missing fact>".`);
      if (!String(review.rationale || "").trim()) fail(`Gap candidate ${review.id} needs --rationale "<impact/why nonblocking>".`);
      if (review.decisionId && !(identified.decisions || []).some((decision) => decision.id === review.decisionId)) {
        fail(`Gap candidate ${review.id} references unknown decision ${review.decisionId}.`);
      }
    } else {
      fail(`Candidate ${review.id} needs --disposition conflict|gap|dismissed.`);
    }
    edits.set(review.id, review);
  }

  const existing = new Map((identified.candidateReviews || []).map((review) => [review.id, review]));
  for (const [id, review] of edits) existing.set(id, review);
  identified.candidateReviews = candidateIds.filter((id) => existing.has(id)).map((id) => existing.get(id));
}

function clearCandidateLinks(pack, conflictIds) {
  const conflicts = pack.identified?.conflicts || [];
  for (const id of conflictIds) {
    const conflict = conflicts.find((item) => item.id === id);
    if (!conflict) fail(`Cannot clear candidate link: unknown conflict ${id}.`);
    delete conflict.candidate;
  }
}

/** Developer answers to gap questions become numbered decisions that the contract cites as developer-decision-NNN sources. */
function applyDecisions(pack, decisions) {
  const identified = (pack.identified ||= {});
  const list = (identified.decisions ||= []);
  for (const { question, answer } of decisions) {
    if (!String(question).trim()) fail("--decision needs the gap question text.");
    if (!String(answer ?? "").trim()) fail(`--decision "${question}" needs --answer "<the developer's answer>".`);
    const existing = list.find((d) => d.question.trim().toLowerCase() === question.trim().toLowerCase());
    if (existing) {
      existing.answer = answer.trim();
      continue;
    }
    const next = list.reduce((max, d) => Math.max(max, Number(String(d.id).match(/(\d+)$/)?.[1] || 0)), 0) + 1;
    list.push({ id: `developer-decision-${String(next).padStart(3, "0")}`, question: question.trim(), answer: answer.trim() });
  }
}

function printStatus(pack) {
  const identified = pack.identified || {};
  const reviews = identified.conflictReview || [];
  const pending = REQUIRED_CONFLICT_COMPARISONS.filter(({ id }) => reviews.find((r) => r.id === id)?.status !== "checked").map((c) => c.id);
  const candidateIds = Array.isArray(identified.candidateIds) ? identified.candidateIds : [];
  const candidateReviews = Array.isArray(identified.candidateReviews) ? identified.candidateReviews : [];
  const reviewedCandidates = new Set(candidateReviews.map((review) => review.id));
  const pendingCandidates = candidateIds.filter((id) => !reviewedCandidates.has(id));
  const conflicts = identified.conflicts || [];
  const unresolved = conflicts.filter((c) => !String(c.resolution || "").trim()).map((c) => c.id);
  console.log(
    `  register: reviews ${REQUIRED_CONFLICT_COMPARISONS.length - pending.length}/${REQUIRED_CONFLICT_COMPARISONS.length} checked${pending.length ? ` (pending: ${pending.join(", ")})` : ""}` +
      ` · conflicts ${conflicts.length}${unresolved.length ? ` (unresolved: ${unresolved.join(", ")})` : ""}` +
      `${identified.decisions?.length ? ` · decisions ${identified.decisions.length}` : ""}` +
      `${identified.candidateCount != null ? ` · candidates ${candidateIds.length - pendingCandidates.length}/${candidateIds.length} classified${pendingCandidates.length ? ` (pending: ${pendingCandidates.join(", ")})` : ""}` : ""}` +
      `${identified.previousConflicts?.conflicts?.length ? ` · previous-version conflicts ${identified.previousConflicts.conflicts.length}` : ""}`,
  );
  console.log(
    `  scope: fields=${identified.fields?.length ?? 0}  actions=${identified.actions?.length ?? 0}  apis=${identified.apis?.length ?? 0}  validations=${identified.validations?.length ?? 0}  missing=${identified.missing?.length ?? 0}`,
  );
  return { pending, unresolved };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.functionKey) {
    console.error(
      'Usage: npm run feature:grill -- <FUNCTION_KEY> [--checked all|<ids>] [--resolve <ID> --answer "<text>"] [--decision "<gap>" --answer "<text>"] [--candidate <CHK-ID> --disposition conflict|gap|dismissed ...] [--reject --reason "<text>"] [--reopen --reason "<correction>"]',
    );
    process.exit(1);
  }
  if (args.reject && args.reopen) fail("Use only one of --reject or --reopen.");
  const root = featureDir(workflowRoot, args.functionKey);
  const grillFile = path.join(root, GRILL_JSON);
  if (!fs.existsSync(grillFile)) {
    fail(`Missing ${grillFile}. Run npm run feature:fetch -- ${args.functionKey} first.`);
  }
  const pack = readJson(grillFile);
  if (args.reopen) {
    if (pack.status !== "agreed") fail(`--reopen applies to an agreed grill; status is ${pack.status}.`);
    if (!args.notes.trim()) fail('--reopen requires --reason "<correction the developer requested>".');
    pack.previousAgreement = { ...pack.agreement, reopenedAt: new Date().toISOString(), reopenReason: args.notes.trim() };
    pack.status = "pending_review";
    pack.agreement = null;
  }
  const editing = args.checked.length || args.resolutions.length || args.decisions.length || args.candidateReviews.length || args.candidateLinkClears.length;
  if (editing && pack.status === "rejected") {
    fail("This grill was rejected. Re-fetch the requirements before continuing.");
  }
  if (editing && pack.status === "agreed") {
    fail('grill.json is agreed. Only a developer-requested correction reopens it: --reopen --reason "<request>".');
  }
  if (args.checked.length) applyChecked(pack, args.checked);
  if (args.resolutions.length) applyResolutions(pack, args.resolutions);
  if (args.decisions.length) applyDecisions(pack, args.decisions);
  if (args.candidateReviews.length) applyCandidateReviews(pack, args.candidateReviews);
  if (args.candidateLinkClears.length) clearCandidateLinks(pack, args.candidateLinkClears);

  if (args.reject) {
    if (!args.notes.trim()) fail('--reject requires --reason "<developer reason>".');
    pack.status = "rejected";
    pack.agreement = {
      at: new Date().toISOString(),
      notes: args.notes.trim(),
    };
  } else if (editing && !args.reopen && pack.status === "pending_review") {
    const reviewErrors = validateGrillForCompletion(pack);
    if (reviewErrors.length) {
      console.error("[feature:grill] Grill review is incomplete.");
      for (const error of reviewErrors) console.error(`  - ${error}`);
    } else {
      pack.status = "agreed";
      pack.agreement = {
        at: new Date().toISOString(),
        notes: null,
      };
    }
  }

  fs.writeFileSync(path.join(root, GRILL_MD), renderGrillMarkdown(pack), "utf8");
  writeJson(grillFile, pack);
  removeSplitFiles(root);

  console.log(`[feature:grill] ${args.functionKey}  status=${pack.status}`);
  console.log(`  ${path.relative(workflowRoot, path.join(root, GRILL_MD))}`);
  if (pack.page?.url) console.log(`  ${pack.page.url}`);
  const { pending, unresolved } = printStatus(pack);
  if (pack.status === "pending_review") {
    const completionErrors = validateGrillForCompletion(pack);
    if (completionErrors.length) console.log("  next: finish the register; the grill will be marked agreed automatically when all reviews and answers are complete");
    else console.log("  next: grill review is complete; run feature:grill with a review update to mark it agreed");
  }
  if (pack.status === "rejected") process.exit(2);
}

main();
