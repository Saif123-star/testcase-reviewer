import fs from "node:fs";
import path from "node:path";
import { specRoot } from "./workspace.mjs";

export const DEFAULT_PARENT_ID = "1673134837";
/** Toyota Function Key, e.g. WCRM010203 */
export const FUNCTION_KEY_TOYOTA_RE = /\b([A-Z]{2,8}\d{6,10})\b/i;
export const FUNCTION_KEY_SAFE_RE = /^[A-Za-z][A-Za-z0-9._-]{2,31}$/;
export const DEFAULT_SPACE_KEY = "TC1";
export const XLSX_PREFIXES = ["Item_Desc_", "API_Data_Map_Details_", "DATA_MAP_"];
export const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"]);

const AC_IMAGE_RE = /<ac:image\b[^>]*>.*?<\/ac:image>/gi;
const RI_FILENAME_RE = /ri:filename="([^"]+)"/gi;
const UNSAFE_FILENAME_RE = /[<>:"/\\|?*]/g;

export function featureDir(cwd, functionKey) {
  return path.join(specRoot, functionKey);
}

export function rawDir(cwd, functionKey) {
  return path.join(featureDir(cwd, functionKey), "raw");
}

export function loadDotEnvFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null || process.env[key] === "") process.env[key] = value;
  }
}

export function resolveEnvFiles(cwd) {
  const candidates = [
    process.env.CONFLUENCE_ENV_FILE,
    path.join(cwd, ".env"),
    path.resolve(cwd, "..", ".env"),
    path.resolve(cwd, "..", "..", "crm_dr_gen", "dr_creation_agent", ".env"),
    path.resolve(cwd, "..", "crm_dr_gen", "dr_creation_agent", ".env"),
    "D:\\toyota_crm\\crm_dr_gen\\dr_creation_agent\\.env",
  ].filter(Boolean);
  const seen = new Set();
  const files = [];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const n = path.normalize(p);
    if (seen.has(n)) continue;
    seen.add(n);
    files.push(p);
  }
  return files;
}

export function loadConfluenceEnv(cwd) {
  const files = resolveEnvFiles(cwd);
  for (const envFile of files) loadDotEnvFile(envFile);
  const envFile = files[0] ?? null;
  const base = (process.env.CONFLUENCE_BASE_URL || "").trim().replace(/\/+$/, "");
  const email = (process.env.CONFLUENCE_EMAIL || "").trim();
  const token = (process.env.CONFLUENCE_API_TOKEN || "").trim();
  const missing = [
    !base && "CONFLUENCE_BASE_URL",
    !email && "CONFLUENCE_EMAIL",
    !token && "CONFLUENCE_API_TOKEN",
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(
      `Missing ${missing.join(", ")}. Set CONFLUENCE_ENV_FILE to the DR agent .env or copy those keys.`
    );
  }
  return {
    base,
    email,
    token,
    envFile,
    spaceKey: (process.env.CONFLUENCE_SPACE_KEY || DEFAULT_SPACE_KEY).trim(),
    parentId: (process.env.CONFLUENCE_DR_PARENT_ID || DEFAULT_PARENT_ID).trim(),
    timeoutMs: Number(process.env.CONFLUENCE_TIMEOUT_SECONDS || "30") * 1000,
  };
}

export function confluenceHeaders(email, token) {
  const basic = Buffer.from(`${email}:${token}`).toString("base64");
  return {
    Accept: "application/json",
    Authorization: `Basic ${basic}`,
  };
}

