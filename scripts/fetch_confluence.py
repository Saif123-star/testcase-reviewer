#!/usr/bin/env python3
"""Fetch a Confluence page by URL and write local markdown + JSON artifacts.

Optionally downloads page image attachments into <out>/images/.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse
from xml.sax.saxutils import unescape
from html import unescape

import html2text
import requests
from dotenv import load_dotenv

PAGE_ID_RE = re.compile(r"/pages/(\d+)")
WIKI_SPACE_TITLE_RE = re.compile(
    r"/wiki/spaces/([^/]+)/pages/\d+/([^/?#]+)", re.IGNORECASE
)
SPACE_TITLE_RE = re.compile(r"/spaces/([^/]+)/pages/\d+/([^/?#]+)", re.IGNORECASE)
UNSAFE_FILENAME_RE = re.compile(r'[<>:"/\\|?*]')


def env(name: str, default: str | None = None) -> str | None:
    value = os.getenv(name, default)
    if value is None:
        return None
    value = value.strip()
    return value or None


def env_flag(name: str, default: bool = False) -> bool:
    value = env(name)
    if value is None:
        return default
    return value.lower() in {"1", "true", "yes", "on"}


def decode_url(url: str) -> str:
    url = url.strip()
    if "safelinks.protection.outlook.com" not in url.lower():
        return url
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    if "url" in qs and qs["url"]:
        return unquote(qs["url"][0])
    return url


def parse_page_ref(url: str) -> dict[str, str]:
    parsed = urlparse(url.strip())
    path = unquote(parsed.path or "")

    page_id_match = PAGE_ID_RE.search(path)
    if page_id_match:
        return {"mode": "id", "page_id": page_id_match.group(1)}

    for pattern in (WIKI_SPACE_TITLE_RE, SPACE_TITLE_RE):
        match = pattern.search(path)
        if match:
            return {
                "mode": "title",
                "space_key": match.group(1),
                "title": match.group(2).replace("+", " "),
            }

    raise ValueError(
        "Could not parse Confluence page id or space/title from URL. "
        "Expected .../pages/<id>/... or .../spaces/<key>/pages/<id>/<title>"
    )


def confluence_session() -> tuple[requests.Session, str]:
    base = env("CONFLUENCE_BASE_URL")
    email = env("CONFLUENCE_EMAIL")
    token = env("CONFLUENCE_API_TOKEN")
    if not base or not email or not token:
        missing = [
            name
            for name, val in [
                ("CONFLUENCE_BASE_URL", base),
                ("CONFLUENCE_EMAIL", email),
                ("CONFLUENCE_API_TOKEN", token),
            ]
            if not val
        ]
        raise SystemExit(
            "Missing credentials in environment: "
            + ", ".join(missing)
            + ". Copy .env.example to .env and fill values."
        )

    session = requests.Session()
    session.auth = (email, token)
    session.headers.update({"Accept": "application/json"})
    ca_bundle = env("CONFLUENCE_CA_BUNDLE")
    if ca_bundle:
        session.verify = ca_bundle
    elif env_flag("CONFLUENCE_SKIP_TLS_VERIFY"):
        session.verify = False
    timeout = float(env("CONFLUENCE_TIMEOUT_SECONDS", "30") or "30")
    session.request = _with_timeout(session.request, timeout)  # type: ignore[method-assign]
    return session, base.rstrip("/")


def _with_timeout(request_fn, timeout: float):
    def wrapped(method, url, **kwargs):
        kwargs.setdefault("timeout", timeout)
        return request_fn(method, url, **kwargs)

    return wrapped


def fetch_page(session: requests.Session, base: str, ref: dict[str, str]) -> dict[str, Any]:
    if ref["mode"] == "id":
        api = f"{base}/rest/api/content/{ref['page_id']}"
        params = {"expand": "body.storage,version,space,metadata.labels"}
        response = session.get(api, params=params)
    else:
        api = f"{base}/rest/api/content"
        params = {
            "spaceKey": ref["space_key"],
            "title": ref["title"],
            "expand": "body.storage,version,space,metadata.labels",
        }
        response = session.get(api, params=params)

    if response.status_code == 401:
        raise SystemExit("Confluence auth failed (401). Check email/API token.")
    if response.status_code == 403:
        raise SystemExit("Confluence access denied (403). Check page permissions.")
    if response.status_code == 404:
        raise SystemExit("Confluence page not found (404). Check the URL.")
    response.raise_for_status()
    payload = response.json()

    if ref["mode"] == "title":
        results = payload.get("results") or []
        if not results:
            raise SystemExit(
                f"No Confluence page found for space={ref['space_key']!r} "
                f"title={ref['title']!r}."
            )
        return results[0]
    return payload


def html_to_markdown(html: str) -> str:
    converter = html2text.HTML2Text()
    converter.ignore_links = False
    converter.ignore_images = False
    converter.body_width = 0
    return converter.handle(html or "").strip() + "\n"


ATTACHMENT_FILENAME_RE = re.compile(
    r"""ri:filename\s*=\s*(?:"([^"]+)"|'([^']+)')""",
    re.IGNORECASE,
)


