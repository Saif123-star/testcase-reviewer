/**
 * Snapshot the agreed Figma frame(s) of a Function Key through the Figma Dev Mode MCP server, and condense the
 * output into specs/<KEY>/raw/figma/inventory.{json,md}. Agents read the inventory instead of pulling
 * get_metadata XML or whole-screen design context into their context.
 *
 * raw/figma/<node>.metadata.xml    get_metadata
 * raw/figma/<node>.design.tsx      get_design_context (rendered text with data-node-id)
 * raw/figma/<node>.png             get_screenshot (baseline for analyst, developer, reviewer)
 * raw/figma/<node>.variables.json  get_variable_defs (developer token mapping)
 * raw/figma/<node>.code-connect.json  get_code_connect_map (architect component choice)
 * raw/figma/inventory.json|md      sections, text → node ids, required markers, instances, hidden layers, contract match
 */
import fs from "node:fs";
import path from "node:path";
import { connectMcp, mcpServerUrl } from "./mcp-client.mjs";
import { parseFigmaUrl } from "./requirement-ingest.mjs";
import {
  buildInventory,
  controlNodeFor,
  designContextTexts,
  figmaLabelKey,
  labelLikeTexts,
  matchRequirements,
  parseMetadataXml,
  renderInventoryMarkdown,
} from "./figma-inventory.mjs";

export const FIGMA_DIR = "figma";
export const FIGMA_SERVER_NAME = "figma-dev-mode";
const MATCH_RANK = { exact: 3, alias: 2, near: 1, none: 0 };

const fileBase = (nodeId) => String(nodeId).replace(/[:;]/g, "-");

function readJsonSafe(file) {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
}

/** Figma frames to snapshot: the contract's screen.figma (+ frames), else the grill's identified.figma links with a node id. */
export function figmaTargets(root, { nodes = [], urls = [] } = {}) {
  const explicit = [
    ...nodes.map((nodeId) => ({ nodeId, fileKey: null, title: "" })),
    ...urls.map(parseFigmaUrl).filter((l) => l?.nodeId).map((l) => ({ nodeId: l.nodeId, fileKey: l.fileKey, title: "", url: l.url })),
  ];
  if (explicit.length) return explicit;
  const contract = readJsonSafe(path.join(root, "ui-contract.json"));
  const figma = contract?.screen?.figma;
  if (figma?.nodeId) {
    return [
      { nodeId: figma.nodeId, fileKey: figma.fileKey ?? null, title: contract.screen?.name || "", url: figma.url },
      ...(figma.frames || []).filter((f) => f?.nodeId).map((f) => ({ nodeId: f.nodeId, fileKey: figma.fileKey ?? null, title: f.title || f.uxScreen || "" })),
    ];
  }
  const grill = readJsonSafe(path.join(root, "grill.json"));
  const seen = new Set();
  return (grill?.identified?.figma || [])
    .filter((l) => l?.nodeId && !seen.has(l.nodeId) && seen.add(l.nodeId))
    .map((l) => ({ nodeId: l.nodeId, fileKey: l.fileKey ?? null, title: "", url: l.url }));
}

function textParts(content) {
  return (content || []).filter((part) => part.type === "text" && part.text).map((part) => part.text);
}

async function saveScreenshot(content, file) {
  const image = (content || []).find((part) => part.type === "image" && part.data);
  if (image) {
    fs.writeFileSync(file, Buffer.from(image.data, "base64"));
    return true;
  }
  // Remote servers answer with a short-lived download URL instead of inline bytes.
  const url = textParts(content).join("\n").match(/https?:\/\/[^\s"')]+/)?.[0];
  if (!url) return false;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) return false;
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return true;
}

/** Code Connect map as { nodeId: { name, src } }, tolerating the shapes servers return. */
function parseCodeConnect(text) {
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object") return {};
    const out = {};
    for (const [nodeId, value] of Object.entries(data)) {
      if (!value || typeof value !== "object") continue;
      out[nodeId] = { name: value.codeConnectName || value.componentName || value.name || "", src: value.codeConnectSrc || value.source || value.src || "" };
    }
    return out;
  } catch {
    return {};
  }
}

