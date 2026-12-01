/**
 * Figma inventory: the Figma Dev Mode MCP outputs for one screen (get_metadata XML and get_design_context code)
 * condensed into what the workflow agents need — visible text with node ids, sections, required markers,
 * component instances, hidden layers — plus label matching against contract or Item_Desc requirements.
 *
 * get_metadata alone is not enough: component instances are self-closing in its XML (button labels and table
 * headers inside them are absent) and many text layers are renamed. get_design_context renders the real text
 * with data-node-id attributes, so both are combined here.
 */
import crypto from "node:crypto";
import { decodeHtml } from "./requirement-ingest.mjs";

const CHROME_NAME_RE = /\b(?:header|footer|nav|navigation|side ?bar|rail|breadcrumbs?|top ?bar|app ?bar|menu ?bar|status ?bar)\b/i;
const FOOTER_TEXT_RE = /copyright|©|all rights reserved|privacy notice|terms of use/i;
const HEADING_FRAME_RE = /\b(?:heading|title|h[1-6])\b/i;
const GENERIC_NAME_RE = /^(?:frame|container|group|text|rectangle|rounded-rectangle|vector|div|wrapper|content|stack|row|column|auto ?layout|layer|ellipse|line|component \d+)\b|^frame \d+$/i;
const STOP_WORDS = new Set(["the", "a", "an", "of", "and", "or", "to", "for", "in", "on", "by", "with", "icon"]);

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

function decodeXml(value) {
  return decodeHtml(String(value ?? ""));
}

