/**
 * Requirement digest: one compact, deterministic view of a fetched DR for UI Baseline Analyst.
 *
 * It merges the DR page, Item_Desc, API_Data_Map_Details, and DATA_MAP into the facts the grill needs
 * (fields, events/logic, messages, validations, APIs, modes, permissions), runs mechanical cross-checks
 * between the sources, and records where each fact lives in raw/ so an agent opens only that line range.
 * Built from local raw/ files only; no network.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  REQUIRED_CONFLICT_COMPARISONS,
  TEXT_INPUT_CONTROL_RE,
  collectApiIds,
  decodeHtml,
  isBlankValue,
  normalizeHeading,
  normalizeSheetName,
  parseMarkdownTables,
} from "./requirement-ingest.mjs";
import { labelLikeTexts, matchRequirements } from "./figma-inventory.mjs";

export const DIGEST_MD = "digest.md";
export const CHANGES_JSON = "changes.json";

const SHEET_FILES = {
  item: "Item_Desc.md",
  api: "API_Data_Map_Details.md",
  data: "DATA_MAP.md",
};

/** Message ids such as ERR0001, WRN0008, WRND0010201, INFD0010201, INF0001, CNF0002. */
const MESSAGE_ID_RE = /\b(?:ERR|WRN|WAR|INF|CNF|CFM|MSG)[A-Z]{0,2}\d{3,}\b/g;
const EVENT_ID_RE = /\bEVT[_-][A-Z0-9]+(?:[_-][A-Z0-9]+)*\b/gi;
const VAGUE_RE = /\b(?:TBD|TBC|to be (?:confirmed|decided|defined|discussed)|as applicable|if applicable|if any|and so on|etc\.?)(?=\W|$)/i;
const MAX_LENGTH_WITHOUT_VALUE_RE = /max(?:imum)?\s*(?:length|digits?|characters?)(?![^.;]*\d)/i;

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function readJsonFile(file) {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
}

/** Parsed local evidence for one Function Key folder (specs/<KEY>). */
export function loadEvidence(root) {
  const raw = path.join(root, "raw");
  // Pages fetched before entity decoding still carry &rarr; and similar; decoding is idempotent for clean text.
  const pageMd = decodeHtml(readText(path.join(raw, "page.md")));
  const sheets = {};
  for (const [key, file] of Object.entries(SHEET_FILES)) {
    const md = readText(path.join(raw, "sheets", file));
    sheets[key] = { file: `raw/sheets/${file}`, present: Boolean(md), tables: md ? parseMarkdownTables(md) : [], md };
  }
  return {
    root,
    page: { file: "raw/page.md", md: pageMd, tables: parseMarkdownTables(pageMd), sections: pageSections(pageMd) },
    sheets,
    meta: readJsonFile(path.join(raw, "meta.json")) || {},
    manifest: readJsonFile(path.join(raw, "manifest.json")) || {},
    grill: readJsonFile(path.join(root, "grill.json")),
    changes: readJsonFile(path.join(raw, CHANGES_JSON)),
    figma: readJsonFile(path.join(raw, "figma", "inventory.json")),
  };
}

/** Headings of a markdown document with their line ranges (1-based, inclusive). */
export function pageSections(md) {
  const lines = String(md || "").split(/\r?\n/);
  const sections = [];
  lines.forEach((line, index) => {
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) sections.push({ level: h[1].length, title: normalizeHeading(h[2]), line: index + 1 });
  });
  sections.forEach((section, i) => {
    const next = sections.slice(i + 1).find((other) => other.level <= section.level);
    section.end = next ? next.line - 1 : lines.length;
    const nextAny = sections[i + 1];
    section.bodyEnd = nextAny ? nextAny.line - 1 : lines.length;
  });
  return sections;
}

// ---------------------------------------------------------------------------------------------
// Record helpers
// ---------------------------------------------------------------------------------------------

const normKey = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Comparable label: case, spacing, "&"/"and", and punctuation differences removed. */
export function labelKey(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9ก-๙]+/g, "");
}

/** Same label, allowing only a short suffix difference ("Province" ~ "Province Code"), never "Save" ~ "Save and Continue". */
function sameLabel(a, b) {
  const x = labelKey(a);
  const y = labelKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 5 && long.startsWith(short) && long.length - short.length <= 4;
}

function records(table) {
  if (!table) return [];
  return table.rows.map((row, index) => {
    const record = { _line: table.rowLines?.[index] ?? null };
    table.header.forEach((h, i) => {
      const key = normKey(h);
      if (key && record[key] == null) record[key] = String(row[i] ?? "").trim();
    });
    return record;
  });
}

function pick(record, ...names) {
  for (const name of names) {
    const value = record?.[normKey(name)];
    if (value != null && !isBlankValue(value)) return value;
  }
  return "";
}

function findTable(tables, re) {
  return (tables || []).find((t) => re.test(normalizeSheetName(t.heading)));
}

function normId(id) {
  return String(id || "").toUpperCase().replace(/-/g, "_");
}

function splitIds(value, re = /[,;\s/]+/) {
  return String(value || "")
    .split(re)
    .map((v) => v.trim())
    .filter((v) => v && !isBlankValue(v));
}

function uniq(values) {
  return [...new Set(values.filter(Boolean))];
}

function cell(value, max = 0) {
  let text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (max && text.length > max) text = `${text.slice(0, max - 1)}…`;
  return text.replace(/\|/g, "\\|");
}

function yesNo(value) {
  if (isBlankValue(value)) return "";
  const v = String(value || "").trim().toLowerCase();
  if (/^(y|yes|true|mandatory|required|m)$/.test(v)) return "Y";
  if (/^(n|no|false|optional|o)$/.test(v)) return "N";
  if (/^(?:c|conditional)\b/.test(v)) return "C";
  return v ? value : "";
}

/** Buttons, links, and icon actions; radio buttons and button groups are inputs. */
function isActionControl(control) {
  return /button|link|icon/i.test(control || "") && !/radio|group|toggle|check/i.test(control || "");
}

function blankDefault(value) {
  const v = String(value || "").trim();
  return isBlankValue(v) || /^(blank|empty|none|""|'')$/i.test(v) ? "" : v;
}

// ---------------------------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------------------------

