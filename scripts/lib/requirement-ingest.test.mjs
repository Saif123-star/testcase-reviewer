import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildIdentification,
  extractFilenames,
  extractFigmaLinks,
  extractUxDesignFromStorage,
  parseFigmaUrl,
  pickXlsxByPrefix,
  pickJiraXlsxByPrefix,
  listJiraAttachments,
  jiraBytes,
  renderGrillMarkdown,
  storageToMarkdown,
  validateGrillForCompletion,
  REQUIRED_CONFLICT_COMPARISONS,
} from "./requirement-ingest.mjs";

const grillCli = fileURLToPath(new URL("../grill-requirements.mjs", import.meta.url));

function runGrill(specRoot, functionKey, args) {
  return spawnSync(process.execPath, [grillCli, functionKey, ...args], {
    cwd: path.resolve(fileURLToPath(new URL("../..", import.meta.url))),
    env: { ...process.env, TOP_SPEC_ROOT: specRoot },
    encoding: "utf8",
  });
}

test("keeps screen logic after a filename-free link", () => {
  const postCondition = ["Customer record is created.", ...Array(20).fill("Outcome remains traceable.")].join(" ");
  const storage = [
    '<ac:link><ri:page ri:content-title="Customer Search" /></ac:link>',
    "<h1>Objective</h1><p>Create a customer record.</p>",
    "<h2>Pre-condition</h2><p>User is logged in.</p>",
    `<h2>Post-condition</h2><p>${postCondition}</p>`,
    "<h2>Display Order</h2><p>Not applicable.</p>",
    '<ac:link><ri:attachment ri:filename="reference.pdf" /></ac:link>',
  ].join("");

  const markdown = storageToMarkdown(storage);

  assert.match(markdown, /Objective/);
  assert.match(markdown, /User is logged in\./);
  assert.match(markdown, /Customer record is created\./);
  assert.match(markdown, /reference\.pdf/);

  const identification = buildIdentification({
    functionKey: "WCRM030102",
    page: { id: "1", title: "[WCRM030102] Example", version: { number: 45 } },
    url: "https://example.test/pages/1",
    markdown,
    images: [],
    xlsx: {},
    sheetIndex: [],
    missing: [],
    screens: [],
  });

  assert.equal(identification.identified.objective, "Create a customer record.");
  assert.equal(identification.identified.preCondition, "User is logged in.");
  assert.equal(identification.identified.postCondition, postCondition);
  assert.equal(identification.identified.conflictReview.length, REQUIRED_CONFLICT_COMPARISONS.length);
  assert.equal(validateGrillForCompletion(identification).length, REQUIRED_CONFLICT_COMPARISONS.length);
});

