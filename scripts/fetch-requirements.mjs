#!/usr/bin/env node
/**
 * Fetch the latest published Confluence DR by URL and/or Function Key through the Confluence REST API
 * (v2, falling back to v1), with a Jira issue attachment fallback for missing workbooks. Writes specs/<FunctionKey>/raw/,
 * raw/digest.md, and a pending grill pack.
 *
 *   npm run feature:fetch -- --url "https://tdem.atlassian.net/wiki/spaces/TC1/pages/<id>/..."
 *   npm run feature:fetch -- https://tdem.atlassian.net/wiki/spaces/TC1/pages/<id>/...
 *   npm run feature:fetch -- WCRM020104
 *   npm run feature:fetch -- WCRM020104 --url "https://..."
 *   npm run feature:fetch -- WCRM020104 --force     # rebuild the grill even when the sources are unchanged
 *   npm run feature:fetch -- WCRM020104 --no-figma  # skip the Figma snapshot (taken when Figma desktop is reachable)
 *
 * Re-running is cheap: attachments whose Confluence version is unchanged are not downloaded again, and
 * when the page and attachment versions all match the grill, the grill (conflicts, review, completion state)
 * is kept as it is.
 */
import fs from "node:fs";
import path from "node:path";
import { workflowRoot } from "./lib/workspace.mjs";
import {
  XLSX_PREFIXES,
  IMAGE_EXTS,
  FUNCTION_KEY_SAFE_RE,
  featureDir,
  rawDir,
  loadConfluenceEnv,
  findDrPage,
  fetchPageDetail,
  pageWebUrl,
  extractFilenames,
  extractUxDesignFromStorage,
  extractFigmaLinks,
  pickXlsxByPrefix,
  pickJiraXlsxByPrefix,
  listAttachments,
  listJiraAttachments,
  jiraBytes,
  safeFilename,
  storageToMarkdown,
  workbookToMarkdown,
  buildIdentification,
  renderGrillMarkdown,
  sourceFingerprint,
  describeSourceChanges,
  GRILL_JSON,
  GRILL_MD,
  writeJson,
  readJson,
  ensureDir,
  resetDirFiles,
  confluenceBytes,
  parsePageIdFromUrl,
  looksLikeConfluenceUrl,
  extractFunctionKey,
} from "./lib/requirement-ingest.mjs";
import { CHANGES_JSON, DIGEST_MD, diffEvidence, loadEvidence, writeDigest } from "./lib/requirement-digest.mjs";
import { snapshotFigma } from "./lib/figma-snapshot.mjs";

function parseArgs(argv) {
  const args = { functionKey: null, jiraIssueKey: null, url: null, force: false, figma: true };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--url") args.url = argv[++i];
    else if (a === "--force") args.force = true;
    else if (a === "--no-figma") args.figma = false;
    else if (a === "--function-key") args.functionKey = argv[++i];
    else if (a === "--jira-issue-key") args.jiraIssueKey = argv[++i];
    else if (a.startsWith("-")) {
      console.error(`Unknown flag: ${a}`);
      process.exit(1);
    } else rest.push(a);
  }
  for (const token of rest) {
    if (looksLikeConfluenceUrl(token)) args.url = args.url || token;
    else args.functionKey = args.functionKey || token;
  }
  return args;
}

function usage() {
  console.error(
    [
      "Usage:",
      "  npm run feature:fetch -- --url <DR_URL>",
      "  npm run feature:fetch -- <DR_URL>",
      "  npm run feature:fetch -- <FUNCTION_KEY>",
      "  npm run feature:fetch -- <FUNCTION_KEY> --url <DR_URL>",
      "  add --jira-issue-key <KEY> when Jira attachments belong to a different issue",
      "  add --force to rebuild the grill even when the sources are unchanged",
    ].join("\n"),
  );
}

function readJsonSafe(file) {
  try {
    return fs.existsSync(file) ? readJson(file) : null;
  } catch {
    return null;
  }
}