/** Absolute URL for an API path, a `_links.next` cursor link, or an attachment download link. */
export function confluenceUrl(env, link) {
  const value = String(link || "");
  if (/^https?:\/\//i.test(value)) return value;
  const site = env.base.replace(/\/wiki$/, "");
  if (value.startsWith("/wiki/")) return site + value;
  return env.base + (value.startsWith("/") ? value : `/${value}`);
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);

/** GET with retry on Confluence Cloud rate limits (429, honoring Retry-After) and transient gateway errors. */
async function confluenceFetch(env, url) {
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        headers: confluenceHeaders(env.email, env.token),
        signal: AbortSignal.timeout(env.timeoutMs),
      });
    } catch (err) {
      if (attempt >= 2) throw err;
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (!RETRY_STATUS.has(response.status) || attempt >= 3) return response;
    const retryAfter = Number(response.headers.get("retry-after"));
    await sleep(1000 * Math.min(30, retryAfter > 0 ? retryAfter : 2 ** attempt));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function confluenceError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export async function confluenceGet(env, apiPath, params) {
  const url = new URL(confluenceUrl(env, apiPath));
  if (params) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const response = await confluenceFetch(env, url);
  if (response.status === 401) throw confluenceError(401, "Confluence auth failed (401). Check email/API token.");
  if (response.status === 403) throw confluenceError(403, "Confluence access denied (403). Check page permissions.");
  if (response.status === 404) throw confluenceError(404, `Confluence not found (404): ${apiPath}`);
  if (!response.ok) {
    const body = await response.text();
    throw confluenceError(response.status, `Confluence ${response.status} ${apiPath}: ${body.slice(0, 400)}`);
  }
  return response;
}

export async function confluenceJson(env, apiPath, params) {
  return (await confluenceGet(env, apiPath, params)).json();
}

export function attachmentDownloadUrl(env, downloadPath) {
  if (!downloadPath) return null;
  return confluenceUrl(env, downloadPath);
}

export async function confluenceBytes(env, downloadPath) {
  const url = attachmentDownloadUrl(env, downloadPath);
  if (!url) return null;
  const response = await confluenceFetch(env, url);
  if (!response.ok) return null;
  return Buffer.from(await response.arrayBuffer());
}

function jiraSite(env) {
  return env.base.replace(/\/wiki$/, "");
}

export async function listJiraAttachments(env, issueKey) {
  const url = new URL(`/rest/api/3/issue/${encodeURIComponent(issueKey)}`, `${jiraSite(env)}/`);
  url.searchParams.set("fields", "attachment");
  const response = await fetch(url, {
    headers: confluenceHeaders(env.email, env.token),
    signal: AbortSignal.timeout(env.timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Jira issue lookup failed (${response.status}) for ${issueKey}.`);
  }
  const issue = await response.json();
  return (issue.fields?.attachment || []).map(normalizeJiraAttachment);
}

export function normalizeJiraAttachment(attachment) {
  return {
    id: String(attachment.id),
    title: attachment.filename,
    version: String(attachment.id),
    when: attachment.created ?? null,
    fileSize: attachment.size ?? null,
    mediaType: attachment.mimeType ?? null,
    download: attachment.content ?? null,
    source: "jira",
  };
}

export async function jiraBytes(env, downloadUrl) {
  if (!downloadUrl) return null;
  const url = new URL(downloadUrl, `${jiraSite(env)}/`);
  if (url.origin !== new URL(jiraSite(env)).origin) {
    throw new Error("Jira attachment URL is outside the configured Atlassian site.");
  }
  const response = await fetch(url, {
    headers: confluenceHeaders(env.email, env.token),
    signal: AbortSignal.timeout(env.timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Jira attachment download failed (${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** True when the REST API v2 route is absent (Server/Data Center, or a base URL without /wiki). */
function isV2Unavailable(err) {
  return err?.status === 404 || err?.status === 400 || err?.status === 501;
}

export function pageWebUrl(env, page) {
  const webui = page?._links?.webui || "";
  if (webui.startsWith("http")) return webui;
  if (page?._links?.base && webui) return String(page._links.base).replace(/\/+$/, "") + webui;
  if (webui) return env.base.replace(/\/wiki$/, "") + (webui.startsWith("/wiki") ? webui : `/wiki${webui}`);
  const id = page?.id;
  const space = page?.space?.key || env.spaceKey;
  return `${env.base}/spaces/${space}/pages/${id}`;
}

export function parsePageIdFromUrl(url) {
  const m = String(url || "").match(/\/pages\/(\d+)/);
  return m ? m[1] : null;
}

export function looksLikeConfluenceUrl(value) {
  const s = String(value || "").trim();
  return /^https?:\/\//i.test(s) || /\/pages\/\d+/.test(s);
}

/**
 * Resolve a Function Key from an explicit arg, page title `[WCRM010203] …`, URL slug, or body.
 */
export function extractFunctionKey({ explicit, title, url, markdown } = {}) {
  const given = String(explicit || "").trim();
  if (given && FUNCTION_KEY_SAFE_RE.test(given) && !looksLikeConfluenceUrl(given)) {
    return given;
  }

  const titleText = String(title || "");
  const titleBracket = titleText.match(/\[([A-Za-z][A-Za-z0-9._-]{2,31})\]/);
  if (titleBracket) return titleBracket[1];
  const titleToyota = titleText.match(FUNCTION_KEY_TOYOTA_RE);
  if (titleToyota) return titleToyota[1].toUpperCase();

  const rawUrl = String(url || "");
  let decodedUrl = rawUrl;
  try {
    decodedUrl = decodeURIComponent(rawUrl.replace(/\+/g, " "));
  } catch {
    decodedUrl = rawUrl.replace(/\+/g, " ");
  }
  const slug = decodedUrl.split("/").filter(Boolean).pop() || "";
  const slugToyota = slug.match(FUNCTION_KEY_TOYOTA_RE) || decodedUrl.match(FUNCTION_KEY_TOYOTA_RE);
  if (slugToyota) return slugToyota[1].toUpperCase();
  const slugStart = slug.match(/^([A-Za-z][A-Za-z0-9._-]{2,31})(?:\b|[+\-_ ]|$)/);
  if (slugStart && FUNCTION_KEY_SAFE_RE.test(slugStart[1]) && !/^\d+$/.test(slugStart[1])) {
    return slugStart[1];
  }

  const md = String(markdown || "");
  const mdBracket = md.match(/\[([A-Za-z][A-Za-z0-9._-]{2,31})\]/);
  if (mdBracket) return mdBracket[1];
  const mdToyota = md.match(FUNCTION_KEY_TOYOTA_RE);
  if (mdToyota) return mdToyota[1].toUpperCase();

  return null;
}

export function scorePage(page, functionKey, parentId) {
  const title = String(page.title || "");
  const key = functionKey.trim();
  let score = 0;
  if (title.includes(`[${key}]`)) score += 10;
  if (new RegExp(`\\b${key}\\b`, "i").test(title)) score += 4;
  const ancestors = page.ancestors || [];
  if (parentId && ancestors.some((a) => String(a.id) === String(parentId))) score += 3;
  score += Number(page.version?.number || 0) / 1000;
  return score;
}

export async function findDrPage(env, functionKey) {
  const key = functionKey.trim();
  const results = [];
  const cql = `type=page AND title~"${key}"`;
  try {
    const payload = await confluenceJson(env, "/rest/api/content/search", {
      cql,
      limit: 25,
      expand: "space,version,ancestors",
    });
    results.push(...(payload.results || []));
  } catch {
    /* CQL can fail on some tenants; fall back to parent children */
  }

  if (env.parentId && !results.some((page) => scorePage(page, key, env.parentId) >= 4)) {
    for (const page of await listChildPages(env, env.parentId)) {
      if (String(page.title || "").includes(key) && !results.some((r) => r.id === page.id)) {
        results.push(page);
      }
    }
  }

  const ranked = results
    .map((page) => ({ page, score: scorePage(page, key, env.parentId) }))
    .filter((x) => x.score >= 4)
    .sort((a, b) => b.score - a.score);

  if (!ranked.length) {
    throw new Error(
      `No Confluence DR page found for function key ${key}. Pass --url with /pages/<id>.`
    );
  }
  return ranked[0].page;
}

/** Child pages of the DR parent: REST API v2 direct-children, falling back to v1. Marked with the parent as ancestor. */
async function listChildPages(env, parentId) {
  const asChild = (page) => ({ ...page, ancestors: [{ id: String(parentId) }] });
  try {
    const pages = [];
    let next = `/api/v2/pages/${parentId}/direct-children?limit=250`;
    while (next) {
      const payload = await confluenceJson(env, next);
      pages.push(...(payload.results || []).filter((page) => !page.type || page.type === "page"));
      next = payload._links?.next || null;
    }
    return pages.map((page) => asChild({ ...page, version: page.version ?? null }));
  } catch (err) {
    if (!isV2Unavailable(err)) throw err;
  }
  const pages = [];
  for (let start = 0; start < 1000; ) {
    const payload = await confluenceJson(env, `/rest/api/content/${parentId}/child/page`, {
      limit: 100,
      start,
      expand: "version",
    });
    const batch = payload.results || [];
    pages.push(...batch.map(asChild));
    if (batch.length < 100) break;
    start += batch.length;
  }
  return pages;
}

/**
 * The latest published version of a DR page, normalized to one shape:
 * { id, title, version: { number, when }, space: { key }, body: { storage: { value } }, _links, apiVersion }.
 * Uses Confluence Cloud REST API v2; falls back to v1 where v2 is unavailable.
 */
export async function fetchPageDetail(env, pageId) {
  try {
    const page = await confluenceJson(env, `/api/v2/pages/${pageId}`, { "body-format": "storage" });
    return normalizeV2Page(page, await fetchSpaceKey(env, page.spaceId));
  } catch (err) {
    if (!isV2Unavailable(err)) throw err;
  }
  const page = await confluenceJson(env, `/rest/api/content/${pageId}`, { expand: "body.storage,version,space" });
  return {
    ...page,
    version: { number: page.version?.number ?? null, when: page.version?.when ?? null },
    apiVersion: "v1",
  };
}

export function normalizeV2Page(page, spaceKey) {
  return {
    id: String(page.id),
    title: page.title,
    status: page.status,
    version: { number: page.version?.number ?? null, when: page.version?.createdAt ?? null },
    space: { key: spaceKey ?? null },
    body: { storage: { value: page.body?.storage?.value ?? "" } },
    _links: page._links ?? {},
    apiVersion: "v2",
  };
}

async function fetchSpaceKey(env, spaceId) {
  if (!spaceId) return env.spaceKey;
  try {
    return (await confluenceJson(env, `/api/v2/spaces/${spaceId}`)).key || env.spaceKey;
  } catch {
    return env.spaceKey;
  }
}

export function extractFilenames(storageHtml, imageOnly) {
  const found = [];
  const seen = new Set();
  const source = imageOnly ? storageHtml.match(AC_IMAGE_RE) || [] : [storageHtml];
  for (const block of source) {
    RI_FILENAME_RE.lastIndex = 0;
    let match;
    while ((match = RI_FILENAME_RE.exec(block))) {
      const name = decodeHtml(match[1]).trim();
      if (!name || seen.has(name)) continue;
      const ext = path.posix.extname(name).toLowerCase();
      if (imageOnly && !IMAGE_EXTS.has(ext)) continue;
      seen.add(name);
      found.push(name);
    }
  }
  return found;
}

const UX_DESIGN_HEADING_RE = /ux[\s-]*design/i;
const UX_DESIGN_PARAGRAPH_RE = /^(?:screen\s+)?ux[\s-]*design$/i;
const UX_SUPPORTING_HEADING_RE = /^(?:ux\s+)?(?:figma\s+)?link\s*:/i;
const FIGMA_URL_RE = /https?:\/\/(?:[\w-]+\.)?figma\.com\/[^\s"'<>()[\]]+/gi;
const FIGMA_SCREEN_KINDS = new Set(["design", "file", "proto"]);

function storageHeadingText(innerHtml) {
  return normalizeHeading(
    stripTags(
      String(innerHtml || "").replace(/<\/?ac:inline-comment-marker\b[^>]*>/gi, ""),
    ),
  );
}

function titleFromImageName(name) {
  return path
    .posix.basename(String(name || ""), path.posix.extname(name))
    .replace(/[_+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pushUxScreen(screens, seen, filename, heading) {
  const name = decodeHtml(filename).trim();
  if (!name || seen.has(name)) return;
  const ext = path.posix.extname(name).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) return;
  seen.add(name);
  const title =
    heading && !UX_DESIGN_HEADING_RE.test(heading) ? heading : titleFromImageName(name) || "Screen UX";
  screens.push({
    id: `UX-${String(screens.length + 1).padStart(3, "0")}`,
    title,
    image: name,
    source: "dr-page:UX Design",
  });
}

/**
 * Screens to build are only mockups under the DR **UX Design** heading.
 * Images in other sections are ignored and must not be fetched.
 */
export function extractUxDesignFromStorage(storageHtml) {
  const html = String(storageHtml || "");
  const sectionTokenRe = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>|<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let uxStart = -1;
  let uxLevel = 9;
  let uxInnerStart = -1;
  let match;
  while ((match = sectionTokenRe.exec(html))) {
    const isHeading = match[1] != null;
    const title = storageHeadingText(isHeading ? match[2] : match[3]);
    const level = isHeading ? Number(match[1]) : 1;
    const isUxSection = isHeading ? UX_DESIGN_HEADING_RE.test(title) : UX_DESIGN_PARAGRAPH_RE.test(title);
    if (uxStart < 0 && isUxSection) {
      uxStart = match.index;
      uxLevel = level;
      uxInnerStart = match.index + match[0].length;
      continue;
    }
    if (uxStart >= 0 && isHeading && level <= uxLevel) {
      if (UX_SUPPORTING_HEADING_RE.test(title)) continue;
      return finishUxStorage(html, uxStart, uxInnerStart, match.index);
    }
  }
  if (uxStart >= 0) return finishUxStorage(html, uxStart, uxInnerStart, html.length);
  return {
    found: false,
    html: "",
    screens: [],
    skippedOutside: extractFilenames(html, true),
  };
}

function finishUxStorage(html, uxStart, uxInnerStart, uxEnd) {
  const innerHtml = html.slice(uxInnerStart, uxEnd);
  const screens = [];
  const seen = new Set();
  let lastTitle = "Screen UX";
  const tokenRe = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>|<ac:image\b[^>]*>[\s\S]*?<\/ac:image>/gi;
  let token;
  while ((token = tokenRe.exec(innerHtml))) {
    if (token[2] != null && token[0].toLowerCase().startsWith("<h")) {
      const title = storageHeadingText(token[2]);
      if (!UX_SUPPORTING_HEADING_RE.test(title)) lastTitle = title || lastTitle;
      continue;
    }
    RI_FILENAME_RE.lastIndex = 0;
    const fileMatch = RI_FILENAME_RE.exec(token[0]);
    if (fileMatch) pushUxScreen(screens, seen, fileMatch[1], lastTitle);
  }
  const uxNames = new Set(screens.map((s) => s.image));
  return {
    found: true,
    html: innerHtml,
    screens,
    skippedOutside: extractFilenames(html, true).filter((n) => !uxNames.has(n)),
  };
}

/**
 * Parse a figma.com design link into the fileKey and nodeId that the Figma Dev Mode MCP tools take.
 * Branch links use the branch key. A URL node-id such as "801-31910" becomes "801:31910".
 */
export function parseFigmaUrl(value) {
  const text = decodeHtml(String(value || "")).trim().replace(/[.,;:]+$/, "");
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!/(^|\.)figma\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const kindIndex = parts.findIndex((part) => FIGMA_SCREEN_KINDS.has(part));
  if (kindIndex < 0 || !parts[kindIndex + 1]) return null;
  const fileKey =
    parts[kindIndex + 2] === "branch" && parts[kindIndex + 3] ? parts[kindIndex + 3] : parts[kindIndex + 1];
  const nodeParam = url.searchParams.get("node-id");
  return { url: text, fileKey, nodeId: nodeParam ? nodeParam.replace(/-/g, ":") : null };
}

/** Figma design links in DR storage HTML, one per file/node pair. */
export function extractFigmaLinks(html, source) {
  const links = [];
  const seen = new Set();
  for (const match of decodeHtml(String(html || "")).matchAll(FIGMA_URL_RE)) {
    const link = parseFigmaUrl(match[0]);
    if (!link) continue;
    const key = `${link.fileKey}|${link.nodeId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ ...link, source });
  }
  return links;
}

export function extractUxDesignFromMarkdown(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const buf = [];
  const screens = [];
  const seen = new Set();
  let capturing = false;
  let sawUx = false;
  let startLevel = 99;
  let lastTitle = "Screen UX";
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) {
      const level = h[1].length;
      const title = normalizeHeading(h[2]);
      if (!capturing && UX_DESIGN_HEADING_RE.test(title)) {
        capturing = true;
        sawUx = true;
        startLevel = level;
        lastTitle = "Screen UX";
        continue;
      }
      if (capturing && level <= startLevel) break;
      if (capturing) lastTitle = title || lastTitle;
      continue;
    }
    if (!capturing) continue;
    buf.push(line);
    const img = line.match(/!\[([^\]]*)\]\(([^)]+)\)/);
    if (!img) continue;
    const name = path.posix.basename(img[2].trim().replace(/^images\//, ""));
    pushUxScreen(screens, seen, name, lastTitle);
  }
  return { found: sawUx, markdown: buf.join("\n").trim(), screens };
}