test("automatically marks a grill agreed when reviews and answers are complete", () => {
  const specRoot = fs.mkdtempSync(path.join(os.tmpdir(), "top-sdd-grill-"));
  const functionKey = "WCRM999901";
  const featureRoot = path.join(specRoot, functionKey);
  fs.mkdirSync(featureRoot, { recursive: true });
  const grillPath = path.join(featureRoot, "grill.json");
  const pack = {
    functionKey,
    status: "pending_review",
    page: { title: "Test feature", url: "https://example.test/dr" },
    identified: {
      conflictReview: REQUIRED_CONFLICT_COMPARISONS.map(({ id }) => ({ id, status: "pending" })),
      candidateIds: ["CHK-01", "CHK-02", "CHK-03"],
      candidateCount: 3,
      candidateReviews: [],
      conflicts: [{
        id: "CONFLICT-001",
        topic: "Required value",
        sourceA: "DR requires the field",
        sourceB: "Item_Desc marks it optional",
        impact: "The form's required behavior differs.",
        question: "Should the field be required?",
        resolution: "",
        candidate: "CHK-15; analyst finding",
      }],
      decisions: [],
    },
  };
  fs.writeFileSync(grillPath, JSON.stringify(pack));

  try {
    const checked = runGrill(specRoot, functionKey, ["--checked", "all"]);
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(checked.stdout, /status=pending_review/);
    assert.match(checked.stdout, /pending: CHK-01, CHK-02, CHK-03/);

    const classified = runGrill(specRoot, functionKey, [
      "--candidate", "CHK-01",
      "--disposition", "conflict",
      "--conflict-id", "CONFLICT-001",
      "--candidate", "CHK-02",
      "--disposition", "gap",
      "--blocking", "false",
      "--question", "Is the secondary field visible?",
      "--rationale", "This is a nonblocking presentation detail.",
      "--candidate", "CHK-03",
      "--disposition", "dismissed",
      "--rationale", "The labels are equivalent in their screen context.",
      "--clear-candidate-link", "CONFLICT-001",
    ]);
    assert.equal(classified.status, 0, classified.stderr);
    assert.match(classified.stdout, /status=pending_review/);

    const resolved = runGrill(specRoot, functionKey, ["--resolve", "CONFLICT-001", "--answer", "Keep the field required"]);
    assert.equal(resolved.status, 0, resolved.stderr);
    assert.match(resolved.stdout, /status=agreed/);

    const completed = JSON.parse(fs.readFileSync(grillPath, "utf8"));
    assert.equal(completed.status, "agreed");
    assert.deepEqual(completed.identified.candidateReviews, [
      { id: "CHK-01", disposition: "conflict", conflictId: "CONFLICT-001" },
      {
        id: "CHK-02",
        disposition: "gap",
        blocking: false,
        question: "Is the secondary field visible?",
        rationale: "This is a nonblocking presentation detail.",
      },
      {
        id: "CHK-03",
        disposition: "dismissed",
        rationale: "The labels are equivalent in their screen context.",
      },
    ]);
    assert.equal("candidate" in completed.identified.conflicts[0], false);
    assert.equal(typeof completed.agreement.at, "string");
    assert.equal("by" in completed.agreement, false);
  } finally {
    fs.rmSync(specRoot, { recursive: true, force: true });
  }
});

test("extracts an image after a commented UX heading and Figma link heading", () => {
  const storage = [
    '<h1>Screen Flow</h1><ac:image><ri:attachment ri:filename="flow.png" /></ac:image>',
    '<h1><ac:inline-comment-marker ac:ref="comment">UX Desig</ac:inline-comment-marker>n</h1>',
    '<h1>Link: <a href="https://figma.example/design">Figma</a></h1>',
    '<ac:image><ri:attachment ri:filename="periodic-maintenance.png" /></ac:image>',
    '<h1>Item Description</h1><ac:image><ri:attachment ri:filename="item.png" /></ac:image>',
  ].join("");

  const ux = extractUxDesignFromStorage(storage);

  assert.equal(ux.found, true);
  assert.deepEqual(ux.screens.map((screen) => screen.image), ["periodic-maintenance.png"]);
  assert.deepEqual(ux.skippedOutside, ["flow.png", "item.png"]);
});

test("detects the image under a paragraph-style Screen UX Design section", () => {
  const storage = [
    '<h1>Screen Flow</h1><ac:image><ri:attachment ri:filename="flow.png" /></ac:image>',
    '<p><br /><ac:emoticon ac:name="art" /> <ac:inline-comment-marker ac:ref="comment">Screen UX Design</ac:inline-comment-marker></p>',
    '<p>Link : <a href="https://www.figma.com/design/KEY1/Screen?node-id=801-31910">Toyota CRM Design</a></p>',
    '<ac:image ac:align="center"><ri:attachment ri:filename="customer-view.jpg" /></ac:image>',
    '<h1>Item Description</h1><ac:image><ri:attachment ri:filename="item.png" /></ac:image>',
  ].join("");

  const ux = extractUxDesignFromStorage(storage);

  assert.equal(ux.found, true);
  assert.deepEqual(ux.screens.map((screen) => screen.image), ["customer-view.jpg"]);
  assert.deepEqual(ux.skippedOutside, ["flow.png", "item.png"]);
});

