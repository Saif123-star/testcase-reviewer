import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  collectApiIds,
  decodeHtml,
  describeSourceChanges,
  extractValidations,
  normalizeV2Attachment,
  normalizeV2Page,
  parseMarkdownTables,
  sourceFingerprint,
  splitSheetHeader,
} from "./requirement-ingest.mjs";
import { buildDigest, diffEvidence, loadEvidence } from "./requirement-digest.mjs";

test("promotes the real header row under a merged banner row", () => {
  const banner = "01 · API ENDPOINTS | Function ID: X";
  const split = splitSheetHeader([
    [banner, banner, banner, ""],
    ["API_ID", "HTTP_Method", "Path", ""],
    ["API_X_001", "GET", "/x", ""],
  ]);
  assert.deepEqual(split.caption, [banner]);
  assert.deepEqual(split.header, ["API_ID", "HTTP_Method", "Path"]);
  assert.deepEqual(split.rows, [["API_X_001", "GET", "/x"]]);

  // Sheets converted before banner detection still parse with the right header and row line numbers.
  const [table] = parseMarkdownTables(
    ["## UI Event", "", "| 1. FORMAT / STRUCTURE |  |  |", "| --- | --- | --- |", "| Event_id | Event_Type | Processing_Logic |", "| EVT_001 | OnLoad | Load \\| show |"].join("\n"),
  );
  assert.deepEqual(table.header, ["Event_id", "Event_Type", "Processing_Logic"]);
  assert.deepEqual(table.rows, [["EVT_001", "OnLoad", "Load | show"]]);
  assert.deepEqual(table.rowLines, [6]);
});

test("collects whole API ids and decodes Confluence entities", () => {
  assert.deepEqual(collectApiIds("calls API_WCRM030102_001, API-WCRM010301-002 and CMB_WCRM030102_003; not API_ID"), [
    "API_WCRM030102_001",
    "API-WCRM010301-002",
    "CMB_WCRM030102_003",
  ]);
  assert.equal(decodeHtml("Menu &rarr; Customer&nbsp;&mdash; &amp;rarr; &#8211;"), "Menu → Customer — &rarr; –");
});

test("records a UI length or format only on controls the user types into", () => {
  const validations = extractValidations({
    markdown: "",
    sheetIndex: [
      {
        name: "UI_Components",
        rows: [
          ["Field_Name-Eng", "Field Type", "Length", "Format", "Mandatory (Y/N)"],
          ["Mobile Number", "Numeric Textbox", "10", "Numeric", "Y"],
          ["Activity Type", "Radio Button", "50", "Text", "Y"],
        ],
      },
    ],
  });
  const rules = validations.map((v) => v.rule);
  assert.ok(rules.includes("Mobile Number max length 10"));
  assert.ok(rules.includes("Mobile Number format: Numeric"));
  assert.ok(!rules.some((r) => /Activity Type (max length|format)/.test(r)));
});

test("normalizes REST API v2 pages and attachments and fingerprints their versions", () => {
  const page = normalizeV2Page(
    { id: 42, title: "[K] T", spaceId: "7", version: { number: 45, createdAt: "2026-10-01" }, body: { storage: { value: "<p/>" } }, _links: { webui: "/spaces/TC1/pages/42" } },
    "TC1",
  );
  assert.equal(page.version.number, 45);
  assert.equal(page.space.key, "TC1");
  assert.equal(page.body.storage.value, "<p/>");
  assert.equal(page.apiVersion, "v2");

  const att = normalizeV2Attachment({ id: "att1", title: "Item_Desc_x.xlsx", version: { number: 3 }, downloadLink: "/download/attachments/42/Item_Desc_x.xlsx?version=3" });
  assert.equal(att.version, 3);
  assert.match(att.download, /^\/download\/attachments/);

  const before = { page: { id: "42", version: 45 }, attachments: { "Item_Desc_x.xlsx": { version: 2 } } };
  const after = { page: { id: "42", version: 45 }, attachments: { "Item_Desc_x.xlsx": { version: 3 }, "DATA_MAP_x.xlsx": { version: 1 } } };
  assert.notEqual(sourceFingerprint(before), sourceFingerprint(after));
  assert.deepEqual(describeSourceChanges(before, after), ["DATA_MAP_x.xlsx added (v1)", "Item_Desc_x.xlsx v2 → v3"]);
});

