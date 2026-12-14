# Install and Run Testcase Gap Review on Windows

This guide covers installing and running both project workflows on Windows 10 or
11 using PowerShell:

- **Browser review:** a local web page reviews the Confluence design requirement
  (DR), its UI images, and your reviewed testcase workbook. The browser workflow
  does **not** download DR spreadsheet attachments.
- **VS Code review:** Copilot Chat checks the DR, its UI images, and its three
  required source workbooks before comparing your reviewed testcase workbook.

Neither workflow needs Node.js or npm. The browser workflow also needs the
standalone GitHub Copilot CLI. The VS Code workflow needs VS Code and GitHub
Copilot Chat.

## 1. Prerequisites

- Windows 10 or 11.
- Python 3.10 or later; Python 3.12 is recommended.
- Access to this project folder, obtained from your organization or Git.
- A Confluence account and API token with permission to read the target DR and
  its attachments.
- **Browser workflow:** the standalone GitHub Copilot CLI, installed and signed
  in with an account that can use Copilot.
- **VS Code workflow:** VS Code with GitHub Copilot Chat enabled.
- Microsoft Excel is optional. The project creates a real `.xlsx` file; Excel
  is only needed if you want to open the downloaded workbook in the desktop app.

Install Python from [python.org](https://www.python.org/downloads/windows/) or
from an approved Windows package source. If you have Winget, for example:

```powershell
winget install --exact --id Python.Python.3.12
```

Install the standalone Copilot CLI from the
[official guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli).
With Winget, for example:

```powershell
winget install --exact --id GitHub.Copilot
```

Open a **new PowerShell window** after installation so that the updated `PATH`
is available. Confirm that Python is installed. If `python` is not recognized,
try the Windows Python launcher, `py`:

```powershell
python --version
py --version
```

For browser review, verify and sign in to Copilot CLI:

```powershell
copilot --version
copilot
```

In the Copilot CLI prompt, complete `/login`, then exit the CLI. Keep
`copilot.exe` available on `PATH` in the PowerShell window that starts the
browser server.

## 2. Open the project folder

Open PowerShell and change to the project root (the folder containing
`pyproject.toml`, `requirements.txt`, and `copilot-html`):

```powershell
Set-Location 'D:\testcase-reviewer'
```

If the project is in another location, substitute that folder's path.

If you are obtaining the project for the first time, clone it from your
organization's Git hosting or follow your organization's instructions for
copying it. Keep the `.github` folder, `scripts` folder, `src` folder,
`copilot-html` folder, and Python dependency files. Do not copy a Python
virtual environment, `node_modules`, or generated output from another
computer.

## 3. Configure Confluence credentials

Create a root-level `.env` file from the example. Run this only if `.env` does
not already exist, to avoid overwriting existing credentials:

```powershell
if (-not (Test-Path .env)) {
    Copy-Item .env.example .env
}
```

Open `.env` in a text editor and set the values:

```dotenv
CONFLUENCE_BASE_URL=https://your-domain.atlassian.net/wiki
CONFLUENCE_EMAIL=you@example.com
CONFLUENCE_API_TOKEN=your-token
```

Use your Atlassian site address, account email, and API token. Keep the `.env`
file private: it contains credentials, is excluded from Git, and must not be
committed or pasted into Copilot Chat.

For a Confluence site that uses a private certificate authority, you can also
set `CONFLUENCE_CA_BUNDLE` to the path of its trusted certificate bundle. Do not
disable TLS verification to work around certificate errors.

## 4. Create the Python environment and install dependencies

Run these commands from the project root. The following creates a Python 3.12
environment with the Windows Python launcher:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m pip check
```

If `py -3.12` is unavailable but `python --version` reports Python 3.10 or
later, replace the first command with:

```powershell
python -m venv .venv
```

The project installs into `.venv`, a local virtual environment that is ignored
by Git. Using its `python.exe` directly also avoids PowerShell activation-policy
problems. You can optionally activate it for shorter commands in this PowerShell
window:

```powershell
.\.venv\Scripts\Activate.ps1
```

If activation is blocked by your organization's PowerShell policy, do not
change the machine-wide policy. Run commands with
`.\.venv\Scripts\python.exe` instead.

## 5. Start and use the browser review

From the project root, start the local server with the virtual-environment
Python:

```powershell
.\.venv\Scripts\python.exe -m testcase_reviewer.web
```

Keep that PowerShell window open while using the app. In a browser, open
[http://127.0.0.1:3000](http://127.0.0.1:3000).

1. Select **Review Testcase Gaps**.
2. Enter the HTTPS Confluence DR page URL and upload the separate, reviewed
   testcase `.xlsx` file. The upload limit is 10 MiB.
3. Review the conflicts and decisions. Answer every listed item in the text
   area and select **Submit answers**. If the agent needs clarification, answer
   only the remaining questions and resubmit. The review does not continue
   until the conflicts and decisions are resolved.
4. Preview the generated PDF and workbook in the page, or download them. The
   downloaded workbook is an `.xlsx` file with recommendations in a `Remarks`
   column for affected testcase rows.

The browser workflow fetches the DR content and referenced UI images only. It
does not download the DR's spreadsheets or other attachments. The uploaded
workbook is staged temporarily, is not modified, and is removed when the run
ends. Completed PDF and Excel files are stored under the project's `reports`
folder; the downloaded DR page and UI images are stored under `run\<DR-KEY>`.
The app runs locally and is not intended to be exposed as a network service.

Stop the server by returning to its PowerShell window and pressing **Ctrl+C**.

Select **Add another review** to enter up to three DR URL and workbook pairs. Each pair runs in its own Copilot session and has its own questions, PDF, and Excel download. Use **Start review** with just one pair for the single-review workflow.

### Run the comparison with three agents

Set `REVIEW_WORKERS=3` before starting the Python browser runner to enable three concurrent Copilot agents.

```powershell
$env:REVIEW_WORKERS = "3"
.\.venv\Scripts\python.exe -m testcase_reviewer.web
```

One session selects the model and resolves DR decisions before the three agents compare testcase coverage. All three agents use the selected model. The results are merged into one PDF and one Excel workbook. Set `REVIEW_WORKERS` to `1` to use the single-agent comparison, which is the default.

### Use a different local port

If port 3000 is already in use, stop the server with Ctrl+C, choose another
available port, then restart it:

```powershell
.\.venv\Scripts\python.exe -m testcase_reviewer.web
```

Open `http://127.0.0.1:3000`. The port setting applies only to the current
PowerShell window.

## 6. Run the VS Code Copilot Chat workflow

The standalone workflow is different from the browser workflow: it downloads
the DR's referenced images **and** requires the three source workbooks
`Item_Desc`, `API_Data_Map_Details`, and `DATA_MAP`. It does not replace or
modify the separate reviewed testcase workbook.

1. Open `review-testcase-gaps.code-workspace` from the project folder in VS
   Code.
2. In VS Code, select the project's Python interpreter at
   `.venv\Scripts\python.exe`. If agent commands cannot find the installed
   Python dependencies, close VS Code and reopen the workspace from a PowerShell
   window with the virtual environment activated.
3. In Copilot Chat, select **Review Testcase Gaps** and provide the Confluence
   DR URL. Put exactly one reviewed `.xlsx` workbook directly in the project's
   `input` folder, or provide an explicit path if prompted.
4. Answer the requirement-grill questions using the evidence. The review
   continues to testcase analysis after the grill is agreed and all three
   required DR workbooks are available and extractable.

The local requirement workflow can also be run from PowerShell at the project
root. Replace the placeholder with your actual URL or function key:

```powershell
.\.venv\Scripts\python.exe .\scripts\requirements_workflow.py fetch --url 'https://your-domain.atlassian.net/wiki/spaces/SPACE/pages/123456/Page-title'
```

Fetching builds the digest and pending grill under `specs\<FUNCTION_KEY>`.
Review `raw\digest.md` and the associated evidence before classifying findings
or recording decisions. Use the `grill` subcommand to save the analyst's
evidence-based comparisons and the developer's exact answers. Do not mark the
comparisons checked until you have completed them.

```powershell
# Show available review options. Substitute your actual function key wherever
# the examples below use WCRM010203.
.\.venv\Scripts\python.exe .\scripts\requirements_workflow.py grill --help

# Rebuild the digest from previously fetched evidence without fetching again.
.\.venv\Scripts\python.exe .\scripts\requirements_workflow.py digest WCRM010203 --reconvert
```

Once the grill is agreed, the **Review Testcase Gaps** coordinator stages the
DR and reviewed workbook, then the **Testcase Gap Analyst** writes
`<FUNCTION_KEY>\artifact\gap_report.json`. To finalize or re-finalize the PDF
and annotated workbook from PowerShell:

```powershell
.\.venv\Scripts\python.exe .\scripts\review_artifacts.py finalize --function-key WCRM010203
```

The standalone output is organized under `<FUNCTION_KEY>`:

```text
<FUNCTION_KEY>\
  input\
    dr\                         # DR content, downloaded images and source attachments
    reviewed_testcases.xlsx     # original reviewed workbook, unchanged
    reviewed_testcases.json     # extracted workbook data
  artifact\
    grill.md
    grill.json
    gap_report.json
    report.pdf
    reviewed_testcases_with_remarks.xlsx
    workbook_preview.json
```

## 7. Run tests

Run the Python tests from the project root. They use synthetic evidence and do
not require live Confluence or Copilot credentials:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## 8. Troubleshooting and local files

- **`python` is not recognized:** install Python, open a new PowerShell window,
  or use `py -3.12` to create the virtual environment. Once it exists, use
  `.\.venv\Scripts\python.exe`.
- **`No module named testcase_reviewer` or missing dependencies:** from the
  project root, run
  `.\.venv\Scripts\python.exe -m pip install -r requirements.txt`.
- **PowerShell will not activate `.venv`:** use
  `.\.venv\Scripts\python.exe` directly. Do not change machine-wide execution
  policy.
- **Confluence authentication or fetch fails:** check the site URL, email,
  API token, page permissions, network access, and `.env` values.
- **Copilot CLI is not found or an agent cannot start in browser mode:** verify
  `copilot --version`, finish `/login`, open a new PowerShell window, and
  confirm `copilot.exe` is on `PATH`. Use a CLI release that supports ACP and
  custom agents.
- **The server reports that the port is occupied:** select an unused port using
  `$env:PORT = '3100'`, restart the server, and open the matching
  `http://127.0.0.1:<port>` address.
- **Standalone grill reports missing or unextractable workbooks:** do not
  proceed with a partial grill. Restore or provide the missing DR workbook and
  fetch the evidence again.

Generated `run`, `reports`, and `specs` folders contain local review artifacts
and are excluded from Git. Back them up separately if you need to preserve or
transfer those results. Keep `.env` private and configure credentials
separately on each computer. No Node.js or npm installation is required.