test("resolves workbook attachment cards and falls back per sheet to the latest attachment", () => {
  const storage = [
    "<h1>Item Description</h1><p>Please refer sheet Item_Desc as attached.</p>",
    '<ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name"><ri:attachment ri:filename="Item_Desc_WCRM999901.xlsx" /></ac:parameter></ac:structured-macro>',
    "<p>Screen API Details</p><p>Please refer sheet API_Details.</p>",
    '<ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name"><ri:attachment ri:filename="API_Data_Map_Details_WCRM999901.xlsx" /></ac:parameter></ac:structured-macro>',
    "<h1>Data Map</h1><p>Please refer sheet DATA_MAP.</p>",
    '<ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name"><ri:attachment ri:filename="DATA_MAP_WCRM999901.xlsx" /></ac:parameter></ac:structured-macro>',
  ].join("");
  const references = extractFilenames(storage, false);
  const attachments = [
    { title: "Item_Desc_WCRM999901.xlsx", when: "2026-09-03T09:41:23.604Z" },
    { title: "API_Data_Map_Details_WCRM999901.xlsx", when: "2026-08-27T09:53:34.324Z" },
    { title: "API_Data_Map_Details_Older.xlsx", when: "2026-08-20T09:53:34.324Z" },
    { title: "DATA_MAP_WCRM999901.xlsx", when: "2026-10-28T06:04:12.658Z" },
  ];

  assert.deepEqual(references, [
    "Item_Desc_WCRM999901.xlsx",
    "API_Data_Map_Details_WCRM999901.xlsx",
    "DATA_MAP_WCRM999901.xlsx",
  ]);
  assert.deepEqual(pickXlsxByPrefix(references, attachments), {
    Item_Desc_: "Item_Desc_WCRM999901.xlsx",
    API_Data_Map_Details_: "API_Data_Map_Details_WCRM999901.xlsx",
    DATA_MAP_: "DATA_MAP_WCRM999901.xlsx",
  });
  assert.deepEqual(
    pickXlsxByPrefix(["Item_Desc_WCRM999901.xlsx"], attachments),
    {
      Item_Desc_: "Item_Desc_WCRM999901.xlsx",
      API_Data_Map_Details_: "API_Data_Map_Details_WCRM999901.xlsx",
      DATA_MAP_: "DATA_MAP_WCRM999901.xlsx",
    },
  );
  assert.deepEqual(
    pickXlsxByPrefix([], [{ title: "API_Details_Dealer.xlsx" }]),
    { API_Data_Map_Details_: "API_Details_Dealer.xlsx" },
  );
});

test("selects Confluence API_DataMap_Details workbooks by page reference, then by attachment date", () => {
  const referenced = "API_DataMap_Details_Example.xlsx";
  const newer = "API_DataMap_Details_Example (1).XLSX";
  const notes = "API_DataMap_Details_Example.pdf";
  const attachments = [
    { title: referenced, when: "2026-09-09T12:00:00Z" },
    { title: newer, when: "2026-09-10T12:00:00Z" },
    { title: notes, when: "2026-09-11T12:00:00Z" },
  ];

  assert.deepEqual(pickXlsxByPrefix([notes, referenced], attachments), {
    API_Data_Map_Details_: referenced,
  });
  assert.deepEqual(pickXlsxByPrefix([], attachments), {
    API_Data_Map_Details_: newer,
  });
});

