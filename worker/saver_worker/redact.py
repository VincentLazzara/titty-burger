"""Log redaction (docs/dev-plan/10 WP-0.12). Titles, notes, URLs and tokens never reach a log.

A key that names one of them loses its value; a string value loses URLs, tokens and email
addresses and is cut to MAX_CHARS characters. The rules are tools/fixtures/log-redaction-cases.json,
which the Swift and TypeScript layers read too (worker/tests/test_redact.py checks this copy).
"""

from __future__ import annotations

import re
from typing import Any

REDACTED = "[redacted]"
MAX_CHARS = 120
# The traceback holds code lines only (never exception messages). It keeps its length.
UNCUT_KEYS = frozenset({"traceback"})

KEY_WORDS = (
    "authorization",
    "cookie",
    "token",
    "secret",
    "password",
    "apikey",
    "key",
    "url",
    "uri",
    "href",
    "title",
    "note",
    "body",
    "text",
    "html",
    "email",
    "name",
)

RULES = (
    (
        "authorization",
        r"\bauthorization\s*[:=]\s*(?:bearer\s+|basic\s+)?\S+",
        "i",
        "Authorization: [redacted]",
    ),
    ("bearer", r"\bbearer\s+[A-Za-z0-9._~+/=-]+", "i", "Bearer [redacted]"),
    ("jwt", r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*", "", "[jwt]"),
    ("url", r"[A-Za-z][A-Za-z0-9+.-]*://\S+", "", "[url]"),
    ("email", r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", "", "[email]"),
)

_COMPILED = [
    (re.compile(pattern, re.IGNORECASE if "i" in flags else 0), replace)
    for _name, pattern, flags, replace in RULES
]


def redact_text(text: str) -> str:
    for expression, replace in _COMPILED:
        text = expression.sub(lambda _m, r=replace: r, text)
    return text


def _cut(text: str) -> str:
    return text[:MAX_CHARS] + "…" if len(text) > MAX_CHARS else text


def redact_field(key: str, value: Any) -> Any:
    """One field as it is written: sensitive keys and values removed, strings cut."""
    if value is None:
        return None
    plain = key.lower().replace("_", "").replace("-", "")
    if any(word in plain for word in KEY_WORDS):
        return REDACTED
    if isinstance(value, bool | int | float):
        return value
    if isinstance(value, str):
        text = redact_text(value)
        return text if key in UNCUT_KEYS else _cut(text)
    if isinstance(value, dict):
        return {str(k): redact_field(str(k), v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [redact_field(key, v) for v in value]
    return "[omitted]"


def redact_fields(fields: dict[str, Any]) -> dict[str, Any]:
    return {k: redact_field(k, v) for k, v in fields.items()}