function normalizeWorkbookName(value) {
  return String(value || "").replace(/\.xlsx$/i, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isApiWorkbookName(normalizedName) {
  return normalizedName.startsWith("apidatamapdetails") || normalizedName.startsWith("apidetails");
}

export function pickXlsxByPrefix(pageReferences, attachments = []) {
  const picked = {};
  const attachedTitles = new Set(attachments.map((attachment) => attachment.title).filter(Boolean));
  const matchesPrefix = (name, prefix) => {
    const title = String(name || "").toLowerCase();
    if (prefix === "API_Data_Map_Details_") {
      return title.endsWith(".xlsx") && isApiWorkbookName(normalizeWorkbookName(title));
    }
    return title.startsWith(prefix.toLowerCase());
  };
  for (const prefix of XLSX_PREFIXES) {
    const referenced = pageReferences.find(
      (name) => matchesPrefix(name, prefix) && attachedTitles.has(name),
    );
    const latestFallback = attachments
      .filter((attachment) => matchesPrefix(attachment.title, prefix))
      .sort((a, b) => (Date.parse(b.when || "") || 0) - (Date.parse(a.when || "") || 0))[0];
    const selected = referenced || latestFallback?.title;
    if (selected) picked[prefix] = selected;
  }
  return picked;
}

export function pickJiraXlsxByPrefix(attachments, functionKey, missingPrefixes = XLSX_PREFIXES) {
  const candidates = attachments
    .filter((attachment) => /\.xlsx$/i.test(attachment.title || ""))
    .sort((a, b) => (Date.parse(b.when || "") || 0) - (Date.parse(a.when || "") || 0));
  const picked = {};
  const used = new Set();
  const key = normalizeWorkbookName(functionKey);

  for (const attachment of candidates) {
    const name = normalizeWorkbookName(attachment.title);
    let prefix = null;
    if (name.startsWith("itemdesc") || name.startsWith("itemdescription")) prefix = "Item_Desc_";
    else if (isApiWorkbookName(name)) prefix = "API_Data_Map_Details_";
    else if (name.startsWith("datamap") || (key && name.startsWith(key) && name.slice(key.length).includes("datamap"))) prefix = "DATA_MAP_";
    if (prefix && !picked[prefix]) {
      picked[prefix] = attachment.title;
      used.add(attachment.title);
    }
  }

  const missing = missingPrefixes.filter((prefix) => !picked[prefix]);
  const issueFiles = candidates.filter((attachment) => {
    const name = normalizeWorkbookName(attachment.title);
    return key && name.startsWith(key) && !used.has(attachment.title);
  });
  if (missing.length === 1 && missing[0] === "DATA_MAP_" && issueFiles.length === 1) {
    picked.DATA_MAP_ = issueFiles[0].title;
  }
  return picked;
}

/**
 * Current attachments of a page, normalized to { id, title, version, when, fileSize, mediaType, download }.
 * Uses REST API v2 (cursor pagination); falls back to v1.
 */
export async function listAttachments(env, pageId, apiVersion = "v2") {
  if (apiVersion !== "v1") {
    try {
      const all = [];
      let next = `/api/v2/pages/${pageId}/attachments?limit=250`;
      while (next) {
        const payload = await confluenceJson(env, next);
        all.push(...(payload.results || []).map(normalizeV2Attachment));
        next = payload._links?.next || null;
      }
      return all;
    } catch (err) {
      if (!isV2Unavailable(err)) throw err;
    }
  }
  const all = [];
  let start = 0;
  while (true) {
    const payload = await confluenceJson(env, `/rest/api/content/${pageId}/child/attachment`, {
      limit: 50,
      start,
      expand: "version",
    });
    const batch = payload.results || [];
    all.push(...batch.map(normalizeV1Attachment));
    if (batch.length < 50) break;
    start += batch.length;
  }
  return all;
}

export function normalizeV2Attachment(a) {
  return {
    id: String(a.id),
    title: a.title,
    version: a.version?.number ?? null,
    when: a.version?.createdAt ?? null,
    fileSize: a.fileSize ?? null,
    mediaType: a.mediaType ?? null,
    download: a.downloadLink || a._links?.download || null,
  };
}

export function normalizeV1Attachment(a) {
  return {
    id: String(a.id),
    title: a.title,
    version: a.version?.number ?? null,
    when: a.version?.when ?? null,
    fileSize: a.extensions?.fileSize ?? null,
    mediaType: a.extensions?.mediaType ?? null,
    download: a._links?.download || null,
  };
}

/**
 * Identity of the evidence an agreement was made on: the page version plus the version of every
 * attachment that was used. Confluence does not bump the page version when an attachment is replaced.
 */
export function sourceFingerprint(sources) {
  const parts = [`page:${sources?.page?.id ?? ""}@${sources?.page?.version ?? ""}`];
  for (const [title, att] of Object.entries(sources?.attachments || {}).sort(([a], [b]) => a.localeCompare(b))) {
    parts.push(`${title}@${att?.version ?? ""}`);
  }
  return parts.join("|");
}

/** Human-readable differences between two `sources` records, e.g. ["page v44 → v45", "Item_Desc_x.xlsx v2 → v3"]. */
export function describeSourceChanges(before, after) {
  const changes = [];
  if (before?.page?.version !== after?.page?.version) {
    changes.push(`page v${before?.page?.version ?? "?"} → v${after?.page?.version ?? "?"}`);
  }
  const titles = new Set([...Object.keys(before?.attachments || {}), ...Object.keys(after?.attachments || {})]);
  for (const title of [...titles].sort()) {
    const a = before?.attachments?.[title];
    const b = after?.attachments?.[title];
    if (!a) changes.push(`${title} added (v${b?.version ?? "?"})`);
    else if (!b) changes.push(`${title} removed`);
    else if (a.version !== b.version) changes.push(`${title} v${a.version ?? "?"} → v${b.version ?? "?"}`);
  }
  return changes;
}

export function safeFilename(name) {
  return name.replace(UNSAFE_FILENAME_RE, "_");
}

const NAMED_ENTITIES = {
  nbsp: " ",
  rarr: "→",
  larr: "←",
  harr: "↔",
  rArr: "⇒",
  mdash: "—",
  ndash: "–",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  hellip: "…",
  bull: "•",
  middot: "·",
  times: "×",
  deg: "°",
  plusmn: "±",
  le: "≤",
  ge: "≥",
  ne: "≠",
  check: "✓",
  copy: "©",
  reg: "®",
  trade: "™",
};

export function decodeHtml(value) {
  return String(value)
    .replace(/&([a-zA-Z]+);/g, (match, name) => NAMED_ENTITIES[name] ?? match)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

export function storageToMarkdown(html) {
  let s = html || "";
  s = s.replace(AC_IMAGE_RE, (block) => {
    const m = /ri:filename="([^"]+)"/i.exec(block);
    if (!m) return "";
    const name = decodeHtml(m[1]);
    return `\n\n![${name}](images/${safeFilename(name)})\n\n`;
  });
  s = s.replace(/<ac:link\b[^>]*>[\s\S]*?<\/ac:link>/gi, (block) => {
    const m = /ri:filename="([^"]+)"/i.exec(block);
    return m ? `\`${decodeHtml(m[1])}\`` : block;
  });
  s = s.replace(/<ac:[^>]+\/?>/g, "");
  s = s.replace(/<\/ac:[^>]+>/g, "");
  s = s.replace(/<ri:[^>]+\/?>/g, "");
  s = tablesToMarkdown(s);
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => `\n\n${"#".repeat(Number(level))} ${stripTags(inner).trim()}\n\n`);
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `- ${stripTags(inner).trim()}\n`);
  s = s.replace(/<\/(p|div|br|tr)>/gi, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeHtml(s);
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s + "\n";
}

