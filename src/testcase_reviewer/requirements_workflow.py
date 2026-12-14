"""Fetch, digest, and record the standalone Confluence requirement grill."""

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, urljoin, urlsplit
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

import requests
from dotenv import load_dotenv
from openpyxl.utils.exceptions import InvalidFileException
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from .confluence import confluence_session, decode_url, env, extract_current_attachment_filenames, fetch_page
from .function_keys import extract_function_key, valid_function_key
from .requirements_digest import build_digest
from .requirements_evidence import (
    COMPARISONS, SHEET_NAMES, WORKBOOK_PREFIXES, Evidence, changed_evidence, norm_key, safe_filename,
    storage_markdown, ux_design, workbook_markdown,
)
from .requirements_grill import apply_edits, parse_edits, timestamp, workbook_blockers, write_grill
from .review_artifacts import PROJECT_ROOT, write_json

log = logging.getLogger(__name__)
DOWNLOAD_ERRORS = (requests.RequestException, ValueError)
CONVERSION_ERRORS = (OSError, ValueError, KeyError, BadZipFile, InvalidFileException, ParseError)
_V2_UNAVAILABLE = (400, 404, 501)
_PAGE_ID = re.compile(r"[0-9]+")
_LEGACY_OPTIONAL_EVIDENCE = {"UX Figma link", "UX Figma node-id (link points at the whole file)"}


def load_json(path: Path, *, optional: bool = False) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        if optional:
            return {}
        raise
    if not isinstance(value, dict):
        raise ValueError(f"{path} must contain a JSON object.")
    return value


def http_status(error: requests.HTTPError) -> int | None:
    return error.response.status_code if error.response is not None else None


def page_id(value: Any) -> str:
    key = str(value)
    if not _PAGE_ID.fullmatch(key):
        raise ValueError("Could not resolve a Confluence page ID. Pass --url with /pages/<id>.")
    return key


