# Requirement Grill Policy

- Treat the fetched DR page, required workbooks, and UX images as evidence; do not invent requirements or answers.
- Preserve disagreements as conflicts and unknown material behavior as questions.
- Persist every digest candidate disposition through `python scripts/requirements_workflow.py grill`.
- Do not mark the grill agreed until required comparisons are checked and every blocking conflict or decision has the user's answer.
- In `MODE=GRILL_ONLY`, stop after the agreed `grill.json` and rendered `grill.md`. Do not create UI/API contracts, component maps, tests, or application code.
- Keep source artifacts under `specs/<FUNCTION_KEY>/`; never modify the original Confluence page or the reviewed testcase workbook.