def extract_current_attachment_filenames(storage_html: str) -> list[str]:
    """Return attachment filenames referenced by the current Confluence page body.

    This captures files referenced through Confluence storage-format elements,
    including embedded images and linked Excel, Word, PDF, and other attachments.
    Matching is case-insensitive later during attachment filtering.
    """
    filenames: list[str] = []

    for match in ATTACHMENT_FILENAME_RE.finditer(storage_html or ""):
        filename = match.group(1) or match.group(2)
        filename = unescape(filename).strip()

        if filename:
            filenames.append(filename)

    # Preserve source order while removing case-insensitive duplicates.
    unique: list[str] = []
    seen: set[str] = set()

    for filename in filenames:
        key = normalize_filename_key(filename)
        if key not in seen:
            seen.add(key)
            unique.append(filename)

    return unique


def clear_directory(directory: Path) -> None:
    """Remove previously fetched files so reruns mirror only current source content."""
    if not directory.exists():
        return
    for entry in directory.iterdir():
        if entry.is_dir():
            shutil.rmtree(entry)
        else:
            entry.unlink()


def normalize_filename_key(name: str) -> str:
    return name.strip().casefold()


def write_ux_images_catalog(
    out_dir: Path, filenames: list[str], saved_local: list[str] | None = None
) -> None:
    """Write input/ux_images.md so /create-dr task 11 can embed BR UX images."""
    lines = [
        "# UX / design images from business document",
        "",
        "Use these in Screen Templates **UX Design** section.",
        "Markdown form for DR artifacts:",
        "",
        "```markdown",
        "![filename](input/images/filename)",
        "```",
        "",
    ]
    refs = saved_local if saved_local else filenames
    if not refs:
        lines.append("No image attachments found on the source page.")
    else:
        lines.append("| # | Filename | Local path |")
        lines.append("|---|---|---|")
        for i, name in enumerate(refs, 1):
            lines.append(f"| {i} | {name} | `input/images/{name}` |")
        lines.append("")
        lines.append("## Embed")
        lines.append("")
        for name in refs:
            lines.append(f"![{name}](input/images/{name})")
            lines.append("")
    (out_dir / "ux_images.md").write_text("\n".join(lines), encoding="utf-8")