class Confluence:
    def __init__(self, session: requests.Session, base: str) -> None:
        self.session = session
        self.base = base.rstrip("/")
        self.site = self.base.removesuffix("/wiki")
        self.origin = urlsplit(self.site)

    def url(self, link: str, *, jira: bool = False) -> str:
        if link.startswith("/wiki/") and self.base.endswith("/wiki"):
            base = self.site
        else:
            base = self.site if jira else self.base
        url = urljoin(base + "/", link.lstrip("/") if not link.startswith("//") else link)
        parts = urlsplit(url)
        if (parts.scheme, parts.netloc) != (self.origin.scheme, self.origin.netloc):
            raise ValueError("Confluence or Jira link is outside the configured Atlassian site.")
        return url

    def get(self, link: str, params: dict[str, Any] | None = None, *, jira: bool = False) -> requests.Response:
        response = self.session.get(self.url(link, jira=jira), params=params)
        response.raise_for_status()
        return response

    def json(self, link: str, params: dict[str, Any] | None = None, *, jira: bool = False) -> dict[str, Any]:
        value = self.get(link, params, jira=jira).json()
        if not isinstance(value, dict):
            raise ValueError("Confluence or Jira returned an invalid response.")
        return value

    def cursor_pages(self, link: str) -> list[dict[str, Any]]:
        entries = []
        seen = set()
        while link:
            if link in seen:
                raise ValueError("Confluence returned a repeated pagination link.")
            seen.add(link)
            payload = self.json(link)
            entries.extend(payload.get("results", []))
            link = payload.get("_links", {}).get("next") or ""
        return entries

    def offset_pages(self, link: str, **params: Any) -> list[dict[str, Any]]:
        entries = []
        while True:
            batch = self.json(link, {"limit": 50, "start": len(entries), **params}).get("results", [])
            entries.extend(batch)
            if len(batch) < 50:
                return entries

    def find_page(self, key: str) -> str:
        parent = page_id(env("CONFLUENCE_DR_PARENT_ID", "1673134837"))
        match = re.compile(rf"\b{re.escape(key)}\b", re.IGNORECASE)

        def rank(page: dict[str, Any]) -> tuple[int, int]:
            title = page.get("title", "")
            ancestor = any(str(a.get("id")) == parent for a in page.get("ancestors", []))
            return (10 * (f"[{key}]" in title) + 4 * bool(match.search(title)) + 3 * ancestor,
                    int((page.get("version") or {}).get("number") or 0))

        search_error = None
        try:
            pages = self.json("/rest/api/content/search", {
                "cql": f'type=page AND title~"{key}"', "limit": 25, "expand": "space,version,ancestors",
            }).get("results", [])
        except requests.RequestException as exc:
            search_error = exc
            log.warning("Confluence title search failed; trying the configured DR parent: %s", exc)
            pages = []
        hits = [page for page in pages if rank(page)[0] >= 4]
        if not hits:
            try:
                children = self.cursor_pages(f"/api/v2/pages/{parent}/direct-children?limit=250")
            except requests.HTTPError as exc:
                if http_status(exc) not in _V2_UNAVAILABLE:
                    raise
                children = self.offset_pages(f"/rest/api/content/{parent}/child/page", expand="version")
            hits = [page for page in children if page.get("type") in (None, "page") and match.search(page.get("title", ""))]
        if not hits:
            message = f"No Confluence DR page found for function key {key}. Pass --url with /pages/<id>."
            if search_error is not None:
                message += f" Confluence title search failed: {search_error}"
            raise ValueError(message)
        return page_id(max(hits, key=rank)["id"])

    def page(self, key: str) -> dict[str, Any]:
        try:
            page = self.json(f"/api/v2/pages/{key}", {"body-format": "storage"})
        except requests.HTTPError as exc:
            if http_status(exc) not in _V2_UNAVAILABLE:
                raise
            return {**fetch_page(self.session, self.base, {"mode": "id", "page_id": key}), "apiVersion": "v1"}
        version = page.get("version") or {}
        space = env("CONFLUENCE_SPACE_KEY", "TC1")
        if space_id := page.get("spaceId"):
            try:
                space = self.json(f"/api/v2/spaces/{page_id(space_id)}").get("key") or space
            except (requests.RequestException, ValueError) as exc:
                log.warning("Could not resolve the space key for the DR; using %s: %s", space, exc)
        return {**page, "version": {"number": version.get("number"), "when": version.get("createdAt")},
                "space": {"key": space}, "apiVersion": "v2"}

    def attachments(self, key: str, api: str) -> list[dict[str, Any]]:
        if api == "v2":
            try:
                items = self.cursor_pages(f"/api/v2/pages/{key}/attachments?limit=250")
            except requests.HTTPError as exc:
                if http_status(exc) not in _V2_UNAVAILABLE:
                    raise
                items = self.offset_pages(f"/rest/api/content/{key}/child/attachment", expand="version")
        else:
            items = self.offset_pages(f"/rest/api/content/{key}/child/attachment", expand="version")
        result = []
        for item in items:
            version = item.get("version") or {}
            name = item.get("title")
            if isinstance(name, str) and name:
                result.append({
                    "id": str(item.get("id")), "title": name, "version": version.get("number"),
                    "when": version.get("createdAt") or version.get("when") or "",
                    "download": item.get("downloadLink") or (item.get("_links") or {}).get("download"),
                    "source": "confluence",
                })
        return result

    def jira_attachments(self, key: str) -> list[dict[str, Any]]:
        issue = self.json(f"/rest/api/3/issue/{quote(key, safe='')}", {"fields": "attachment"}, jira=True)
        return [
            {"id": str(item["id"]), "version": str(item["id"]), "title": item["filename"],
             "when": item.get("created") or "", "download": item.get("content"), "source": "jira"}
            for item in issue.get("fields", {}).get("attachment", [])
        ]