function tablesToMarkdown(html) {
  return html.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, body) => {
    const rows = [];
    for (const rowHtml of body.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []) {
      const cells = [...rowHtml.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) =>
        stripTags(m[1]).replace(/\s+/g, " ").replace(/\|/g, "\\|").trim()
      );
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return "\n";
    const width = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
    const lines = [
      "",
      `| ${norm[0].join(" | ")} |`,
      `| ${norm[0].map(() => "---").join(" | ")} |`,
      ...norm.slice(1).map((r) => `| ${r.join(" | ")} |`),
      "",
    ];
    return lines.join("\n");
  });
}

function stripTags(html) {
  return decodeHtml(String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).trim();
}

/** Plain text of an ExcelJS cell value: rich text, formula results, hyperlinks, and dates included. */
export function cellText(value) {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text ?? "").join("");
    if ("result" in value) return cellText(value.result);
    if ("text" in value) return cellText(value.text);
    if ("error" in value) return String(value.error);
    return "";
  }
  return String(value);
}

function distinctValues(row) {
  return new Set((row || []).map((cell) => String(cell ?? "").trim()).filter(Boolean));
}

/**
 * Split a sheet's rows into caption (title/banner rows above the real header), header, and body.
 * Workbook templates put a merged banner such as "01 · API ENDPOINTS | Function ID: …" or
 * "1. FORMAT / STRUCTURE" above the header; a merged cell repeats its text in every column.
 */
export function splitSheetHeader(rows) {
  const caption = [];
  let start = 0;
  while (start < Math.min(rows.length - 1, 5)) {
    if (distinctValues(rows[start]).size > 1 || distinctValues(rows[start + 1]).size < 2) break;
    caption.push(...distinctValues(rows[start]));
    start += 1;
  }
  const body = rows.slice(start);
  const width = Math.max(0, ...body.map((row) => row.length));
  const keep = [];
  for (let col = 0; col < width; col += 1) {
    if (body.some((row) => String(row[col] ?? "").trim())) keep.push(col);
  }
  const header = keep.map((col, index) => String(body[0]?.[col] ?? "").trim() || `Column${index + 1}`);
  const data = body.slice(1).map((row) => keep.map((col) => String(row[col] ?? "").trim()));
  return { caption, header, rows: data, headerIndex: start };
}

export async function workbookToMarkdown(filePath) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const parts = [`# ${path.basename(filePath)}`, ""];
  const sheets = [];
  wb.eachSheet((sheet) => {
    const raw = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = row.values
        .slice(1)
        .map((cell) => cellText(cell).replace(/\r?\n/g, " ").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim());
      if (values.some((v) => v)) raw.push(values);
    });
    parts.push(`## ${sheet.name}`, "");
    if (!raw.length) {
      sheets.push({ name: sheet.name, caption: "", rows: [] });
      parts.push("_Empty sheet._", "");
      return;
    }
    const { caption, header, rows } = splitSheetHeader(raw);
    sheets.push({ name: sheet.name, caption: caption.join(" / "), rows: [header, ...rows] });
    if (caption.length) parts.push(`_${caption.join(" / ")}_`, "");
    parts.push(`| ${header.join(" | ")} |`);
    parts.push(`| ${header.map(() => "---").join(" | ")} |`);
    for (const r of rows) parts.push(`| ${r.join(" | ")} |`);
    parts.push("");
  });
  return { markdown: parts.join("\n"), sheets };
}

