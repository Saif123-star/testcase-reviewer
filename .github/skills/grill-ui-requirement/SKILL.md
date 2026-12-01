---
name: grill-ui-requirement
description: After feature:fetch, analyse raw/digest.md, cross-check the DR sources, and grill the developer on conflicts and gaps in logic and validation until they explicitly agree. Use when the user says grill me, review requirements, or after feature:fetch.
argument-hint: "[function key]"
---

# Grill UI requirement

Do not implement React. Do not write `ui-contract.json` until `grill.json` status is `agreed`; the grill reaches that status automatically when every comparison is checked and every recorded conflict and decision has an answer. Validation rules live once on the grill. Policy: [POLICY.md](../../../POLICY.md).

Feature artifacts are under `TOP_UI_SPEC_ROOT/<FUNCTION_KEY>/`, normally `specs/<FUNCTION_KEY>/`. Run commands from the workflow project root. Do not infer developer answers or reject reasons.

## Local testcase-review mode

When invoked by the local `UI Baseline Analyst` with `MODE=GRILL_ONLY`, use this skill through the agreed-grill gate only. Once the grill is `agreed`, return `grill.json` and `grill.md` paths and stop. Do not follow the later contract-writing step or create UI/API artifacts.

## Inputs, in this order and nothing more

1. The `npm run feature:fetch` console summary (it states whether the sources changed since the grill was built).
2. `raw/digest.md`, once and in full:

   | § | Contents | Use it for |
   |---|---|---|
   | 0 | What changed since the previous fetch (only after a change) | Re-grill scope |
   | 1 | Fields: Item_Desc merged with DB length, API constraints, and combo definitions | Field checklist |
   | 2 | Events: full processing logic, pre/post-conditions, messages, APIs by Event_ID | Action checklist, `flow_consistency` |
   | 3 | Validation rules extracted onto the grill | `rules_vs_workbook` |
   | 4 | Message catalogue across the DR, the API workbook, and the events | Message checks |
   | 5 | APIs, request parameters, enums | `api_map_vs_data_map` |
   | 6 | DR page logic, verbatim (history, images, and message tables removed) | Every comparison |
   | 7 | UX screens, Figma links, and the Figma snapshot summary (sections, required markers, screenshot) | `dr_vs_ux` |
   | 8 | Missing evidence reported by fetch | Gaps |
   | 9 | Cross-check candidates `CHK-NN`, grouped by comparison | Starting points |
   | 10 | Read map: line ranges in `raw/` | Targeted reads only |

3. Each raw UX image listed in §7, viewed once. Screens are only the mockups under **UX Design**; several mockups are separate tasks (`UX-001`…). Do not assume two images match because their titles match.
4. Figma evidence is optional during the grill and is used only when the analyst was given `FIGMA_LINK=<url>` and the scripted snapshot succeeded. Then view `raw/figma/<node>.png` once next to the UX image and open `raw/figma/inventory.md` only to confirm a node or label. If no link was supplied, do not call Figma MCP and ignore any existing snapshot. If the supplied link is unreachable, continue with raw UX images; do not call `get_screenshot` as a fallback.
5. A `raw/` line range from §10, only to confirm a candidate or to quote evidence.

## Required workbook gate

Before any comparison or grill work, confirm from the latest fetch and digest §8 (`Missing evidence`) that all three DR workbooks are available and extractable: `Item_Desc`, `API_Data_Map_Details`, and `DATA_MAP`. If any workbook is missing, failed to download, or cannot be extracted, stop. Do not analyze partial evidence, mark comparisons checked, present normal grill questions, or agree/reopen the grill. Tell the developer which workbook(s) are missing and ask them to provide the file(s) or feedback identifying how to obtain them. Feedback by itself does not waive the gate; resume only after a new fetch confirms all three workbooks are available.

## 1. Compare

Start with business journeys: initial inputs, successful action, saved/retrieved result, and downstream navigation or process. Cover documented valid variants before negative cases, including outcomes such as finding an existing customer without inserting a new one. Use the latest fetched UX images to corroborate visible inputs and results; do not ask the developer to restate facts already supported by the evidence.

Complete all five comparisons. No source is authoritative unless the source or project policy says so.