function writeFeature(dir, { page, item, api }) {
  fs.mkdirSync(path.join(dir, "raw", "sheets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "raw", "page.md"), page);
  if (item) fs.writeFileSync(path.join(dir, "raw", "sheets", "Item_Desc.md"), item);
  if (api) fs.writeFileSync(path.join(dir, "raw", "sheets", "API_Data_Map_Details.md"), api);
  fs.writeFileSync(path.join(dir, "raw", "meta.json"), JSON.stringify({ functionKey: "WCRM999999", title: "[WCRM999999] Test", version: 3 }));
}

const PAGE = [
  "# [WCRM999999] Test",
  "",
  "| Field | Value |",
  "| --- | --- |",
  "| Function Name | Test |",
  "",
  "# Revision History",
  "",
  "| S. No. | Version |",
  "| --- | --- |",
  "| 1 | v1 |",
  "",
  "# Button Settings",
  "",
  "## Screen Mode",
  "",
  "| Screen Mode | Section | Description |",
  "| --- | --- | --- |",
  "| Add Mode | Customer Info | User enters First Name. |",
  "",
  "| Mode/Section | Save | Cancel |",
  "| --- | --- | --- |",
  "| 1.a | E | E |",
  "",
  "# Validation Rules",
  "",
  "| Event | Cause | Type | Message ID | Display Message | Action |",
  "| --- | --- | --- | --- | --- | --- |",
  "| Save | First Name is blank. | Error | ERR0001 | {field} is required. | Retry. |",
  "| Save | Duplicate found. | Warning | WRN0002 | Customer already exists. | Continue. |",
  "",
  "# Operation Description",
  "",
  "- First Name: Control Type = Textbox; Mandatory = Yes; Default Value = Blank",
  "- On Save, show ERR0099 when the service is down.",
  "- The name must follow maximum length constraints.",
].join("\n");

const ITEM = [
  "## UI_Components",
  "",
  "| Component_ID | Section | Field_Name-Eng | Field Type | Mandatory (Y/N) | Default Value | Length |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| CMP_1 | Customer Info | First Name | Textbox | N |  | NA |",
  "| CMP_2 | Action Area | Save and Continue | Button | N |  |  |",
  "| CMP_3 | Action Area | Cancel | Button | N |  |  |",
  "",
  "## UI Event",
  "",
  "| Event_id | Event_Type | Processing_Logic |",
  "| --- | --- | --- |",
  "| EVT_001 | Save | Save and Continue validates and calls the save API. |",
].join("\n");

const API = [
  "## 01_API_Endpoints",
  "",
  "| API_ID | HTTP_Method | Path | Event_ID |",
  "| --- | --- | --- | --- |",
  "| API_W_001 | POST | /customers | EVT_001, EVT_009 |",
  "",
  "## 08_Error_Responses",
  "",
  "| Error_Code | HTTP_Status | Error_Message |",
  "| --- | --- | --- |",
  "| WRN0002 | 200 | Possible duplicate customer. |",
].join("\n");

test("digest merges the sources and flags mechanical cross-check candidates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-"));
  writeFeature(dir, { page: PAGE, item: ITEM, api: API });
  const { markdown, candidates } = buildDigest(loadEvidence(dir));
  const topics = candidates.map((c) => `${c.review}: ${c.topic}`);

  assert.ok(topics.includes('dr_vs_item_desc: Mandatory flag of "First Name"'), topics.join("\n"));
  assert.ok(topics.includes('dr_vs_item_desc: Button "Save" in the DR button-state table has no Item_Desc component'));
  assert.ok(!topics.some((t) => t.includes('Button "Cancel"')));
  assert.ok(topics.includes("rules_vs_workbook: Message ERR0099 is referenced but defined nowhere"));
  assert.ok(topics.includes("rules_vs_workbook: Text of message WRN0002"));
  assert.ok(topics.includes("rules_vs_workbook: Rule mentions a length/digit limit without a value"));
  assert.ok(topics.includes("rules_vs_workbook: Editable text inputs with no UI max length (DB length is not a UI rule)"));
  assert.ok(topics.includes("flow_consistency: API API_W_001 names events that are not in UI Event"));
  assert.deepEqual(candidates.map((c) => c.id).slice(0, 2), ["CHK-01", "CHK-02"]);

  // Logic is kept; history, document metadata, and message tables are not repeated.
  assert.match(markdown, /Processing logic/);
  assert.match(markdown, /Save and Continue validates and calls the save API\./);
  assert.match(markdown, /On Save, show ERR0099/);
  assert.doesNotMatch(markdown, /Revision History/);
  assert.doesNotMatch(markdown, /Function Name \| Test/);
  assert.match(markdown, /Message table \(L\d+-\d+\) → see §4 Messages/);
  assert.match(markdown, /## 10\. Read map/);
});

test("diffEvidence names changed page sections and sheet rows", () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), "digest-a-"));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), "digest-b-"));
  writeFeature(a, { page: PAGE, item: ITEM });
  writeFeature(b, { page: PAGE.replace("ERR0099", "ERR0035"), item: ITEM.replace("| CMP_1 | Customer Info | First Name | Textbox | N |", "| CMP_1 | Customer Info | First Name | Textbox | Y |") });
  const diff = diffEvidence(loadEvidence(a), loadEvidence(b));
  assert.deepEqual(diff["dr-page sections"].changed, ["Operation Description"]);
  assert.deepEqual(diff["Item_Desc.md"].changed, ["UI Components:CMP_1"]);
});
