# Testcase Gap Review

Compare a reviewed testcase workbook against Confluence design requirements and produce a PDF gap report plus an annotated Excel workbook.

## Workspace setup

For clean-machine setup, prerequisites, and browser/VS Code run steps, see the [Install and Run guide](./docs/INSTALL_AND_RUN.md).

Open [review-testcase-gaps.code-workspace](./review-testcase-gaps.code-workspace) in VS Code.

Install the local Python dependencies:

```powershell
python -m pip install -r requirements.txt
```

Neither supported workflow requires Node.js or npm. The browser workflow uses the standalone Copilot CLI; the VS Code workflow uses Copilot Chat.

Ensure Confluence credentials are configured. Copy `.env.example` to `.env` and set the Confluence values. Keep `.env` local; do not commit credentials. The local Requirement Analyst uses the same `.env` through the requirement-grill workflow's environment loader.

## Repository layout

- `src\testcase_reviewer\` contains the Python implementation.
- `scripts\` contains the Python artifact, Confluence fetch, and requirements workflow entry points.
- `copilot-html\index.html` contains the browser interface. Its JavaScript runs in the browser, not in Node.js.
- `tests\` contains the Python workflow tests.
- `.github\agents\`, `.github\instructions\`, and `.github\skills\` contain the Copilot agents and requirement-grill guidance.
- `specs\` stores generated requirement-grill artifacts and is ignored by git.
- `run\` stores the browser runner's downloaded DR evidence and is ignored by git.

The local Requirement Analyst uses `python scripts\requirements_workflow.py fetch` to create the digest/grill inputs. The review coordinator also calls `scripts\fetch_confluence.py` to fetch the source package staged for gap analysis. This fetches the URL twice because the workflows consume different output formats. Neither workflow modifies the input testcase workbook.

## Run from Copilot Chat

1. Select the **Review Testcase Gaps** agent.
2. Put exactly one reviewed testcase `.xlsx` workbook directly in the project's `input\` folder, then provide the Confluence URL:

   ```text
   URL=https://.../pages/<page-id>/...
   ```

   The workflow stops and asks you to resolve the input if no workbook or more than one `.xlsx` workbook is present. Requirement workbooks downloaded from Confluence are not candidates.

3. The coordinator invokes the local **Requirement Analyst**. Resolve any grill questions it raises. Gap analysis starts only after the grill is agreed and the required DR workbooks are available. For the API workbook, the fetcher recognizes `.xlsx` names such as `API_Data_Map_Details_...`, `API_DataMap_Details_...`, and `API_Details_...`.
4. The **Testcase Gap Analyst** compares the reviewed workbook with the grill and source evidence, including visual inspection of relevant images.

The workflow reads but never changes the reviewed workbook. The agreed grill is copied into the run's `artifact` folder.

## Run from the local browser

With the Python dependencies installed, start the runner from the project root:

```powershell
python -m testcase_reviewer.web
```

Open `http://127.0.0.1:3000`. The runner uses a signed-in Copilot CLI with ACP support. Choose **Review Testcase Gaps**, enter the Confluence DR URL, and upload the separate reviewed testcase workbook.

The runner first assesses DR complexity and its UI evidence, then selects the most cost-effective capable model from the models available to the signed-in Copilot account. It displays the selected model and rationale before continuing the requirements review.