/** Call every read tool for one frame and save the raw outputs. Returns warnings. */
async function captureFrame(client, target, dir) {
  const base = fileBase(target.nodeId);
  const warnings = [];
  const args = (tool, extra) => client.argsFor(tool, { nodeId: target.nodeId, fileKey: target.fileKey ?? undefined, ...extra });

  const metadataTool = client.findTool("get_metadata");
  if (!metadataTool) throw new Error("the Figma MCP server has no get_metadata tool");
  const metadata = textParts(await client.callTool(metadataTool, args(metadataTool))).find((t) => t.includes("<")) || "";
  const tree = parseMetadataXml(metadata);
  if (!tree.byId.has(target.nodeId)) {
    throw new Error(
      `node ${target.nodeId} was not returned. In Figma desktop, open ${target.url || `file ${target.fileKey}`}, switch to Dev Mode, and enable the MCP server.`,
    );
  }
  fs.writeFileSync(path.join(dir, `${base}.metadata.xml`), metadata, "utf8");

  const designTool = client.findTool("get_design_context", "get_code");
  if (designTool) {
    try {
      const designArgs = { clientFrameworks: "react", clientLanguages: "typescript", forceCode: true, excludeScreenshot: true };
      let code = textParts(await client.callTool(designTool, args(designTool, designArgs))).find((t) => t.includes("data-node-id")) || "";
      if (!code) {
        // Large frames can come back sparse; collect each top-level child instead.
        const children = tree.byId.get(target.nodeId).children.filter((c) => !c.hidden).slice(0, 25);
        const parts = [];
        for (const child of children) {
          const childArgs = client.argsFor(designTool, { nodeId: child.id, fileKey: target.fileKey ?? undefined, ...designArgs });
          parts.push(textParts(await client.callTool(designTool, childArgs)).find((t) => t.includes("data-node-id")) || "");
        }
        code = parts.join("\n");
      }
      if (code) fs.writeFileSync(path.join(dir, `${base}.design.tsx`), code, "utf8");
      else warnings.push("get_design_context returned no code; text comes from layer names only");
    } catch (err) {
      warnings.push(`get_design_context failed (${err.message}); text comes from layer names only`);
    }
  } else warnings.push("no get_design_context tool; text comes from layer names only");

  const screenshotTool = client.findTool("get_screenshot", "get_image");
  if (screenshotTool) {
    try {
      const content = await client.callTool(screenshotTool, args(screenshotTool, { maxDimension: 1600, enableBase64Response: true }));
      if (!(await saveScreenshot(content, path.join(dir, `${base}.png`)))) warnings.push("get_screenshot returned no image");
    } catch (err) {
      warnings.push(`get_screenshot failed (${err.message})`);
    }
  }

  for (const [tool, suffix] of [
    [client.findTool("get_variable_defs"), "variables.json"],
    [client.findTool("get_code_connect_map"), "code-connect.json"],
  ]) {
    if (!tool) continue;
    try {
      const text = textParts(await client.callTool(tool, args(tool))).join("\n");
      if (text) fs.writeFileSync(path.join(dir, `${base}.${suffix}`), text, "utf8");
    } catch (err) {
      warnings.push(`${tool} failed (${err.message})`);
    }
  }
  return warnings;
}

function contractRequirements(contract) {
  if (!contract) return [];
  const sections = contract.uiStructure?.sections || contract.screen?.sections || [];
  const titleOf = new Map(sections.map((s) => [s.id, s.title || s.name || ""]));
  return [
    ...(contract.fields || []).map((f) => ({ id: f.id, label: f.label, section: titleOf.get(f.section) || f.section || "" })),
    ...sections.filter((s) => s.title || s.name).map((s) => ({ id: s.id, label: s.title || s.name })),
  ].filter((r) => r.id && r.label);
}

/**
 * Snapshot (or, offline, re-read) the Figma frames and write raw/figma/inventory.{json,md}.
 * Returns { ok, screens, matches, unmatched, warnings, source }.
 */
