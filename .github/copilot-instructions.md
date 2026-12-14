# Local Testcase Gap Review

The standalone workflow has two phases: the Requirement Analyst collects DR evidence and agrees the grill; the Review Testcase Gaps coordinator then stages the reviewed workbook, invokes the Testcase Gap Analyst, and finalizes the PDF report.

For `MODE=BROWSER_DR_UI`, use the browser-mode procedure in the Review Testcase Gaps agent instead of the standalone workflow. The runner fetches the DR and referenced images, collects the user's answers, and finalizes the PDF. Do not fetch or read DR workbooks in this mode.

- Use the Requirement Analyst as the entry point; it delegates to UI Baseline Analyst in `MODE=GRILL_ONLY`.
- The requirement-grill agents stop after `grill.json` is agreed. This is a handoff, not completion of a Review Testcase Gaps request.
- For a Review Testcase Gaps request, continue after the grill is agreed by following `.github/agents/review-testcase-gaps.agent.md`.
- Do not create UI/API contracts or implementation artifacts; testcase gap reports and their PDFs are in scope.
- Run workflow scripts from the testcase-reviewer project root using the Python environment where the project was installed.
- Read Confluence credentials from the project root `.env`; never print or persist secrets.
- Preserve source traceability and do not invent requirement decisions.