test("maps Jira workbook attachment names to the three required workbook roles", () => {
  const attachments = [
    { title: "Item_Desc_Dealer.xlsx", when: "2026-09-10T12:07:00Z" },
    { title: "API_Details_Dealer.xlsx", when: "2026-09-10T12:11:00Z" },
    { title: "WCRM010215_Dealer_Conditions.xlsx", when: "2026-10-28T15:57:00Z" },
  ];

  assert.deepEqual(pickJiraXlsxByPrefix(attachments, "WCRM010215"), {
    Item_Desc_: "Item_Desc_Dealer.xlsx",
    API_Data_Map_Details_: "API_Details_Dealer.xlsx",
    DATA_MAP_: "WCRM010215_Dealer_Conditions.xlsx",
  });
  assert.deepEqual(pickJiraXlsxByPrefix([{ title: "other.xlsx" }], "WCRM010215"), {});
  assert.deepEqual(
    pickJiraXlsxByPrefix([{ title: "WCRM010215_Dealer_Conditions.xlsx" }], "WCRM010215", ["DATA_MAP_"]),
    { DATA_MAP_: "WCRM010215_Dealer_Conditions.xlsx" },
  );
});

test("lists Jira issue attachments using the configured Atlassian credentials", async (t) => {
  const env = {
    base: "https://tdem.atlassian.net/wiki",
    email: "analyst@example.test",
    token: "test-token",
    timeoutMs: 1000,
  };
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/rest/api/3/issue/WCRM010215");
    assert.equal(url.searchParams.get("fields"), "attachment");
    assert.match(options.headers.Authorization, /^Basic /);
    return Response.json({ fields: { attachment: [{
      id: "991",
      filename: "DATA_MAP_WCRM010215.xlsx",
      created: "2026-10-28T15:57:00Z",
      size: 128,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: "https://tdem.atlassian.net/secure/attachment/991/DATA_MAP_WCRM010215.xlsx",
    }] } });
  });

  const attachments = await listJiraAttachments(env, "WCRM010215");
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].source, "jira");
  assert.equal(attachments[0].title, "DATA_MAP_WCRM010215.xlsx");
  assert.equal(attachments[0].version, "991");
  await assert.rejects(jiraBytes(env, "https://example.test/attachment.xlsx"), /outside the configured Atlassian site/);
});

test("parses Figma design links into the fileKey and nodeId the MCP tools take", () => {
  assert.deepEqual(
    parseFigmaUrl("https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=801-31910&amp;t=1ZaLM4ugqW7S0Syo-1"),
    {
      url: "https://www.figma.com/design/YOzP9s2yKCJr4yf6XlNPAO/Toyota-%7C-TopsCRM-Design?node-id=801-31910&t=1ZaLM4ugqW7S0Syo-1",
      fileKey: "YOzP9s2yKCJr4yf6XlNPAO",
      nodeId: "801:31910",
    },
  );
  assert.equal(parseFigmaUrl("https://www.figma.com/design/MAIN123/branch/BRANCH456/Name?node-id=1-2").fileKey, "BRANCH456");
  assert.equal(parseFigmaUrl("https://www.figma.com/file/KEY789/Name").nodeId, null);
  assert.equal(parseFigmaUrl("https://www.figma.com/board/KEY/Board?node-id=1-2"), null);
  assert.equal(parseFigmaUrl("https://figma.example/design/KEY/Name?node-id=1-2"), null);
});