def select_workbooks(
    references: list[str], attachments: list[dict[str, Any]], *, jira: bool = False, function_key: str = "",
    needed: tuple[str, ...] = WORKBOOK_PREFIXES,
) -> dict[str, dict[str, Any]]:
    picked: dict[str, dict[str, Any]] = {}
    title_order = {name.casefold(): index for index, name in enumerate(references)}
    files = sorted((item for item in attachments if item["title"].lower().endswith(".xlsx")),
                   key=lambda item: item["when"], reverse=True)
    files.sort(key=lambda item: title_order.get(item["title"].casefold(), len(title_order)))
    key = norm_key(function_key)
    for item in files:
        name = norm_key(item["title"][:-5])
        prefix = None
        if name.startswith(("apidatamapdetails", "apidetails")):
            prefix = "API_Data_Map_Details_"
        elif (jira and name.startswith("itemdesc")) or item["title"].lower().startswith("item_desc_"):
            prefix = "Item_Desc_"
        elif item["title"].lower().startswith("data_map_") or (
            jira and (name.startswith("datamap") or (name.startswith(key) and "datamap" in name[len(key):]))
        ):
            prefix = "DATA_MAP_"
        if prefix is not None and prefix in needed:
            picked.setdefault(prefix, item)
    if jira and tuple(prefix for prefix in needed if prefix not in picked) == ("DATA_MAP_",):
        other = [item for item in files if key and norm_key(item["title"]).startswith(key) and item not in picked.values()]
        if len(other) == 1:
            picked["DATA_MAP_"] = other[0]
    return picked


def source_versions(sources: dict[str, Any]) -> dict[str, Any]:
    page = sources.get("page") or {}
    return {
        "page": (str(page.get("id")), page.get("version")),
        "attachments": {
            title: (str(item.get("id")), item.get("version"), item.get("source", "confluence"))
            for title, item in (sources.get("attachments") or {}).items()
        },
    }


