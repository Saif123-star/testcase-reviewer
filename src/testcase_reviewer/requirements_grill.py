"""Persist Confluence DR review decisions without inferring developer answers."""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .requirements_evidence import COMPARISONS, WORKBOOK_PREFIXES, markdown_table
from .review_artifacts import write_json


def timestamp() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def objects(value: Any, label: str) -> list[dict[str, Any]]:
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise ValueError(f"{label} must be a list of objects in grill.json.")
    return value


def workbook_blockers(identified: dict[str, Any]) -> list[str]:
    workbooks = identified.get("workbooks", {})
    missing = identified.get("missing", [])
    blockers = list(identified.get("workbookErrors", []))
    for prefix in WORKBOOK_PREFIXES:
        filename = workbooks.get(prefix)
        if not filename:
            blockers.append(f"{prefix}* is missing")
        elif any(item.startswith(f"{filename} (sheet convert failed") for item in missing):
            blockers.append(f"{filename} could not be extracted")
    return list(dict.fromkeys(blockers))


def candidate_error(review: dict[str, Any], identified: dict[str, Any]) -> str | None:
    key, disposition = review.get("id"), review.get("disposition")
    if disposition == "conflict":
        if not text(review.get("conflictId")) or not any(
            conflict.get("id") == review["conflictId"] for conflict in identified.get("conflicts", [])
        ):
            return f"Candidate '{key}' must reference an existing conflict."
    elif disposition == "gap":
        if not isinstance(review.get("blocking"), bool) or not text(review.get("question")) or not text(review.get("rationale")):
            return f"Gap candidate '{key}' needs blocking=true or false, a question, and a rationale."
        if review.get("decisionId") and not any(decision.get("id") == review["decisionId"] and text(decision.get("answer"))
                                               for decision in identified.get("decisions", [])):
            return f"Gap candidate '{key}' references a missing or unanswered decision."
    elif disposition == "dismissed":
        if not text(review.get("rationale")):
            return f"Dismissed candidate '{key}' needs a rationale."
    else:
        return f"Candidate '{key}' needs disposition conflict, gap, or dismissed."
    return None


def completion_errors(pack: dict[str, Any]) -> list[str]:
    identified = pack["identified"]
    errors = workbook_blockers(identified)
    review_status = {row.get("id"): row.get("status")
                     for row in objects(identified.get("conflictReview", []), "Comparison reviews") if text(row.get("id"))}
    errors += [f"Conflict review '{key}' ({name}) must be marked checked."
               for key, name in COMPARISONS.items() if review_status.get(key) != "checked"]
    candidates = identified.get("candidateIds")
    if not isinstance(candidates, list) or not all(text(item) for item in candidates):
        errors.append("Current digest candidate IDs are missing or invalid; run fetch before completing the grill.")
        candidates = []
    if len(set(candidates)) != len(candidates) or len(candidates) != identified.get("candidateCount"):
        errors.append("Digest candidate IDs contain duplicates or do not match the candidate count.")
    candidate_reviews = objects(identified.get("candidateReviews", []), "Candidate reviews")
    conflicts = objects(identified.get("conflicts", []), "Conflicts")
    decisions = objects(identified.get("decisions", []), "Developer decisions")
    counts: Counter[str] = Counter()
    dispositions = {}
    for row in candidate_reviews:
        candidate = row.get("id")
        if not isinstance(candidate, str) or candidate not in candidates:
            errors.append(f"Candidate '{candidate}' is not present in the current digest.")
            continue
        counts[candidate] += 1
        dispositions[candidate] = row
        if error := candidate_error(row, identified):
            errors.append(error)
        if row.get("disposition") == "gap" and row.get("blocking") is True and not text(row.get("decisionId")):
            errors.append(f"Blocking gap '{candidate}' needs a recorded developer decision.")
    for candidate in candidates:
        if counts[candidate] == 0:
            errors.append(f"Digest candidate '{candidate}' needs a disposition.")
        elif counts[candidate] > 1:
            errors.append(f"Digest candidate '{candidate}' has more than one disposition.")
    conflict_ids: set[str] = set()
    for conflict in conflicts:
        key = conflict.get("id")
        missing = [field for field in ("id", "topic", "sourceA", "sourceB", "impact", "question", "resolution")
                   if not text(conflict.get(field))]
        if missing:
            errors.append(f"Conflict '{key or '(missing id)'}' needs: {', '.join(missing)}.")
        if isinstance(key, str):
            if key in conflict_ids:
                errors.append(f"Duplicate conflict ID '{key}'.")
            conflict_ids.add(key)
        for candidate in re.findall(r"\bCHK-\d+\b", str(conflict.get("candidate") or "")):
            disposition = dispositions.get(candidate, {})
            if disposition.get("disposition") != "conflict" or disposition.get("conflictId") != key:
                errors.append(f"Conflict '{key}' has a stale or mismatched candidate link '{candidate}'.")
    for decision in decisions:
        if not text(decision.get("answer")):
            errors.append(f"Decision '{decision.get('id')}' needs the developer's answer.")
    return errors