test("extracts the Figma link from the UX Design section", () => {
  const storage = [
    "<h1>UX Design</h1>",
    '<h1>UX Figma Link: <a href="https://www.figma.com/design/KEY1/Screen?node-id=801-31910&amp;t=x">Figma</a></h1>',
    '<ac:image><ri:attachment ri:filename="screen.png" /></ac:image>',
    '<p>Same frame again: https://www.figma.com/design/KEY1/Screen?node-id=801-31910.</p>',
    "<h1>Item Description</h1>",
  ].join("");

  const ux = extractUxDesignFromStorage(storage);
  assert.deepEqual(ux.screens.map((screen) => screen.image), ["screen.png"]);

  const links = extractFigmaLinks(ux.html, "dr-page:UX Design");
  assert.deepEqual(links.map(({ fileKey, nodeId, source }) => ({ fileKey, nodeId, source })), [
    { fileKey: "KEY1", nodeId: "801:31910", source: "dr-page:UX Design" },
  ]);

  const identification = buildIdentification({
    functionKey: "WCRM010301",
    page: { id: "1", title: "[WCRM010301] Example", version: { number: 1 } },
    url: "https://example.test/pages/1",
    markdown: "",
    images: [],
    xlsx: {},
    sheetIndex: [],
    missing: [],
    screens: ux.screens,
    figma: links,
  });
  assert.deepEqual(identification.identified.figma, links);
  assert.match(renderGrillMarkdown(identification), /\| `KEY1` \| `801:31910` \|/);

  const withoutFigma = renderGrillMarkdown({ ...identification, identified: { ...identification.identified, figma: [] } });
  assert.match(withoutFigma, /No Figma link under \*\*UX Design\*\*/);
});

