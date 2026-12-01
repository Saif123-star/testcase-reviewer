# Testcase Gap Review

Compare a reviewed testcase workbook against Confluence design requirements and produce a PDF gap report.

## Workspace setup

For clean-machine setup, prerequisites, and browser/VS Code run steps, see the [Install and Run guide](./docs/INSTALL_AND_RUN.md).

Open [review-testcase-gaps.code-workspace](./review-testcase-gaps.code-workspace) in VS Code.

Install the local Python dependencies:

```powershell
python -m pip install -r requirements.txt
```

Install the requirement-grill workflow's Node dependencies:

```powershell
npm ci
```

Ensure Confluence credentials are configured. Copy `.env.example` to `.env` and set the Confluence values. Keep `.env` local; do not commit credentials. The local Requirement Analyst uses the same `.env` through the requirement-grill workflow's environment loader.

## Repository layout

- `src\testcase_reviewer\` contains the Python implementation.
- `scripts\` contains the Python CLI/fetcher and the Node requirement-grill commands.
- `scripts\lib\` contains reusable Node workflow modules.
- `tests\` contains the Python workflow tests.
- `.github\agents\`, `.github\instructions\`, and `.github\skills\` contain the Copilot agents and requirement-grill guidance.
- `package.json` and `package-lock.json` define the Node requirement-grill workflow.
- `specs\` stores generated requirement-grill artifacts and is ignored by git.
- `run\` stores the browser runner's downloaded DR evidence and is ignored by git.

The local Requirement Analyst in `.github\agents\` uses the `feature:fetch` pipeline to create the digest/grill inputs. The review coordinator also calls `scripts\fetch_confluence.py` to fetch the source package staged for gap analysis. This fetches the URL twice because the workflows consume different output formats. This review flow does not generate or modify testcase workbooks.

## Run from Copilot Chat

1. Select the **Review Testcase Gaps** agent.
2. Put exactly one reviewed testcase `.xlsx` workbook directly in `D:\testcase-reviewer\input\`, then provide the Confluence URL:

   ```text
   URL=https://.../pages/<page-id>/...
   ```

   The workflow stops and asks you to resolve the input if no workbook or more than one `.xlsx` workbook is present. Requirement workbooks downloaded from Confluence are not candidates.

3. The coordinator invokes the local **Requirement Analyst**. Resolve any grill questions it raises. Gap analysis starts only after the grill is agreed and the required DR workbooks are available. For the API workbook, the fetcher recognizes `.xlsx` names such as `API_Data_Map_Details_...`, `API_DataMap_Details_...`, and `API_Details_...`.
4. The **Testcase Gap Analyst** compares the reviewed workbook with the grill and source evidence, including visual inspection of relevant images.

The workflow reads but never changes the reviewed workbook. The agreed grill is copied into the run's `artifact` folder.

## Run from the local browser

Install the browser dependencies and start the runner from the project root:

```powershell
npm ci --prefix .\copilot-html --omit=optional
node .\copilot-html\server.js
```

Open `http://127.0.0.1:3000`. The runner uses a signed-in Copilot CLI with ACP support. Choose **Review Testcase Gaps**, enter the Confluence DR URL, and upload the separate reviewed testcase workbook.

The runner first assesses DR complexity and its UI evidence, then selects the most cost-effective capable model from the models available to the signed-in Copilot account. It displays the selected model and rationale before continuing the requirements review.

1. **Start review** fetches only the DR page and its current image attachments. It does not download the DR's spreadsheets or other documents, and it does not use the standalone workbook-based grill.
2. The **Conflicts and decisions** table shows both sources, their impact, and the decision needed. Enter each answer after its ID in the single text area (`CONFLICT-001: ...`, `DECISION-001: ...`) and select **Submit answers**. The runner requires an answer for every row and resumes the same Copilot session. If no decisions are needed, it continues automatically.
3. If any submitted answer is incomplete, ambiguous, or contradictory, **Clarify remaining decisions** shows only those items. Provide the missing details in the same text area and select **Submit follow-up answers**. The runner keeps previous answers and repeats this step in the same session until all conflicts and decisions are resolved, without refetching the DR or asking for another upload.
4. The runner compares the uploaded testcase workbook with the DR, UI images, and resolved decisions, then validates the findings and renders the PDF. Preview the report inline, open it in a separate tab, or select **Download PDF**. Completed browser PDFs are saved locally in `reports\` with a unique run ID.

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
```

After the Requirement Analyst has fetched and agreed the grill, this command uses the local fetch script to fetch the page and attachments, then stages them with the only `.xlsx` workbook directly under the project `input\` folder. To select a workbook elsewhere or resolve an ambiguous inbox, pass `--reviewed-xlsx <path>` explicitly:

```powershell
Set-Location D:\testcase-reviewer

python scripts\review_artifacts.py fetch-and-stage `
  --function-key <FUNCTION_KEY> `
  --url "<DR_URL>" `
  --grill-md "D:\testcase-reviewer\specs\<FUNCTION_KEY>\grill.md" `
  --grill-json "D:\testcase-reviewer\specs\<FUNCTION_KEY>\grill.json"
```

The command runs this project's `scripts\fetch_confluence.py` with `--download-images --download-attachments`. It uses this project's `.env` credentials and stages the fetched files under `<FUNCTION_KEY>\input\dr\`. A temporary fetch directory is cleaned up automatically after staging. To stage an already-downloaded evidence folder instead, the `stage` subcommand remains available.

The root `.github\`, `scripts\`, and Node package configuration contain the agents, skill, scripts, and guidance needed for the requirement grill. Generated `specs\` remain local; no source specs or credentials were copied from the original project.

After the gap analyst writes `<FUNCTION_KEY>\artifact\gap_report.json`, validate it and create the PDF:

```powershell
python scripts\review_artifacts.py finalize --function-key <FUNCTION_KEY>
```

The PDF generator rejects invalid report shapes, inconsistent gap counts, and mismatched function keys rather than creating a success-shaped report.

## Tests

```powershell
python -m unittest discover -s tests
npm test
npm --prefix .\copilot-html test
```