export function sheetIndexFromMarkdownFiles(sheetsDir) {
  if (!sheetsDir || !fs.existsSync(sheetsDir)) return [];
  const index = [];
  for (const file of fs.readdirSync(sheetsDir)) {
    if (!file.endsWith(".md")) continue;
    const markdown = fs.readFileSync(path.join(sheetsDir, file), "utf8");
    for (const table of parseMarkdownTables(markdown)) {
      index.push({
        workbook: file,
        name: table.heading || file.replace(/\.md$/, ""),
        rows: [table.header, ...table.rows],
      });
    }
  }
  return index;
}

export function parseMarkdownTables(md) {
  const lines = (md || "").split(/\r?\n/);
  const tables = [];
  let heading = "";
  let headingStack = [];
  for (let i = 0; i < lines.length; i += 1) {
    const h = lines[i].match(/^(#{1,6})\s+(.*)/);
    if (h) {
      const level = h[1].length;
      heading = normalizeHeading(h[2]);
      headingStack = headingStack.filter((item) => item.level < level);
      headingStack.push({ level, title: heading });
    }
    if (/^\s*\|/.test(lines[i]) && i + 1 < lines.length && /^\s*\|[\s|:-]+$/.test(lines[i + 1])) {
      const startLine = i + 1;
      const all = [splitMdRow(lines[i])];
      const allLines = [startLine];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i]) && !/^\s*\|[\s|:-]+$/.test(lines[i])) {
        all.push(splitMdRow(lines[i]));
        allLines.push(i + 1);
        i += 1;
      }
      i -= 1;
      // Sheets converted before banner detection keep the banner as the markdown header row.
      const { caption, header, rows, headerIndex } = splitSheetHeader(all);
      tables.push({
        heading,
        parents: headingStack.map((item) => item.title),
        caption: caption.join(" / "),
        header,
        rows,
        rowLines: allLines.slice(headerIndex + 1),
        startLine,
        endLine: i + 1,
      });
    }
  }
  return tables;
}

/** Split a markdown table row on unescaped pipes; `\|` stays inside the cell. */
function splitMdRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
}

export function normalizeHeading(title) {
  return String(title || "")
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200D]/gu, "")
    .replace(/^\d+\.\s*/, "")
    .trim();
}

function tableByHeading(tables, ...needles) {
  return tables.filter((t) => needles.some((n) => t.heading.toLowerCase().includes(n)));
}

function compactRows(table, limit = Infinity) {
  if (!table) return [];
  return table.rows.slice(0, limit).map((row) => {
    const obj = {};
    table.header.forEach((h, i) => {
      if (h && row[i]) obj[h] = row[i];
    });
    return obj;
  });
}

export const REQUIRED_CONFLICT_COMPARISONS = [
  { id: "dr_vs_ux", label: "DR page vs UX images" },
  { id: "dr_vs_item_desc", label: "DR page vs Item_Desc" },
  { id: "api_map_vs_data_map", label: "API_Data_Map_Details vs DATA_MAP" },
  { id: "rules_vs_workbook", label: "DR rules vs workbook behavior" },
  { id: "flow_consistency", label: "Screen modes, post-conditions, and event paths" },
];

export function buildIdentification({
  functionKey,
  page,
  url,
  markdown,
  images,
  xlsx,
  sheetIndex,
  missing,
  screens: screensIn,
  figma = [],
  sources = null,
}) {
  const tables = parseMarkdownTables(markdown);
  const displayOrder = tableByHeading(tables, "display order")[0];
  const access = tableByHeading(tables, "access control")[0];
  const screenMode = tableByHeading(tables, "screen mode", "button settings")[0];
  const buttons = tableByHeading(tables, "button state", "button settings").find((t) =>
    t.header.some((h) => /add|save|search|edit/i.test(h))
  );
  const objective =
    extractSection(markdown, "objective") || extractSection(markdown, "operation description");
  const pre = extractSection(markdown, "pre-condition") || extractSection(markdown, "pre condition");
  const post = extractSection(markdown, "post-condition") || extractSection(markdown, "post condition");

  const itemSheet = findSheet(sheetIndex, /ui\s*components/i);
  const eventSheet = findSheet(sheetIndex, /ui\s*event/i);
  const apiSheet = findSheet(sheetIndex, /endpoint|api_details|request/i);
  const dataMapSheet = findSheet(sheetIndex, /db\s*entity|api_ids/i);

  const fields = uniqueBy(
    [
      ...compactRows(displayOrder).map((r) => ({
        label:
          r["Field Name"] ||
          r.Field ||
          r["Field_Name-Eng"] ||
          r["Field_me-Eng"] ||
          Object.values(r)[2] ||
          "",
        section: r.Section || "",
        source: "dr-page:Display Order",
      })),
      ...sheetRows(itemSheet, [
        "Field_Name-Eng",
        "Field_me-Eng",
        "Field Name",
        "Field_Name",
        "Field",
        "Label",
      ]).map((r) => ({
        label: r.value,
        section: r.row.Section || r.row.section || "",
        source: `item-desc:${itemSheet?.name || "ui-components"}`,
      })),
    ],
    (x) => `${x.label.toLowerCase()}|${(x.section || "").toLowerCase()}`
  ).filter((x) => !isBlankValue(x.label));

  const eventRows = sheetRows(eventSheet, ["Event", "Event_Type", "Event Name", "Action", "Button"]);
  const actions = uniqueBy(
    [
      ...compactRows(buttons).flatMap((r) =>
        Object.entries(r)
          .filter(([k, v]) => k && v && !/^mode/i.test(k))
          .map(([k, v]) => ({ label: k, state: v, source: "dr-page:Button Settings" }))
      ),
      ...eventRows.map((r) => {
        const eventId = r.row.Event_id || r.row.Event_ID || "";
        const eventName = r.row.Event || r.row.Event_Type || r.row["Event Name"] || r.value;
        return {
          label: [eventId, eventName].filter(Boolean).join(" ").trim(),
          state: (r.row.Processing_Logic || r.row.Pre_Condition || "").slice(0, 160),
          source: `item-desc:${eventSheet?.name || "ui-events"}`,
        };
      }),
    ],
    (x) => x.label.toLowerCase()
  ).filter((x) => x.label && !/^mode|^section/i.test(x.label));

  const modes = uniqueBy(
    compactRows(screenMode).map((r) => ({
      name: r["Screen Mode"] || r.Mode || "",
      section: r.Section || "",
      description: r.Description || "",
      source: "dr-page:Screen Mode",
    })),
    (x) => `${x.name}|${x.section}`
  ).filter((x) => x.name);

  const uxFromMd = extractUxDesignFromMarkdown(markdown);
  const screens = Array.isArray(screensIn) && screensIn.length ? screensIn : uxFromMd.screens;
  const uxImages = screens.map((s) => s.image);
  const gapMissing = [...(missing || [])];
  if (!screens.length && !uxFromMd.found && !gapMissing.includes("UX Design section")) {
    gapMissing.push("UX Design section");
  }
  if (uxFromMd.found && !screens.length && !gapMissing.includes("UX Design screen image")) {
    gapMissing.push("UX Design screen image");
  }

  const permissions = compactRows(access).filter((r) => Object.values(r).some(Boolean));
  let apis = sheetRows(apiSheet, ["API_ID", "API Id", "Path", "Endpoint"]).filter((r) => !isBlankValue(r.value));
  if (!apis.length) {
    const fromMaps = [
      ...sheetRows(dataMapSheet, ["API_IDs", "API_ID", "API Id"]).flatMap((r) => collectApiIds(r.value)),
      ...eventRows.flatMap((r) => collectApiIds(r.row.Processing_Logic || r.value)),
      ...sheetRows(itemSheet, ["Combo_API"]).flatMap((r) => collectApiIds(r.value)),
    ];
    apis = uniqueBy(
      fromMaps.map((value) => ({ value, row: {} })),
      (x) => x.value.toLowerCase()
    ).map((x) => ({ value: x.value, row: {} }));
  }

  return {
    schemaVersion: "1.0",
    functionKey,
    status: "pending_review",
    page: {
      id: page.id,
      title: page.title,
      version: page.version?.number ?? null,
      when: page.version?.when ?? null,
      url,
      spaceKey: page.space?.key ?? null,
    },
    ...(sources ? { sources: { ...sources, fingerprint: sourceFingerprint(sources) } } : {}),
    identified: {
      objective,
      preCondition: pre,
      postCondition: post,
      modes,
      fields,
      actions,
      permissions,
      apis: apis.map((r) => ({
        value: r.value,
        source: apiSheet ? `api-map:${apiSheet.name}` : dataMapSheet ? `data-map:${dataMapSheet.name}` : "item-desc",
      })),
      screens,
      figma,
      images: uxImages.length ? uxImages : images || [],
      workbooks: xlsx,
      missing: gapMissing,
      conflictReview: REQUIRED_CONFLICT_COMPARISONS.map(({ id }) => ({ id, status: "pending" })),
      candidateReviews: [],
      conflicts: [],
      validations: extractValidations({ markdown, sheetIndex }),
    },
    agreement: null,
  };
}

