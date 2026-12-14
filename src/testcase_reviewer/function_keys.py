from __future__ import annotations

import re
from urllib.parse import unquote_plus

FUNCTION_KEY = re.compile(r"[A-Za-z][A-Za-z0-9._-]{2,31}")
_BRACKETED_KEY = re.compile(rf"\[({FUNCTION_KEY.pattern})\]")
_TOYOTA_KEY = re.compile(r"\b([A-Z]{2,8}[0-9]{6,10})\b", re.IGNORECASE | re.ASCII)
_SLUG_KEY = re.compile(rf"^({FUNCTION_KEY.pattern})(?:\b|[+_\- ]|$)", re.ASCII)
_DEVICE_NAME = re.compile(r"^(?:AUX|CON|NUL|PRN|COM[1-9]|LPT[1-9])(?:\.|$)", re.IGNORECASE)


def valid_function_key(key: str) -> bool:
    return bool(FUNCTION_KEY.fullmatch(key) and not _DEVICE_NAME.match(key) and not key.endswith("."))


def extract_function_key(*, title: str = "", url: str = "", markdown: str = "") -> str | None:
    decoded_url = unquote_plus(url)
    slug = decoded_url.rstrip("/").rsplit("/", 1)[-1]
    for pattern, text in (
        (_BRACKETED_KEY, title), (_TOYOTA_KEY, title),
        (_TOYOTA_KEY, slug), (_TOYOTA_KEY, decoded_url), (_SLUG_KEY, slug),
        (_BRACKETED_KEY, markdown), (_TOYOTA_KEY, markdown),
    ):
        match = pattern.search(text)
        if match and valid_function_key(match[1]):
            return match[1].upper() if pattern is _TOYOTA_KEY else match[1]
    return None