| Comparison | Compare | Digest |
|---|---|---|
| `dr_vs_ux` | Visible fields, labels, defaults versus sample values, required markers, sections, buttons, messages, and destinations, between the DR and each UX image (and the Figma frame when opted in and available) | §7 against §1 and §6 |
| `dr_vs_item_desc` | Fields, control types, mandatory flags, defaults, actions/events, and event outcomes | §6 against §1 and §2 |
| `api_map_vs_data_map` | API ids, operation names, event associations, request/response fields, and data mappings | §5 and §9 |
| `rules_vs_workbook` | DR validation and business rules against mandatory flags, lengths, formats, messages, and event behavior | §6, §3, §4 against §1 and §2 |
| `flow_consistency` | Screen modes, the button-state matrix, post-conditions, and event success/failure paths against each other | §6 and §2 |

With an opted-in, successful Figma snapshot, §9 `dr_vs_ux` also lists requirements missing from the design, labels that differ (typos included), required markers (`*`) against mandatory flags, design text with no source, and hidden layers that may be unspecified states. Without one, perform the UX-image comparison from the raw attachments and state that Figma-specific checks were unavailable; do not treat stale snapshot candidates as current evidence. `dr_vs_ux` and `flow_consistency` still need your own reading; the candidates only cover what can be matched mechanically. Settle every applicable `CHK-NN` as exactly one of:

- **conflict**: two sources disagree, or one source is ambiguous in a way that changes behavior;
- **gap**: no source states an applicable fact needed by the feature. Classify its impact before asking: a material business, integration, security, or data-integrity decision is blocking; optional technical detail stays nonblocking. An unstated max length or generic failure path is not automatically a blocker;
- **dismissed**: not a real difference, with a one-line reason (for example, a conditional mandatory rule that the DR states explicitly).

Keep explicit business guardrails such as mandatory items, permissions, and uniqueness even when exercised negatively. Do not expand the grill into a generic technical failure catalogue. Report confirmed business journeys and unresolved business rules separately from technical edge-case completeness; do not infer business coverage from counts of validation or failure checks.

Persist every digest candidate disposition in `grill.json`; chat-only classifications do not count as reviewed. Use `feature:grill`:

```bash
npm run feature:grill -- <KEY> --candidate CHK-01 --disposition conflict --conflict-id CONFLICT-001
npm run feature:grill -- <KEY> --candidate CHK-02 --disposition gap --question "<missing fact>" --blocking false --rationale "<why this is nonblocking>"
npm run feature:grill -- <KEY> --candidate CHK-03 --disposition dismissed --rationale "<why this is not a real difference>"
```

For a candidate classified as a conflict, link the conflict record that contains both source claims. For a gap, record its question, blocking classification, and impact rationale; a gap the developer leaves open is carried to the contract's `openQuestions`. For a dismissed candidate, record a concise evidence-based reason. The validator requires exactly one valid disposition for every candidate ID in the latest fetched digest before the grill can be agreed.

## 2. Record conflicts

Add every conflict to `grill.json` in one edit: replace `"conflicts": []` (or append after the last entry on a resumed grill). Keep the competing statements distinct and do not write a resolution as fact.

```json
{
  "id": "CONFLICT-001",
  "topic": "Text of message WRND0010201",
  "sourceA": "dr-page L136 (Screen Specific Errors): \"Customer already exists. Do you want to continue with the existing customer?\"",
  "sourceB": "api-map 08_Error_Responses L199: \"Possible Duplicate Customer Found. Review the existing customer information before proceeding.\"",
  "impact": "The duplicate warning shows different text depending on which source the UI follows.",
  "question": "Which text does the duplicate-customer warning show?",
  "candidate": "CHK-12",
  "resolution": ""
}
```

Do not record a gap as a conflict. Record all candidate dispositions, then mark only the comparisons you completed:

```bash
npm run feature:grill -- <KEY> --checked all
```

If the developer supplies a Figma link that the DR lacks, record the answer with `--decision`, then add `{ "url", "fileKey", "nodeId", "source": "developer-decision-NNN" }` to `identified.figma` and run `npm run feature:figma -- <KEY>` to snapshot it. Do not look a link up yourself.

## 3. Present the register

Keep it compact; the developer reads it in chat:

Lead with the confirmed main journey, valid variants, saved results, and downstream outcomes. Separate blocking business/integration decisions from nonblocking technical gaps, and state the specific impact for each blocker. A nonblocking gap goes to the contract's `openQuestions` with `blocking: false`; it does not require an extra clarification round or prevent agreement. Do not put an unanswered nonblocking gap into the decision register as though an answer were required.

```markdown
**<KEY> · <title> · page v45** — UX-001, UX-002 · fields 16 · events 8 · APIs 5 · validations 26 · messages 9

| Conflict | Topic | Source A | Source B | Impact |
|---|---|---|---|---|
| CONFLICT-001 | … | dr-page L136: "…" | api-map L199: "…" | … |

| Blocking gap | Decision needed | Evidence so far | Impact |
|---|---|---|---|
| G1 | Which screen receives the newly created customer code? | Save event says continue; destination is not stated | Cannot complete the successful journey |

Nonblocking: UI name-length limits are unstated; DB lengths alone do not define UI validation. No invented limit.

Dismissed: CHK-03 (DR states the rule is conditional on Request Type) · CHK-07 (…)
Missing: no Figma link (blocks screen generation).
```

Call out unresolved conflicts, missing evidence (`missing`, an empty objective, no Item_Desc, no UX Design mockup, no Figma link or node id), and decisions that would block implementation. A missing Figma link or snapshot does not block the grill or screen generation when raw UX images are available; Figma is then recorded as not provided and downstream agents skip it.

## 4. Ask: one structured question form

Ask in the same turn as the register. Use `vscode_askQuestions` in VS Code or `ask_user` in the browser. If neither tool is available, return the unanswered questions to the coordinating agent to ask. Use one question per conflict and per blocking gap, with freeform input enabled and no answer preselected:

- **Conflict:** state both claims with locators and the impact. Offer the competing values as options ("dr-page: …", "api-map: …") plus "Neither; I will specify".
- **Gap:** offer the options the evidence suggests (for example "30 (DB length)", "No UI limit", "Leave open; blocking") plus freeform.
- Ask a gap question only after checking the relevant source range and stating why the answer is material. Do not ask for generic negative cases, optional presentation details, or already supported facts. Order questions by business impact, with successful journeys and valid alternatives first.
If there are no conflicts or blocking gaps, do not ask for a confirmation round. The completed comparisons are sufficient; the command marks the grill agreed automatically. If the tool rejects the size of the call, split it into the fewest calls that it accepts.

## 5. Apply only what the developer stated

```bash
npm run feature:grill -- <KEY> --resolve CONFLICT-001 --answer "<exact answer>" [--resolve … --answer …]
npm run feature:grill -- <KEY> --decision "<gap question>" --answer "<exact answer>" [--decision … --answer …]
```

- A scope correction (add or remove a field, action, API, or validation) is a `--decision` whose question names the correction; do not edit the extracted lists.
- "Leave it open" is not a decision. Note it for the contract's `openQuestions`, with `blocking: true` when building would require inventing a business rule.
- An unclear answer gets a focused follow-up round. The command marks status `agreed` as soon as every comparison is checked and every conflict and decision has an answer.

## 6. Completion

When every review is checked, every digest candidate has exactly one disposition, and every recorded conflict and developer decision has an answer, `feature:grill` sets status to `agreed` automatically. A classified gap may remain open and must be carried into the contract; do not treat a documented gap as a conflict resolution. Do not ask for final approval, an approver name, or agreement notes. Record any product change as a specific conflict resolution or developer decision before completion. If the developer explicitly rejects the requirements, record the reason with `npm run feature:grill -- <KEY> --reject --reason "<their reason>"` and stop.

Then use `analyze-ui-requirement` to write the contract. Carry every unresolved item into it; completion does not silently resolve conflicting evidence.

## Re-grill after a source change

When fetch reports `sources changed`, the agreement no longer applies and earlier conflicts sit under `identified.previousConflicts`.

1. Read digest §0 first; it names the changed page sections and workbook rows.
2. Re-run only the comparisons that the changes touch, plus each previous conflict.
3. For a previous conflict whose evidence did not change, ask the developer to confirm its earlier resolution (offer "Keep: <previous resolution>" as an option) rather than asking from scratch.
4. Record the confirmed conflicts again under `identified.conflicts`, and continue from step 3.

If the developer rejects the grill, run `--reject --reason "<text>"` and stop.