export const GRILL_JSON = "grill.json";
export const GRILL_MD = "grill.md";

export function extractValidations({ markdown, sheetIndex }) {
  const found = [];
  const tables = parseMarkdownTables(markdown);
  for (const table of tables) {
    const headings = [table.heading, ...(table.parents || [])];
    if (!headings.some((title) => /validat/i.test(title || ""))) continue;
    for (const row of compactRows(table)) {
      const event = row.Event || "";
      const cause = row.Cause || row.cause || "";
      const message = row["Display Message"] || row["Log Message"] || row.Message || row["Error Message"] || "";
      const rule = meaningfulRule([event, cause].filter(Boolean).join(": "));
      const display = meaningfulRule(message);
      if (!rule && !display) continue;
      const sourceHeading = headings.find((title) => /validat/i.test(title || "")) || table.heading;
      found.push({
        rule: rule || display,
        message: display,
        source: `dr-page:${sourceHeading}`,
      });
    }
  }

  const lines = String(markdown || "").split(/\r?\n/);
  let heading = "";
  let capture = false;
  let sectionLevel = 0;
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) {
      const level = h[1].length;
      const title = normalizeHeading(h[2]);
      if (/validat/i.test(title)) {
        capture = true;
        sectionLevel = level;
        heading = title;
      } else if (capture && level <= sectionLevel) {
        capture = false;
      } else if (capture) {
        heading = title;
      }
      continue;
    }
    if (!capture) continue;
    const bullet = line.match(/^\s*[-*]\s+(.*)/);
    if (!bullet) continue;
    const rule = meaningfulRule(bullet[1]);
    if (!rule) continue;
    found.push({ rule, message: "", source: `dr-page:${heading}` });
  }

  const itemSheet = findSheet(sheetIndex, /ui\s*components/i);
  for (const row of sheetObjects(itemSheet)) {
    const mandatory = String(row["Mandatory (Y/N)"] || row.Mandatory || "").trim().toUpperCase();
    const label = row["Field_me-Eng"] || row["Field_Name-Eng"] || row["Field Name"] || row.Field || "";
    if (!label) continue;
    const sheetName = itemSheet?.name || "ui-components";
    if (mandatory === "Y") {
      found.push({ rule: `${label} is mandatory`, message: "", source: `item-desc:${sheetName}:mandatory` });
    }
    // Length and format are UI rules only on controls the user types into; on radios and labels they are DB facts.
    const control = String(row["Field Type"] || row["Control Type"] || row.Control_Type || "");
    if (!TEXT_INPUT_CONTROL_RE.test(control)) continue;
    const length = String(row.Length || "").trim();
    if (/^\d+$/.test(length)) {
      found.push({ rule: `${label} max length ${length}`, message: "", source: `item-desc:${sheetName}:length` });
    }
    const format = String(row.Format || "").trim();
    if (format && !isBlankValue(format) && !/^(?:text|string|varchar|alphanumeric)$/i.test(format)) {
      found.push({ rule: `${label} format: ${format}`, message: "", source: `item-desc:${sheetName}:format` });
    }
  }

  const eventSheet = findSheet(sheetIndex, /ui\s*event/i);
  for (const row of sheetObjects(eventSheet)) {
    const logic = String(row.Processing_Logic || "");
    const error = String(row.Error_Message || "");
    if (!/validat/i.test(`${logic} ${error}`)) continue;
    const rule = meaningfulRule(logic) || meaningfulRule(error);
    if (!rule) continue;
    const eventId = row.Event_id || row.Event_ID || "";
    found.push({
      rule: rule.slice(0, 400),
      message: meaningfulRule(error).slice(0, 240),
      source: `item-desc:${eventSheet?.name || "ui-events"}${eventId ? `:${eventId}` : ""}`,
    });
  }

  return uniqueBy(found, (item) => `${item.rule.toLowerCase()}|${item.source.toLowerCase()}`);
}

function meaningfulRule(text) {
  const normalized = String(text || "")
    .replace(/&mdash;/g, "—")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";
  const detail = normalized.includes(":") ? normalized.slice(normalized.indexOf(":") + 1).trim() : normalized;
  if (/^(n\/a|na)\b/i.test(detail)) return "";
  if (/not stated in the business document|not applicable to this screen|this screen has no upload/i.test(detail)) return "";
  return normalized;
}

/** Controls whose value the user types, where a length or format is a UI validation. */
export const TEXT_INPUT_CONTROL_RE = /text|input|numeric|number|textarea|e-?mail|phone|password|date|time/i;

function sheetObjects(sheet) {
  if (!sheet?.rows?.length) return [];
  const header = sheet.rows[0] || [];
  return sheet.rows.slice(1).map((row) => Object.fromEntries(header.map((h, i) => [h, row[i] || ""])));
}

/** "01_API_Endpoints" -> "API Endpoints"; "UI_Components" -> "UI Components". */
export function normalizeSheetName(name) {
  return String(name || "")
    .replace(/[_-]+/g, " ")
    .replace(/^\s*\d+\s*[.·]?\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function findSheet(sheetIndex, re) {
  return (sheetIndex || []).find((s) => re.test(normalizeSheetName(s.name)));
}

/** API and combo ids such as API_WCRM030102_001, API-WCRM010301-002, or CMB_WCRM030102_001. */
export function collectApiIds(text) {
  return [...String(text || "").matchAll(/\b(?:API|CMB)[_-][A-Z0-9]+(?:[_-][A-Z0-9]+)*\b/gi)]
    .map((m) => m[0])
    .filter((id) => /\d/.test(id));
}

/** Cell values that mean "nothing": blank, N/A, NA, -, none, null. */
export function isBlankValue(value) {
  return /^(?:|n\/?a|-+|—|none|null|nil)$/i.test(String(value ?? "").trim());
}

function sheetRows(sheet, columns) {
  if (!sheet?.rows?.length) return [];
  const header = sheet.rows[0] || [];
  const idx = columns.map((c) => header.findIndex((h) => String(h).toLowerCase() === c.toLowerCase())).find((i) => i >= 0);
  if (idx == null || idx < 0) {
    return sheet.rows.slice(1).map((row) => ({
      value: row.find((c) => c) || "",
      row: Object.fromEntries(header.map((h, i) => [h, row[i] || ""])),
    }));
  }
  return sheet.rows.slice(1).map((row) => ({
    value: row[idx] || "",
    row: Object.fromEntries(header.map((h, i) => [h, row[i] || ""])),
  }));
}

function uniqueBy(items, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function extractSection(md, heading) {
  const needle = heading.toLowerCase();
  const lines = String(md || "").split(/\r?\n/);
  const buf = [];
  let capturing = false;
  for (const line of lines) {
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) {
      if (capturing) break;
      if (normalizeHeading(h[1]).toLowerCase().includes(needle)) {
        capturing = true;
      }
      continue;
    }
    if (capturing) buf.push(line);
  }
  return buf.join("\n").replace(/!\[[^\]]*\]\([^)]+\)/g, "").trim();
}