def source_changes(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    old, new = source_versions(before), source_versions(after)
    changes = []
    if old["page"] != new["page"]:
        changes.append(f'page v{old["page"][1] or "?"} -> v{new["page"][1] or "?"}')
    for title in sorted(old["attachments"].keys() | new["attachments"].keys()):
        a = old["attachments"].get(title)
        b = new["attachments"].get(title)
        if a is None:
            changes.append(f"{title} added (v{b[1]})")
        elif b is None:
            changes.append(f"{title} removed")
        elif a != b:
            changes.append(f"{title} v{a[1]} -> v{b[1]} (or attachment source changed)")
    return changes


def sync_attachment(
    source: Confluence, attachment: dict[str, Any], target: Path, cache: Path,
    previous: dict[str, Any],
) -> bool:
    if target.exists():
        raise ValueError(f"Attachment filename collides with another download: {target.name}.")
    if (
        attachment["version"] is not None and attachment["version"] == previous.get("version")
        and attachment["id"] == str(previous.get("id")) and attachment["source"] == previous.get("source", "confluence")
        and cache.is_file()
    ):
        shutil.copyfile(cache, target)
        return False
    if not attachment["download"]:
        raise ValueError(f'{attachment["title"]} has no attachment download link.')
    content = source.get(attachment["download"], jira=attachment["source"] == "jira").content
    if not content:
        raise ValueError(f'{attachment["title"]} downloaded as an empty file.')
    target.write_bytes(content)
    return True


def load_pack(root: Path) -> dict[str, Any]:
    pack = load_json(root / "grill.json")
    if pack.get("functionKey") != root.name or not isinstance(pack.get("identified"), dict) or not isinstance(pack.get("page"), dict):
        raise ValueError(f"Invalid requirement grill: {root / 'grill.json'}.")
    return pack


def reset_register(pack: dict[str, Any], prior: dict[str, Any]) -> None:
    identified, old = pack["identified"], prior.get("identified", {})
    if old.get("conflicts"):
        identified["previousConflicts"] = {
            "fromVersion": f'page v{prior.get("page", {}).get("version") or "?"}',
            "conflicts": old["conflicts"],
        }
    elif old.get("previousConflicts"):
        identified["previousConflicts"] = old["previousConflicts"]
    identified.update(
        conflictReview=[{"id": key, "status": "pending"} for key in COMPARISONS],
        conflicts=[], decisions=[], candidateReviews=[],
    )
    pack.update(status="pending_review", agreement=None)


def render_digest(raw: Path, evidence: Evidence, pack: dict[str, Any], changes: dict[str, Any]) -> None:
    markdown, candidates, scope = build_digest(evidence, pack, changes)
    pack["identified"].update(
        **scope, candidateCount=len(candidates), candidateIds=[row["id"] for row in candidates],
    )
    (raw / "digest.md").write_text(markdown, encoding="utf-8")
    write_json(raw / "candidates.json", {"candidates": candidates})


def publish_evidence(staging: Path, raw: Path, previous: dict[str, Any], current: dict[str, Any]) -> None:
    raw.mkdir(parents=True, exist_ok=True)
    for folder in ("images", "xlsx"):
        target = raw / folder
        before = previous.get("images", []) if folder == "images" else previous.get("xlsx", {}).values()
        new = set(current.get("images", []) if folder == "images" else current.get("xlsx", {}).values())
        for name in set(before) - new:
            if safe_filename(name) == name and name != "manifest.json":
                (target / name).unlink(missing_ok=True)
    for path in (raw / "ux-design.md", raw / "changes.json", *(raw / "sheets" / name for name in SHEET_NAMES.values())):
        if not (staging / path.relative_to(raw)).is_file():
            path.unlink(missing_ok=True)
    shutil.copytree(staging, raw, dirs_exist_ok=True)


def fetch_requirements(
    source: Confluence,
    specs: Path,
    *,
    url: str = "",
    key: str = "",
    jira_key: str = "",
    force: bool = False,
) -> tuple[Path, dict[str, Any], list[str]]:
    if (key and not valid_function_key(key)) or (jira_key and not valid_function_key(jira_key)):
        raise ValueError("Function or Jira issue key contains unsupported characters.")
    if url:
        url = decode_url(url)
        parts = urlsplit(url)
        match = re.search(r"/pages/([0-9]+)(?:/|$)", parts.path)
        key_from_url = match[1] if match else (parse_qs(parts.query).get("pageId") or [""])[0]
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None or parts.password is not None:
            raise ValueError("Enter a Confluence page URL without embedded credentials.")
        page_key = page_id(key_from_url)
    elif key:
        page_key = source.find_page(key)
    else:
        raise ValueError("Supply --url <DR_URL> or a Function Key.")
    page = source.page(page_key)
    title, storage = page.get("title"), ((page.get("body") or {}).get("storage") or {}).get("value")
    if str(page.get("id")) != page_key or not isinstance(title, str) or not isinstance(storage, str):
        raise ValueError("The published DR page did not contain valid title and storage metadata.")
    markdown = storage_markdown(storage)
    links = page.get("_links") or {}
    url = url or source.url(links.get("webui") or f"/pages/{page_key}")
    key = key or extract_function_key(title=title, url=url, markdown=markdown) or ""
    if not key:
        raise ValueError("Could not derive a Function Key from the DR. Pass --function-key <KEY>.")
    root = specs / key
    raw = root / "raw"
    previous = load_pack(root) if (root / "grill.json").is_file() else {}
    old_manifest = load_json(raw / "manifest.json", optional=True)
    old_sources = previous.get("sources") or {"page": previous.get("page"), "attachments": old_manifest.get("attachments", {})}
    old_evidence = Evidence.read(raw) if (raw / "page.md").is_file() else None
    version = page.get("version") or {}
    attachments = source.attachments(page_key, page["apiVersion"])
    references = extract_current_attachment_filenames(storage)
    picked = select_workbooks(references, attachments)
    needed = tuple(prefix for prefix in WORKBOOK_PREFIXES if prefix not in picked)
    if needed:
        try:
            picked.update(select_workbooks([], source.jira_attachments(jira_key or key), jira=True, function_key=key, needed=needed))
        except DOWNLOAD_ERRORS as exc:
            log.warning("Jira attachment fallback is unavailable for %s: %s", jira_key or key, exc)

    by_name = {item["title"].casefold(): item for item in attachments}
    ux, screens = ux_design(storage)
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".evidence-", dir=root) as temporary:
        staging = Path(temporary)
        for folder in ("images", "xlsx", "sheets"):
            (staging / folder).mkdir()
        (staging / "page.md").write_text(f"# {title}\n\n{markdown}", encoding="utf-8")
        write_json(staging / "page.json", page)
        if ux is not None:
            (staging / "ux-design.md").write_text("# UX Design\n\n" + storage_markdown(ux), encoding="utf-8")
        meta = {
            "functionKey": key, "id": page_key, "source_url": url, "title": title, "api": page["apiVersion"],
            "space_key": (page.get("space") or {}).get("key"), "version": version.get("number"), "when": version.get("when"),
        }
        write_json(staging / "meta.json", meta)
        used: dict[str, Any] = {}
        missing: list[str] = []
        workbook_errors: list[str] = []
        workbooks: dict[str, str] = {}
        downloaded = 0

        def copy_attachment(item: dict[str, Any], folder: str, filename: str) -> None:
            nonlocal downloaded
            previous_item = old_manifest.get("attachments", {}).get(item["title"], {})
            target = staging / folder / filename
            downloaded += sync_attachment(source, item, target, raw / folder / filename, previous_item)
            used[item["title"]] = {field: item[field] for field in ("id", "version", "source")}
            used[item["title"]]["file"] = filename

        if ux is None:
            missing.append("UX Design section")
        elif not screens:
            missing.append("UX Design screen image")
        saved_screens = []
        for screen in screens:
            name = screen["image"]
            attachment = by_name.get(name.casefold())
            if attachment is None:
                missing.append(f"{name} (UX image missing from attachments)")
                continue
            try:
                filename = safe_filename(name)
                copy_attachment(attachment, "images", filename)
                saved_screens.append({**screen, "image": filename})
            except DOWNLOAD_ERRORS as exc:
                missing.append(f"{name} (UX image unavailable: {exc})")
        names = [screen["image"] for screen in saved_screens]
        write_json(staging / "images" / "manifest.json", {"page_id": page_key, "images": names, "screens": saved_screens})

        for prefix, sheet_file in zip(WORKBOOK_PREFIXES, SHEET_NAMES.values()):
            item = picked.get(prefix)
            if item is None:
                error = f"{prefix}* is missing"
            else:
                try:
                    filename = safe_filename(item["title"])
                    copy_attachment(item, "xlsx", filename)
                    workbooks[prefix] = filename
                except DOWNLOAD_ERRORS as exc:
                    error = f'{prefix}*: {item["title"]} could not be downloaded: {exc}'
                else:
                    try:
                        converted = workbook_markdown(staging / "xlsx" / filename)
                        (staging / "sheets" / sheet_file).write_text(converted, encoding="utf-8")
                    except CONVERSION_ERRORS as exc:
                        error = f"{filename} (sheet convert failed: {exc})"
                    else:
                        continue
            workbook_errors.append(error)
        missing.extend(workbook_errors)

        current = {"page": {"id": page_key, "version": meta["version"], "when": meta["when"]}, "attachments": used, "api": meta["api"]}
        manifest = {"functionKey": key, "url": url, "title": title, "api": meta["api"],
                    "images": names, "xlsx": workbooks, "screens": saved_screens, "attachments": used}
        evidence = Evidence.read(staging)
        candidate_file = raw / "candidates.json"
        prior_missing = [
            item for item in previous.get("identified", {}).get("missing", []) if item not in _LEGACY_OPTIONAL_EVIDENCE
        ]
        if (previous and previous["status"] != "rejected" and not force and not workbook_errors
            and not workbook_blockers(previous["identified"]) and missing == prior_missing
            and source_versions(old_sources) == source_versions(current)
            and (raw / "digest.md").is_file()
            and old_evidence is not None and set(old_evidence.sheets) == set(SHEET_NAMES)
            and (not candidate_file.is_file() or old_evidence == evidence)):
            print(f"[requirements:fetch] {key} | sources unchanged since the grill was built | status={previous['status']}")
            print(f"  digest: {raw / 'digest.md'}")
            return root, previous, []
        changes: dict[str, Any] = {}
        if previous:
            changes = {
                "from": f'v{previous["page"].get("version") or "?"}', "to": f'v{meta["version"] or "?"}', "at": timestamp(),
                "summary": source_changes(old_sources, current) or ["Grill rebuilt (forced, rejected, or evidence availability changed)."],
                "details": changed_evidence(old_evidence, evidence) if old_evidence is not None else {},
            }
            write_json(staging / "changes.json", changes)
        pack = {
            "schemaVersion": "1.0", "functionKey": key, "page": {**current["page"], "title": title, "url": url, "spaceKey": meta["space_key"]},
            "sources": current, "identified": {"screens": saved_screens, "images": names,
                                                "workbooks": workbooks, "workbookErrors": workbook_errors, "missing": missing},
        }
        reset_register(pack, previous)
        render_digest(staging, evidence, pack, changes)
        write_json(staging / "manifest.json", {**manifest, "grill": pack["status"]})

        # A partial refresh must never leave the old evidence marked agreed.
        write_json(root / "grill.json", pack)
        publish_evidence(staging, raw, old_manifest, manifest)
        write_grill(root, pack)

    print(f"[requirements:fetch] {key} | {title} | v{meta['version']} via REST {meta['api']}")
    print(f"  attachments: {len(used)} used, {downloaded} downloaded; UX images: {len(saved_screens)}")
    print(f"  digest: {raw / 'digest.md'} ({pack['identified']['candidateCount']} cross-check candidates)")
    print(f"  grill: {root / 'grill.md'} | status={pack['status']}")
    if changes:
        print("  sources changed: " + "; ".join(changes["summary"]))
    if workbook_errors:
        print("  Required workbook evidence is incomplete. Do not start the grill:\n  - " + "\n  - ".join(workbook_errors))
    return root, pack, workbook_errors