test("keeps validation rules once on the shared grill", () => {
  const markdown = [
    "# Validation Rules (Error Messages)",
    "",
    "| S. No. | Event | Cause | Type | Message ID | Display Message | Action |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| 1 | Save | No grid record selected | Error | N/A | Please select at least one enquiry call plan. | Retry Save. |",
    "",
    "### Pre-Submit Validations (Frontend Check)",
    "",
    "- Format Checking: Follow-up Date shall accept only a valid calendar date.",
    "- Duplicate Checking: N/A — not applicable to this screen.",
    "",
    "### Post-Submit Validations (Business Validations)",
    "",
    "- Master Data Check: System shall verify the selected destination staff exists.",
  ].join("\n");

  const identification = buildIdentification({
    functionKey: "WCRM020104",
    page: { id: "1", title: "[WCRM020104] Example", version: { number: 1 } },
    url: "https://example.test/pages/1",
    markdown,
    images: [],
    xlsx: { Item_Desc_: "Item_Desc_example.xlsx", API_Data_Map_Details_: "API_example.xlsx" },
    sheetIndex: [
      {
        name: "ui-components",
        rows: [
          ["Field_me-Eng", "Mandatory (Y/N)", "Section"],
          ["Assign Selected Customer To", "Y", "Action Section"],
          ["Group Name", "N", "Search Area"],
        ],
      },
      {
        name: "ui-events",
        rows: [
          ["Event_id", "Processing_Logic", "Error_Message"],
          ["EVT_006", "Validate selected rows and destination staff", "Please select a row."],
        ],
      },
    ],
    missing: ["DATA_MAP_*"],
    screens: [{ id: "UX-001", title: "Screen UX", image: "screen.png" }],
  });
  const validations = identification.identified.validations;
  assert.ok(validations.length >= 4);
  assert.equal(identification.identified.screens.length, 1);
  assert.equal(identification.identified.workbooks.Item_Desc_, "Item_Desc_example.xlsx");
  assert.equal(identification.identified.workbooks.API_Data_Map_Details_, "API_example.xlsx");
  assert.deepEqual(identification.identified.missing, ["DATA_MAP_*"]);
  assert.equal(validations.some((rule) => rule.rule === "Assign Selected Customer To is mandatory"), true);
  assert.equal(validations.some((rule) => /not applicable/i.test(rule.rule)), false);

  const grillMarkdown = renderGrillMarkdown(identification);
  const copies = grillMarkdown.split("Assign Selected Customer To is mandatory").length - 1;
  assert.equal(copies, 1);
  assert.doesNotMatch(grillMarkdown, /--agree|--by|approver|## Review decision/);
  assert.match(grillMarkdown, /agreed automatically/);
  assert.match(grillMarkdown, /## Conflict and ambiguity review/);
  assert.match(grillMarkdown, /API_Data_Map_Details vs DATA_MAP/);
  assert.match(grillMarkdown, /dr_vs_ux/);
  assert.match(grillMarkdown, /complete every comparison above/);

  const conflictMarkdown = renderGrillMarkdown({
    ...identification,
    identified: {
      ...identification.identified,
      conflicts: [{
        id: "CONF-01",
        topic: "Required value disagreement",
        sourceA: "DR says required",
        sourceB: "Item_Desc says optional",
        impact: "Clarify which rule applies",
        question: "Which source reflects the intended requirement?",
        resolution: "Treat the field as required per the approved DR clarification.",
      }],
    },
  });
  assert.match(conflictMarkdown, /DR says required/);
  assert.match(conflictMarkdown, /Item_Desc says optional/);
  assert.match(conflictMarkdown, /Clarify which rule applies/);
  assert.match(conflictMarkdown, /Which source reflects the intended requirement\?/);
  assert.match(conflictMarkdown, /Treat the field as required per the approved DR clarification\./);

  const agreedPack = {
    identified: {
      conflictReview: REQUIRED_CONFLICT_COMPARISONS.map(({ id }) => ({ id, status: "checked" })),
      candidateIds: [],
      candidateReviews: [],
      conflicts: [],
    },
  };
  assert.deepEqual(validateGrillForCompletion(agreedPack), []);
  agreedPack.identified.conflicts.push({ id: "CONF-02", topic: "Ambiguous behavior" });
  assert.match(validateGrillForCompletion(agreedPack).join(" "), /sourceA, sourceB, impact, question, resolution/);

  const agreedMarkdown = renderGrillMarkdown({
    ...identification,
    status: "agreed",
    agreement: { by: "Ada", at: "2026-10-11T00:00:00.000Z", notes: null },
  });
  assert.match(agreedMarkdown, /## Review complete/);
  assert.doesNotMatch(agreedMarkdown, /Agreed by|Ada|approver/);
});

test("requires one valid disposition for every current digest candidate", () => {
  const pack = {
    identified: {
      conflictReview: REQUIRED_CONFLICT_COMPARISONS.map(({ id }) => ({ id, status: "checked" })),
      candidateIds: ["CHK-01", "CHK-02", "CHK-03"],
      candidateCount: 3,
      candidateReviews: [
        { id: "CHK-01", disposition: "dismissed", rationale: "The DR's contextual label maps to the generic workbook control." },
        { id: "CHK-02", disposition: "gap", question: "Is the control available in each mode?", blocking: false, rationale: "Mode-specific enablement is not needed to define the core journey." },
        { id: "CHK-03", disposition: "conflict", conflictId: "CONFLICT-001" },
      ],
      conflicts: [{
        id: "CONFLICT-001",
        topic: "Behavior differs",
        sourceA: "DR source",
        sourceB: "Workbook source",
        impact: "Behavior cannot be determined.",
        question: "Which behavior is intended?",
        resolution: "Use the DR behavior.",
      }],
      decisions: [],
    },
  };

  assert.deepEqual(validateGrillForCompletion(pack), []);

  pack.identified.conflicts[0].candidate = "CHK-01";
  assert.match(validateGrillForCompletion(pack).join(" "), /stale or mismatched candidate link 'CHK-01'/);
  delete pack.identified.conflicts[0].candidate;

  pack.identified.candidateReviews.pop();
  assert.match(validateGrillForCompletion(pack).join(" "), /Digest candidate 'CHK-03' needs a disposition/);

  pack.identified.candidateReviews.push({ id: "CHK-99", disposition: "dismissed", rationale: "Not applicable." });
  assert.match(validateGrillForCompletion(pack).join(" "), /Candidate review 'CHK-99' is not present in the current digest/);

  pack.identified.candidateReviews.pop();
  pack.identified.candidateReviews.push({ id: "CHK-02", disposition: "dismissed", rationale: "Duplicate candidate." });
  assert.match(validateGrillForCompletion(pack).join(" "), /Candidate 'CHK-02' has more than one disposition/);
});