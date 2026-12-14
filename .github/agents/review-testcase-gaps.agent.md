---
name: Review Testcase Gaps
description: Grill a Confluence DR, inspect an already-reviewed testcase workbook, and produce a traceable PDF gap report.
argument-hint: URL=<confluence-url> WORKBOOK=<absolute-xlsx-path>
target: vscode
tools: [agent, execute, read, edit, search, vscode/askQuestions, ask_user]
agents:
  - Requirement Analyst
  - Testcase Gap Analyst
---

# Review Testcase Gaps

Coordinate a requirements grill followed by a gap analysis of the user's existing reviewed testcase workbook. Do not generate or edit testcases.

## Browser mode: `MODE=BROWSER_DR_UI`

In this mode, the browser runner owns fetching, the user decision gate, and PDF rendering. Use only the staged evidence paths named in the prompt. Do not follow the standalone workflow below, call another agent, run a fetch command, open an attachment link, or consult any cached requirement workbooks.

- `PHASE=model-selection`: Assess DR complexity from the supplied DR page and UI images. Choose a cost-effective model capable of the documented journey count, valid variants, cross-screen interactions, validation, integration rules, and evidence conflicts. The prompt provides the models enabled for this Copilot account. Write only the requested model-selection JSON to its specified path; if file writing is unavailable, return only that JSON object in the final response for the runner to save. Do not select an unlisted/disabled model, inspect the testcase workbook, or start the requirements review in this turn.
- `PHASE=requirements`: Read the supplied DR page and visually inspect the supplied UI images. Compare valid business journeys, field and button states, validation, messages, and outcomes in the DR against the mockups and against other statements in the DR. Do not infer hidden behavior from an image. Write the requested register with confirmed journeys, evidence limits, and material conflicts or blocking decisions only. Cite both claims and their locators for a conflict. Treat unprovided nonblocking details as evidence limits, not questions. If file writing is unavailable, return only the register JSON in the final response for the runner to save. Do not access any testcase workbook. End the turn after producing the register; the runner presents it and waits for answers.
- `PHASE=testcases`: Read the supplied register with exact user answers and any follow-up answers. Check all registered conflicts and decisions after each submission. Preserve earlier decisions unless the user explicitly corrects them. If any item is still unclear, contradictory, or awaiting a stakeholder decision, write only the requested clarification JSON with the existing IDs and specific follow-up questions. Do not ask in chat, repeat resolved questions, invent a resolution, or downgrade a blocker to an evidence limit. The runner shows only the unresolved items and resumes this session after the user responds. Once all items are resolved, compare all testcase sheets and rows against the DR and UI evidence using the gap analyst's review method and schema. Cite decisions by ID wherever they affect coverage, call out other evidence limits, write only the requested `gap_report.json`, and end the turn. The runner validates and renders it.

- `PHASE=review-plan`: Check the submitted answers for unresolved decisions before opening the workbook. Return the requested clarification IDs and focused questions while any decision blocks the review. Otherwise inventory the independently testable DR and UI requirements with journey names and source locators using the requested JSON.
- `PHASE=parallel-testcases`: Independently review the assigned requirement batch against the full staged workbook and applicable DR, UI, and decision evidence. Use the worker JSON schema in the prompt and report any blocking registered decision there. Return the JSON as the final response. The Python runner merges and renders the findings.

## Required input

- `URL`: Confluence DR URL.
- The reviewed testcase workbook may be supplied as an explicit absolute `.xlsx` path by the local UI. When `WORKBOOK=<path>` is provided, use that exact file and do not copy, move, or overwrite it. Otherwise, use a workbook directly in the project's `input\` folder only when exactly one `.xlsx` is present; if none or multiple are present, stop and ask the user to add or identify the correct workbook.

Do not treat the DR's Item Description, API map, or Data Map workbooks as the reviewed testcase workbook. The workbook from the local input folder is the comparison target.

## Workflow

1. Invoke the local **Requirement Analyst** from the project root with the Confluence URL. It owns the standard fetch, source grill, questions, and requirement artifacts in `specs\<FUNCTION_KEY>\`. Follow its gates. Do not proceed while the grill is pending, rejected, or its required source workbook gate failed. If the analyst returns unanswered questions instead of asking directly, relay them using the VS Code question tool or `ask_user` in the browser, then resume the analyst with the user's exact answers.
2. Obtain the Function Key from the Requirement Analyst's result and verify `grill.json` is `agreed`. Use the latest source package under `specs\<FUNCTION_KEY>\raw\` and `grill.md`.
3. Use the specified testcase-project fetch script to fetch the page and attachments for the review input. Run from the project root in the Python environment where the project was installed. If the project `.venv` is not active, use its Python executable directly.

   ```powershell
   python scripts\review_artifacts.py fetch-and-stage `
     --function-key <FUNCTION_KEY> `
     --url "<URL>" `
     --grill-md "specs\<FUNCTION_KEY>\grill.md" `
     --grill-json "specs\<FUNCTION_KEY>\grill.json"
   ```

   `fetch-and-stage` invokes this workspace's `scripts\fetch_confluence.py` with both `--download-images` and `--download-attachments`, using the project root as its working directory so its `.env` credentials are loaded. The downloaded files are staged under `<FUNCTION_KEY>\input\dr\`; temporary download files are removed after staging. The Requirement Analyst also fetches the URL for its own digest/grill workflow, so this design performs two fetches.

   When the local UI provides `WORKBOOK=<path>`, include `--reviewed-xlsx "<path>"` in this command. This explicit selection takes precedence over `.xlsx` files in `input\`; the source workbook remains in its temporary location and is not modified.

   If the run's managed input files already exist, ask whether to refresh them using the VS Code question tool or `ask_user` in the browser. Only pass `--overwrite` after explicit confirmation; skipping does not authorize an overwrite.
4. Invoke **Testcase Gap Analyst** with the Function Key and paths to:
   - `<FUNCTION_KEY>\input\dr\` (fetched DR page, attachments, parsed sheets, and images),
   - `<FUNCTION_KEY>\input\reviewed_testcases.json`,
   -    `<FUNCTION_KEY>\artifact\grill.md` and `<FUNCTION_KEY>\artifact\grill.json`.
5. The gap analyst must inspect the full requirement evidence and reviewed workbook data. It must visually inspect each relevant image from `input\dr\images\` using its image/vision capability; do not rely only on filenames, OCR, or workbook-derived UX summaries. The Requirement Analyst also performs its own DR-versus-UX image review during the grill.
6. Require the gap analyst to save the schema described in its agent instructions to `<FUNCTION_KEY>\artifact\gap_report.json`. Do not invent gap evidence or edit its analysis.
7. Render and validate the PDF:

   ```powershell
   python scripts\review_artifacts.py finalize --function-key <FUNCTION_KEY>
   ```

8. Verify `artifact\grill.md`, `artifact\grill.json`, `artifact\gap_report.json`, and `artifact\report.pdf` exist and report their paths. Do not claim completion if PDF validation fails.

## Required output

```text
<FUNCTION_KEY>\
  input\
    dr\                     # fetched page, DR attachments, extracted sheets, and images
    reviewed_testcases.xlsx
    reviewed_testcases.json
    function.json
  artifact\
    grill.md
    grill.json
    gap_report.json
    report.pdf
```

Return the Function Key, grill status, reviewed workbook filename, testcase count, gap count by severity, and artifact paths. Do not reproduce sensitive source contents in chat.