@dataclass
class Edits:
    checked: list[str] = field(default_factory=list)
    resolutions: list[dict[str, Any]] = field(default_factory=list)
    decisions: list[dict[str, Any]] = field(default_factory=list)
    candidates: list[dict[str, Any]] = field(default_factory=list)
    clear_links: list[str] = field(default_factory=list)
    action: str = ""
    reason: str = ""

    @property
    def updating_register(self) -> bool:
        return bool(self.checked or self.resolutions or self.decisions or self.candidates or self.clear_links)


def parse_edits(arguments: list[str]) -> Edits:
    edits = Edits()
    pending: dict[str, Any] | None = None
    candidate: dict[str, Any] | None = None
    values = iter(arguments)
    candidate_fields = {
        "--disposition": "disposition", "--conflict-id": "conflictId", "--blocking": "blocking",
        "--question": "question", "--rationale": "rationale", "--decision-id": "decisionId",
    }
    for arg in values:
        if arg in ("--reject", "--reopen"):
            if edits.action:
                raise ValueError("Use only one of --reject or --reopen.")
            edits.action = arg
            continue
        if arg not in (*candidate_fields, "--reason", "--checked", "--clear-candidate-link", "--resolve", "--decision", "--answer", "--candidate"):
            raise ValueError(f"Unknown grill option: {arg}")
        value = next(values, "").strip()
        if not value or value.startswith("--"):
            raise ValueError(f"{arg} needs a value.")
        if arg == "--reason":
            edits.reason = value
        elif arg == "--checked":
            edits.checked.extend(item.strip() for item in value.split(",") if item.strip())
        elif arg == "--clear-candidate-link":
            edits.clear_links.append(value)
        elif arg in ("--resolve", "--decision"):
            if pending is not None:
                raise ValueError("Supply --answer after each --resolve or --decision.")
            pending = {"id" if arg == "--resolve" else "question": value}
            (edits.resolutions if arg == "--resolve" else edits.decisions).append(pending)
        elif arg == "--answer":
            if pending is None:
                raise ValueError("--answer must follow --resolve or --decision.")
            pending["answer"] = value
            pending = None
        elif arg == "--candidate":
            candidate = {"id": value}
            edits.candidates.append(candidate)
        elif candidate is None:
            raise ValueError(f"{arg} must follow --candidate <CHK-ID>.")
        elif arg == "--blocking":
            if value.lower() not in ("true", "false"):
                raise ValueError("--blocking must be true or false.")
            candidate["blocking"] = value.lower() == "true"
        else:
            candidate[candidate_fields[arg]] = value
    if pending is not None:
        raise ValueError("Supply --answer after each --resolve or --decision.")
    if edits.action and not edits.reason:
        raise ValueError(f"{edits.action} requires --reason with the developer's reason.")
    return edits