/** Every fact the digest and the cross-checks use, keyed by source. */
export function extractFacts(ev) {
  const item = ev.sheets.item.tables;
  const api = ev.sheets.api.tables;
  const data = ev.sheets.data.tables;

  const fields = records(findTable(item, /ui\s*components?/i))
    .map((r) => ({
      id: pick(r, "Component_ID", "Component ID", "Item_ID", "Item ID"),
      label: pick(r, "Field_Name-Eng", "Field_me-Eng", "Field Name", "Field_Name", "Field", "Label", "Item Name"),
      th: pick(r, "Field_Name-Th", "Field_me-Th", "Field Name (TH)"),
      section: pick(r, "Section"),
      control: pick(r, "Field Type", "Control Type", "Control_Type", "Type"),
      seq: pick(r, "Sequence", "Seq", "No"),
      placeholder: pick(r, "Placeholder"),
      table: pick(r, "Table Name", "Table_Name"),
      column: pick(r, "Column Name", "Column_Name"),
      length: pick(r, "Length"),
      editable: pick(r, "Editable (Y/N)", "Editable"),
      mandatory: pick(r, "Mandatory (Y/N)", "Mandatory"),
      order: pick(r, "Display_Order (ASC/DESC)", "Display Order"),
      format: pick(r, "Format"),
      default: pick(r, "Default Value", "Default"),
      tooltip: pick(r, "ToolTip", "Tooltip"),
      description: pick(r, "Description"),
      combo: pick(r, "Combo_API", "Combo API"),
      behavior: pick(r, "Behavior", "Behaviour"),
      line: r._line,
    }))
    .filter((f) => f.label);

  const events = records(findTable(item, /ui\s*events?/i))
    .map((r) => ({
      id: pick(r, "Event_id", "Event_ID", "Event ID"),
      type: pick(r, "Event_Type", "Event Type", "Event", "Event Name"),
      logic: pick(r, "Processing_Logic", "Processing Logic"),
      pre: pick(r, "Pre_Condition", "Pre Condition"),
      post: pick(r, "Post_Condition", "Post Condition"),
      confirm: pick(r, "Confirmation Required", "Confirmation_Required"),
      confirmMessage: pick(r, "Confirmation Message", "Confirmation_Message"),
      success: pick(r, "Success_Message", "Success Message"),
      error: pick(r, "Error_Message", "Error Message"),
      line: r._line,
    }))
    .filter((e) => e.id || e.logic);

  const endpoints = records(findTable(api, /api\s*endpoints?|^endpoints?/i))
    .map((r) => ({
      id: pick(r, "API_ID", "API Id"),
      name: pick(r, "API_Name", "API Name"),
      method: pick(r, "HTTP_Method", "Method"),
      path: pick(r, "Path", "Endpoint"),
      summary: pick(r, "Summary"),
      description: pick(r, "Description"),
      events: splitIds(pick(r, "Event_ID", "Event ID", "Event_IDs")),
      line: r._line,
    }))
    .filter((a) => a.id && /\d/.test(a.id));

  const combos = records(findTable(api, /combo/i))
    .map((r) => ({
      id: pick(r, "Combo_ID", "Combo ID"),
      field: pick(r, "Field_Name", "Field Name"),
      control: pick(r, "Control_Type"),
      api: pick(r, "API_ID", "API Id"),
      endpoint: pick(r, "Endpoint", "Path"),
      method: pick(r, "Method", "HTTP_Method"),
      params: pick(r, "Request_Params"),
      keyValue: pick(r, "Response_Key_Value"),
      dependsOn: pick(r, "Dependent_On", "Depends_On"),
      defaultLogic: pick(r, "Default_Logic"),
      errorHandling: pick(r, "Error_Handling"),
      remarks: pick(r, "Remarks"),
      line: r._line,
    }))
    .filter((c) => c.id || c.field);

  const paramRows = (re) =>
    records(findTable(api, re))
      .map((r) => ({
        api: pick(r, "API_ID", "API Id"),
        name: pick(r, "Field_Name", "Param_Name", "Field Name", "Param Name"),
        parent: pick(r, "Parent_Field"),
        type: pick(r, "Data_Type", "Type"),
        format: pick(r, "Format"),
        required: pick(r, "Required"),
        minLength: pick(r, "Min_Length", "Min"),
        maxLength: pick(r, "Max_Length", "Max"),
        minValue: pick(r, "Min_Value"),
        maxValue: pick(r, "Max_Value"),
        pattern: pick(r, "Pattern"),
        enumValues: pick(r, "Enum_Values"),
        default: pick(r, "Default_Value"),
        description: pick(r, "Description"),
        line: r._line,
      }))
      .filter((p) => p.name && p.api);
  const requestFields = [...paramRows(/request\s*body/i), ...paramRows(/query\s*param/i), ...paramRows(/path\s*param/i)];

  const apiErrors = records(findTable(api, /error\s*responses?|error\s*codes?/i))
    .map((r) => ({
      id: pick(r, "Error_Code", "Error Code", "Message_ID", "Code"),
      http: pick(r, "HTTP_Status", "HTTP Status"),
      text: pick(r, "Error_Message", "Message"),
      description: pick(r, "Description_ENG", "Description"),
      resolution: pick(r, "Resolution"),
      line: r._line,
    }))
    .filter((e) => e.id);

  const enums = records(findTable(api, /enum/i))
    .map((r) => ({
      name: pick(r, "Enum_Name", "Enum Name"),
      value: pick(r, "Enum_Value", "Enum Value"),
      label: pick(r, "Display_Label", "Label"),
      line: r._line,
    }))
    .filter((e) => e.name && e.value);

  const entities = records(findTable(data, /db\s*entit|^entit/i)).map((r) => ({
    id: pick(r, "Entity_ID", "Entity ID"),
    table: pick(r, "Table_Name", "Table Name"),
    apiIds: collectApiIds(pick(r, "API_IDs", "API_ID", "API Ids")),
    line: r._line,
  }));
  const columns = records(findTable(data, /db\s*columns?|^columns?/i)).map((r) => ({
    entity: pick(r, "Entity_ID", "Entity ID"),
    column: pick(r, "Column_Name", "Column Name"),
    type: pick(r, "DB_Type", "Type"),
    length: pick(r, "Length", "Length h"),
    nullable: pick(r, "Nullable"),
    mapsTo: pick(r, "Maps_To_Field", "Maps To Field"),
    line: r._line,
  }));
  const fieldMappings = records(findTable(data, /field.*mapping|api\s*field/i)).map((r) => ({
    api: pick(r, "API_ID", "API Id"),
    request: pick(r, "Request_Field"),
    response: pick(r, "Response_Field", "Response"),
    entity: pick(r, "Entity_ID"),
    column: pick(r, "DB_Column"),
    line: r._line,
  }));

  return {
    fields,
    events,
    endpoints,
    combos,
    requestFields,
    apiErrors,
    enums,
    entities,
    columns,
    fieldMappings,
    page: extractPageFacts(ev.page),
  };
}