function appendValidations(lines, validations) {
  lines.push("## Validation rules", "");
  lines.push("Stored once on this grill. The UI contract and the API contract copy this list. They do not keep a second copy.", "");
  if (!validations?.length) {
    lines.push("_No validation rules extracted. Check Validation sections, mandatory Item_Desc flags, and UI event errors._", "");
    return;
  }
  lines.push("| Rule | Message | Source |", "|---|---|---|");
  for (const rule of validations) {
    lines.push(`| ${esc(rule.rule)} | ${esc(rule.message)} | ${esc(rule.source)} |`);
  }
  lines.push("");
}

function appendAccess(lines, permissions) {
  lines.push("## Access", "");
  if (!permissions?.length) {
    lines.push("_No Access Control table found._", "");
    return;
  }
  const keys = [...new Set(permissions.flatMap((row) => Object.keys(row)))];
  lines.push(`| ${keys.join(" | ")} |`, `| ${keys.map(() => "---").join(" | ")} |`);
  for (const row of permissions) lines.push(`| ${keys.map((key) => esc(row[key] || "")).join(" | ")} |`);
  lines.push("");
}

function appendFigma(lines, figma) {
  lines.push("## Figma design (UI is generated from it through the Figma Dev Mode MCP server)", "");
  if (!figma?.length) {
    lines.push(
      "_No Figma link under **UX Design**. Screen generation needs a Figma file and node: add the link to the DR and re-fetch, or record the developer-supplied link as a developer decision._",
      "",
    );
    return;
  }
  lines.push("| File key | Node id | Link | Source |", "|---|---|---|---|");
  for (const link of figma) {
    lines.push(`| \`${esc(link.fileKey)}\` | ${link.nodeId ? `\`${esc(link.nodeId)}\`` : "**missing**"} | ${esc(link.url)} | ${esc(link.source)} |`);
  }
  lines.push("");
}

function appendConflictReview(lines, identified) {
  const reviews = new Map((identified.conflictReview || []).map((review) => [review.id, review.status]));
  lines.push("## Conflict and ambiguity review", "");
  lines.push("Complete each comparison after reviewing all listed evidence. Record each discrepancy below with both source locators, impact, a direct question, and the developer's answer. The grill is marked agreed automatically when every comparison is checked and every recorded conflict and decision has an answer.", "");
  lines.push(
    "| ID | Comparison | Required cross-check | Status |",
    "|---|---|---|---|",
    `| dr_vs_ux | DR page vs UX images | Fields, labels, defaults or sample values, required markers, sections, actions, messages, and navigation destinations | ${esc(reviews.get("dr_vs_ux") || "pending")} |`,
    `| dr_vs_item_desc | DR page vs Item_Desc | Fields, control types, mandatory flags, defaults, actions/events, and event outcomes | ${esc(reviews.get("dr_vs_item_desc") || "pending")} |`,
    `| api_map_vs_data_map | API_Data_Map_Details vs DATA_MAP | API IDs, operation names, event associations, request/response fields, and data mappings | ${esc(reviews.get("api_map_vs_data_map") || "pending")} |`,
    `| rules_vs_workbook | DR rules vs workbook behavior | Validation/business rules against mandatory flags and UI event behavior | ${esc(reviews.get("rules_vs_workbook") || "pending")} |`,
    `| flow_consistency | Flow consistency | Screen modes, post-conditions, and event success/failure paths against each other | ${esc(reviews.get("flow_consistency") || "pending")} |`,
    "",
  );
  if (identified.candidateCount != null) {
    lines.push(`Automated cross-check candidates: **${identified.candidateCount}** (see \`raw/digest.md\` › Cross-check candidates). Every candidate needs a persisted disposition before the grill can be agreed.`, "");
  }
  const candidateIds = identified.candidateIds || [];
  if (candidateIds.length) {
    const candidateReviews = new Map((identified.candidateReviews || []).map((review) => [review.id, review]));
    lines.push(
      "### Cross-check candidate dispositions",
      "",
      "| Candidate | Disposition | Record |",
      "|---|---|---|",
    );
    for (const id of candidateIds) {
      const review = candidateReviews.get(id);
      let record = "Unreviewed";
      if (review?.disposition === "conflict") record = `Conflict ${review.conflictId}`;
      else if (review?.disposition === "gap") {
        record = `${review.blocking ? "Blocking" : "Nonblocking"} gap: ${review.question} — ${review.rationale}`;
      } else if (review?.disposition === "dismissed") record = review.rationale;
      lines.push(`| ${esc(id)} | ${esc(review?.disposition || "pending")} | ${esc(record)} |`);
    }
    lines.push("");
  }
  const conflicts = identified.conflicts || [];
  if (!conflicts.length) {
    lines.push("_No conflicts have been recorded. The analyst must complete every comparison above and mark it checked; the grill is agreed automatically when all reviews are complete._", "");
  } else {
    lines.push("| ID | Topic | Source A says | Source B says | Impact | Question for developer | Developer resolution |", "|---|---|---|---|---|---|---|");
    for (const conflict of conflicts) {
      lines.push(`| ${esc(conflict.id)} | ${esc(conflict.topic)} | ${esc(conflict.sourceA)} | ${esc(conflict.sourceB)} | ${esc(conflict.impact)} | ${esc(conflict.question)} | ${esc(conflict.resolution)} |`);
    }
    lines.push("");
  }
  if (identified.decisions?.length) {
    lines.push(
      "### Developer decisions (answers to gap questions)",
      "",
      "Each is cited in the contracts as its `developer-decision-NNN` source.",
      "",
      "| Source id | Gap question | Developer answer |",
      "|---|---|---|",
    );
    for (const decision of identified.decisions) {
      lines.push(`| ${esc(decision.id)} | ${esc(decision.question)} | ${esc(decision.answer)} |`);
    }
    lines.push("");
  }
  const previous = identified.previousConflicts;
  if (previous?.conflicts?.length) {
    lines.push(
      `### Conflicts from the previous grill (${esc(previous.fromVersion ?? "earlier version")})`,
      "",
      "Sources changed since these were resolved. Re-verify each against the new evidence; carry a resolution forward only when the developer confirms it still applies.",
      "",
      "| ID | Topic | Previous resolution |",
      "|---|---|---|",
    );
    for (const conflict of previous.conflicts) {
      lines.push(`| ${esc(conflict.id)} | ${esc(conflict.topic)} | ${esc(conflict.resolution)} |`);
    }
    lines.push("");
  }
}