/** Parse get_metadata XML into a node tree. Returns { roots, byId }. */
export function parseMetadataXml(xml) {
  const top = { children: [], depth: -1 };
  const stack = [top];
  const byId = new Map();
  let order = 0;
  for (const m of String(xml || "").matchAll(/<(\/)?([a-zA-Z][\w-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/)?>/g)) {
    const [, closing, type, attrText, selfClosing] = m;
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = {};
    for (const a of attrText.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = decodeXml(a[2]);
    if (!attrs.id) {
      if (!selfClosing) stack.push({ children: [], depth: stack.at(-1).depth });
      continue;
    }
    const parent = stack.at(-1);
    const node = {
      id: attrs.id,
      type,
      name: attrs.name ?? "",
      x: Number(attrs.x) || 0,
      y: Number(attrs.y) || 0,
      width: Number(attrs.width) || 0,
      height: Number(attrs.height) || 0,
      hidden: attrs.hidden === "true",
      children: [],
      parent: parent === top || !parent.id ? null : parent,
      depth: parent.depth + 1,
      order: order++,
    };
    parent.children.push(node);
    byId.set(node.id, node);
    if (!selfClosing) stack.push(node);
  }
  return { roots: top.children, byId };
}

/** Rendered text of a JSX text run: {"..."} / {`...`} expressions unwrapped, entities decoded. */
function cleanJsxText(run) {
  return decodeHtml(
    String(run)
      .replace(/\{\s*(["'`])([\s\S]*?)\1\s*\}/g, "$2")
      .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, " ")
      .replace(/[{}]/g, " "),
  );
}

const JSX_TAG_RE = /<(\/?)([a-zA-Z][\w.]*)((?:\s+[\w:.-]+(?:=(?:"[^"]*"|'[^']*'|\{[^{}]*\}))?)*)\s*(\/?)>/g;

/**
 * Rendered text of get_design_context code, keyed by data-node-id: { text, fontSize, weight }.
 * Figma puts data-node-id on the text node's element, which may be the <p> itself or a wrapper <div>
 * around id-less <p>/<span> runs, so each text run belongs to its innermost ancestor that has an id.
 * Ids inside component instances look like "I1587:5701;123:45".
 */
export function designContextTexts(code) {
  const source = String(code || "");
  const runs = new Map();
  const stack = [];
  let last = 0;
  const addText = (raw) => {
    const owner = [...stack].reverse().find((el) => el.id);
    if (!owner || !raw.trim()) return;
    const text = cleanJsxText(raw);
    // Whitespace-only runs are JSX formatting, except an explicit {" "} between inline runs.
    if (!text.trim() && !raw.includes("{")) return;
    const styled = [...stack].reverse().find((el) => el.fontSize) || {};
    const weighted = [...stack].reverse().find((el) => el.weight) || {};
    const entry = runs.get(owner.id) || { parts: [], fontSize: styled.fontSize ?? null, weight: weighted.weight ?? null };
    entry.parts.push(text);
    runs.set(owner.id, entry);
  };
  for (const m of source.matchAll(JSX_TAG_RE)) {
    addText(source.slice(last, m.index));
    last = m.index + m[0].length;
    const [, closing, tag, attrs, selfClosing] = m;
    if (closing) {
      const at = stack.map((el) => el.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    if (selfClosing) {
      if (/^br$/i.test(tag) && stack.length) addText(" ");
      continue;
    }
    const className = /className=(?:"([^"]*)"|'([^']*)')/.exec(attrs);
    const classes = className ? className[1] ?? className[2] : "";
    const size = Number(/(?:^|\s)text-\[(\d+(?:\.\d+)?)px\]/.exec(classes)?.[1]);
    stack.push({
      tag,
      id: /data-node-id="([^"]+)"/.exec(attrs)?.[1] || null,
      fontSize: size > 0 ? size : null,
      weight: /font-\[[^\]]*?'[^':]*:([^']+)'/.exec(classes)?.[1] || null,
    });
  }
  const texts = new Map();
  for (const [id, entry] of runs) {
    const text = entry.parts.join("").replace(/\s+/g, " ").trim();
    if (text) texts.set(id, { text, fontSize: entry.fontSize, weight: entry.weight });
  }
  return texts;
}

// ---------------------------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------------------------

function* walk(node) {
  yield node;
  for (const child of node.children) yield* walk(child);
}

function ancestors(node, stopAt) {
  const out = [];
  for (let n = node.parent; n && n !== stopAt?.parent; n = n.parent) out.push(n);
  return out;
}

function namedPath(node, screen) {
  return ancestors(node, screen)
    .filter((a) => a !== screen && !GENERIC_NAME_RE.test(a.name))
    .map((a) => a.name)
    .reverse()
    .slice(-3)
    .join(" › ");
}

/** Comparable label: case, spacing, "&"/"and", required "*", and punctuation removed. */
export function figmaLabelKey(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\*/g, " ")
    .replace(/[^a-z0-9ก-๙]+/g, "");
}

function hash(value) {
  return crypto.createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}

/**
 * Build the inventory of one screen from parsed metadata and design-context texts.
 * `headingHints` are known section titles (from the contract or Item_Desc) used to recognise headings.
 */
export function buildInventory({ tree, nodeId, fileKey = null, dcTexts = new Map(), headingHints = [] }) {
  const screen = tree.byId.get(nodeId) || tree.roots[0];
  if (!screen) throw new Error("get_metadata returned no nodes");

  const textCount = new Map();
  const texts0 = new Map();
  for (const node of [...walk(screen)].reverse()) {
    const own = node.type === "text" ? 1 : 0;
    textCount.set(node, own + node.children.reduce((sum, c) => sum + (textCount.get(c) || 0), 0));
  }
  const subtreeTexts = (node) => {
    if (texts0.has(node)) return texts0.get(node);
    const list = [...walk(node)].filter((n) => n.type === "text").map((n) => dcTexts.get(n.id)?.text ?? n.name);
    texts0.set(node, list);
    return list;
  };

  // Chrome: app header, navigation, footer — not part of the screen's requirements.
  const chrome = [];
  for (const node of walk(screen)) {
    if (node === screen || node.type === "text") continue;
    if (chrome.some((c) => isInside(node, c))) continue;
    // Named chrome only near the top of the screen; a small copyright/privacy block anywhere is a footer.
    const named = node.depth - screen.depth <= 3 && CHROME_NAME_RE.test(node.name) && !HEADING_FRAME_RE.test(node.name) && node.name.length <= 40;
    const footerLike = (textCount.get(node) || 0) > 0 && (textCount.get(node) || 0) <= 4 && subtreeTexts(node).some((t) => FOOTER_TEXT_RE.test(t));
    if (named || footerLike) chrome.push(node);
  }
  const inChrome = (node) => chrome.some((c) => node === c || isInside(node, c));
  const isHidden = (node) => node.hidden || ancestors(node, screen).some((a) => a.hidden);

  // Texts in document order. Text inside an instance comes only from design context; anchor it to the instance.
  const instanceTexts = new Map();
  for (const [id, info] of dcTexts) {
    if (!id.startsWith("I")) continue;
    const anchor = tree.byId.get(id.slice(1).split(";")[0]);
    if (!anchor || !isInside(anchor, screen, true)) continue;
    if (!instanceTexts.has(anchor)) instanceTexts.set(anchor, []);
    instanceTexts.get(anchor).push({ id, ...info });
  }
  const haveDesignContext = dcTexts.size > 0;
  const entries = [];
  for (const node of walk(screen)) {
    if (node.type === "text") {
      const dc = dcTexts.get(node.id);
      entries.push({
        id: node.id,
        anchor: node,
        text: dc?.text ?? node.name.trim(),
        layer: node.name.trim(),
        source: dc ? "design" : "layer",
        fontSize: dc?.fontSize ?? null,
        weight: dc?.weight ?? null,
      });
    }
    for (const t of instanceTexts.get(node) || []) {
      entries.push({ id: t.id, anchor: node, text: t.text, layer: "", source: "design", fontSize: t.fontSize, weight: t.weight, instance: node.name });
    }
  }
  const hints = new Set(headingHints.map(figmaLabelKey).filter(Boolean));
  const texts = entries
    .filter((e) => e.text)
    .map((e) => {
      const node = e.anchor;
      const hidden = isHidden(node);
      const label = e.text.replace(/\s*\*\s*$/, "").trim();
      const headingFrame = ancestors(node, screen).slice(0, 2).some((a) => HEADING_FRAME_RE.test(a.name));
      const big = (e.fontSize ?? 0) >= 18 || ((e.fontSize ?? 0) >= 16 && /semi|bold/i.test(e.weight || ""));
      return {
        id: e.id,
        node: node.type === "instance" ? node.id : e.id,
        text: e.text,
        label,
        layer: e.layer && e.layer !== e.text ? e.layer : undefined,
        source: e.source,
        hidden,
        chrome: inChrome(node),
        required: /\*\s*$/.test(e.text),
        heading: headingFrame || big || hints.has(figmaLabelKey(label)),
        instance: e.instance ?? (node.type === "instance" ? node.name : undefined),
        // A layer whose text design context did not render (stale name or replaced content).
        stale: haveDesignContext && e.source === "layer" && !hidden,
        fontSize: e.fontSize ?? undefined,
        path: namedPath(node, screen),
      };
    });
  // "*" drawn as its own text marks the label before it in the same parent.
  for (let i = 1; i < texts.length; i += 1) {
    if (texts[i].label === "" && texts[i].text.trim() === "*") texts[i - 1].required = true;
  }

  const content = texts.filter((t) => !t.hidden && !t.chrome && !t.stale && t.label);

  // Sections: a heading starts a section; its node is the highest ancestor holding no other heading.
  const headingNodes = content.filter((t) => t.heading).map((t) => tree.byId.get(t.id) || tree.byId.get(t.node));
  const sections = [];
  let current = { title: "(top of screen)", node: screen.id, textIds: [] };
  for (const t of content) {
    if (t.heading) {
      if (current.textIds.length || current.title !== "(top of screen)") sections.push(current);
      current = { title: t.label, node: sectionNode(tree.byId.get(t.id) || tree.byId.get(t.node), headingNodes, screen).id, headingId: t.id, textIds: [] };
      continue;
    }
    current.textIds.push(t.id);
  }
  sections.push(current);
  const sectionOf = new Map();
  for (const s of sections) for (const id of [s.headingId, ...s.textIds].filter(Boolean)) sectionOf.set(id, s.title);
  for (const t of texts) t.section = sectionOf.get(t.id);

  // Component instances, grouped by name.
  const instances = new Map();
  for (const node of walk(screen)) {
    if (node.type !== "instance" || inChrome(node)) continue;
    const entry = instances.get(node.name) || { name: node.name, count: 0, ids: [], hidden: 0, texts: new Set() };
    entry.count += 1;
    if (entry.ids.length < 3) entry.ids.push(node.id);
    if (isHidden(node)) entry.hidden += 1;
    for (const t of instanceTexts.get(node) || []) entry.texts.add(t.text);
    instances.set(node.name, entry);
  }

  // Hidden layers (topmost hidden node per branch), collapsed by name and text.
  const hiddenGroups = new Map();
  for (const node of walk(screen)) {
    if (!node.hidden || ancestors(node, screen).some((a) => a.hidden) || inChrome(node)) continue;
    const layerTexts = [...walk(node)].filter((n) => n.type === "text").map((n) => n.name.trim()).filter(Boolean);
    const instanceNames = [...walk(node)].filter((n) => n.type === "instance").map((n) => n.name);
    // Generic auto-named frames (hidden table cells and the like) collapse by content alone.
    const generic = GENERIC_NAME_RE.test(node.name);
    const key = `${generic ? "*" : node.name}|${[...new Set(layerTexts)].join("|")}|${[...new Set(instanceNames)].join("|")}`;
    const group = hiddenGroups.get(key) || {
      name: generic ? `${node.type} (auto-named)` : node.name,
      type: node.type,
      count: 0,
      ids: [],
      texts: [...new Set(layerTexts)].slice(0, 6),
      instances: [...new Set(instanceNames)].slice(0, 4),
    };
    group.count += 1;
    if (group.ids.length < 3) group.ids.push(node.id);
    hiddenGroups.set(key, group);
  }

  return {
    fileKey,
    nodeId: screen.id,
    name: screen.name,
    width: screen.width,
    height: screen.height,
    textSource: haveDesignContext ? "design-context" : "layer-names",
    nodeCount: tree.byId.size,
    chrome: chrome.map((c) => ({ id: c.id, name: c.name })),
    sections: sections.map(({ title, node, headingId, textIds }) => ({ title, node, headingId, count: textIds.length })),
    texts,
    instances: [...instances.values()].map((i) => ({ ...i, texts: [...i.texts].slice(0, 4) })),
    hidden: [...hiddenGroups.values()],
    fingerprint: hash(texts.map((t) => [t.id, t.text, t.hidden]).concat([...tree.byId.keys()])),
  };
}

function isInside(node, container, inclusive = false) {
  if (inclusive && node === container) return true;
  for (let n = node.parent; n; n = n.parent) if (n === container) return true;
  return false;
}

function sectionNode(headingNode, headingNodes, screen) {
  if (!headingNode) return screen;
  let candidate = headingNode.parent || headingNode;
  while (candidate.parent && candidate.parent !== screen) {
    const next = candidate.parent;
    const others = headingNodes.filter((h) => h && h !== headingNode && isInside(h, next));
    if (others.length) break;
    candidate = next;
  }
  return candidate;
}

/** The node a requirement should be built from: the instance for component text, else the smallest frame grouping the label. */
export function controlNodeFor(tree, inventory, text) {
  const node = tree.byId.get(text.node) || tree.byId.get(text.id);
  if (!node) return text.node;
  if (node.type === "instance") return node.id;
  const sectionIds = new Set(inventory.sections.map((s) => s.node));
  let candidate = node.parent || node;
  while (candidate.parent && !sectionIds.has(candidate.parent.id) && candidate.parent.id !== inventory.nodeId) {
    const count = [...walk(candidate.parent)].filter((n) => n.type === "text" || n.type === "instance").length;
    if (count > 4) break;
    candidate = candidate.parent;
  }
  return candidate.id;
}

// ---------------------------------------------------------------------------------------------
// Matching requirements to Figma text
// ---------------------------------------------------------------------------------------------

export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const row = [i];
    for (let j = 1; j <= n; j += 1) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[n];
}

function tokens(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9ก-๙]+/)
    .filter((t) => t && !STOP_WORDS.has(t));
}

function keysFor(label) {
  const plain = String(label ?? "");
  return [...new Set([plain, plain.replace(/\(.*?\)/g, " "), plain.replace(/^.*\((.*)\).*$/, "$1")].map(figmaLabelKey).filter((k) => k.length > 0))];
}

/**
 * Match requirement labels to visible Figma text.
 * requirements: [{ id, label, section? }]. Returns one result per requirement:
 * { id, label, kind: "exact" | "alias" | "near" | "none", text?, node?, required?, section? }.
 */
export function matchRequirements(requirements, inventory) {
  const candidates = inventory.texts.filter((t) => !t.hidden && !t.chrome && !t.stale && t.label);
  const used = new Set();
  const pick = (list, section) => {
    const sectionKey = figmaLabelKey(section);
    return list.find((t) => !used.has(t.id) && sectionKey && figmaLabelKey(t.section) === sectionKey) || list.find((t) => !used.has(t.id)) || list[0];
  };
  return requirements.map((req) => {
    const [key, ...aliases] = keysFor(req.label);
    let kind = "none";
    let hit = null;
    const exact = candidates.filter((t) => figmaLabelKey(t.label) === key);
    if (exact.length) {
      kind = "exact";
      hit = pick(exact, req.section);
    } else {
      const alias = candidates.filter((t) => aliases.includes(figmaLabelKey(t.label)) || keysFor(t.label).includes(key));
      if (alias.length) {
        kind = "alias";
        hit = pick(alias, req.section);
      } else {
        const scored = candidates
          .map((t) => ({ t, score: similarity(req.label, t.label) }))
          .filter((x) => x.score >= 0.6)
          .sort((a, b) => b.score - a.score);
        if (scored.length) {
          kind = "near";
          const best = scored.filter((x) => x.score >= scored[0].score - 0.05).map((x) => x.t);
          hit = pick(best, req.section);
        }
      }
    }
    if (hit && kind !== "near") used.add(hit.id);
    return {
      id: req.id,
      label: req.label,
      section: req.section,
      kind,
      text: hit?.text,
      textId: hit?.id,
      node: hit?.node,
      figmaSection: hit?.section,
      required: hit?.required ?? false,
    };
  });
}

/** 0..1 similarity of two labels: edit distance on the normalized key, or shared significant words. */
export function similarity(a, b) {
  const x = figmaLabelKey(a);
  const y = figmaLabelKey(b);
  if (!x || !y) return 0;
  const edit = 1 - levenshtein(x, y) / Math.max(x.length, y.length);
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  const shared = [...ta].filter((t) => tb.has(t)).length;
  const overlap = shared && Math.min(ta.size, tb.size) ? shared / Math.max(ta.size, tb.size) : 0;
  // One label's words all inside the other's ("Add" in "Add Row"): a plausible rename, never an exact match.
  const contained = shared && shared === Math.min(ta.size, tb.size) ? 0.65 : 0;
  return Math.max(edit, overlap, contained);
}

/** Visible content text that looks like a label rather than sample data (no digits, more than one character). */
export function labelLikeTexts(inventory) {
  return inventory.texts.filter((t) => !t.hidden && !t.chrome && !t.stale && t.label.length > 1 && !/\d/.test(t.label));
}

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

function cell(value, max = 0) {
  let text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (max && text.length > max) text = `${text.slice(0, max - 1)}…`;
  return text.replace(/\|/g, "\\|");
}

/**
 * Markdown for raw/figma/inventory.md. `matches` (optional): the contract match across frames,
 * [{ id, label, kind, text, controlNode, frame, required }]; `unmatched`: label-like Figma texts no requirement used.
 */
export function renderInventoryMarkdown({ key, screens, generatedAt, source, matches = null, unmatched = [] }) {
  const lines = [
    `# ${key} — Figma inventory`,
    "",
    `Generated by \`feature:figma\` ${generatedAt ? `on ${generatedAt.slice(0, 16).replace("T", " ")} ` : ""}from ${source}. Read this instead of calling \`get_metadata\`; node ids are ready for \`component-map.json\` \`figmaNodeId\` and \`get_design_context\`.`,
    "",
  ];
  for (const s of screens) {
    const inv = s.inventory;
    lines.push(
      `## ${cell(inv.name)} — node \`${inv.nodeId}\` (${Math.round(inv.width)}×${Math.round(inv.height)})`,
      "",
      `Text from ${inv.textSource === "design-context" ? "design context (rendered text)" : "**layer names only** (renamed layers may not show their real text)"} · ${inv.nodeCount} nodes · fingerprint \`${inv.fingerprint}\`${s.screenshot ? ` · screenshot \`${s.screenshot}\`` : ""}${s.changed ? " · **changed since the previous snapshot**" : ""}`,
      "",
    );
    if (inv.chrome.length) lines.push(`Excluded app chrome: ${inv.chrome.map((c) => `${cell(c.name)} \`${c.id}\``).join(", ")}`, "");

    lines.push("### Sections", "", "| Section | Node | Texts (node) |", "|---|---|---|");
    for (const section of inv.sections) {
      const own = inv.texts.filter((t) => t.section === section.title && t.id !== section.headingId && !t.hidden && !t.chrome && !t.stale);
      const seen = new Map();
      for (const t of own) {
        const k = t.text;
        if (!seen.has(k)) seen.set(k, { t, n: 0 });
        seen.get(k).n += 1;
      }
      const shown = [...seen.values()]
        .slice(0, 40)
        .map(({ t, n }) => `${cell(t.text, 40)} \`${t.node}\`${n > 1 ? ` ×${n}` : ""}`);
      lines.push(`| ${cell(section.title)} | \`${section.node}\` | ${shown.join(" · ")}${seen.size > 40 ? ` · … ${seen.size - 40} more` : ""} |`);
    }
    lines.push("");
    const required = inv.texts.filter((t) => t.required && !t.hidden && !t.chrome);
    if (required.length) lines.push(`Required markers (*): ${required.map((t) => `${cell(t.label)} \`${t.node}\``).join(", ")}`, "");

    if (s.textChanges && (s.textChanges.added.length || s.textChanges.removed.length)) {
      lines.push(
        `Changed since the previous snapshot — added: ${s.textChanges.added.map((t) => `"${cell(t, 30)}"`).join(", ") || "none"}; removed: ${s.textChanges.removed.map((t) => `"${cell(t, 30)}"`).join(", ") || "none"}`,
        "",
      );
    }

    if (inv.instances.length) {
      lines.push("### Components (instances)", "", "| Component | Count | Example nodes | Text inside | Code Connect |", "|---|---|---|---|---|");
      for (const i of inv.instances) {
        const cc = s.codeConnect?.[i.ids[0]];
        lines.push(
          `| ${cell(i.name)} | ${i.count}${i.hidden ? ` (${i.hidden} hidden)` : ""} | ${i.ids.map((id) => `\`${id}\``).join(", ")} | ${cell(i.texts.join(", "), 60)} | ${cc ? cell(`${cc.name || ""} ${cc.src || ""}`.trim(), 60) : ""} |`,
        );
      }
      lines.push("");
    }
    if (inv.hidden.length) {
      lines.push("### Hidden layers (possible states or leftovers)", "");
      for (const h of inv.hidden.slice(0, 15)) {
        const what = [...h.texts.map((t) => `"${cell(t, 30)}"`), ...h.instances.map((n) => `[${cell(n, 24)}]`)].join(", ");
        lines.push(`- ${cell(h.name)} ${h.type} ×${h.count} (\`${h.ids[0]}\`)${what ? `: ${what}` : ""}`);
      }
      if (inv.hidden.length > 15) lines.push(`- … ${inv.hidden.length - 15} more groups`);
      lines.push("");
    }
  }

  if (matches?.length) {
    const multi = screens.length > 1;
    lines.push(
      "## Contract → Figma node (suggested; confirm before writing `figmaNodeId`)",
      "",
      "`exact`/`alias`: the label is on the design. `near`: a different label on the design — a contract/Figma difference to report. `none`: no visible text; map by structure or use `null`.",
      "",
      `| Requirement | Label | Figma text | Match | figmaNodeId |${multi ? " Frame |" : ""} Required* |`,
      `|---|---|---|---|---|${multi ? "---|" : ""}---|`,
    );
    for (const m of matches) {
      lines.push(
        `| ${cell(m.id)} | ${cell(m.label, 40)} | ${m.text ? cell(m.text, 40) : "—"} | ${m.kind} | ${m.controlNode ? `\`${m.controlNode}\`` : "—"} |${multi ? ` ${m.frame ? `\`${m.frame}\`` : "—"} |` : ""} ${m.text ? (m.required ? "yes" : "no") : ""} |`,
      );
    }
    lines.push("");
    if (unmatched?.length) {
      lines.push(`Figma text with no contract counterpart (report to the analyst if it is a field or action): ${unmatched.map((t) => `${cell(t.text, 40)} \`${t.node}\``).join(", ")}`, "");
    }
  }
  return lines.join("\n");
}
