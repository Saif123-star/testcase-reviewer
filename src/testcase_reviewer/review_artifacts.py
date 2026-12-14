#!/usr/bin/env python3
"""Stage reviewed testcase workbooks and render agent-produced gap reports."""

from __future__ import annotations

import argparse
from copy import copy
import json
import re
import shutil
import sys
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

FUNCTION_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
GAP_SEVERITIES = {"Critical", "High", "Medium", "Low", "Info"}
COVERAGE_STATUSES = {"covered", "partial", "missing", "not_testable"}
REMARKS_WORKBOOK_NAME = "reviewed_testcases_with_remarks.xlsx"
WORKBOOK_PREVIEW_NAME = "workbook_preview.json"
PROJECT_ROOT = Path(__file__).resolve().parents[2]


def require_openpyxl():
    try:
        from openpyxl import load_workbook
    except ImportError as exc:
        raise SystemExit("openpyxl is required. Install with: pip install -r requirements.txt") from exc
    return load_workbook


def cell_to_json(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


def parse_workbook(path: Path) -> dict[str, Any]:
    if path.suffix.lower() != ".xlsx" or not path.is_file():
        raise ValueError(f"Reviewed testcase workbook must be an existing .xlsx file: {path}")

    load_workbook = require_openpyxl()
    workbook = load_workbook(path, read_only=True, data_only=True)
    sheets: dict[str, dict[str, Any]] = {}
    testcase_count = 0
    testcase_ids: list[str] = []

    try:
        for worksheet in workbook.worksheets:
            values = list(worksheet.iter_rows(values_only=True))
            header_row_index = next(
                (index for index, row in enumerate(values) if any(value is not None for value in row)),
                None,
            )
            if header_row_index is None:
                sheets[worksheet.title] = {"headers": [], "rows": []}
                continue

            headers = [
                str(value).strip() if value is not None else f"Column {index + 1}"
                for index, value in enumerate(values[header_row_index])
            ]
            headers = [header or f"Column {index + 1}" for index, header in enumerate(headers)]
            seen_headers: dict[str, int] = {}
            for index, header in enumerate(headers):
                seen_headers[header] = seen_headers.get(header, 0) + 1
                if seen_headers[header] > 1:
                    headers[index] = f"{header} [{seen_headers[header]}]"
            records: list[dict[str, Any]] = []
            testcase_id_column = next(
                (
                    index
                    for index, header in enumerate(headers)
                    if re.sub(r"[^a-z]", "", header.lower()) in {"testcaseid", "testtraceabilityid"}
                ),
                None,
            )

            for row in values[header_row_index + 1 :]:
                if not any(value is not None for value in row):
                    continue
                record = {
                    headers[index]: cell_to_json(row[index] if index < len(row) else None)
                    for index in range(len(headers))
                }
                records.append(record)
                if testcase_id_column is not None:
                    case_id = row[testcase_id_column] if testcase_id_column < len(row) else None
                    if case_id is not None and str(case_id).strip():
                        testcase_count += 1
                        testcase_ids.append(str(case_id).strip())

            sheets[worksheet.title] = {"headers": headers, "rows": records}
    finally:
        workbook.close()

    return {
        "source_file": path.name,
        "testcase_count": testcase_count,
        "testcase_ids": testcase_ids,
        "sheets": sheets,
    }


def safe_function_key(value: str) -> str:
    if not FUNCTION_KEY_RE.fullmatch(value):
        raise ValueError("Function Key may contain only letters, numbers, underscores, and hyphens.")
    return value


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def resolve_reviewed_workbook(workspace_root: Path, reviewed_xlsx: Path | None) -> Path:
    if reviewed_xlsx is not None:
        return reviewed_xlsx.resolve()

    inbox = workspace_root.resolve() / "input"
    candidates = sorted(
        path for path in inbox.iterdir()
        if path.is_file() and path.suffix.lower() == ".xlsx"
    ) if inbox.is_dir() else []
    if not candidates:
        raise FileNotFoundError(
            f"No reviewed testcase .xlsx found in input folder: {inbox}. "
            "Place exactly one reviewed workbook there or pass --reviewed-xlsx."
        )
    if len(candidates) > 1:
        names = ", ".join(path.name for path in candidates)
        raise ValueError(
            f"Multiple .xlsx files found in input folder: {inbox} ({names}). "
            "Pass --reviewed-xlsx to select the reviewed testcase workbook."
        )
    return candidates[0].resolve()


def stage_inputs(
    *,
    workspace_root: Path,
    function_key: str,
    raw_dir: Path,
    grill_md: Path,
    grill_json: Path,
    reviewed_xlsx: Path | None = None,
    overwrite: bool = False,
) -> Path:
    key = safe_function_key(function_key)
    workspace_root = workspace_root.resolve()
    reviewed_xlsx = resolve_reviewed_workbook(workspace_root, reviewed_xlsx)
    raw_dir = raw_dir.resolve()
    grill_md = grill_md.resolve()
    grill_json = grill_json.resolve()
    reviewed_xlsx = reviewed_xlsx.resolve()

    if not raw_dir.is_dir():
        raise FileNotFoundError(f"Fetched DR evidence folder not found: {raw_dir}")
    if not grill_md.is_file():
        raise FileNotFoundError(f"Requirement grill markdown not found: {grill_md}")
    if not grill_json.is_file():
        raise FileNotFoundError(f"Requirement grill JSON not found: {grill_json}")
    if not reviewed_xlsx.is_file() or reviewed_xlsx.suffix.lower() != ".xlsx":
        raise ValueError(f"Reviewed testcase workbook must be an existing .xlsx file: {reviewed_xlsx}")
    try:
        grill = json.loads(grill_json.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid requirement grill JSON: {grill_json}") from exc
    if not isinstance(grill, dict) or grill.get("status") != "agreed":
        raise ValueError("Requirement grill must have status 'agreed' before staging.")

    workbook_data = parse_workbook(reviewed_xlsx)
    run_dir = workspace_root.resolve() / key
    input_dir = run_dir / "input"
    dr_dir = input_dir / "dr"
    artifact_dir = run_dir / "artifact"
    managed_paths = (
        dr_dir,
        input_dir / "reviewed_testcases.xlsx",
        input_dir / "reviewed_testcases.json",
        input_dir / "function.json",
        artifact_dir / "grill.md",
        artifact_dir / "grill.json",
        artifact_dir / "gap_report.json",
        artifact_dir / "report.pdf",
        artifact_dir / REMARKS_WORKBOOK_NAME,
        artifact_dir / WORKBOOK_PREVIEW_NAME,
    )
    existing = [path for path in managed_paths if path.exists()]
    if existing and not overwrite:
        listing = "\n".join(f"  - {path}" for path in existing)
        raise FileExistsError(
            "Run inputs already exist; use --overwrite to refresh only the managed paths:\n" + listing
        )

    input_dir.mkdir(parents=True, exist_ok=True)
    artifact_dir.mkdir(parents=True, exist_ok=True)
    if overwrite and dr_dir.exists():
        shutil.rmtree(dr_dir)
    if overwrite:
        for stale_report in (
            artifact_dir / "gap_report.json",
            artifact_dir / "report.pdf",
            artifact_dir / REMARKS_WORKBOOK_NAME,
            artifact_dir / WORKBOOK_PREVIEW_NAME,
        ):
            if stale_report.is_file():
                stale_report.unlink()
    shutil.copytree(raw_dir, dr_dir, dirs_exist_ok=True)
    staged_workbook = input_dir / "reviewed_testcases.xlsx"
    if reviewed_xlsx != staged_workbook.resolve():
        shutil.copy2(reviewed_xlsx, staged_workbook)
    write_json(input_dir / "reviewed_testcases.json", workbook_data)
    shutil.copy2(grill_md, artifact_dir / "grill.md")
    shutil.copy2(grill_json, artifact_dir / "grill.json")

    metadata = {
        "function_key": key,
        "reviewed_workbook": "reviewed_testcases.xlsx",
        "source_evidence_directory": "dr",
        "staged_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    meta_path = raw_dir / "meta.json"
    if meta_path.is_file():
        try:
            source_meta = json.loads(meta_path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid source metadata JSON: {meta_path}") from exc
        metadata["dr_title"] = source_meta.get("title") or source_meta.get("page_title")
        metadata["source_url"] = source_meta.get("source_url") or source_meta.get("url")
    write_json(input_dir / "function.json", metadata)
    return run_dir


def fetch_and_stage_inputs(
    *,
    workspace_root: Path,
    function_key: str,
    url: str,
    grill_md: Path,
    grill_json: Path,
    reviewed_xlsx: Path | None = None,
    fetch_script: Path,
    fetch_project_root: Path,
    overwrite: bool = False,
) -> Path:
    reviewed_xlsx = resolve_reviewed_workbook(workspace_root, reviewed_xlsx)
    fetch_script = fetch_script.resolve()
    fetch_project_root = fetch_project_root.resolve()
    if not fetch_script.is_file():
        raise FileNotFoundError(f"Confluence fetch script not found: {fetch_script}")
    if not fetch_project_root.is_dir():
        raise FileNotFoundError(f"Confluence fetch working directory not found: {fetch_project_root}")
    if not url.strip():
        raise ValueError("Confluence URL must not be empty.")

    with tempfile.TemporaryDirectory(prefix=f"confluence-{function_key}-") as temp_dir:
        command = [
            sys.executable,
            str(fetch_script),
            url.strip(),
            "--out",
            temp_dir,
            "--download-images",
            "--download-attachments",
        ]
        result = subprocess.run(command, cwd=fetch_project_root, check=False)
        if result.returncode != 0:
            raise RuntimeError(
                f"Confluence fetch script failed with exit code {result.returncode}."
            )
        return stage_inputs(
            workspace_root=workspace_root,
            function_key=function_key,
            raw_dir=Path(temp_dir),
            grill_md=grill_md,
            grill_json=grill_json,
            reviewed_xlsx=reviewed_xlsx,
            overwrite=overwrite,
        )


def report_text(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Report field '{label}' must be a non-empty string.")
    return value.strip()


def validate_report(
    payload: Any,
    expected_key: str,
    testcase_count: int,
    testcase_ids: set[str],
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Gap report must be a JSON object.")
    if payload.get("function_key") != expected_key:
        raise ValueError(f"Gap report function_key must equal {expected_key!r}.")
    report_text(payload.get("dr_title"), "dr_title")
    report_text(payload.get("overall_assessment"), "overall_assessment")

    summary = payload.get("summary")
    if not isinstance(summary, dict):
        raise ValueError("Gap report summary must be an object.")
    for field in ("requirements_reviewed", "requirements_covered", "gap_count"):
        if not isinstance(summary.get(field), int) or isinstance(summary.get(field), bool) or summary[field] < 0:
            raise ValueError(f"summary.{field} must be a non-negative integer.")

    gaps = payload.get("gaps")
    if not isinstance(gaps, list):
        raise ValueError("Gap report gaps must be a list.")
    if summary["gap_count"] != len(gaps):
        raise ValueError("summary.gap_count must match the number of gap records.")
    for index, gap in enumerate(gaps, start=1):
        if not isinstance(gap, dict):
            raise ValueError(f"Gap record {index} must be an object.")
        for field in (
            "id",
            "category",
            "description",
            "requirement_evidence",
            "testcase_evidence",
            "recommendation",
        ):
            report_text(gap.get(field), f"gaps[{index - 1}].{field}")
        if gap.get("severity") not in GAP_SEVERITIES:
            raise ValueError(
                f"gaps[{index - 1}].severity must be one of {', '.join(sorted(GAP_SEVERITIES))}."
            )
        case_ids = gap.get("affected_testcase_ids")
        if not isinstance(case_ids, list) or any(not isinstance(item, str) for item in case_ids):
            raise ValueError(f"gaps[{index - 1}].affected_testcase_ids must be a list of strings.")

    coverage = payload.get("coverage")
    if not isinstance(coverage, list):
        raise ValueError("Gap report coverage must be a list.")
    for index, item in enumerate(coverage, start=1):
        if not isinstance(item, dict):
            raise ValueError(f"Coverage record {index} must be an object.")
        for field in ("requirement", "source"):
            report_text(item.get(field), f"coverage[{index - 1}].{field}")
        if item.get("status") not in COVERAGE_STATUSES:
            raise ValueError(
                f"coverage[{index - 1}].status must be one of {', '.join(sorted(COVERAGE_STATUSES))}."
            )
        case_ids = item.get("testcase_ids")
        if not isinstance(case_ids, list) or any(not isinstance(case_id, str) for case_id in case_ids):
            raise ValueError(f"coverage[{index - 1}].testcase_ids must be a list of strings.")
        unknown_ids = set(case_ids) - testcase_ids
        if unknown_ids:
            raise ValueError(
                f"coverage[{index - 1}] references testcase IDs absent from the workbook: "
                + ", ".join(sorted(unknown_ids))
            )

    summary["requirements_reviewed"] = len(coverage)
    summary["requirements_covered"] = sum(item["status"] == "covered" for item in coverage)

    for index, gap in enumerate(gaps, start=1):
        unknown_ids = set(gap["affected_testcase_ids"]) - testcase_ids
        if unknown_ids:
            raise ValueError(
                f"gaps[{index - 1}] references testcase IDs absent from the workbook: "
                + ", ".join(sorted(unknown_ids))
            )

    summary["testcase_count"] = testcase_count
    return payload


def paragraph_text(value: str) -> str:
    return escape(value).replace("\n", "<br/>")


def render_pdf(payload: dict[str, Any], output_path: Path) -> None:
    try:
        from reportlab.lib import colors
        from reportlab.lib.enums import TA_CENTER
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.units import mm
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.platypus import (
            PageBreak,
            Paragraph,
            SimpleDocTemplate,
            Spacer,
            Table,
            TableStyle,
        )
    except ImportError as exc:
        raise SystemExit("reportlab is required. Install with: pip install -r requirements.txt") from exc

    styles = getSampleStyleSheet()
    font_regular = "Helvetica"
    font_bold = "Helvetica-Bold"
    windows_font_dir = Path("C:/Windows/Fonts")
    regular_font_path = windows_font_dir / "tahoma.ttf"
    bold_font_path = windows_font_dir / "tahomabd.ttf"
    if regular_font_path.is_file() and bold_font_path.is_file():
        font_regular = "ReviewTahoma"
        font_bold = "ReviewTahoma-Bold"
        pdfmetrics.registerFont(TTFont(font_regular, str(regular_font_path)))
        pdfmetrics.registerFont(TTFont(font_bold, str(bold_font_path)))
        pdfmetrics.registerFontFamily(
            font_regular,
            normal=font_regular,
            bold=font_bold,
            italic=font_regular,
            boldItalic=font_bold,
        )
    for style_name in ("Normal", "BodyText"):
        styles[style_name].fontName = font_regular
    for style_name in ("Title", "Heading1", "Heading2", "Heading3"):
        styles[style_name].fontName = font_bold
    styles.add(ParagraphStyle(name="ReportTitle", parent=styles["Title"], alignment=TA_CENTER, spaceAfter=8))
    styles.add(ParagraphStyle(name="SmallBody", parent=styles["BodyText"], fontSize=8, leading=10))
    styles.add(ParagraphStyle(name="GapHeading", parent=styles["Heading2"], spaceBefore=10, spaceAfter=5))
    output_path.parent.mkdir(parents=True, exist_ok=True)

    def footer(canvas, document) -> None:
        canvas.saveState()
        canvas.setFont(font_regular, 8)
        canvas.setFillColor(colors.grey)
        canvas.drawString(18 * mm, 12 * mm, f"{payload['function_key']} | Testcase coverage gap report")
        canvas.drawRightString(A4[0] - 18 * mm, 12 * mm, f"Page {document.page}")
        canvas.restoreState()

    document = SimpleDocTemplate(
        str(output_path),
        pagesize=A4,
        rightMargin=18 * mm,
        leftMargin=18 * mm,
        topMargin=18 * mm,
        bottomMargin=20 * mm,
        title=f"Testcase Gap Report - {payload['function_key']}",
        author="Testcase Gap Review",
    )
    story = [
        Paragraph("Testcase Coverage Gap Report", styles["ReportTitle"]),
        Paragraph(paragraph_text(payload["dr_title"]), styles["Heading2"]),
        Paragraph(f"Function Key: {paragraph_text(payload['function_key'])}", styles["BodyText"]),
        Spacer(1, 5 * mm),
        Paragraph("Assessment", styles["Heading2"]),
        Paragraph(paragraph_text(payload["overall_assessment"]), styles["BodyText"]),
        Spacer(1, 4 * mm),
    ]

    summary = payload["summary"]
    summary_rows = [
        ["Reviewed testcases", str(summary["testcase_count"])],
        ["Requirements reviewed", str(summary["requirements_reviewed"])],
        ["Requirements covered", str(summary["requirements_covered"])],
        ["Identified gaps", str(summary["gap_count"])],
    ]
    summary_table = Table(summary_rows, colWidths=[62 * mm, 36 * mm], hAlign="LEFT")
    summary_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#E8F0F7")),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#B7C5D3")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.extend([summary_table, Spacer(1, 5 * mm), Paragraph("Requirement Coverage", styles["Heading2"])])

    coverage_rows = [["Requirement", "Status", "Testcase IDs", "Source"]]
    for item in payload["coverage"]:
        coverage_rows.append(
            [
                Paragraph(paragraph_text(item["requirement"]), styles["SmallBody"]),
                Paragraph(paragraph_text(item["status"]), styles["SmallBody"]),
                Paragraph(paragraph_text(", ".join(item["testcase_ids"]) or "None"), styles["SmallBody"]),
                Paragraph(paragraph_text(item["source"]), styles["SmallBody"]),
            ]
        )
    coverage_table = Table(
        coverage_rows,
        colWidths=[58 * mm, 24 * mm, 36 * mm, 48 * mm],
        repeatRows=1,
        hAlign="LEFT",
    )
    coverage_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#D9EAF7")),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#B7C5D3")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(coverage_table)

    if payload["gaps"]:
        story.extend([PageBreak(), Paragraph("Identified Gaps", styles["Heading1"])])
        for gap in payload["gaps"]:
            story.append(
                Paragraph(
                    f"{paragraph_text(gap['id'])} - {paragraph_text(gap['severity'])} "
                    f"- {paragraph_text(gap['category'])}",
                    styles["GapHeading"],
                )
            )
            details = [
                ("Gap", gap["description"]),
                ("Requirement evidence", gap["requirement_evidence"]),
                ("Testcase evidence", gap["testcase_evidence"]),
                ("Affected testcase IDs", ", ".join(gap["affected_testcase_ids"]) or "None"),
                ("Recommendation", gap["recommendation"]),
            ]
            rows = [
                [
                    Paragraph(f"<b>{paragraph_text(label)}</b>", styles["SmallBody"]),
                    Paragraph(paragraph_text(value), styles["SmallBody"]),
                ]
                for label, value in details
            ]
            table = Table(rows, colWidths=[38 * mm, 128 * mm], hAlign="LEFT")
            table.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#F3F6F8")),
                        ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#C4CDD5")),
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("LEFTPADDING", (0, 0), (-1, -1), 5),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                        ("TOPPADDING", (0, 0), (-1, -1), 4),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                    ]
                )
            )
            story.extend([table, Spacer(1, 3 * mm)])
    else:
        story.extend([Spacer(1, 5 * mm), Paragraph("No testcase coverage gaps were identified.", styles["BodyText"])])

    document.build(story, onFirstPage=footer, onLaterPages=footer)


def create_remarks_workbook(
    reviewed_xlsx: Path,
    payload: dict[str, Any],
    output_path: Path,
) -> Path:
    if not reviewed_xlsx.is_file() or reviewed_xlsx.suffix.lower() != ".xlsx":
        raise ValueError(f"Reviewed testcase workbook must be an existing .xlsx file: {reviewed_xlsx}")

    recommendations: dict[str, list[str]] = {}
    for gap in payload["gaps"]:
        recommendation = gap["recommendation"]
        for case_id in gap["affected_testcase_ids"]:
            case_recommendations = recommendations.setdefault(case_id.strip(), [])
            if recommendation not in case_recommendations:
                case_recommendations.append(recommendation)

    load_workbook = require_openpyxl()
    from openpyxl.styles import Alignment
    from openpyxl.utils import get_column_letter

    workbook = load_workbook(reviewed_xlsx)
    annotated_sheets = 0
    try:
        for worksheet in workbook.worksheets:
            header_row = None
            headers: tuple[Any, ...] = ()
            for row_number, values in enumerate(worksheet.iter_rows(values_only=True), start=1):
                if any(value is not None for value in values):
                    header_row = row_number
                    headers = values
                    break
            if header_row is None:
                continue

            testcase_id_column = next(
                (
                    column
                    for column, value in enumerate(headers, start=1)
                    if re.sub(r"[^a-z]", "", str(value).strip().lower())
                    in {"testcaseid", "testtraceabilityid"}
                ),
                None,
            )
            if testcase_id_column is None:
                continue

            remarks_column = worksheet.max_column + 1
            header = worksheet.cell(header_row, remarks_column)
            source_header = worksheet.cell(header_row, remarks_column - 1) if remarks_column > 1 else None
            if source_header is not None and source_header.has_style:
                header._style = copy(source_header._style)
            header.value = "Remarks"

            for row_number in range(header_row + 1, worksheet.max_row + 1):
                testcase_id = worksheet.cell(row_number, testcase_id_column).value
                remark = ""
                if testcase_id is not None:
                    case_recommendations = recommendations.get(str(testcase_id).strip(), [])
                    remark = "\n".join(case_recommendations)

                cell = worksheet.cell(row_number, remarks_column)
                source_cell = worksheet.cell(row_number, remarks_column - 1) if remarks_column > 1 else None
                if source_cell is not None and source_cell.has_style:
                    cell._style = copy(source_cell._style)
                cell.value = remark
                alignment = copy(cell.alignment)
                alignment.wrap_text = True
                alignment.vertical = "top"
                cell.alignment = alignment

            worksheet.column_dimensions[get_column_letter(remarks_column)].width = 48
            annotated_sheets += 1

        if not annotated_sheets:
            raise ValueError(
                "The reviewed workbook has no worksheet with a recognized Test Case ID or "
                "Test Traceability Id column; cannot add testcase recommendations."
            )

        output_path.parent.mkdir(parents=True, exist_ok=True)
        workbook.save(output_path)
    finally:
        workbook.close()
    return output_path


def finalize_report(
    workspace_root: Path,
    function_key: str,
    reviewed_xlsx: Path | None = None,
) -> Path:
    key = safe_function_key(function_key)
    run_dir = workspace_root.resolve() / key
    input_path = run_dir / "input" / "reviewed_testcases.json"
    workbook_path = reviewed_xlsx or run_dir / "input" / "reviewed_testcases.xlsx"
    report_path = run_dir / "artifact" / "gap_report.json"
    if not input_path.is_file():
        raise FileNotFoundError(f"Staged testcase data not found: {input_path}")
    if not report_path.is_file():
        raise FileNotFoundError(f"Agent gap report JSON not found: {report_path}")

    try:
        workbook_data = json.loads(input_path.read_text(encoding="utf-8"))
        payload = json.loads(report_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON input: {exc}") from exc
    if (
        not isinstance(workbook_data, dict)
        or not isinstance(workbook_data.get("testcase_count"), int)
        or not isinstance(workbook_data.get("testcase_ids"), list)
    ):
        raise ValueError(f"Invalid staged workbook data: {input_path}")

    payload = validate_report(
        payload,
        key,
        workbook_data["testcase_count"],
        set(workbook_data["testcase_ids"]),
    )
    if not workbook_path.is_file():
        raise FileNotFoundError(f"Reviewed testcase workbook not found: {workbook_path}")
    pdf_path = run_dir / "artifact" / "report.pdf"
    render_pdf(payload, pdf_path)
    if not pdf_path.is_file() or pdf_path.stat().st_size < 5 or not pdf_path.read_bytes().startswith(b"%PDF-"):
        raise RuntimeError(f"PDF generation did not produce a valid PDF: {pdf_path}")
    workbook_output_path = create_remarks_workbook(
        workbook_path,
        payload,
        run_dir / "artifact" / REMARKS_WORKBOOK_NAME,
    )
    write_json(run_dir / "artifact" / WORKBOOK_PREVIEW_NAME, parse_workbook(workbook_output_path))
    write_json(report_path, payload)
    return pdf_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    stage = subparsers.add_parser("stage", help="Copy fetched DR evidence and reviewed workbook into the run folder.")
    stage.add_argument("--function-key", required=True)
    stage.add_argument("--raw-dir", required=True, type=Path)
    stage.add_argument("--grill-md", required=True, type=Path)
    stage.add_argument("--grill-json", required=True, type=Path)
    stage.add_argument(
        "--reviewed-xlsx",
        type=Path,
        help="Reviewed workbook; defaults to the only .xlsx file in <workspace-root>\\input.",
    )
    stage.add_argument("--workspace-root", type=Path, default=PROJECT_ROOT)
    stage.add_argument("--overwrite", action="store_true")

    fetch = subparsers.add_parser(
        "fetch-and-stage",
        help="Fetch the Confluence page with the local fetch script, then stage all review inputs.",
    )
    fetch.add_argument("--function-key", required=True)
    fetch.add_argument("--url", required=True)
    fetch.add_argument("--grill-md", required=True, type=Path)
    fetch.add_argument("--grill-json", required=True, type=Path)
    fetch.add_argument(
        "--reviewed-xlsx",
        type=Path,
        help="Reviewed workbook; defaults to the only .xlsx file in <workspace-root>\\input.",
    )
    fetch.add_argument(
        "--fetch-script",
        type=Path,
        default=PROJECT_ROOT / "scripts" / "fetch_confluence.py",
    )
    fetch.add_argument(
        "--fetch-project-root",
        type=Path,
        default=PROJECT_ROOT,
    )
    fetch.add_argument("--workspace-root", type=Path, default=PROJECT_ROOT)
    fetch.add_argument("--overwrite", action="store_true")

    finalize = subparsers.add_parser("finalize", help="Validate the gap JSON and render the PDF and remarks workbook.")
    finalize.add_argument("--function-key", required=True)
    finalize.add_argument("--workspace-root", type=Path, default=PROJECT_ROOT)
    finalize.add_argument(
        "--reviewed-xlsx",
        type=Path,
        help="Original reviewed workbook; defaults to <function-key>\\input\\reviewed_testcases.xlsx.",
    )

    extract = subparsers.add_parser("extract-workbook", help="Read a reviewed workbook into JSON without modifying it.")
    extract.add_argument("workbook", type=Path)
    extract.add_argument("--out", type=Path, required=True)

    args = parser.parse_args(argv)
    try:
        if args.command == "stage":
            run_dir = stage_inputs(
                workspace_root=args.workspace_root,
                function_key=args.function_key,
                raw_dir=args.raw_dir,
                grill_md=args.grill_md,
                grill_json=args.grill_json,
                reviewed_xlsx=args.reviewed_xlsx,
                overwrite=args.overwrite,
            )
            print(f"Staged testcase review inputs: {run_dir}")
        elif args.command == "fetch-and-stage":
            run_dir = fetch_and_stage_inputs(
                workspace_root=args.workspace_root,
                function_key=args.function_key,
                url=args.url,
                grill_md=args.grill_md,
                grill_json=args.grill_json,
                reviewed_xlsx=args.reviewed_xlsx,
                fetch_script=args.fetch_script,
                fetch_project_root=args.fetch_project_root,
                overwrite=args.overwrite,
            )
            print(f"Fetched and staged testcase review inputs: {run_dir}")
        elif args.command == "extract-workbook":
            write_json(args.out, parse_workbook(args.workbook))
        else:
            report = finalize_report(args.workspace_root, args.function_key, args.reviewed_xlsx)
            print(f"Generated testcase gap report: {report}")
            print(f"Generated testcase workbook with remarks: {report.parent / REMARKS_WORKBOOK_NAME}")
    except (FileNotFoundError, FileExistsError, ValueError, RuntimeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