def apply_edits(pack: dict[str, Any], edits: Edits) -> list[str]:
    status = pack.get("status")
    identified = pack["identified"]
    if status not in ("pending_review", "agreed", "rejected"):
        raise ValueError(f"Unknown grill status: {status!r}.")
    if edits.action == "--reopen":
        if status != "agreed":
            raise ValueError("--reopen applies only to an agreed grill.")
        pack["previousAgreement"] = {**(pack.get("agreement") or {}), "reopenedAt": timestamp(), "reopenReason": edits.reason}
        pack.update(status="pending_review", agreement=None)
    elif status != "pending_review" and edits.updating_register:
        raise ValueError("Re-fetch a rejected grill, or use --reopen with the developer's request to correct an agreed grill.")

    if edits.updating_register:
        if blockers := workbook_blockers(identified):
            raise ValueError("Cannot review incomplete DR evidence: " + "; ".join(blockers))
        checked = list(COMPARISONS) if "all" in edits.checked else edits.checked
        if unknown := [key for key in checked if key not in COMPARISONS]:
            raise ValueError("Unknown comparison ID(s): " + ", ".join(unknown))
        reviews = {item["id"]: item for item in objects(identified.get("conflictReview", []), "Comparison reviews")}
        identified["conflictReview"] = [
            {**reviews.get(key, {"id": key, "status": "pending"}), **({"status": "checked"} if key in checked else {})}
            for key in COMPARISONS
        ]
        conflicts = {row["id"]: row for row in objects(identified.get("conflicts", []), "Conflicts")}
        for row in edits.resolutions:
            key = row["id"]
            if key not in conflicts:
                raise ValueError(f"No conflict '{key}' in grill.json.")
            conflicts[key]["resolution"] = row["answer"]
        for key in edits.clear_links:
            if key not in conflicts:
                raise ValueError(f"Cannot clear candidate link: unknown conflict '{key}'.")
            conflicts[key].pop("candidate", None)
        decisions = objects(identified.setdefault("decisions", []), "Developer decisions")
        for row in edits.decisions:
            existing = next((item for item in decisions if item.get("question", "").strip().casefold() == row["question"].casefold()), None)
            if existing is not None:
                existing["answer"] = row["answer"]
            else:
                numbers = [int(match[0]) for item in decisions if (match := re.search(r"\d+$", str(item.get("id", ""))))]
                decisions.append({"id": f"developer-decision-{max(numbers, default=0) + 1:03}", **row})
        if edits.candidates:
            known = identified.get("candidateIds")
            if not isinstance(known, list):
                raise ValueError("Current digest candidate IDs are missing; run fetch before classifying candidates.")
            saved = {item["id"]: item for item in objects(identified.get("candidateReviews", []), "Candidate reviews")}
            seen = set()
            for row in edits.candidates:
                key = row["id"]
                if key not in known or key in seen:
                    raise ValueError(f"Unknown or repeated candidate '{key}'.")
                if error := candidate_error(row, identified):
                    raise ValueError(error)
                seen.add(key)
                saved[key] = row
            identified["candidateReviews"] = [saved[key] for key in known if key in saved]

    if edits.action == "--reject":
        pack.update(status="rejected", agreement={"at": timestamp(), "notes": edits.reason})
        return []
    if pack["status"] == "pending_review":
        errors = completion_errors(pack)
        if not errors and edits.updating_register and not edits.action:
            pack.update(status="agreed", agreement={"at": timestamp(), "notes": None})
        return errors
    return []


def write_grill(root: Path, pack: dict[str, Any]) -> None:
    identified, page = pack["identified"], pack["page"]
    lines = [
        f'# Grill: {pack["functionKey"]}', "", f'**Status:** `{pack["status"]}`',
        f'**DR page:** {page.get("title", "")}', f'**URL:** {page.get("url", "")}', f'**Version:** {page.get("version") or "unknown"}', "",
    ]
    for field, title in (("objective", "Objective"), ("preCondition", "Pre-condition"), ("postCondition", "Post-condition")):
        if value := identified.get(field):
            lines += [f"## {title}", "", value, ""]
    for key, name, columns in (
        ("screens", "UX Design screens", ("id", "title", "image")),
        ("modes", "Screen modes", ("name", "section", "description")),
        ("fields", "Fields", ("label", "section", "source")),
        ("actions", "Actions and events", ("label", "state", "source")),
        ("apis", "APIs", ("value", "source")),
        ("validations", "Validation rules", ("rule", "message", "source")),
        ("conflictReview", "Required comparisons", ("id", "status")),
        ("conflicts", "Conflicts", ("id", "topic", "sourceA", "sourceB", "impact", "question", "resolution")),
        ("decisions", "Developer decisions", ("id", "question", "answer")),
        ("candidateReviews", "Digest candidate dispositions", ("id", "disposition", "conflictId", "blocking", "question", "rationale", "decisionId")),
    ):
        if rows := identified.get(key):
            lines += [f"## {name}", "", *markdown_table(columns, ([row.get(column) for column in columns] for row in rows))]
    if access := identified.get("permissions"):
        columns = list(access[0])
        lines += ["## Access control", "", *markdown_table(columns, ([row.get(column) for column in columns] for row in access))]
    if prior := identified.get("previousConflicts"):
        lines += ["## Previous conflicts to re-verify", "", f'From {prior.get("fromVersion", "previous evidence")}:', ""]
        columns = ["id", "topic", "sourceA", "sourceB", "question", "resolution"]
        lines += markdown_table(columns, ([row.get(column) for column in columns] for row in prior.get("conflicts", [])))
    lines += ["## Workbooks", ""]
    lines += [f'- `{prefix}*`: {identified.get("workbooks", {}).get(prefix, "**missing**")}' for prefix in WORKBOOK_PREFIXES]
    if missing := identified.get("missing"):
        lines += ["", "## Missing evidence", "", *(f"- {item}" for item in missing)]
    if agreement := pack.get("agreement"):
        lines += ["", f'**Recorded:** {agreement.get("at", "")}', agreement.get("notes") or ""]
    write_json(root / "grill.json", pack)
    (root / "grill.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