def write_outputs(out_dir: Path, page: dict[str, Any], source_url: str) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)

    storage_html = (
        ((page.get("body") or {}).get("storage") or {}).get("value") or ""
    )

    markdown = html_to_markdown(storage_html)
    space = page.get("space") or {}
    version = page.get("version") or {}

    current_attachment_filenames = extract_current_attachment_filenames(storage_html)

    current_image_filenames = [
        name
        for name in current_attachment_filenames
        if is_image_attachment(name)
    ]

    meta = {
        "source_url": source_url,
        "id": page.get("id"),
        "title": page.get("title"),
        "space_key": space.get("key"),
        "space_name": space.get("name"),
        "version": version.get("number"),
        "when": version.get("when"),
        "type": page.get("type"),
        "status": page.get("status"),
        "current_attachment_filenames": current_attachment_filenames,
        "storage_image_filenames": current_image_filenames,
    }

    (out_dir / "page.json").write_text(
        json.dumps(page, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    (out_dir / "page.md").write_text(
        f"# {meta.get('title') or 'Confluence page'}\n\n{markdown}",
        encoding="utf-8",
    )

    (out_dir / "meta.json").write_text(
        json.dumps(meta, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    write_ux_images_catalog(out_dir, current_image_filenames)


def attachment_download_url(base: str, download: str) -> str:
    if download.startswith("http"):
        return download
    if download.startswith("/wiki/") and base.endswith("/wiki"):
        return base.removesuffix("/wiki") + download
    if download.startswith("/download"):
        return base + download
    return base + "/" + download.lstrip("/")


def is_image_attachment(title: str, media_type: str | None = None) -> bool:
    if media_type and media_type.lower().startswith("image/"):
        return True
    return Path(title).suffix.lower() in {
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".bmp",
        ".svg",
        ".webp",
    }


def unique_safe_path(directory: Path, title: str) -> Path:
    safe = UNSAFE_FILENAME_RE.sub("_", title) or "attachment.bin"
    path = directory / safe
    if not path.exists():
        return path
    stem = path.stem
    suffix = path.suffix
    index = 2
    while True:
        candidate = directory / f"{stem}_{index}{suffix}"
        if not candidate.exists():
            return candidate
        index += 1


def fetch_attachment_entries(
    session: requests.Session, base: str, page_id: str
) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    start = 0
    limit = 100
    while True:
        response = session.get(
            f"{base}/rest/api/content/{page_id}/child/attachment",
            params={"start": start, "limit": limit},
        )
        response.raise_for_status()
        payload = response.json()
        batch = payload.get("results") or []
        entries.extend(batch)
        size = len(batch)
        if size < limit:
            break
        start += size
    return entries


def download_attachments(
    session: requests.Session,
    base: str,
    page_id: str,
    out_dir: Path,
    *,
    include_images: bool = True,
    include_attachments: bool = True,
    current_attachment_filenames: list[str],
) -> list[dict[str, Any]]:
    """
    Download only attachments referenced by the current Confluence page body.

    Attachments still associated with the page but not referenced in the current
    body are excluded. This prevents older separately named API, Data Map, Item
    Description, and image files from entering the active evidence package.
    """
    attachments_dir = out_dir / "attachments"
    if include_attachments:
        attachments_dir.mkdir(parents=True, exist_ok=True)
        clear_directory(attachments_dir)

    images_dir = out_dir / "images"

    if include_images:
        images_dir.mkdir(parents=True, exist_ok=True)
        clear_directory(images_dir)
    elif images_dir.exists():
        clear_directory(images_dir)

    current_attachment_keys = {
        normalize_filename_key(name)
        for name in current_attachment_filenames
    }

    all_attachment_entries = fetch_attachment_entries(session, base, page_id)

    saved: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    saved_images: list[str] = []
    expected_images = {
        normalize_filename_key(name): name
        for name in current_attachment_filenames
        if is_image_attachment(name)
    }

    for att in all_attachment_entries:
        title = str(att.get("title") or "attachment.bin").strip()
        title_key = normalize_filename_key(title)

        if title_key not in current_attachment_keys:
            skipped.append(
                {
                    "id": att.get("id"),
                    "title": title,
                    "reason": "not_referenced_in_current_page_content",
                }
            )
            continue

        declared_type = (att.get("metadata") or {}).get("mediaType") or ""
        declared_image = (
            Path(title).suffix.lower() != ".xlsx"
            and is_image_attachment(title, declared_type)
        )
        if declared_image:
            expected_images[title_key] = title
        if not include_attachments and not declared_image:
            continue

        download = (att.get("_links") or {}).get("download")

        if not download:
            skipped.append(
                {
                    "id": att.get("id"),
                    "title": title,
                    "reason": "missing_download_link",
                }
            )
            continue

        download_url = attachment_download_url(base, download)
        file_response = session.get(download_url)

        if file_response.status_code != 200:
            skipped.append(
                {
                    "id": att.get("id"),
                    "title": title,
                    "reason": f"download_failed_http_{file_response.status_code}",
                }
            )
            continue

        if not file_response.content:
            skipped.append(
                {
                    "id": att.get("id"),
                    "title": title,
                    "reason": "empty_download_content",
                }
            )
            continue

        media_type = declared_type or file_response.headers.get("Content-Type") or ""
        is_image = declared_image if not include_attachments else is_image_attachment(title, media_type)
        attachment_path = unique_safe_path(attachments_dir if include_attachments else images_dir, title)
        attachment_path.write_bytes(file_response.content)

        image_name: str | None = None

        if include_images and is_image:
            image_path = attachment_path
            if include_attachments:
                image_path = unique_safe_path(images_dir, title)
                image_path.write_bytes(file_response.content)
            image_name = image_path.name
            saved_images.append(image_name)
            expected_images.pop(title_key, None)

        version = att.get("version") or {}

        saved.append(
            {
                "id": att.get("id"),
                "title": title,
                "saved_as": attachment_path.name,
                "path": str(attachment_path),
                "path_posix": attachment_path.as_posix(),
                "media_type": media_type,
                "size": len(file_response.content),
                "attachment_version": version.get("number"),
                "attachment_version_when": version.get("when"),
                "is_image": is_image,
                "referenced_in_current_content": True,
                "image_saved_as": image_name,
                "download_url": download_url,
            }
        )

    manifest_payload = {
        "page_id": page_id,
        "selection_policy": "current_page_storage_references_only",
        "current_page_attachment_filenames": current_attachment_filenames,
        "available_attachment_count": len(all_attachment_entries),
        "downloaded_attachment_count": len(saved),
        "skipped_attachment_count": len(skipped),
        "attachments": saved,
        "skipped_attachments": skipped,
    }

    if include_attachments:
        (attachments_dir / "manifest.json").write_text(
            json.dumps(manifest_payload, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    if include_images:
        image_manifest = {
            "page_id": page_id,
            "selection_policy": "current_page_storage_references_only",
            "images": saved_images,
            "count": len(saved_images),
            "missing_images": list(expected_images.values()),
        }

        (images_dir / "manifest.json").write_text(
            json.dumps(
                image_manifest,
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )

        write_ux_images_catalog(
            out_dir,
            saved_images,
            saved_local=saved_images,
        )

    return saved


def download_images(
    session: requests.Session,
    base: str,
    page_id: str,
    out_dir: Path,
    current_attachment_filenames: list[str],
) -> list[str]:
    manifest = download_attachments(
        session,
        base,
        page_id,
        out_dir,
        include_images=True,
        include_attachments=False,
        current_attachment_filenames=current_attachment_filenames,
    )

    return [
        item["image_saved_as"]
        for item in manifest
        if item.get("image_saved_as")
    ]

def main() -> int:
    load_dotenv()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", help="Confluence page URL (SafeLinks supported)")
    parser.add_argument(
        "--out",
        required=True,
        help="Output directory (e.g. runs/<FunctionKey>/input)",
    )
    parser.add_argument(
        "--download-images",
        action="store_true",
        help="Download only referenced page images into <out>/images/.",
    )
    parser.add_argument(
        "--download-attachments",
        action="store_true",
        help="Download page attachments into <out>/attachments/ as well.",
    )
    args = parser.parse_args()

    url = decode_url(args.url)
    try:
        ref = parse_page_ref(url)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    session, base = confluence_session()
    page = fetch_page(session, base, ref)
    out_dir = Path(args.out)
    # Preserve function.json / function.md if init_run wrote them first
    write_outputs(out_dir, page, url)
    storage_html = (
        ((page.get("body") or {}).get("storage") or {}).get("value") or ""
    )
    current_attachment_filenames = extract_current_attachment_filenames(storage_html)

    image_names: list[str] = []
    attachment_count = 0
    if page.get("id") and (args.download_images or args.download_attachments):
        attachments = download_attachments(
            session=session,
            base=base,
            page_id=str(page["id"]),
            out_dir=out_dir,
            include_images=args.download_images,
            include_attachments=args.download_attachments,
            current_attachment_filenames=current_attachment_filenames,
        )

        attachment_count = len(attachments)

        image_names = [
            item["image_saved_as"]
            for item in attachments
            if item.get("image_saved_as")
        ]

    print(f"Wrote Confluence page to {out_dir.resolve()}")
    print(f"  title: {page.get('title')}")
    print(f"  id: {page.get('id')}")
    if args.download_images:
        print(f"  images: {len(image_names)}")
    if args.download_attachments:
        print(f"  attachments: {attachment_count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