def refresh_digest(root: Path, reconvert: bool) -> None:
    pack = load_pack(root)
    raw = root / "raw"
    prior = load_json(raw / "candidates.json", optional=True)
    before = Evidence.read(raw)
    if not prior and (pack["status"] == "agreed" or pack["identified"].get("conflicts") or pack["identified"].get("candidateReviews")):
        raise ValueError("This legacy grill has no candidate snapshot to verify against. Use fetch --force to rebuild it while preserving previous conflicts.")
    if reconvert:
        workbook_errors = []
        missing = [item for item in pack["identified"].get("missing", []) if item not in pack["identified"].get("workbookErrors", [])]
        for prefix, name in zip(WORKBOOK_PREFIXES, SHEET_NAMES.values()):
            filename = pack["identified"].get("workbooks", {}).get(prefix)
            if not isinstance(filename, str) or safe_filename(filename) != filename:
                workbook_errors.append(f"{prefix}* is missing")
                continue
            try:
                converted = workbook_markdown(raw / "xlsx" / filename)
                (raw / "sheets" / name).write_text(converted, encoding="utf-8")
            except CONVERSION_ERRORS as exc:
                (raw / "sheets" / name).unlink(missing_ok=True)
                workbook_errors.append(f"{filename} (sheet convert failed: {exc})")
        pack["identified"].update(workbookErrors=workbook_errors, missing=list(dict.fromkeys([*missing, *workbook_errors])))
    evidence = Evidence.read(raw)
    changes = load_json(raw / "changes.json", optional=True)
    next_digest, candidates, scope = build_digest(evidence, pack, changes)
    digest_path = raw / "digest.md"
    if (
        candidates != prior.get("candidates") or before != evidence or workbook_blockers(pack["identified"])
        or not digest_path.is_file() or next_digest != digest_path.read_text(encoding="utf-8-sig")
    ):
        reset_register(pack, {"identified": dict(pack["identified"]), "page": pack["page"]})
    pack["identified"].update(**scope, candidateIds=[row["id"] for row in candidates], candidateCount=len(candidates))
    write_grill(root, pack)
    digest_path.write_text(next_digest, encoding="utf-8")
    write_json(raw / "candidates.json", {"candidates": candidates})
    print(f"[requirements:digest] {raw / 'digest.md'} ({len(candidates)} cross-check candidates) | status={pack['status']}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    fetch = commands.add_parser("fetch", help="Fetch the DR, UX images, and required workbooks.")
    fetch.add_argument("target", nargs="?", help="Function Key or Confluence page URL")
    fetch.add_argument("--url")
    fetch.add_argument("--function-key")
    fetch.add_argument("--jira-issue-key")
    fetch.add_argument("--force", action="store_true")
    fetch.add_argument("--no-figma", action="store_true", help="Accepted for compatibility; this workflow only uses DR images.")
    digest = commands.add_parser("digest", help="Rebuild the digest from previously fetched evidence.")
    digest.add_argument("function_key")
    digest.add_argument("--reconvert", action="store_true")
    grill = commands.add_parser("grill", help="Persist exact answers and advance the requirements register.")
    grill.add_argument("function_key")
    grill.add_argument("edits", nargs=argparse.REMAINDER, metavar="review options")
    grill.epilog = ('Use --checked all|<ids>, --resolve <ID> --answer "<answer>", --decision "<question>" --answer "<answer>", '
                    '--candidate <CHK-ID> --disposition conflict|gap|dismissed, or --reject/--reopen --reason "<reason>".')
    args = parser.parse_args(argv)
    specs = Path(os.getenv("TOP_SPEC_ROOT") or os.getenv("TOP_UI_SPEC_ROOT") or PROJECT_ROOT / "specs").resolve()
    try:
        if args.command == "fetch":
            target = args.target or ""
            is_url = target.lower().startswith(("http://", "https://"))
            url = args.url or (target if is_url else "")
            key = args.function_key or (target if not is_url else "")
            if not url and not key:
                raise ValueError("Supply --url <DR_URL> or a Function Key.")
            if env_file := os.getenv("CONFLUENCE_ENV_FILE"):
                load_dotenv(env_file, encoding="utf-8-sig")
            load_dotenv(PROJECT_ROOT / ".env", encoding="utf-8-sig")
            session, base = confluence_session()
            with session:
                session.mount("https://", HTTPAdapter(max_retries=Retry(
                    total=2, backoff_factor=0.25, status_forcelist=(429, 502, 503, 504), allowed_methods={"GET"},
                    raise_on_status=False,
                )))
                fetch_requirements(Confluence(session, base), specs, url=url, key=key, jira_key=args.jira_issue_key or "", force=args.force)
            return 0
        if not valid_function_key(args.function_key):
            raise ValueError("Function key contains unsupported characters.")
        root = specs / args.function_key
        if args.command == "digest":
            refresh_digest(root, args.reconvert)
        else:
            pack = load_pack(root)
            errors = apply_edits(pack, parse_edits(args.edits))
            write_grill(root, pack)
            print(f"[requirements:grill] {args.function_key} | status={pack['status']} | {root / 'grill.md'}")
            if errors:
                print("Grill review is incomplete:\n  - " + "\n  - ".join(errors))
            return 2 if pack["status"] == "rejected" else 0
    except (OSError, ValueError, requests.RequestException) as exc:
        print(f"[requirements:{args.command}] {exc}", file=sys.stderr)
        return 2
    return 0