1. **Start review** fetches only the DR page and its current image attachments. It does not download the DR's spreadsheets or other documents, and it does not use the standalone workbook-based grill.
2. The **Conflicts and decisions** table shows both sources, their impact, and the decision needed. Enter each answer after its ID in the single text area (`CONFLICT-001: ...`, `DECISION-001: ...`) and select **Submit answers**. The runner requires an answer for every row and resumes the same Copilot session. If no decisions are needed, it continues automatically.
3. If any submitted answer is incomplete, ambiguous, or contradictory, **Clarify remaining decisions** shows only those items. Provide the missing details in the same text area and select **Submit follow-up answers**. The runner keeps previous answers and repeats this step in the same session until all conflicts and decisions are resolved, without refetching the DR or asking for another upload.
4. The runner compares the uploaded testcase workbook with the DR, UI images, and resolved decisions, then validates the findings and generates both outputs. Preview the PDF inline, open it in a separate tab, preview Excel worksheets in the browser, or download the PDF and `.xlsx` workbook for desktop Excel. The Excel output preserves the input workbook and adds a `Remarks` column to testcase worksheets; recommendations are placed on rows whose testcase IDs are affected by a gap. Completed browser outputs are saved locally in `reports\` with a unique run ID.

Select **Add another review** to enter up to three DR URL and workbook pairs. Each pair runs in its own Copilot session and has its own questions, PDF, and Excel download. Use **Start review** with just one pair for the single-review workflow.

Set `REVIEW_WORKERS=3` before starting the Python browser runner to enable three concurrent Copilot agents.

```powershell
$env:REVIEW_WORKERS = "3"
.\.venv\Scripts\python.exe -m testcase_reviewer.web
```

One session selects the model and resolves DR decisions before the three agents compare testcase coverage. All three agents use the selected model. The results are merged into one PDF and one Excel workbook. Set `REVIEW_WORKERS` to `1` to use the single-agent comparison, which is the default.

After a complete download, `run\<DR-KEY>\` contains `page.md`, `page.json`, `meta.json`, and the downloaded UI images and manifest in `images\`. If no usable DR key is found, the folder is named `DR-<Confluence page ID>`. Reviewing the same DR again replaces its previous download with the latest complete copy. Keep unrelated files elsewhere; the runner refuses to replace a folder containing other files.

**Cancel run** or closing the page stops the run. Saved DR evidence stays in `run\`. The temporary working files and workbook upload are removed when the run ends; the uploaded file is never edited. Any tool permission requests are separate from requirement answers. The other selectable agents follow their own standalone instructions.

## Standalone run folder

```text
<FUNCTION_KEY>\
  input\
    dr\                         # fetched DR evidence package
    reviewed_testcases.xlsx     # selected reviewed workbook
    reviewed_testcases.json     # extracted sheets/rows for agent analysis
    function.json
  artifact\
    grill.md
    grill.json
    gap_report.json
    report.pdf
    reviewed_testcases_with_remarks.xlsx
    workbook_preview.json
```

After the Requirement Analyst has fetched and agreed the grill, this command uses the local fetch script to fetch the page and attachments, then stages them with the only `.xlsx` workbook directly under the project `input\` folder. To select a workbook elsewhere or resolve an ambiguous inbox, pass `--reviewed-xlsx <path>` explicitly:

```powershell
python scripts\review_artifacts.py fetch-and-stage `
  --function-key <FUNCTION_KEY> `
  --url "<DR_URL>" `
  --grill-md "specs\<FUNCTION_KEY>\grill.md" `
  --grill-json "specs\<FUNCTION_KEY>\grill.json"
```

The command runs this project's `scripts\fetch_confluence.py` with `--download-images --download-attachments`. It uses this project's `.env` credentials and stages the fetched files under `<FUNCTION_KEY>\input\dr\`. A temporary fetch directory is cleaned up automatically after staging. To stage an already-downloaded evidence folder instead, the `stage` subcommand remains available.

The bundled agents and skill use these Python commands for the standalone grill:

```powershell
python scripts\requirements_workflow.py fetch --url "<DR_URL>"
python scripts\requirements_workflow.py digest <FUNCTION_KEY> --reconvert
python scripts\requirements_workflow.py grill --help
```

`fetch` already builds the digest. Use `digest --reconvert` only to rebuild it from saved evidence without fetching again. Use `grill` to record evidence-backed comparisons, candidate dispositions, and exact developer answers. Existing Node scripts and package files are legacy references and are not used by either supported workflow.

After the gap analyst writes `<FUNCTION_KEY>\artifact\gap_report.json`, validate it and create the PDF and annotated workbook:

```powershell
python scripts\review_artifacts.py finalize --function-key <FUNCTION_KEY>
```

The finalizer rejects invalid report shapes, inconsistent gap counts, and mismatched function keys rather than creating success-shaped reports. It requires the original workbook at `<FUNCTION_KEY>\input\reviewed_testcases.xlsx` (or an explicit `--reviewed-xlsx <path>`).

## Tests

```powershell
python -m unittest discover -s tests
```