/** Download an attachment unless the same source version is already on disk. */
async function syncAttachment(env, att, target, previous) {
  const cached = previous?.[att.title];
  const source = att.source || "confluence";
  const cachedSource = cached?.source || "confluence";
  if (cached && cachedSource === source && cached.version != null && cached.version === att.version && fs.existsSync(target)) {
    return { ok: true, downloaded: false };
  }
  const bytes = att.download
    ? source === "jira" ? await jiraBytes(env, att.download) : await confluenceBytes(env, att.download)
    : null;
  if (!bytes) return { ok: false, downloaded: false };
  fs.writeFileSync(target, bytes);
  return { ok: true, downloaded: true };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.functionKey && !args.url) {
    usage();
    process.exit(1);
  }
  if (args.functionKey && !FUNCTION_KEY_SAFE_RE.test(args.functionKey)) {
    console.error("Function key contains unsupported characters.");
    process.exit(1);
  }
  if (args.jiraIssueKey && !FUNCTION_KEY_SAFE_RE.test(args.jiraIssueKey)) {
    console.error("Jira issue key contains unsupported characters.");
    process.exit(1);
  }

  const cwd = workflowRoot;
  const env = loadConfluenceEnv(cwd);

  let listed;
  if (args.url) {
    const id = parsePageIdFromUrl(args.url);
    if (!id) {
      throw new Error("Could not resolve a Confluence page id. Pass --url with /pages/<id>.");
    }
    listed = { id };
  } else {
    listed = await findDrPage(env, args.functionKey);
  }
  if (!listed?.id) {
    throw new Error("Could not resolve a Confluence page id. Pass --url with /pages/<id>.");
  }

  const page = await fetchPageDetail(env, listed.id);
  const url = pageWebUrl(env, page);
  const storage = page.body?.storage?.value || "";
  const markdown = storageToMarkdown(storage);
  const title = page.title || args.functionKey || listed.id;
  const derivedKey = extractFunctionKey({
    title,
    url: args.url || url,
    markdown,
  });
  const key = args.functionKey || derivedKey;
  if (!key) {
    throw new Error(
      "Could not derive a Function Key from the page title or URL. Pass --function-key <KEY>.",
    );
  }
  if (args.functionKey && derivedKey && args.functionKey !== derivedKey) {
    console.log(`[feature:fetch] note: page suggests ${derivedKey}; using provided ${args.functionKey}`);
  }

  const root = featureDir(cwd, key);
  const raw = rawDir(cwd, key);
  ensureDir(path.join(raw, "images"));
  ensureDir(path.join(raw, "xlsx"));
  ensureDir(path.join(raw, "sheets"));

  const previous = readJsonSafe(path.join(root, GRILL_JSON));
  const previousManifest = readJsonSafe(path.join(raw, "manifest.json"));
  const before = fs.existsSync(path.join(raw, "page.md")) ? loadEvidence(root) : null;

  writeJson(path.join(raw, "meta.json"), {
    functionKey: key,
    source_url: url,
    id: page.id,
    title,
    space_key: page.space?.key ?? env.spaceKey,
    version: page.version?.number ?? null,
    when: page.version?.when ?? null,
    api: page.apiVersion ?? null,
    envFile: env.envFile,
    parentId: env.parentId,
  });
  fs.writeFileSync(path.join(raw, "page.md"), `# ${title}\n\n${markdown}`, "utf8");

  const ux = extractUxDesignFromStorage(storage);
  if (ux.found) {
    fs.writeFileSync(path.join(raw, "ux-design.md"), `# UX Design\n\n${storageToMarkdown(ux.html)}`, "utf8");
  } else if (fs.existsSync(path.join(raw, "ux-design.md"))) {
    fs.unlinkSync(path.join(raw, "ux-design.md"));
  }

  const visibleImages = ux.screens.map((s) => s.image);
  const bodyFiles = extractFilenames(storage, false);
  const attachments = await listAttachments(env, page.id, page.apiVersion);
  const byTitle = new Map(attachments.map((a) => [a.title, a]));
  const previousAttachments = previousManifest?.attachments || {};
  const used = {};
  let downloaded = 0;

  const imageNames = [];
  const missing = [];
  if (!ux.found) missing.push("UX Design section");
  else if (!ux.screens.length) missing.push("UX Design screen image");

  // The UI is generated from Figma through the Dev Mode MCP server, so the design link is a required input.
  const figma = ux.found ? extractFigmaLinks(ux.html, "dr-page:UX Design") : extractFigmaLinks(storage, "dr-page");
  if (!figma.length) missing.push("UX Figma link");
  else if (!figma.some((link) => link.nodeId)) missing.push("UX Figma node-id (link points at the whole file)");

  for (const name of visibleImages) {
    const att = byTitle.get(name);
    const safe = safeFilename(name);
    const result = att ? await syncAttachment(env, att, path.join(raw, "images", safe), previousAttachments) : { ok: false };
    if (!result.ok) {
      missing.push(name);
      continue;
    }
    if (result.downloaded) downloaded += 1;
    used[name] = { id: att.id, version: att.version, file: safe };
    imageNames.push(safe);
  }
  resetDirFiles(path.join(raw, "images"), [...imageNames, "manifest.json"]);
  writeJson(path.join(raw, "images", "manifest.json"), {
    page_id: page.id,
    images: imageNames,
    screens: ux.screens,
    skipped_not_ux_design: ux.skippedOutside,
    skipped_not_on_page: attachments
      .map((a) => a.title)
      .filter((n) => n && !visibleImages.includes(n) && IMAGE_EXTS.has(path.posix.extname(n).toLowerCase())),
    missing_from_attachments: missing.filter((n) => IMAGE_EXTS.has(path.posix.extname(n).toLowerCase())),
  });

  const picked = pickXlsxByPrefix(bodyFiles, attachments);
  let jiraAttachments = [];
  const jiraIssueKey = args.jiraIssueKey || key;
  let jiraLookupError = null;
  const missingPrefixes = XLSX_PREFIXES.filter((prefix) => !picked[prefix]);
  if (missingPrefixes.length) {
    try {
      jiraAttachments = await listJiraAttachments(env, jiraIssueKey);
      const jiraPicked = pickJiraXlsxByPrefix(jiraAttachments, key, missingPrefixes);
      for (const prefix of missingPrefixes) {
        if (jiraPicked[prefix]) picked[prefix] = jiraPicked[prefix];
      }
    } catch (err) {
      jiraLookupError = err.message;
    }
  }
  const jiraByTitle = new Map(jiraAttachments.map((attachment) => [attachment.title, attachment]));
  const xlsxSaved = {};
  const sheetIndex = [];
  for (const prefix of XLSX_PREFIXES) {
    const sheetFile = path.join(raw, "sheets", `${prefix.replace(/_$/, "")}.md`);
    const name = picked[prefix];
    if (!name) {
      missing.push(`${prefix}*`);
      if (fs.existsSync(sheetFile)) fs.unlinkSync(sheetFile);
      continue;
    }
    const att = jiraByTitle.get(name) || byTitle.get(name);
    const safe = safeFilename(name);
    const filePath = path.join(raw, "xlsx", safe);
    const result = att ? await syncAttachment(env, att, filePath, previousAttachments) : { ok: false };
    if (!result.ok) {
      missing.push(name);
      continue;
    }
    if (result.downloaded) downloaded += 1;
    used[name] = { id: att.id, version: att.version, file: safe, source: att.source || "confluence" };
    xlsxSaved[prefix] = safe;
    try {
      const converted = await workbookToMarkdown(filePath);
      fs.writeFileSync(sheetFile, converted.markdown, "utf8");
      for (const sheet of converted.sheets) {
        sheetIndex.push({ workbook: safe, name: sheet.name, rows: sheet.rows });
      }
    } catch (err) {
      missing.push(`${name} (sheet convert failed: ${err.message})`);
    }
  }
  resetDirFiles(path.join(raw, "xlsx"), Object.values(xlsxSaved));

  const sources = {
    api: page.apiVersion ?? null,
    page: { id: String(page.id), version: page.version?.number ?? null, when: page.version?.when ?? null },
    attachments: used,
  };
  const fingerprint = sourceFingerprint(sources);
  const unchanged = Boolean(previous) && !args.force && previous.status !== "rejected" && sameSources(previous, sources, fingerprint);

  let pack;
  if (unchanged) {
    // Same evidence as the grill on disk: keep the analyst's conflicts, review, corrections, and completion state.
    pack = previous;
    if (!pack.sources) pack.sources = { ...sources, fingerprint };
  } else {
    pack = buildIdentification({
      functionKey: key,
      page,
      url,
      markdown,
      images: imageNames,
      xlsx: xlsxSaved,
      sheetIndex,
      missing,
      screens: ux.screens,
      figma,
      sources,
    });
    carryForward(pack, previous);
  }

  const changes = previous && !unchanged ? describeSourceChanges(previous.sources ?? legacySources(previous, sources), sources) : [];
  const changesFile = path.join(raw, CHANGES_JSON);
  if (previous && !unchanged && before) {
    writeJson(changesFile, {
      from: `v${previous.page?.version ?? "?"}`,
      to: `v${sources.page.version ?? "?"}`,
      at: new Date().toISOString(),
      summary: changes.length ? changes : ["grill rebuilt (--force or previous grill rejected)"],
      details: diffEvidence(before, loadEvidence(root)),
    });
  } else if (!previous && fs.existsSync(changesFile)) {
    fs.unlinkSync(changesFile);
  }

  writeJson(path.join(raw, "manifest.json"), {
    functionKey: key,
    url,
    title,
    api: page.apiVersion ?? null,
    images: imageNames,
    screens: ux.screens,
    figma,
    skipped_not_ux_design: ux.skippedOutside,
    xlsx: xlsxSaved,
    attachments: used,
    fingerprint,
    grill: pack.status,
  });

  // The digest reads manifest.json, grill.json (validations, screens, missing, Figma links), and the Figma
  // snapshot, so write the grill, try the snapshot, then the digest; then record the candidate count on the grill.
  writeJson(path.join(root, GRILL_JSON), pack);
  const figmaSnapshot = args.figma ? await trySnapshotFigma(root, key, cwd) : { skipped: true };
  const digest = writeDigest(root);
  pack.identified = {
    ...(pack.identified || {}),
    candidateCount: digest.candidates.length,
    candidateIds: digest.candidates.map(({ id }) => id),
  };
  writeJson(path.join(root, GRILL_JSON), pack);
  fs.writeFileSync(path.join(root, GRILL_MD), renderGrillMarkdown(pack), "utf8");
  for (const name of ["ui-grill.json", "ui-grill.md", "api-grill.json", "api-grill.md"]) {
    const stale = path.join(root, name);
    if (fs.existsSync(stale)) fs.unlinkSync(stale);
  }

  if (!fs.existsSync(path.join(root, "sources.md"))) {
    fs.writeFileSync(
      path.join(root, "sources.md"),
      `# ${key} Sources\n\nFetched from published DR. Fill after grill is agreed.\n`,
      "utf8"
    );
  }

  const identified = pack.identified || {};
  const rel = (file) => path.relative(cwd, file);
  console.log(`[feature:fetch] ${key}  ${title}`);
  console.log(`  page: v${sources.page.version ?? "?"} (${sources.page.when ?? "?"}) via REST ${page.apiVersion}  ${url}`);
  console.log(`  attachments: ${Object.keys(used).length} used, ${downloaded} downloaded, ${Object.keys(used).length - downloaded} unchanged`);
  if (missingPrefixes.length) {
    console.log(`  Jira attachment fallback: ${jiraIssueKey}, ${jiraAttachments.length} attachment(s) found`);
    if (jiraLookupError) console.log(`  Jira attachment fallback unavailable: ${jiraLookupError}`);
  }
  if (!ux.found) console.log("  UX Design: not found — no screen images fetched");
  else if (ux.screens.length) console.log(`  UX Design: ${ux.screens.length} screen(s) ${ux.screens.map((s) => `${s.id}=${s.image}`).join(", ")}`);
  else console.log("  UX Design: section present but no screen image");
  if (!figma.length) console.log("  Figma: no link under UX Design — screen generation is blocked until one is agreed");
  for (const link of figma) console.log(`  Figma: file ${link.fileKey} node ${link.nodeId ?? "(none)"}`);
  console.log(`  xlsx: ${Object.values(xlsxSaved).join(", ") || "(none)"}`);
  console.log(
    `  identified: fields=${identified.fields?.length ?? 0} actions=${identified.actions?.length ?? 0} apis=${identified.apis?.length ?? 0} validations=${identified.validations?.length ?? 0} missing=${identified.missing?.length ?? 0}`,
  );
  if (figmaSnapshot.ok) {
    console.log(`  figma snapshot: ${rel(path.join(raw, "figma", "inventory.md"))} (${figmaSnapshot.screens.map((s) => s.inventory.nodeId).join(", ")})`);
  } else if (!figmaSnapshot.skipped && figmaSnapshot.reason !== "no-link") {
    console.log(`  figma snapshot: not taken — ${(figmaSnapshot.warnings || []).join("; ")} Then run: npm run feature:figma -- ${key}`);
  }
  console.log(`  digest: ${rel(path.join(raw, DIGEST_MD))} (${(digest.bytes / 1024).toFixed(1)} KB, ${digest.candidates.length} cross-check candidates)`);
  if (unchanged) {
    console.log(`  sources unchanged since the grill was built — grill kept (status=${pack.status}, conflicts=${identified.conflicts?.length ?? 0})`);
  } else if (previous) {
    console.log(`  sources changed: ${changes.join("; ") || "rebuilt"} — see ${rel(changesFile)}`);
    if (previous.status === "agreed") console.log("  previous grill completion no longer applies; grill is pending_review again");
    if (identified.previousConflicts?.conflicts?.length) {
      console.log(`  ${identified.previousConflicts.conflicts.length} conflict(s) from the previous grill kept under identified.previousConflicts for re-verification`);
    }
  }
  console.log(`  grill: ${pack.status} -> ${rel(path.join(root, GRILL_MD))}`);
}