export async function snapshotFigma({ root, key, workflowRoot, nodes = [], urls = [], offline = false, connectTimeoutMs = 4000, log = () => {} }) {
  const targets = figmaTargets(root, { nodes, urls });
  if (!targets.length) return { ok: false, reason: "no-link", warnings: ["no Figma link with a node id in ui-contract.json or grill.json"] };
  const dir = path.join(root, "raw", FIGMA_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const previous = readJsonSafe(path.join(dir, "inventory.json"));
  const warnings = [];
  let source = "saved snapshot";

  if (!offline) {
    const url =
      process.env.FIGMA_MCP_URL ||
      mcpServerUrl(workflowRoot, FIGMA_SERVER_NAME) ||
      mcpServerUrl(workflowRoot, "tops-figma-server") ||
      "http://127.0.0.1:3845/mcp";
    let client = null;
    try {
      client = await connectMcp(url, { connectTimeoutMs, timeoutMs: 120000 });
    } catch (err) {
      const saved = targets.every((t) => fs.existsSync(path.join(dir, `${fileBase(t.nodeId)}.metadata.xml`)));
      const reason = `Figma MCP server not reachable at ${url} (${err.cause?.code || err.message}). Open the file in Figma desktop, switch to Dev Mode, and enable the MCP server.`;
      if (!saved) return { ok: false, reason: "unreachable", warnings: [reason] };
      warnings.push(`${reason} Using the saved snapshot.`);
    }
    if (client) {
      source = `${FIGMA_SERVER_NAME} (${client.serverInfo?.name || "MCP"}) ${url}`;
      try {
        for (const target of targets) {
          log(`  figma: capturing ${target.nodeId}`);
          warnings.push(...(await captureFrame(client, target, dir)).map((w) => `${target.nodeId}: ${w}`));
        }
      } finally {
        await client.close();
      }
    }
  }

  const contract = readJsonSafe(path.join(root, "ui-contract.json"));
  const grill = readJsonSafe(path.join(root, "grill.json"));
  const headingHints = [
    ...(contract?.uiStructure?.sections || []).map((s) => s.title),
    ...new Set((grill?.identified?.fields || []).map((f) => f.section).filter(Boolean)),
  ];
  const codeConnect = {};
  const screens = [];
  for (const target of targets) {
    const base = fileBase(target.nodeId);
    const metaFile = path.join(dir, `${base}.metadata.xml`);
    if (!fs.existsSync(metaFile)) {
      warnings.push(`${target.nodeId}: no saved metadata`);
      continue;
    }
    const tree = parseMetadataXml(fs.readFileSync(metaFile, "utf8"));
    const designFile = path.join(dir, `${base}.design.tsx`);
    const dcTexts = fs.existsSync(designFile) ? designContextTexts(fs.readFileSync(designFile, "utf8")) : new Map();
    const inventory = buildInventory({ tree, nodeId: target.nodeId, fileKey: target.fileKey, dcTexts, headingHints });
    const ccFile = path.join(dir, `${base}.code-connect.json`);
    if (fs.existsSync(ccFile)) Object.assign(codeConnect, parseCodeConnect(fs.readFileSync(ccFile, "utf8")));
    const before = previous?.screens?.find((s) => s.nodeId === target.nodeId)?.inventory;
    const rel = (file) => (fs.existsSync(file) ? path.posix.join("raw", FIGMA_DIR, path.basename(file)) : null);
    screens.push({
      nodeId: target.nodeId,
      fileKey: target.fileKey,
      title: target.title,
      tree,
      inventory,
      screenshot: rel(path.join(dir, `${base}.png`)),
      files: {
        metadata: rel(metaFile),
        design: rel(designFile),
        variables: rel(path.join(dir, `${base}.variables.json`)),
        codeConnect: rel(ccFile),
      },
      changed: Boolean(before && before.fingerprint !== inventory.fingerprint),
      textChanges: before ? diffTexts(before, inventory) : null,
    });
  }
  if (!screens.length) return { ok: false, reason: "no-snapshot", warnings };

  // Contract → node: best match across all frames.
  const requirements = contractRequirements(contract);
  const matches = requirements.map((req) => {
    let best = { id: req.id, label: req.label, kind: "none" };
    for (const screen of screens) {
      const [m] = matchRequirements([req], screen.inventory);
      if (MATCH_RANK[m.kind] > MATCH_RANK[best.kind]) {
        const text = screen.inventory.texts.find((t) => t.id === m.textId);
        best = { ...m, frame: screen.nodeId, controlNode: text ? controlNodeFor(screen.tree, screen.inventory, text) : null };
      }
    }
    return best;
  });
  const used = new Set(matches.filter((m) => m.kind !== "none").map((m) => m.textId));
  const known = figmaLabelKey(JSON.stringify(contract || {}));
  const unmatched = contract
    ? screens.flatMap((s) => labelLikeTexts(s.inventory).filter((t) => !t.heading && !used.has(t.id) && !known.includes(figmaLabelKey(t.label))))
    : [];

  const generatedAt = new Date().toISOString();
  const markdown = renderInventoryMarkdown({
    key,
    generatedAt,
    source,
    screens: screens.map((s) => ({ ...s, codeConnect })),
    matches: contract ? matches : null,
    unmatched,
  });
  fs.writeFileSync(path.join(dir, "inventory.md"), markdown, "utf8");
  fs.writeFileSync(
    path.join(dir, "inventory.json"),
    `${JSON.stringify(
      {
        key,
        generatedAt,
        source,
        warnings,
        screens: screens.map(({ tree, ...s }) => s),
        codeConnect,
        matches: contract ? matches : null,
        unmatched: unmatched.map((t) => ({ id: t.id, node: t.node, text: t.text })),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return { ok: true, screens, matches: contract ? matches : null, unmatched, warnings, source };
}

function diffTexts(before, after) {
  const label = (inv) => new Set(inv.texts.filter((t) => !t.hidden && !t.chrome).map((t) => t.text));
  const a = label(before);
  const b = label(after);
  return { added: [...b].filter((t) => !a.has(t)).slice(0, 20), removed: [...a].filter((t) => !b.has(t)).slice(0, 20) };
}