function extractPageFacts(page) {
  const lines = String(page.md || "").split(/\r?\n/);
  const sectionAt = (lineNo) => {
    let title = "";
    for (const s of page.sections) if (s.line <= lineNo) title = s.title;
    return title;
  };

  // "First Name: Control Type = Textbox; Mandatory = Yes; Default Value = Blank"
  const fieldSpecs = [];
  lines.forEach((line, index) => {
    const m = line.match(/^\s*[-*]?\s*([^:]{1,80}?)\s*:\s*Control\s*Type\s*=\s*([^;]+);\s*Mandatory\s*=\s*([^;]+)(?:;\s*Default\s*Value\s*=\s*(.*))?$/i);
    if (m) {
      fieldSpecs.push({
        label: m[1].trim(),
        control: m[2].trim(),
        mandatory: m[3].trim(),
        default: (m[4] || "").trim(),
        section: sectionAt(index + 1),
        line: index + 1,
      });
    }
  });

  const messages = [];
  const tables = page.tables || [];
  for (const table of tables) {
    const keys = table.header.map(normKey);
    const idCol = keys.findIndex((k) => ["messageid", "msgid", "messagecode", "errorcode", "errorid"].includes(k));
    if (idCol < 0) continue;
    for (const r of records(table)) {
      const id = pick(r, "Message ID", "Message Id", "Msg ID", "Message Code", "Error Code", "Error ID");
      messages.push({
        id,
        type: pick(r, "Type", "Message Type"),
        text: pick(r, "Display Message", "Log Message", "Message", "Error Message"),
        event: pick(r, "Event"),
        cause: pick(r, "Cause"),
        action: pick(r, "Action"),
        heading: table.heading,
        line: r._line,
      });
    }
  }

  // Button-state matrix: "Mode/Section | Save | Cancel …" with E / D / - / V / H cells.
  const buttonTables = tables.filter((t) => {
    if (t.header.length < 2 || !/mode|section/i.test(t.header[0])) return false;
    if (![t.heading, ...(t.parents || [])].some((h) => /button|mode/i.test(h || ""))) return false;
    const cells = t.rows.flatMap((row) => row.slice(1)).filter(Boolean);
    return cells.length > 0 && cells.filter((c) => /^(?:e|d|v|h|y|n|r|ro|-|–|—)$/i.test(c)).length / cells.length >= 0.6;
  });
  const buttons = uniq(buttonTables.flatMap((t) => t.header.slice(1)).filter((h) => !/^column\d+$/i.test(h)));

  const modeTable = tables.find((t) => t.header.some((h) => /screen\s*mode/i.test(h)) && t.header.some((h) => /description/i.test(h)));
  const modeSections = uniq(records(modeTable).map((r) => pick(r, "Section")));

  const displayOrder = tables.find((t) => /display order/i.test(t.heading));
  const displayFields = records(displayOrder)
    .map((r) => ({ label: pick(r, "Field Name", "Field", "Column Name"), line: r._line }))
    .filter((f) => f.label);

  const messageRefs = new Map();
  lines.forEach((line, index) => {
    for (const m of line.matchAll(MESSAGE_ID_RE)) if (!messageRefs.has(m[0])) messageRefs.set(m[0], index + 1);
  });

  const rulesLines = [];
  for (const section of page.sections) {
    if (!/validat|operation|logic|rule|condition|behaviou?r|mode|button/i.test(section.title)) continue;
    for (let n = section.line + 1; n <= section.bodyEnd; n += 1) {
      const text = lines[n - 1] || "";
      if (/^\s*[-*]\s+/.test(text) || (text.trim() && !/^\s*\|/.test(text) && !/^#/.test(text))) {
        rulesLines.push({ text: text.replace(/^\s*[-*]\s+/, "").trim(), section: section.title, line: n });
      }
    }
  }

  return { fieldSpecs, messages, buttons, buttonTables, modeSections, displayFields, messageRefs, rulesLines, lines };
}

// ---------------------------------------------------------------------------------------------
// Joins
// ---------------------------------------------------------------------------------------------

function requestFieldFor(field, facts) {
  const key = normKey(field.label);
  if (!key) return null;
  const candidates = facts.requestFields.filter((p) => {
    const name = normKey(p.name);
    return name === key || (name.startsWith(key) && name.length - key.length <= 4);
  });
  return candidates.find((p) => normKey(p.name) === key) || candidates[0] || null;
}

function dbColumnFor(field, facts, request) {
  const column = String(field.column || "").replace(/\(.*?\)/g, "").trim().toLowerCase();
  if (field.table && column) {
    const entity = facts.entities.find((e) => e.table.toLowerCase() === field.table.toLowerCase());
    const hit = facts.columns.find((c) => (!entity || c.entity === entity.id) && c.column.toLowerCase() === column);
    if (hit) return hit;
  }
  const keys = uniq([normKey(field.label), normKey(request?.name)]);
  return facts.columns.find((c) => c.mapsTo && keys.includes(normKey(c.mapsTo))) || null;
}

function lengthEvidence(field, request, db) {
  const parts = [];
  if (/^\d+$/.test(field.length)) parts.push(`ui:${field.length}`);
  if (/^\d+$/.test(request?.maxLength || "")) parts.push(`api:${request.maxLength}`);
  if (/^\d+$/.test(db?.length || "")) parts.push(`db:${db.length}`);
  return parts.join(" ");
}

function messageIdsIn(text) {
  return uniq([...String(text || "").matchAll(MESSAGE_ID_RE)].map((m) => m[0]));
}

/** One merged catalogue entry per message id across the DR, the API workbook, and the events. */
function messageCatalogue(facts) {
  const byId = new Map();
  const entry = (id) => {
    if (!byId.has(id)) byId.set(id, { id, dr: [], api: null, refs: new Set() });
    return byId.get(id);
  };
  for (const m of facts.page.messages) {
    for (const id of messageIdsIn(m.id)) entry(id).dr.push(m);
  }
  for (const e of facts.apiErrors) {
    for (const id of messageIdsIn(e.id)) entry(id).api = e;
  }
  for (const [id, line] of facts.page.messageRefs) entry(id).refs.add(`dr-page L${line}`);
  for (const e of facts.events) {
    for (const id of messageIdsIn([e.logic, e.error, e.success, e.confirmMessage].join(" "))) entry(id).refs.add(e.id || "event");
  }
  for (const c of facts.combos) {
    for (const id of messageIdsIn([c.errorHandling, c.defaultLogic].join(" "))) entry(id).refs.add(c.id || "combo");
  }
  for (const f of facts.fields) {
    for (const id of messageIdsIn([f.behavior, f.description].join(" "))) entry(id).refs.add(f.id || f.label);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------------------------
// Cross-checks
// ---------------------------------------------------------------------------------------------

/**
 * Mechanical cross-checks between sources. Each candidate names the comparison it belongs to,
 * both source locators, and what each says. Candidates are prompts for the analyst, not conclusions.
 */
export function crossCheck(facts, ev) {
  const out = [];
  const add = (review, kind, topic, a, b = "") => out.push({ review, kind, topic, a, b });
  const page = facts.page;
  const pageText = labelKey(page.lines.join(" "));
  const findItem = (label) => facts.fields.find((f) => labelKey(f.label) === labelKey(label)) || facts.fields.find((f) => sameLabel(f.label, label)) || null;
  const itemLoc = (f) => `item-desc ${f.id || f.label}${f.line ? ` (L${f.line})` : ""}`;
  const itemPresent = ev.sheets.item.present && facts.fields.length > 0;

  // dr_vs_item_desc ------------------------------------------------------------------------
  if (itemPresent) {
    for (const spec of page.fieldSpecs) {
      const f = findItem(spec.label);
      const loc = `dr-page "${spec.section}" L${spec.line}`;
      if (!f) {
        add("dr_vs_item_desc", "conflict", `DR field "${spec.label}" has no Item_Desc component`, `${loc}: ${spec.label} (${spec.control})`, "item-desc: no matching row");
        continue;
      }
      if (normKey(spec.control) !== normKey(f.control) && !normKey(f.control).includes(normKey(spec.control)) && !normKey(spec.control).includes(normKey(f.control))) {
        add("dr_vs_item_desc", "conflict", `Control type of "${spec.label}"`, `${loc}: ${spec.control}`, `${itemLoc(f)}: ${f.control || "(blank)"}`);
      }
      const drReq = yesNo(spec.mandatory);
      const itemReq = yesNo(f.mandatory);
      if (drReq && itemReq && drReq !== itemReq && drReq !== "C" && itemReq !== "C") {
        add("dr_vs_item_desc", "conflict", `Mandatory flag of "${spec.label}"`, `${loc}: Mandatory=${spec.mandatory}`, `${itemLoc(f)}: Mandatory=${f.mandatory}`);
      }
      if (!isActionControl(spec.control) && labelKey(blankDefault(spec.default)) !== labelKey(blankDefault(f.default))) {
        add("dr_vs_item_desc", "conflict", `Default value of "${spec.label}"`, `${loc}: "${spec.default || "(blank)"}"`, `${itemLoc(f)}: "${f.default || "(blank)"}"`);
      }
    }
    for (const field of page.displayFields) {
      if (!findItem(field.label)) add("dr_vs_item_desc", "conflict", `Display Order field "${field.label}" has no Item_Desc component`, `dr-page Display Order L${field.line}`, "item-desc: no matching row");
    }
    const itemButtons = facts.fields.filter((f) => isActionControl(f.control));
    for (const label of page.buttons) {
      if (!findItem(label)) {
        add("dr_vs_item_desc", "conflict", `Button "${label}" in the DR button-state table has no Item_Desc component`, `dr-page Button Settings: "${label}"`, `item-desc buttons: ${itemButtons.map((f) => `"${f.label}"`).join(", ") || "(none)"}`);
      }
    }
    if (page.buttons.length) {
      const unlisted = itemButtons.filter((f) => !page.buttons.some((b) => sameLabel(b, f.label)));
      if (unlisted.length) {
        add("flow_consistency", "gap", "Item_Desc buttons with no column in the DR button-state table (enable/disable per mode unstated)", `item-desc: ${unlisted.map((f) => `"${f.label}"`).join(", ")}`, `dr-page Button Settings: ${page.buttons.join(", ")}`);
      }
    }
    const unmentioned = facts.fields.filter((f) => !pageText.includes(labelKey(f.label)));
    if (unmentioned.length) {
      add("dr_vs_item_desc", "gap", "Item_Desc components not mentioned anywhere on the DR page", `item-desc: ${unmentioned.map((f) => `"${f.label}" (${f.id || `L${f.line}`})`).join(", ")}`, "dr-page: no mention");
    }
    const drSections = page.modeSections.map(labelKey);
    if (drSections.length) {
      for (const section of uniq(facts.fields.map((f) => f.section))) {
        const key = labelKey(section);
        if (!drSections.some((s) => s === key || s.includes(key) || key.includes(s))) {
          add("dr_vs_item_desc", "conflict", `Item_Desc section "${section}" is not a DR Screen Mode section`, `item-desc Section "${section}"`, `dr-page Screen Mode sections: ${page.modeSections.join(", ")}`);
        }
      }
    }
  }

  // rules_vs_workbook ----------------------------------------------------------------------
  const noLength = [];
  for (const f of facts.fields) {
    const request = requestFieldFor(f, facts);
    const db = dbColumnFor(f, facts, request);
    const itemReq = yesNo(f.mandatory);
    const apiReq = yesNo(request?.required);
    if (request && itemReq && apiReq && itemReq !== apiReq && apiReq !== "C") {
      add("rules_vs_workbook", "conflict", `Required flag of "${f.label}"`, `${itemLoc(f)}: Mandatory=${f.mandatory}`, `api-map ${request.api} ${request.name} (L${request.line}): Required=${request.required} — conditional?`);
    }
    const editable = yesNo(f.editable) !== "N";
    if (TEXT_INPUT_CONTROL_RE.test(f.control) && editable) {
      const uiLen = /^\d+$/.test(f.length) ? f.length : "";
      const apiLen = /^\d+$/.test(request?.maxLength || "") ? request.maxLength : "";
      const dbLen = /^\d+$/.test(db?.length || "") ? db.length : "";
      if (!uiLen && !apiLen && !/date|time|picker|calendar/i.test(f.control)) {
        noLength.push(`"${f.label}"${dbLen ? ` (DB ${db.column}=${dbLen})` : ""}`);
      } else if (uiLen && (apiLen || dbLen) && uiLen !== (apiLen || dbLen)) {
        add("rules_vs_workbook", "conflict", `Max length of "${f.label}"`, `${itemLoc(f)}: ${uiLen}`, apiLen ? `api-map ${request.api}.${request.name}: ${apiLen}` : `data-map ${db.entity}.${db.column}: ${dbLen}`);
      }
      if (/numeric|number/i.test(f.control) && request?.pattern && !/\\d|0-9/.test(request.pattern)) {
        add("rules_vs_workbook", "conflict", `Format of "${f.label}"`, `${itemLoc(f)}: ${f.control}`, `api-map ${request.api}.${request.name}: pattern ${request.pattern}`);
      }
    }
  }
  if (noLength.length) {
    add("rules_vs_workbook", "gap", "Editable text inputs with no UI max length (DB length is not a UI rule)", `item-desc: ${noLength.join(", ")}`, "ask whether the UI enforces a max length");
  }

  const catalogue = messageCatalogue(facts);
  for (const m of catalogue) {
    if (!m.dr.length && !m.api) {
      add("rules_vs_workbook", "gap", `Message ${m.id} is referenced but defined nowhere`, `referenced by ${[...m.refs].join(", ")}`, "no DR message table or api-map error row");
    } else if (m.dr.length && m.api && labelKey(m.dr[0].text) !== labelKey(m.api.text) && m.dr[0].text && m.api.text) {
      add("rules_vs_workbook", "conflict", `Text of message ${m.id}`, `dr-page L${m.dr[0].line}: "${m.dr[0].text}"`, `api-map 08_Error_Responses L${m.api.line}: "${m.api.text}"`);
    }
  }
  const apiOnly = catalogue.filter((m) => !m.dr.length && m.api).map((m) => m.id);
  if (apiOnly.length && facts.page.messages.length) {
    add("rules_vs_workbook", "gap", "Messages defined only in the API workbook, not in the DR validation tables", `api-map: ${apiOnly.join(", ")}`, "dr-page: not listed — confirm whether the UI shows them");
  }

  for (const rule of page.rulesLines) {
    if (MAX_LENGTH_WITHOUT_VALUE_RE.test(rule.text)) {
      add("rules_vs_workbook", "gap", "Rule mentions a length/digit limit without a value", `dr-page "${rule.section}" L${rule.line}: ${cell(rule.text, 160)}`);
    } else if (VAGUE_RE.test(rule.text)) {
      add("rules_vs_workbook", "gap", "Vague rule wording", `dr-page "${rule.section}" L${rule.line}: ${cell(rule.text, 160)}`);
    }
  }
  for (const e of facts.events) {
    if (VAGUE_RE.test(e.logic)) add("flow_consistency", "gap", `Vague logic in ${e.id || "event"}`, `item-desc ${e.id} (L${e.line}): ${cell(e.logic, 160)}`);
  }

  // api_map_vs_data_map --------------------------------------------------------------------
  const endpointIds = new Set(facts.endpoints.map((a) => normId(a.id)));
  if (ev.sheets.api.present && ev.sheets.data.present) {
    const dataIds = uniq([...facts.entities.flatMap((e) => e.apiIds), ...facts.fieldMappings.flatMap((m) => collectApiIds(m.api))].map(normId)).filter((id) => id.startsWith("API"));
    const unknown = dataIds.filter((id) => !endpointIds.has(id));
    if (unknown.length) add("api_map_vs_data_map", "conflict", "API ids in DATA_MAP that are not in API_Endpoints", `data-map: ${unknown.join(", ")}`, `api-map endpoints: ${[...endpointIds].join(", ")}`);
    const unused = [...endpointIds].filter((id) => !dataIds.includes(id));
    if (unused.length) add("api_map_vs_data_map", "gap", "API endpoints with no DATA_MAP entity or field mapping", `api-map: ${unused.join(", ")}`, "data-map: not referenced");
    for (const entity of facts.entities) {
      if (!entity.apiIds.length) continue;
      const mapped = uniq(facts.fieldMappings.filter((m) => m.entity === entity.id).map((m) => normId(m.api)));
      const listed = entity.apiIds.map(normId);
      const missing = mapped.filter((id) => !listed.includes(id));
      if (missing.length) {
        add("api_map_vs_data_map", "conflict", `Entity ${entity.id} (${entity.table}) API list disagrees with its field mappings`, `data-map DB_Entity L${entity.line}: ${listed.join(", ")}`, `data-map API_Field_DB_Mapping: also ${missing.join(", ")}`);
      }
    }
  }
  const allIds = [
    ...facts.endpoints.map((a) => a.id),
    ...facts.combos.map((c) => c.api),
    ...facts.entities.flatMap((e) => e.apiIds),
    ...facts.fieldMappings.map((m) => m.api),
  ].filter((id) => /^API/i.test(id || ""));
  const styles = uniq(allIds.map((id) => (id.includes("-") ? "API-…-…" : "API_…_…")));
  if (styles.length > 1) add("api_map_vs_data_map", "conflict", "API id format differs between sources", `ids: ${uniq(allIds).slice(0, 8).join(", ")}`, "use one id per API");

  const comboIds = new Map(facts.combos.map((c) => [normId(c.id), c]));
  for (const f of facts.fields) {
    for (const id of collectApiIds(f.combo)) {
      if (/^CMB/i.test(id) && comboIds.size && !comboIds.has(normId(id))) {
        add("api_map_vs_data_map", "conflict", `Combo ${id} on "${f.label}" is not defined in Combo_API_Definition`, itemLoc(f), `api-map combos: ${[...comboIds.keys()].join(", ")}`);
      }
    }
  }
  for (const c of facts.combos) {
    if (c.api && endpointIds.size && !endpointIds.has(normId(c.api))) {
      add("api_map_vs_data_map", "conflict", `Combo ${c.id} uses API ${c.api}, which is not in API_Endpoints`, `api-map combo L${c.line}`);
    }
    const endpoint = facts.endpoints.find((a) => normId(a.id) === normId(c.api));
    if (endpoint && c.endpoint && endpoint.path && !endpoint.path.split("?")[0].endsWith(c.endpoint.split("?")[0])) {
      add("api_map_vs_data_map", "conflict", `Combo ${c.id} endpoint differs from ${c.api}`, `api-map combo L${c.line}: ${c.method} ${c.endpoint}`, `api-map endpoint L${endpoint.line}: ${endpoint.method} ${endpoint.path}`);
    }
    if (c.field && itemPresent && !findItem(c.field)) {
      add("dr_vs_item_desc", "conflict", `Combo ${c.id} field "${c.field}" has no Item_Desc component`, `api-map combo L${c.line}`);
    }
  }

  const referencedEnums = new Set(
    facts.requestFields.flatMap((p) => splitIds(p.enumValues, /[,;|\s]+/)).map((v) => v.toUpperCase()),
  );
  if (facts.enums.length) {
    const groups = new Map();
    for (const e of facts.enums) {
      if (!groups.has(e.name)) groups.set(e.name, []);
      groups.get(e.name).push(e.value.toUpperCase());
    }
    const unrelated = [...groups].filter(([, values]) => !values.some((v) => referencedEnums.has(v))).map(([name]) => name);
    // When no parameter lists enum values at all, nothing can be judged unrelated.
    if (unrelated.length && referencedEnums.size > 0) {
      add("api_map_vs_data_map", "gap", "Enum_Master groups not referenced by any request/query parameter", `api-map 09_Enum_Master: ${unrelated.join(", ")}`, `referenced enum values: ${[...referencedEnums].join(", ") || "(none)"}`);
    }
    const defined = new Set(facts.enums.map((e) => e.value.toUpperCase()));
    const undefinedValues = [...referencedEnums].filter((v) => !defined.has(v));
    if (undefinedValues.length) add("api_map_vs_data_map", "gap", "Enum values used by parameters but missing from Enum_Master", `api-map params: ${undefinedValues.join(", ")}`);
  }

  // flow_consistency -----------------------------------------------------------------------
  const eventIds = new Set(facts.events.map((e) => normId(e.id)));
  if (eventIds.size) {
    for (const a of facts.endpoints) {
      const missing = a.events.filter((id) => !eventIds.has(normId(id)));
      if (missing.length) add("flow_consistency", "conflict", `API ${a.id} names events that are not in UI Event`, `api-map endpoint L${a.line}: ${missing.join(", ")}`, `item-desc events: ${[...eventIds].join(", ")}`);
    }
    const eventText = labelKey(facts.events.map((e) => `${e.type} ${e.logic}`).join(" "));
    const silent = facts.fields.filter((f) => isActionControl(f.control) && !eventText.includes(labelKey(f.label)));
    if (silent.length) {
      add("flow_consistency", "gap", "Buttons/links with no UI Event describing what they do", `item-desc: ${silent.map((f) => `"${f.label}"`).join(", ")}`, "item-desc UI Event: no mention");
    }
    for (const e of facts.events) {
      const callsApi = /save|submit|search|delete|update|create|load|export|upload|download/i.test(e.type) || /\b(?:call|invoke)s?\b[^.]*\bapi\b|\bAPI_/i.test(e.logic);
      if (callsApi && facts.endpoints.length && !facts.endpoints.some((a) => a.events.some((id) => normId(id) === normId(e.id)))) {
        add("flow_consistency", "gap", `Event ${e.id} (${e.type}) has no API in API_Endpoints.Event_ID`, `item-desc ${e.id} (L${e.line})`, "confirm whether it calls an API");
      }
      if (/^y/i.test(e.confirm) && !e.confirmMessage && !messageIdsIn(e.logic).some((id) => /^C/.test(id))) {
        add("flow_consistency", "gap", `Event ${e.id} requires confirmation but names no confirmation message`, `item-desc ${e.id} (L${e.line})`);
      }
    }
  }
  for (const id of collectEventRefs(page.lines.join(" "))) {
    if (eventIds.size && !eventIds.has(normId(id))) add("flow_consistency", "conflict", `DR page names event ${id}, which is not in UI Event`, "dr-page");
  }

  figmaChecks(facts, ev, add);

  // Number per comparison, in the order the grill lists them.
  const order = REQUIRED_CONFLICT_COMPARISONS.map((c) => c.id);
  out.sort((x, y) => order.indexOf(x.review) - order.indexOf(y.review));
  const seen = new Set();
  return out
    .filter((c) => {
      const key = `${c.review}|${c.topic}|${c.a}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((c, index) => ({ id: `CHK-${String(index + 1).padStart(2, "0")}`, ...c }));
}

const FIGMA_RANK = { exact: 3, alias: 2, near: 1, none: 0 };

/**
 * dr_vs_ux checks against the Figma snapshot (raw/figma/inventory.json): labels missing from or renamed in the
 * design, required markers against mandatory flags, design text with no source, and hidden layers.
 */
function figmaChecks(facts, ev, add) {
  const screens = (ev.figma?.screens || []).filter((s) => s.inventory?.texts);
  if (!screens.length) return;
  const where = `figma ${screens.map((s) => s.nodeId).join(", ")}`;
  const note = screens.every((s) => s.inventory.textSource !== "design-context") ? " (layer names only; renamed layers may hide real text)" : "";
  const requirements = [
    ...facts.fields.map((f) => ({ id: f.id || f.label, label: f.label, section: f.section, mandatory: yesNo(f.mandatory) })),
    ...facts.page.buttons.filter((b) => !facts.fields.some((f) => sameLabel(f.label, b))).map((b) => ({ id: `dr-page:${b}`, label: b })),
  ];
  if (!requirements.length) return;
  const results = requirements.map((req) => {
    let best = { ...req, kind: "none" };
    for (const s of screens) {
      const [m] = matchRequirements([req], s.inventory);
      if (FIGMA_RANK[m.kind] > FIGMA_RANK[best.kind]) best = { ...req, ...m };
    }
    return best;
  });

  const none = results.filter((r) => r.kind === "none");
  if (none.length) {
    add("dr_vs_ux", "conflict", `Requirements with no matching text in the Figma frame${note}`, `sources: ${none.map((r) => `"${r.label}"`).join(", ")}`, `${where}: not found — missing from the design, or drawn without a label`);
  }
  const near = results.filter((r) => r.kind === "near");
  if (near.length) {
    add("dr_vs_ux", "conflict", "Labels that differ between the sources and the Figma frame", near.map((r) => `"${r.label}" ↔ figma "${r.text}" \`${r.node}\``).join(", "));
  }
  if (screens.some((s) => s.inventory.texts.some((t) => t.required && !t.hidden && !t.chrome))) {
    const found = results.filter((r) => r.kind !== "none" && r.mandatory);
    const unmarked = found.filter((r) => r.mandatory === "Y" && !r.required).map((r) => `"${r.label}"`);
    const marked = found.filter((r) => r.mandatory === "N" && r.required).map((r) => `"${r.label}"`);
    if (unmarked.length || marked.length) {
      add(
        "dr_vs_ux",
        "conflict",
        "Mandatory flag versus the Figma required marker (*)",
        [unmarked.length && `Item_Desc mandatory, no * in Figma: ${unmarked.join(", ")}`, marked.length && `* in Figma, Item_Desc optional: ${marked.join(", ")}`].filter(Boolean).join(" · "),
      );
    }
  }
  const used = new Set(results.map((r) => r.textId).filter(Boolean));
  const known = labelKey(`${facts.page.lines.join(" ")} ${ev.sheets.item.md || ""}`);
  const extras = screens.flatMap((s) => labelLikeTexts(s.inventory)).filter((t) => !t.heading && !used.has(t.id) && !known.includes(labelKey(t.label)));
  if (extras.length) {
    add("dr_vs_ux", "gap", "Figma text with no counterpart in the DR or Item_Desc (field, action, or copy to confirm)", `${where}: ${uniq(extras.map((t) => `"${t.text}" \`${t.node}\``)).join(", ")}`);
  }
  const hidden = screens.flatMap((s) => s.inventory.hidden || []).filter((h) => h.texts.length || h.instances.length);
  if (hidden.length) {
    add(
      "dr_vs_ux",
      "gap",
      "Hidden layers in the Figma frame (a mode/state to specify, or leftovers)",
      hidden.slice(0, 6).map((h) => `${h.name} ×${h.count} \`${h.ids[0]}\`: ${[...h.texts.map((t) => `"${t}"`), ...h.instances.map((i) => `[${i}]`)].join(", ")}`).join(" · "),
    );
  }
}