/** Best-effort Figma snapshot; a missing link or a closed Figma desktop never fails the fetch. */
async function trySnapshotFigma(root, key, cwd) {
  try {
    return await snapshotFigma({ root, key, workflowRoot: cwd, connectTimeoutMs: 2500 });
  } catch (err) {
    return { ok: false, reason: "error", warnings: [err.message] };
  }
}

/** Same page version and attachment versions as the grill was built from. Grills without a fingerprint compare page version only. */
function sameSources(previous, sources, fingerprint) {
  if (previous.sources?.fingerprint) return previous.sources.fingerprint === fingerprint;
  return previous.page?.version != null && previous.page.version === sources.page.version;
}

/** Grills written before attachment versions were recorded: only the page version is known. */
function legacySources(previous, current) {
  return { page: { id: previous.page?.id, version: previous.page?.version }, attachments: current.attachments };
}

/** Keep earlier conflict work visible for re-verification, and a developer-supplied Figma link the DR still lacks. */
function carryForward(pack, previous) {
  const prior = previous?.identified;
  if (!prior) return;
  if (prior.conflicts?.length) {
    pack.identified.previousConflicts = {
      fromVersion: `page v${previous.page?.version ?? "?"}${previous.status === "agreed" ? ", grill completed" : ""}`,
      conflicts: prior.conflicts,
    };
  }
  const decisions = (prior.figma || []).filter((link) => /^developer-decision/.test(link.source || ""));
  if (!pack.identified.figma?.length && decisions.length) {
    pack.identified.figma = decisions;
    pack.identified.missing = (pack.identified.missing || []).filter((m) => m !== "UX Figma link");
  }
}

main().catch((err) => {
  console.error(`[feature:fetch] ${err.message}`);
  for (let cause = err.cause; cause; cause = cause.cause) {
    const details = [cause.code, cause.message].filter(Boolean).join(": ");
    if (details) console.error(`  caused by: ${details}`);
  }
  process.exit(1);
});
