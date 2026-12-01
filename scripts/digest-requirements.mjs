#!/usr/bin/env node
/**
 * Rebuild specs/<FunctionKey>/raw/digest.md from the local raw/ files. No network.
 * feature:fetch already writes the digest; use this for features fetched before the digest existed.
 *
 *   npm run feature:digest -- WCRM030102
 *   npm run feature:digest -- WCRM030102 --reconvert   # also re-convert raw/xlsx into raw/sheets
 */
import fs from "node:fs";
import path from "node:path";
import { workflowRoot } from "./lib/workspace.mjs";
import { FUNCTION_KEY_SAFE_RE, XLSX_PREFIXES, featureDir, readJson, workbookToMarkdown } from "./lib/requirement-ingest.mjs";
import { DIGEST_MD, writeDigest } from "./lib/requirement-digest.mjs";

const args = process.argv.slice(2);
const key = args.find((a) => !a.startsWith("-"));
const reconvert = args.includes("--reconvert");
if (!key || !FUNCTION_KEY_SAFE_RE.test(key)) {
  console.error("Usage: npm run feature:digest -- <FUNCTION_KEY> [--reconvert]");
  process.exit(1);
}

const root = featureDir(workflowRoot, key);
if (!fs.existsSync(path.join(root, "raw", "page.md"))) {
  console.error(`[feature:digest] Missing ${path.join(root, "raw", "page.md")}. Run npm run feature:fetch -- ${key} first.`);
  process.exit(1);
}

if (reconvert) {
  const manifest = fs.existsSync(path.join(root, "raw", "manifest.json")) ? readJson(path.join(root, "raw", "manifest.json")) : {};
  for (const prefix of XLSX_PREFIXES) {
    const file = manifest.xlsx?.[prefix];
    const xlsx = file && path.join(root, "raw", "xlsx", file);
    if (!xlsx || !fs.existsSync(xlsx)) continue;
    const converted = await workbookToMarkdown(xlsx);
    fs.writeFileSync(path.join(root, "raw", "sheets", `${prefix.replace(/_$/, "")}.md`), converted.markdown, "utf8");
    console.log(`  re-converted ${file}`);
  }
}

const { candidates, bytes } = writeDigest(root);
const byReview = candidates.reduce((acc, c) => ({ ...acc, [c.review]: (acc[c.review] || 0) + 1 }), {});
console.log(`[feature:digest] ${key} -> ${path.relative(workflowRoot, path.join(root, "raw", DIGEST_MD))} (${(bytes / 1024).toFixed(1)} KB)`);
console.log(`  cross-check candidates: ${candidates.length}${candidates.length ? ` (${Object.entries(byReview).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}`);