function collectEventRefs(text) {
  return uniq([...String(text || "").matchAll(EVENT_ID_RE)].map((m) => m[0]).filter((id) => /\d/.test(id)));
}

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

const DROP_SECTION_RE = /^(revision history|change history|document history|ux design|table of contents)$/i;

/** DR page text that carries logic: metadata, history, images, empty sections, and message tables removed. */
function pageLogicMarkdown(ev, facts) {
  const lines = facts.page.lines;
  const messageTableLines = new Set();
  for (const table of ev.page.tables) {
    const keys = table.header.map(normKey);
    if (keys.some((k) => ["messageid", "msgid", "messagecode", "errorcode", "errorid"].includes(k))) {
      for (let n = table.startLine; n <= table.endLine; n += 1) messageTableLines.add(n);
    }
  }
  const dropRanges = [];
  const sections = ev.page.sections;
  const first = sections.find((s) => s.level === 1);
  if (first) {
    const second = sections.find((s) => s.line > first.line);
    dropRanges.push([first.line + 1, (second?.line ?? lines.length + 1) - 1]);
  }
  for (const s of sections) if (DROP_SECTION_RE.test(s.title)) dropRanges.push([s.line, s.end]);
  const dropped = (n) => dropRanges.some(([a, b]) => n >= a && n <= b);

  const out = [];
  let tableNoteFor = null;
  for (let n = 1; n <= lines.length; n += 1) {
    if (n === first?.line || dropped(n)) continue;
    let line = lines[n - 1];
    if (messageTableLines.has(n)) {
      const table = ev.page.tables.find((t) => n >= t.startLine && n <= t.endLine);
      if (tableNoteFor !== table) {
        out.push(`_Message table (L${table.startLine}-${table.endLine}) → see §4 Messages._`);
        tableNoteFor = table;
      }
      continue;
    }
    line = line.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\s+$/, "");
    const h = line.match(/^(#{1,6})\s+(.*)/);
    if (h) {
      out.push(`${"#".repeat(Math.min(6, h[1].length + 2))} ${h[2]} ·L${n}`);
      continue;
    }
    out.push(line);
  }
  // Drop headings with nothing under them before the next heading of the same or higher level.
  const compact = [];
  for (let i = 0; i < out.length; i += 1) {
    const h = out[i].match(/^(#{1,6})\s/);
    if (h) {
      const level = h[1].length;
      let hasBody = false;
      for (let j = i + 1; j < out.length; j += 1) {
        const next = out[j].match(/^(#{1,6})\s/);
        if (next && next[1].length <= level) break;
        if (!next && out[j].trim()) {
          hasBody = true;
          break;
        }
        if (next) {
          hasBody = true;
          break;
        }
      }
      if (!hasBody) continue;
    }
    compact.push(out[i]);
  }
  return compact.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function table(lines, header, rows) {
  if (!rows.length) return;
  lines.push(`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`);
  for (const row of rows) lines.push(`| ${row.map((v) => cell(v)).join(" | ")} |`);
  lines.push("");
}

function sourceLine(ev) {
  const atts = ev.grill?.sources?.attachments || ev.manifest?.attachments || {};
  const version = (prefix) => {
    const title = ev.manifest?.xlsx?.[prefix];
    if (!title) return "**missing**";
    const att = Object.entries(atts).find(([name, a]) => name === title || a?.file === title);
    return `\`${title}\`${att?.[1]?.version != null ? ` v${att[1].version}` : ""}`;
  };
  return [
    `dr-page v${ev.meta.version ?? "?"}${ev.meta.when ? ` (${String(ev.meta.when).slice(0, 10)})` : ""}${ev.meta.api ? ` via REST ${ev.meta.api}` : ""}`,
    `item-desc ${version("Item_Desc_")}`,
    `api-map ${version("API_Data_Map_Details_")}`,
    `data-map ${version("DATA_MAP_")}`,
  ].join(" · ");
}

/** Render raw/digest.md. Returns { markdown, candidates }. */
export function buildDigest(ev) {
  const facts = extractFacts(ev);
  const candidates = crossCheck(facts, ev);
  const key = ev.meta.functionKey || ev.manifest.functionKey || path.basename(ev.root);
  const grill = ev.grill || {};
  const identified = grill.identified || {};
  const lines = [
    `# ${key} — requirement digest`,
    "",
    `**${ev.meta.title || ""}** · ${sourceLine(ev)}`,
    "",
    "Generated by `feature:fetch` from `raw/` (no edits). Read this file first and once. Open `raw/` only at a line range listed in §10 to quote or confirm evidence. Locators: `L<n>` = line in the named raw file.",
    "",
  ];

  if (ev.changes?.summary?.length) {
    lines.push(`## 0. Changed since the previous fetch (${cell(ev.changes.from || "?")} → ${cell(ev.changes.to || "?")})`, "");
    for (const change of ev.changes.summary) lines.push(`- ${change}`);
    for (const [name, diff] of Object.entries(ev.changes.details || {})) {
      const parts = ["changed", "added", "removed"].filter((k) => diff[k]?.length).map((k) => `${k}: ${diff[k].join(", ")}`);
      if (parts.length) lines.push(`- ${name} — ${parts.join("; ")}`);
    }
    lines.push("", "Re-check only what changed; carry forward everything else from the previous grill.", "");
  }

  // 1. Fields
  lines.push(`## 1. Fields and controls (${facts.fields.length} from Item_Desc)`, "");
  if (!facts.fields.length) {
    lines.push("_No Item_Desc UI components. Use the DR page field lists in §6._", "");
  } else {
    const rows = [...facts.fields]
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))
      .map((f) => {
        const request = requestFieldFor(f, facts);
        const db = dbColumnFor(f, facts, request);
        const combo = facts.combos.find((c) => collectApiIds(f.combo).some((id) => normId(id) === normId(c.id)));
        const options = combo
          ? `${combo.id} → ${combo.api} ${combo.method} ${combo.endpoint}${combo.dependsOn && !isBlankValue(combo.dependsOn) ? `; depends on ${combo.dependsOn}` : ""}${combo.defaultLogic ? `; default ${combo.defaultLogic}` : ""}${combo.errorHandling ? `; on error ${combo.errorHandling}` : ""}`
          : f.combo;
        const constraints = [
          f.format && `format ${f.format}`,
          request?.pattern && `pattern ${request.pattern}`,
          request?.minLength && `min ${request.minLength}`,
          (request?.minValue || request?.maxValue) && `range ${request.minValue || "…"}–${request.maxValue || "…"}`,
          request?.enumValues && `enum ${request.enumValues}`,
          request && `api ${request.name} req=${request.required || "?"}`,
        ].filter(Boolean).join("; ");
        return [
          `${f.id || "—"}${f.line ? ` L${f.line}` : ""}`,
          f.label,
          f.th,
          f.section,
          f.control,
          yesNo(f.mandatory),
          yesNo(f.editable),
          f.default,
          f.placeholder,
          lengthEvidence(f, request, db),
          constraints,
          options,
          [f.behavior, f.description, f.tooltip && `Tooltip: ${f.tooltip}`].filter(Boolean).join(" ‖ "),
        ];
      });
    table(lines, ["ID", "Field", "TH", "Section", "Control", "Req", "Edit", "Default", "Placeholder", "Length", "Format / API constraint", "Options", "Behavior ‖ Description"], rows);
  }

  // 2. Events
  lines.push(`## 2. Events and processing logic (${facts.events.length} from Item_Desc UI Event)`, "");
  if (!facts.events.length) {
    lines.push("_No UI Event sheet. Event logic comes only from the DR Operation Description in §6._", "");
  } else {
    const rows = facts.events.map((e) => {
      const apis = facts.endpoints.filter((a) => a.events.some((id) => normId(id) === normId(e.id))).map((a) => `${a.id} ${a.method} ${a.path}`);
      const extras = [
        /^y/i.test(e.confirm) ? `Confirm: ${e.confirmMessage || "yes"}` : "",
        e.success && `Success: ${e.success}`,
        e.error && `Error: ${e.error}`,
      ].filter(Boolean).join(" ‖ ");
      return [`${e.id}${e.line ? ` L${e.line}` : ""}`, e.type, e.pre, e.logic, e.post, extras, apis.join("; ")];
    });
    table(lines, ["Event", "Type", "Pre-condition", "Processing logic", "Post-condition", "Confirm / messages", "APIs (by Event_ID)"], rows);
  }

  // 3. Validation rules (stored on the grill)
  const validations = identified.validations || [];
  lines.push(`## 3. Validation rules extracted onto the grill (${validations.length})`, "");
  if (!validations.length) lines.push("_None extracted. Check §6 validation sections and §1 Req/Length/Format columns._", "");
  else {
    // DR-sourced rules are verbatim in §6; show them short here so the list can be checked without a second copy.
    table(
      lines,
      ["#", "Rule", "Message", "Source"],
      validations.map((v, i) => [String(i + 1), /^dr-page/.test(v.source) ? cell(v.rule, 110) : v.rule, cell(v.message, 90), v.source]),
    );
  }

  // 4. Messages
  const catalogue = messageCatalogue(facts);
  lines.push(`## 4. Messages (${catalogue.length} ids)`, "");
  if (!catalogue.length) lines.push("_No message ids found._", "");
  else {
    table(
      lines,
      ["ID", "Type", "When (event: cause)", "DR text", "DR action", "API-map text (HTTP)", "Referenced by"],
      catalogue.map((m) => {
        const dr = m.dr[0];
        const apiText = m.api ? `${m.api.text}${m.api.http ? ` (${m.api.http})` : ""}` : "";
        const same = dr && m.api && labelKey(dr.text) === labelKey(m.api.text);
        return [
          m.id,
          dr?.type || "",
          m.dr.map((d) => [d.event, d.cause].filter(Boolean).join(": ")).join(" ‖ ") || m.api?.description || "",
          dr ? `${dr.text} (L${dr.line})` : "",
          dr?.action || m.api?.resolution || "",
          same ? "= DR" : apiText,
          [...m.refs].join(", "),
        ];
      }),
    );
  }

  // 5. APIs
  lines.push(`## 5. APIs (UI view: ${facts.endpoints.length} endpoints, ${facts.combos.length} combos)`, "");
  if (!facts.endpoints.length && !identified.apis?.length) lines.push("_No API endpoints._", "");
  table(
    lines,
    ["API", "Method", "Path", "Events", "Purpose"],
    facts.endpoints.map((a) => [`${a.id}${a.line ? ` L${a.line}` : ""}`, a.method, a.path, a.events.join(", "), a.summary || a.name]),
  );
  if (!facts.endpoints.length && identified.apis?.length) {
    lines.push(`API ids found in other sheets: ${identified.apis.map((a) => a.value).join(", ")}`, "");
  }
  const bodyParams = facts.requestFields.filter((p) => !p.parent || isBlankValue(p.parent));
  if (bodyParams.length) {
    lines.push("Request parameters (validation evidence):", "");
    table(
      lines,
      ["API", "Param", "Req", "Type/format", "Length", "Pattern / enum / range", "Default"],
      bodyParams.map((p) => [
        p.api,
        `${p.name}${p.line ? ` L${p.line}` : ""}`,
        p.required,
        [p.type, p.format].filter(Boolean).join(" "),
        [p.minLength, p.maxLength].some(Boolean) ? `${p.minLength || "0"}–${p.maxLength || "…"}` : "",
        [p.pattern, p.enumValues && `enum ${p.enumValues}`, (p.minValue || p.maxValue) && `${p.minValue || "…"}–${p.maxValue || "…"}`].filter(Boolean).join("; "),
        p.default,
      ]),
    );
  }
  if (facts.enums.length) {
    const groups = new Map();
    for (const e of facts.enums) groups.set(e.name, [...(groups.get(e.name) || []), `${e.value}=${e.label}`]);
    lines.push("Enum_Master groups: " + [...groups].map(([name, values]) => `**${name}** (${values.length}): ${values.slice(0, 6).join(", ")}${values.length > 6 ? ", …" : ""}`).join("; "), "");
  }

  // 6. DR logic
  lines.push("## 6. DR page logic (verbatim; history, images, and message tables removed)", "");
  lines.push(pageLogicMarkdown(ev, facts) || "_Empty page._", "");

  // 7. UX and Figma
  lines.push("## 7. UX Design and Figma", "");
  const screens = identified.screens || ev.manifest.screens || [];
  if (!screens.length) lines.push("- No screen mockup under **UX Design**.");
  for (const s of screens) lines.push(`- ${s.id} "${cell(s.title)}" → \`raw/images/${s.image}\` (view once for dr_vs_ux)`);
  const figma = identified.figma || ev.manifest.figma || [];
  if (!figma.length) lines.push("- Figma: **no link** — blocking for screen generation; ask the developer for the frame link.");
  for (const link of figma) lines.push(`- Figma file \`${link.fileKey}\` node ${link.nodeId ? `\`${link.nodeId}\`` : "**missing**"} (${link.source})`);
  const snapshots = (ev.figma?.screens || []).filter((s) => s.inventory);
  for (const s of snapshots) {
    const inv = s.inventory;
    const visible = inv.texts.filter((t) => !t.hidden && !t.chrome && !t.stale);
    lines.push(
      `- Figma snapshot ${String(ev.figma.generatedAt || "").slice(0, 10)}: "${cell(inv.name)}" \`${inv.nodeId}\` — sections ${inv.sections.filter((x) => x.headingId).map((x) => `${cell(x.title)} \`${x.node}\``).join(", ") || "(none)"}; ${visible.length} texts (${inv.textSource}); required markers: ${visible.filter((t) => t.required).map((t) => cell(t.label)).join(", ") || "none"}${s.screenshot ? `; screenshot \`${s.screenshot}\` (view once instead of calling get_screenshot)` : ""}. Node map: \`raw/figma/inventory.md\`.`,
    );
  }
  if (figma.some((l) => l.nodeId) && !snapshots.length) {
    lines.push(`- Figma snapshot: **not taken**. With the file open in Figma desktop (Dev Mode, MCP server on), run \`npm run feature:figma -- ${key}\`; the Figma checks in §9 need it.`);
  }
  lines.push("");

  // 8. Gaps
  const missing = identified.missing || [];
  lines.push("## 8. Missing evidence", "");
  if (!missing.length) lines.push("_None reported by fetch._");
  for (const m of missing) lines.push(`- ${m}`);
  lines.push("");

  // 9. Cross-checks
  lines.push(`## 9. Cross-check candidates (${candidates.length})`, "");
  lines.push(
    "Mechanical comparisons between sources. For each: confirm it as a grill conflict (copy both sides), turn it into a gap question, or dismiss it with a one-line reason in the chat register. They do not replace your own comparison, especially `dr_vs_ux` (images) and `flow_consistency` (logic paths).",
    "",
  );
  for (const review of REQUIRED_CONFLICT_COMPARISONS) {
    const items = candidates.filter((c) => c.review === review.id);
    lines.push(`### ${review.id} — ${review.label} (${items.length})`, "");
    if (!items.length) lines.push(review.id === "dr_vs_ux" ? "_No mechanical findings. Still compare every UX image (and the Figma screenshot) with §1, §2, §6._" : "_No mechanical findings._");
    for (const c of items) lines.push(`- **${c.id}** [${c.kind}] ${cell(c.topic)} — A: ${cell(c.a)}${c.b ? ` · B: ${cell(c.b)}` : ""}`);
    lines.push("");
  }

  // 10. Read map
  lines.push("## 10. Read map (open only these ranges)", "");
  const titleLine = ev.page.sections.find((s) => s.level === 1)?.line;
  const mapped = ev.page.sections.filter((s) => s.level <= 2 && s.line !== titleLine && !DROP_SECTION_RE.test(s.title));
  lines.push(`- \`${ev.page.file}\`: ${mapped.map((s) => `${s.title} L${s.line}-${s.end}`).join(" · ")}`);
  for (const sheet of Object.values(ev.sheets)) {
    if (!sheet.present) continue;
    lines.push(`- \`${sheet.file}\`: ${sheet.tables.map((t) => `${t.heading} L${t.startLine}-${t.endLine}`).join(" · ")}`);
  }
  if (snapshots.length) lines.push("- `raw/figma/inventory.md`: Figma sections, text → node ids, components, hidden layers (never the raw `.metadata.xml` / `.design.tsx`)");
  lines.push("");

  return { markdown: lines.join("\n"), candidates, facts };
}

