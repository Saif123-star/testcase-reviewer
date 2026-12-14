"""Read and render source evidence for the standalone DR grill."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from html import unescape
from pathlib import Path
from typing import Any

from .confluence import UNSAFE_FILENAME_RE, extract_current_attachment_filenames, is_image_attachment
from .review_artifacts import require_openpyxl

WORKBOOK_PREFIXES = ("Item_Desc_", "API_Data_Map_Details_", "DATA_MAP_")
SHEET_NAMES = dict(zip(("item", "api", "data"), (f"{prefix[:-1]}.md" for prefix in WORKBOOK_PREFIXES)))
COMPARISONS = {
    "dr_vs_ux": "DR page vs UX images",
    "dr_vs_item_desc": "DR page vs Item_Desc",
    "api_map_vs_data_map": "API_Data_Map_Details vs DATA_MAP",
    "rules_vs_workbook": "DR rules vs workbook behavior",
    "flow_consistency": "Screen modes, post-conditions, and event paths",
}
HEADING = re.compile(r"^(#{1,6})\s+(.+)")
BLANK = re.compile(r"(?:n/?a|-+|\u2014|none|null|nil)?", re.IGNORECASE)
API_ID = re.compile(r"\b(?:API|CMB)[_-][A-Z0-9]+(?:[_-][A-Z0-9]+)*\b", re.IGNORECASE)
TEXT_INPUT = re.compile(r"text|input|numeric|number|textarea|e-?mail|phone|password|date|time", re.IGNORECASE)
_HTML_HEADING = r"<h([1-6])\b[^>]*>(.*?)</h\1>"
_IMAGE = r"<ac:image\b[^>]*>.*?</ac:image>"
_UX = re.compile(r"ux[\s-]*design", re.IGNORECASE)
_UX_LINK = re.compile(r"^(?:ux\s+)?(?:figma\s+)?link\s*:", re.IGNORECASE)


def norm_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.lower())


def label_key(value: str) -> str:
    return re.sub(r"[^a-z0-9\u0e01-\u0e59]", "", value.lower().replace("&", " and "))


def same_label(first: str, second: str) -> bool:
    short, long = sorted((label_key(first), label_key(second)), key=len)
    return bool(short and (short == long or (len(short) >= 5 and long.startswith(short) and len(long) - len(short) <= 4)))


def sheet_name(value: str) -> str:
    return " ".join(re.sub(r"^\s*\d+\s*[.\u00b7]?\s*", "", re.sub(r"[_-]+", " ", value)).split())


def heading_name(value: str) -> str:
    return re.sub(r"^\s*\d+\.\s*", "", re.sub(r"[\U0001f300-\U0001faff\u2600-\u27bf\ufe0f\u200d]", "", value)).strip()


def compact(value: Any) -> str:
    return " ".join(str(value).split()) if value is not None else ""


def blank(value: str) -> bool:
    return bool(BLANK.fullmatch(value.strip()))


def api_ids(value: str) -> list[str]:
    return [match[0] for match in API_ID.finditer(value) if re.search(r"\d", match[0])]


def safe_filename(name: str) -> str:
    filename = UNSAFE_FILENAME_RE.sub("_", name).strip().rstrip(".")
    if not filename or re.match(r"^(AUX|CON|NUL|PRN|COM[1-9]|LPT[1-9])(?:\.|$)", filename, re.IGNORECASE):
        raise ValueError(f"Unsupported attachment filename: {name!r}.")
    return filename


def markdown_table(headers: Sequence[str], rows: Iterable[Sequence[Any]]) -> list[str]:
    def line(cells: Iterable[Any]) -> str:
        return "| " + " | ".join(compact(cell).replace("|", r"\|") for cell in cells) + " |"

    return [line(headers), line("---" for _ in headers), *(line(row) for row in rows), ""]


def strip_tags(value: str) -> str:
    return compact(unescape(re.sub(r"<[^>]+>", " ", value)))


def storage_markdown(storage: str) -> str:
    flags = re.IGNORECASE | re.DOTALL

    def attachment(match: re.Match[str], image: bool) -> str:
        names = extract_current_attachment_filenames(match[0])
        if not names:
            return "" if image else match[0]
        name = names[0]
        return f"\n\n![{name}](images/{safe_filename(name)})\n\n" if image else f"`{name}`"

    def table(match: re.Match[str]) -> str:
        rows = [
            [strip_tags(cell) for cell in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", row, flags)]
            for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", match[1], flags)
        ]
        rows = [row for row in rows if row]
        if not rows:
            return "\n"
        width = max(map(len, rows))
        padded = [row + [""] * (width - len(row)) for row in rows]
        return "\n" + "\n".join(markdown_table(padded[0], padded[1:])) + "\n"

    text = re.sub(_IMAGE, lambda match: attachment(match, True), storage, flags=flags)
    text = re.sub(r"<ac:link\b[^>]*>.*?</ac:link>", lambda match: attachment(match, False), text, flags=flags)
    text = re.sub(r"</?(?:ac|ri):[^>]+>", "", text, flags=flags)
    text = re.sub(r"<table\b[^>]*>(.*?)</table>", table, text, flags=flags)
    text = re.sub(_HTML_HEADING, lambda m: f"\n\n{'#' * int(m[1])} {strip_tags(m[2])}\n\n", text, flags=flags)
    text = re.sub(r"<li\b[^>]*>(.*?)</li>", lambda m: f"- {strip_tags(m[1])}\n", text, flags=flags)
    text = re.sub(r"</(?:p|div|br|tr)>|<br\s*/?>", "\n", text, flags=flags)
    return re.sub(r"\n{3,}", "\n\n", unescape(re.sub(r"<[^>]+>", "", text))).strip() + "\n"


def ux_design(storage: str) -> tuple[str | None, list[dict[str, str]]]:
    flags = re.IGNORECASE | re.DOTALL
    start = end = level = None
    for token in re.finditer(_HTML_HEADING + r"|<p\b[^>]*>(.*?)</p>", storage, flags):
        title = heading_name(strip_tags(token[2] if token[1] else token[3]))
        if start is None:
            if (token[1] and _UX.search(title)) or (
                not token[1] and re.fullmatch(r"(?:screen\s+)?ux[\s-]*design", title, re.IGNORECASE)
            ):
                start = token.end()
                level = int(token[1]) if token[1] else 1
        elif token[1] and level is not None and int(token[1]) <= level and not _UX_LINK.search(title):
            end = token.start()
            break
    if start is None:
        return None, []

    inside = storage[start:end]
    screens: list[dict[str, str]] = []
    seen: set[str] = set()
    heading = ""
    for match in re.finditer(f"{_HTML_HEADING}|{_IMAGE}", inside, flags):
        if match[1]:
            title = heading_name(strip_tags(match[2]))
            if title and not _UX_LINK.search(title):
                heading = title
            continue
        for name in extract_current_attachment_filenames(match[0]):
            if name in seen or not is_image_attachment(name):
                continue
            seen.add(name)
            title = heading if heading and not _UX.search(heading) else re.sub(r"[_+]+", " ", Path(name).stem)
            screens.append({"id": f"UX-{len(screens) + 1:03}", "title": title or "Screen UX",
                            "image": name, "source": "dr-page:UX Design"})
    return inside, screens


def split_header(rows: list[list[str]]) -> tuple[int, list[str], list[list[str]], list[str]]:
    caption: list[str] = []
    start = 0
    while start < min(len(rows) - 1, 5):
        labels = list(dict.fromkeys(filter(None, rows[start])))
        if len(labels) > 1 or len(set(filter(None, rows[start + 1]))) < 2:
            break
        caption.extend(labels)
        start += 1
    body = rows[start:]
    cols = [
        col for col in range(max(map(len, body), default=0))
        if any(col < len(row) and row[col] for row in body)
    ]
    padded = [[row[col] if col < len(row) else "" for col in cols] for row in body]
    header = [value or f"Column{index}" for index, value in enumerate(padded[0], 1)] if padded else []
    return start, header, padded[1:], caption


def workbook_markdown(path: Path) -> str:
    workbook = require_openpyxl()(path, read_only=True, data_only=True)
    parts = [f"# {path.name}", ""]
    has_data = False
    try:
        for sheet in workbook.worksheets:
            parts += [f"## {sheet.title}", ""]
            rows = [
                values for row in sheet.iter_rows(values_only=True)
                if any(values := [
                    value.isoformat()[:10] if isinstance(value, date) else compact(value)
                    for value in row
                ])
            ]
            _, header, records, captions = split_header(rows)
            if not header:
                parts += ["_Empty sheet._", ""]
                continue
            has_data = True
            if captions:
                parts += ["_" + " / ".join(captions) + "_", ""]
            parts += markdown_table(header, records)
    finally:
        workbook.close()
    if not has_data:
        raise ValueError("Workbook contains no nonempty sheets.")
    return "\n".join(parts)


@dataclass(frozen=True)
class Table:
    heading: str
    parents: tuple[str, ...]
    header: list[str]
    rows: list[list[str]]
    row_lines: list[int]
    start: int
    end: int

    def records(self) -> Iterable[tuple[int, dict[str, str]]]:
        for line, row in zip(self.row_lines, self.rows):
            yield line, dict(zip(map(norm_key, self.header), row))


@dataclass(frozen=True)
class Section:
    title: str
    level: int
    line: int
    end: int
    body_end: int


def sections(lines: list[str]) -> list[Section]:
    headers = [
        (heading_name(match[2]), len(match[1]), index)
        for index, line in enumerate(lines, 1)
        if (match := HEADING.match(line))
    ]
    return [
        Section(title, level, line,
                next((next_line - 1 for _, next_level, next_line in headers[i + 1:] if next_level <= level), len(lines)),
                headers[i + 1][2] - 1 if i + 1 < len(headers) else len(lines))
        for i, (title, level, line) in enumerate(headers)
    ]


def markdown_tables(markdown: str) -> list[Table]:
    lines = markdown.splitlines()
    stack: list[tuple[int, str]] = []
    tables: list[Table] = []
    separator = re.compile(r"\s*\|[\s|:-]+")
    i = 0
    while i < len(lines):
        if match := HEADING.match(lines[i]):
            level = len(match[1])
            stack = [item for item in stack if item[0] < level]
            stack.append((level, heading_name(match[2])))
        if not (lines[i].lstrip().startswith("|") and i + 1 < len(lines) and separator.fullmatch(lines[i + 1])):
            i += 1
            continue
        start = i
        indexes = [i]
        i += 2
        while i < len(lines) and lines[i].lstrip().startswith("|") and not separator.fullmatch(lines[i]):
            indexes.append(i)
            i += 1
        rows = []
        for index in indexes:
            line = re.sub(r"(?<!\\)\|$", "", lines[index].strip()[1:])
            rows.append([cell.strip().replace(r"\|", "|") for cell in re.split(r"(?<!\\)\|", line)])
        offset, header, data, _ = split_header(rows)
        titles = tuple(title for _, title in stack)
        tables.append(Table(titles[-1] if titles else "", titles, header, data,
                            [index + 1 for index in indexes[offset + 1:]], start + 1, i))
    return tables


def first_table(tables: Iterable[Table], pattern: str) -> Table | None:
    return next((table for table in tables if re.search(pattern, sheet_name(table.heading), re.IGNORECASE)), None)


def pick(row: dict[str, str], *names: str) -> str:
    return next((value for name in names if not blank(value := row.get(norm_key(name), ""))), "")


@dataclass
class Evidence:
    page: str
    sheets: dict[str, str]

    @classmethod
    def read(cls, raw: Path) -> Evidence:
        return cls(
            (raw / "page.md").read_text(encoding="utf-8-sig"),
            {key: (raw / "sheets" / name).read_text(encoding="utf-8-sig")
             for key, name in SHEET_NAMES.items() if (raw / "sheets" / name).is_file()},
        )


def changed_evidence(before: Evidence, after: Evidence) -> dict[str, dict[str, list[str]]]:
    def page_map(evidence: Evidence) -> dict[str, str]:
        lines = evidence.page.splitlines()
        result = {}
        for section in sections(lines):
            title = section.title if section.title not in result else f"{section.title} #{section.line}"
            result[title] = "\n".join(lines[section.line:section.body_end]).strip()
        return result

    def sheet_map(markdown: str) -> dict[str, list[str]]:
        result = {}
        counts: Counter[str] = Counter()
        for table in markdown_tables(markdown):
            for row in table.rows:
                key = f"{sheet_name(table.heading)}:{row[0] or '(blank)'}"
                counts[key] += 1
                result[key if counts[key] == 1 else f"{key}#{counts[key]}"] = row
        return result

    def compare(first: dict, second: dict) -> dict[str, list[str]]:
        return {
            "changed": [key for key, value in second.items() if key in first and value != first[key]],
            "added": [key for key in second if key not in first],
            "removed": [key for key in first if key not in second],
        }

    differences = {"dr-page sections": compare(page_map(before), page_map(after))}
    for key, name in SHEET_NAMES.items():
        differences[name] = compare(sheet_map(before.sheets.get(key, "")), sheet_map(after.sheets.get(key, "")))
    return {key: diff for key, diff in differences.items() if any(diff.values())}