export function validateGrillForCompletion(pack) {
  const identified = pack?.identified || {};
  const reviews = new Map((identified.conflictReview || []).map((review) => [review.id, review.status]));
  const errors = REQUIRED_CONFLICT_COMPARISONS
    .filter(({ id }) => reviews.get(id) !== "checked")
    .map(({ id, label }) => `Conflict review '${id}' (${label}) must be marked checked.`);

  const hasCandidateIds = Array.isArray(identified.candidateIds);
  const candidateIds = hasCandidateIds ? identified.candidateIds : [];
  const candidateReviews = Array.isArray(identified.candidateReviews) ? identified.candidateReviews : [];
  if (identified.candidateIds != null && !hasCandidateIds) {
    errors.push("Digest candidate IDs must be an array.");
  }
  if (identified.candidateReviews != null && !Array.isArray(identified.candidateReviews)) {
    errors.push("Candidate reviews must be an array.");
  }
  if (identified.candidateCount != null && !hasCandidateIds) {
    errors.push("Current digest candidate IDs are missing; run feature:fetch before completing the grill.");
  }
  if (identified.candidateCount != null && candidateIds.length !== identified.candidateCount) {
    errors.push(`Digest candidate count is ${identified.candidateCount}, but ${candidateIds.length} candidate IDs are recorded.`);
  }
  if (candidateIds.some((id) => typeof id !== "string" || !id.trim())) {
    errors.push("Digest candidate IDs must be non-empty strings.");
  }
  if (new Set(candidateIds).size !== candidateIds.length) {
    errors.push("Digest candidate IDs contain duplicates.");
  }
  const candidateIdSet = new Set(candidateIds);
  const candidateReviewCounts = new Map();
  const validCandidateReviews = candidateReviews.filter((review) => review && typeof review === "object" && !Array.isArray(review));
  const candidateReviewById = new Map(validCandidateReviews.filter((review) => typeof review.id === "string").map((review) => [review.id, review]));
  for (const review of candidateReviews) {
    if (!review || typeof review !== "object" || Array.isArray(review)) {
      errors.push("Candidate reviews must contain objects.");
      continue;
    }
    if (typeof review.id !== "string" || !review.id.trim()) {
      errors.push("Candidate review needs a non-empty ID.");
      continue;
    }
    candidateReviewCounts.set(review.id, (candidateReviewCounts.get(review.id) || 0) + 1);
    if (!candidateIdSet.has(review.id)) {
      errors.push(`Candidate review '${review.id}' is not present in the current digest.`);
      continue;
    }
    if (candidateReviewCounts.get(review.id) > 1) {
      errors.push(`Candidate '${review.id}' has more than one disposition.`);
      continue;
    }
    if (review.disposition === "conflict") {
      if (!String(review.conflictId || "").trim()) {
        errors.push(`Candidate '${review.id}' classified as conflict needs a conflictId.`);
      } else if (!(identified.conflicts || []).some((conflict) => conflict.id === review.conflictId)) {
        errors.push(`Candidate '${review.id}' references unknown conflict '${review.conflictId}'.`);
      }
    } else if (review.disposition === "gap") {
      if (typeof review.blocking !== "boolean") {
        errors.push(`Candidate '${review.id}' classified as gap needs blocking=true or blocking=false.`);
      }
      for (const key of ["question", "rationale"]) {
        if (!String(review[key] || "").trim()) errors.push(`Candidate '${review.id}' classified as gap needs ${key}.`);
      }
      if (review.decisionId && !(identified.decisions || []).some((decision) => decision.id === review.decisionId && String(decision.answer || "").trim())) {
        errors.push(`Candidate '${review.id}' references missing or unanswered decision '${review.decisionId}'.`);
      }
    } else if (review.disposition === "dismissed") {
      if (!String(review.rationale || "").trim()) errors.push(`Dismissed candidate '${review.id}' needs a rationale.`);
    } else {
      errors.push(`Candidate '${review.id}' needs disposition conflict, gap, or dismissed.`);
    }
  }
  for (const id of candidateIds) {
    if (!candidateReviewCounts.has(id)) errors.push(`Digest candidate '${id}' needs a disposition.`);
  }

  for (const conflict of identified.conflicts || []) {
    const required = ["id", "topic", "sourceA", "sourceB", "impact", "question", "resolution"];
    const missing = required.filter((key) => !String(conflict[key] || "").trim());
    if (missing.length) errors.push(`Conflict '${conflict.id || "(missing id)"}' needs: ${missing.join(", ")}.`);
    const candidateLinks = String(conflict.candidate || "").match(/\bCHK-\d+\b/g) || [];
    for (const id of candidateLinks) {
      const review = candidateReviewById.get(id);
      if (review?.disposition !== "conflict" || review.conflictId !== conflict.id) {
        errors.push(`Conflict '${conflict.id}' has a stale or mismatched candidate link '${id}'.`);
      }
    }
  }
  for (const decision of identified.decisions || []) {
    if (!String(decision.answer || "").trim()) errors.push(`Decision '${decision.id}' needs the developer's answer.`);
  }
  return errors;
}

export function renderGrillMarkdown(id) {
  const identified = id.identified || {};
  const screens = identified.screens || [];
  const lines = [
    `# Grill: ${id.functionKey}`,
    "",
    `**Status:** \`${id.status}\``,
    `**DR page:** ${id.page?.title || ""}`,
    `**URL:** ${id.page?.url || ""}`,
    `**Version:** ${id.page?.version ?? "unknown"}`,
    ...(id.sources?.attachments && Object.keys(id.sources.attachments).length
      ? [`**Attachments:** ${Object.entries(id.sources.attachments).map(([title, att]) => `\`${title}\` v${att.version ?? "?"}`).join(", ")}`]
      : []),
    "",
    "This is the full scope identified from the DR: screen, fields, actions, APIs, and validation rules.",
    "Agree it once. Both contracts are written from this file. Do not create a second grill.",
    "",
    "## Screen logic",
    "",
    identified.objective ? `**Objective:** ${identified.objective}` : "**Objective:** _not found in DR body_",
    "",
    identified.preCondition ? `**Pre-condition:** ${identified.preCondition}` : "**Pre-condition:** _not found_",
    "",
    identified.postCondition ? `**Post-condition:** ${identified.postCondition}` : "**Post-condition:** _not found_",
    "",
    "## Screens to build (UX Design only)",
    "",
  ];
  if (!screens.length) {
    lines.push("_No screen mockup under **UX Design**. Other page images were not fetched._", "");
  } else {
    lines.push("| Task | Screen | Image |", "|---|---|---|");
    for (const screen of screens) lines.push(`| ${screen.id} | ${esc(screen.title)} | \`${screen.image}\` |`);
    lines.push("");
  }
  lines.push("## Screen modes", "");
  if (!identified.modes?.length) lines.push("_No Screen Mode table found._", "");
  else {
    lines.push("| Mode | Section | Description |", "|---|---|---|");
    for (const mode of identified.modes) lines.push(`| ${mode.name} | ${mode.section} | ${esc(mode.description)} |`);
    lines.push("");
  }
  lines.push("## Fields (page + Item_Desc)", "");
  if (!identified.fields?.length) lines.push("_No fields extracted._", "");
  else {
    lines.push("| Field | Section | Source |", "|---|---|---|");
    for (const field of identified.fields) lines.push(`| ${esc(field.label)} | ${esc(field.section)} | ${field.source} |`);
    lines.push("");
  }
  lines.push("## Actions / buttons / events", "");
  if (!identified.actions?.length) lines.push("_No actions extracted._", "");
  else {
    lines.push("| Action | State / note | Source |", "|---|---|---|");
    for (const action of identified.actions) lines.push(`| ${esc(action.label)} | ${esc(action.state)} | ${action.source} |`);
    lines.push("");
  }
  lines.push("## APIs (from workbook)", "");
  if (!identified.apis?.length) lines.push("_No API rows extracted. Check API_Data_Map_Details sheets._", "");
  else {
    for (const api of identified.apis) lines.push(`- ${esc(api.value)} (${api.source})`);
    lines.push("");
  }
  lines.push("## UX images (UX Design section only)", "");
  if (!screens.length) lines.push("_None._", "");
  else for (const screen of screens) lines.push(`- \`${screen.image}\` (${esc(screen.title)})`);
  lines.push("");
  appendFigma(lines, identified.figma);

  appendAccess(lines, identified.permissions);
  appendValidations(lines, identified.validations);
  appendConflictReview(lines, identified);

  const workbooks = identified.workbooks || {};
  lines.push("## Workbooks", "");
  for (const prefix of ["Item_Desc_", "API_Data_Map_Details_", "DATA_MAP_"]) {
    lines.push(`- ${prefix}*: ${workbooks[prefix] ? `\`${workbooks[prefix]}\`` : "**missing**"}`);
  }
  if (identified.missing?.length) {
    lines.push("", "## Missing from attachments", "");
    for (const name of identified.missing) lines.push(`- ${name}`);
  }
  if (id.status === "agreed") {
    lines.push(
      "",
      "## Review complete",
      "",
      `All comparisons and recorded answers are complete${id.agreement?.at ? ` (completed at ${id.agreement.at})` : ""}.`,
      id.agreement?.notes ? `Notes: ${id.agreement.notes}` : "",
      "",
    );
  } else if (id.status === "rejected") {
    lines.push(
      "",
      "## Decision",
      "",
      `Rejected${id.agreement?.at ? ` at ${id.agreement.at}` : ""}.`,
      id.agreement?.notes ? `Notes: ${id.agreement.notes}` : "",
      "",
    );
  }
  return lines.filter((line) => line !== undefined).join("\n");
}

function esc(value) {
  return String(value || "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function resetDirFiles(dir, keep) {
  if (!fs.existsSync(dir)) return;
  const keepSet = new Set(keep);
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isFile() && !keepSet.has(name)) fs.unlinkSync(full);
  }
}