/** Write raw/digest.md for a feature folder and return the candidate list. */
export function writeDigest(root) {
  const ev = loadEvidence(root);
  const { markdown, candidates } = buildDigest(ev);
  fs.writeFileSync(path.join(root, "raw", DIGEST_MD), markdown, "utf8");
  return { candidates, bytes: Buffer.byteLength(markdown) };
}

// ---------------------------------------------------------------------------------------------
// Version-to-version change summary
// ---------------------------------------------------------------------------------------------

function hash(text) {
  return crypto.createHash("sha1").update(String(text)).digest("hex").slice(0, 12);
}

/** Section-level (page) and row-level (sheets) differences between two loaded evidence sets. */
export function diffEvidence(before, after) {
  const details = {};
  const pageSectionsOf = (ev) => {
    const lines = ev.page.md.split(/\r?\n/);
    const map = new Map();
    for (const s of ev.page.sections) {
      const title = s.title || "(untitled)";
      const body = lines.slice(s.line, s.bodyEnd).join("\n").trim();
      map.set(map.has(title) ? `${title} #${s.line}` : title, hash(body));
    }
    return map;
  };
  const compare = (a, b) => {
    const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k));
    const added = [...b.keys()].filter((k) => !a.has(k));
    const removed = [...a.keys()].filter((k) => !b.has(k));
    return { changed, added, removed };
  };
  if (before.page.md || after.page.md) details["dr-page sections"] = compare(pageSectionsOf(before), pageSectionsOf(after));
  for (const [name, sheet] of Object.entries(after.sheets)) {
    const prev = before.sheets[name];
    if (!sheet.present && !prev?.present) continue;
    const rowsOf = (s) => {
      const map = new Map();
      for (const t of s?.tables || []) {
        const counts = new Map();
        for (const row of t.rows) {
          const base = `${normalizeSheetName(t.heading)}:${row[0] || "(blank)"}`;
          const n = (counts.get(base) || 0) + 1;
          counts.set(base, n);
          map.set(n > 1 ? `${base}#${n}` : base, hash(row.join("|")));
        }
      }
      return map;
    };
    details[sheet.file.replace(/^raw\/sheets\//, "")] = compare(rowsOf(prev), rowsOf(sheet));
  }
  for (const [name, diff] of Object.entries(details)) {
    if (!diff.changed.length && !diff.added.length && !diff.removed.length) delete details[name];
  }
  return details;
}
