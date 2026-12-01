# Install and Run Testcase Gap Review

This guide sets up the project on a new Windows, macOS, or Linux machine. It covers the browser runner and the VS Code Copilot Chat workflow.

## 1. Prerequisites

Install these on the machine that will run the project:

- Git, if cloning the source repository.
- Python 3.10 or later and pip.
- Node.js 22.19 or later, with npm.
- GitHub Copilot CLI, installed and signed in with an account that can use Copilot. The browser runner communicates with the CLI using ACP.
- A Confluence account and API token with permission to read the target DR page and its referenced images.
- VS Code with GitHub Copilot Chat, if using the chat workflow.

Install Copilot CLI using the [official installation guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). For example:

```powershell
winget install GitHub.Copilot
```

Or with npm:

```sh
npm install -g @github/copilot
```

Start `copilot` once and follow its `/login` instructions. Confirm the commands are available:

```text
python --version
node --version
npm --version
copilot --version
```

The project starts Python using the `python` command. Ensure it resolves to Python 3.10 or later in the terminal used to start the runner.

## 2. Get the project files

Clone the repository from your organization's Git hosting, or copy the complete project folder to the new machine. Keep the lock files and the `.github\agents\` files; the browser runner and chat workflows use them.

Open a terminal in the project root (the folder containing `package.json`, `requirements.txt`, and `copilot-html\`):

```powershell
Set-Location <path-to-project>
```

```sh
cd <path-to-project>
```

Do not copy `node_modules`, Python virtual environments, or generated output from another machine. They are local and are recreated in the following steps.

## 3. Configure Confluence access

Create a root-level `.env` from the example. PowerShell:

```powershell
Copy-Item .env.example .env
```

macOS/Linux:

```sh
cp .env.example .env
```

Edit `.env` and set:

```dotenv
CONFLUENCE_BASE_URL=https://your-domain.atlassian.net/wiki
CONFLUENCE_EMAIL=you@example.com
CONFLUENCE_API_TOKEN=your-token
```

Keep `.env` private and out of source control. For Confluence installations using a private certificate authority, set `CONFLUENCE_CA_BUNDLE` to the certificate bundle path. Do not disable TLS verification as a workaround.

## 4. Install Python dependencies

Create and activate a virtual environment from the project root.

PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

macOS/Linux:

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

If PowerShell prevents virtual-environment activation, follow your organization's PowerShell policy or run the commands using an approved shell. Keep the virtual environment active when running the project so `python` resolves to the installed environment.

## 5. Install Node dependencies

The browser runner has its own dependencies:

```powershell
npm ci --prefix .\copilot-html --omit=optional
```

```sh
npm ci --prefix ./copilot-html --omit=optional
```

If you also plan to run the requirement-grill workflow from VS Code or run the root Node tests, install the root package dependencies:

```powershell
npm ci
```

```sh
npm ci
```

## 6. Run the browser review

From the project root, with the Python virtual environment active and Copilot CLI signed in:

```powershell
node .\copilot-html\server.js
```

```sh
node ./copilot-html/server.js
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). To use another port, set `PORT` before starting the server; it still binds to the local machine only.

1. Select **Review Testcase Gaps**.
2. Enter an HTTPS Confluence DR URL and upload the separate, reviewed `.xlsx` testcase workbook (maximum 10 MiB).
3. Answer the listed conflicts and decisions. If an answer leaves something unclear, the runner will ask follow-up questions until the decisions are resolved.
4. Preview or download the generated PDF.

The browser workflow fetches the DR page and referenced UI images only. It does not download the DR's spreadsheets or other documents. The latest fetched evidence is stored under `run\<DR-KEY>\` (or `run\DR-<page-ID>\` when no key can be identified). The temporary workbook upload is removed when the run ends; reports are saved under `reports\`.

The runner is intentionally bound to loopback (`127.0.0.1`). Use it locally; it is not configured as a network-facing or multi-user web service.

Stop the server with Ctrl+C in the terminal where it is running.

## 7. Run the VS Code Copilot Chat workflow

This is the standalone workflow; unlike browser mode, it fetches the DR workbooks as well as images.

1. Open `review-testcase-gaps.code-workspace` in VS Code.
2. In Copilot Chat, select **Review Testcase Gaps**.
3. Provide the Confluence URL and the reviewed testcase workbook. If using the project inbox, put exactly one reviewed `.xlsx` workbook in `input\`.
4. Follow the agent's requirement-grill questions. The coverage analysis starts after the requirements grill is agreed and its required source workbooks are available.

Keep the uploaded reviewed workbook separate from Confluence's requirement workbooks.

## 8. Verify the setup (optional)

Run the test suites from the project root with the Python virtual environment active and the required Node dependencies installed:

```powershell
python -m unittest discover -s tests
npm test
npm --prefix .\copilot-html test
```

```sh
python -m unittest discover -s tests
npm test
npm --prefix ./copilot-html test
```

## 9. Machine-specific files and troubleshooting

- `run\`, `reports\`, and `specs\` are generated local data and are ignored by Git. Back up or transfer them separately only when you need those artifacts.
- `.env` contains credentials; configure it separately on each machine and never commit or share it.
- If fetching fails, check the Confluence URL, token permissions, network access, and required `.env` values.
- If the app says Copilot CLI is unavailable or cannot start an agent, verify `copilot --version`, complete CLI sign-in, and use a CLI version that supports ACP and custom agents.
- If Python packages are missing, confirm the virtual environment is active and rerun `python -m pip install -r requirements.txt`.
- If the local port is occupied, set `PORT` to an available port and open that port's loopback URL.
