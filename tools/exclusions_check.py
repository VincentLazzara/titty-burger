#!/usr/bin/env python3
"""Fail when a UI string contains an excluded-feature term (TEST-22, spec Rev 06).

Scans:
  apple/**/*.xcstrings                     every string table: keys and every stringUnit value
  extension/src/_locales/*/messages.json   every "message" value
  extension/src/**/*.html                  text and user-visible attributes
  web/src/messages/*.json                  every value of the web library's catalog (WP-10.3)
  web/index.html                           text and user-visible attributes
Build output and dependencies (.build, DerivedData, node_modules) are skipped.

Terms match case-insensitively as substrings. Each line of the allow-list is a phrase that is
removed from a string before matching; use it for false positives, never remove a term.

Usage: python3 tools/exclusions_check.py [--root DIR]
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Iterator
from fnmatch import fnmatch
from html.parser import HTMLParser
from pathlib import Path

# Spec Rev 06 (2026-10-16) allows labeled AI research, suggested attributes and chat, so
# "summar", "assistant", "chat", "generated tag", "generate tags", "generated title", "AI " and
# "artificial intelligence" are no longer checked. What stays excluded:
TERMS = [
    "ask your library",
    "semantic",
    "Pinterest",
]
ALLOWLIST = "tools/fixtures/exclusions-allowlist.txt"
HTML_ATTRS = {"alt", "aria-description", "aria-label", "label", "placeholder", "title", "value"}
MASK = "\0"
SKIP_DIRS = {".build", "DerivedData", "node_modules"}
# Shopping and auction pages recorded from the sites for adapter tests: their text is not ours.
RECORDED_PAGES = "extension/src/adapters/fixtures"


def load_allowlist(path: Path) -> list[str]:
    if not path.exists():
        return []
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return [line.lower() for line in lines if line and not line.startswith("#")]


def find_terms(text: str, allowed: list[str]) -> list[str]:
    masked = text.lower()
    for phrase in allowed:
        masked = masked.replace(phrase, MASK)
    return [term for term in TERMS if term.lower() in masked]


def xcstrings_strings(path: Path) -> Iterator[tuple[str, str]]:
    def units(node: object) -> Iterator[str]:
        if isinstance(node, dict):
            unit = node.get("stringUnit")
            if isinstance(unit, dict) and isinstance(unit.get("value"), str):
                yield unit["value"]
            for child in node.values():
                yield from units(child)
        elif isinstance(node, list):
            for child in node:
                yield from units(child)

    catalog = json.loads(path.read_text(encoding="utf-8"))
    for key, entry in catalog.get("strings", {}).items():
        yield key, key
        for value in units(entry):
            yield key, value


def messages_strings(path: Path) -> Iterator[tuple[str, str]]:
    for key, entry in json.loads(path.read_text(encoding="utf-8")).items():
        if isinstance(entry, dict) and isinstance(entry.get("message"), str):
            yield key, entry["message"]


class _TextCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.found: list[tuple[str, str]] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "style"):
            self._skip += 1
        line = f"line {self.getpos()[0]}"
        self.found += [(line, v) for k, v in attrs if k in HTML_ATTRS and v]

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style") and self._skip:
            self._skip -= 1

    def handle_data(self, data: str) -> None:
        if not self._skip and data.strip():
            self.found.append((f"line {self.getpos()[0]}", data.strip()))


def html_strings(path: Path) -> Iterator[tuple[str, str]]:
    parser = _TextCollector()
    parser.feed(path.read_text(encoding="utf-8"))
    parser.close()
    yield from parser.found


def files(base: Path, pattern: str) -> list[Path]:
    """Files under base whose name matches pattern, without descending into SKIP_DIRS."""
    found = []
    for folder, dirs, names in os.walk(base):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        found += [Path(folder, n) for n in names if fnmatch(n, pattern)]
    return sorted(found)


def web_strings(path: Path) -> Iterator[tuple[str, str]]:
    for key, value in json.loads(path.read_text(encoding="utf-8")).items():
        if isinstance(value, str):
            yield key, value


def catalogs(root: Path) -> Iterator[tuple[Path, Iterator[tuple[str, str]]]]:
    for path in files(root / "apple", "*.xcstrings"):
        yield path, xcstrings_strings(path)
    for path in sorted(root.glob("extension/src/_locales/*/messages.json")):
        yield path, messages_strings(path)
    for path in sorted(root.glob("web/src/messages/*.json")):
        yield path, web_strings(path)
    if (root / "web/index.html").exists():
        yield root / "web/index.html", html_strings(root / "web/index.html")
    recorded = root / RECORDED_PAGES
    for path in files(root / "extension/src", "*.html"):
        if not path.is_relative_to(recorded):
            yield path, html_strings(path)


def check(root: Path) -> list[str]:
    allowed = load_allowlist(root / ALLOWLIST)
    problems = []
    for path, strings in catalogs(root):
        for where, text in strings:
            for term in find_terms(text, allowed):
                rel = path.relative_to(root)
                problems.append(f'{rel}: {where}: "{text}" contains "{term}"')
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args(argv)
    problems = check(args.root.resolve())
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        print(f"FAIL: {len(problems)} excluded-feature term(s) in UI strings", file=sys.stderr)
        return 1
    print("OK: no excluded-feature terms in UI strings")
    return 0


if __name__ == "__main__":
    sys.exit(main())
