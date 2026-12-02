#!/usr/bin/env python3
"""Check that the dev plan covers the spec.

Exits 1 when:
  * a requirement (CAP/LIB/SHOP/READ/SYS), DEC or TEST id defined in the spec is referenced
    by no WP;
  * a WP references an id the spec does not define;
  * a TEST id has no section, no WPs or no evidence in the acceptance matrix;
  * the matrix cites evidence that no WP's Acceptance block owns, lists a WP that owns none of the
    section's evidence, or omits a WP that owns a cited evidence id exactly;
  * a WP lacks a template field or an evidence id, is defined twice, depends on an unknown WP,
    or is missing from progress.md; or progress.md lists an unknown WP.

An evidence token ending in '*' owns every id with that prefix (`checklist:SWEEP-*`).

Usage: python3 tools/coverage.py [--root DIR] [--map]
Standard library only.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

SPEC = "capture-extension-product-notes.md"
PHASE_GLOB = "docs/dev-plan/*-phase-*.md"
MATRIX = "docs/dev-plan/20-acceptance-matrix.md"
PROGRESS = "docs/dev-plan/progress.md"

WP_FIELDS = [
    "Goal",
    "Spec refs",
    "Depends on",
    "In scope",
    "Out of scope",
    "Design notes",
    "Files",
    "Acceptance",
    "Done when",
]
MATRIX_FIELDS = ["Spec refs", "Check", "Pass", "Surfaces", "WPs", "Evidence", "Result"]

PREFIXES = "CAP|LIB|SHOP|READ|SYS|DEC|TEST"
SPEC_HEADING = re.compile(r"^###\s+((?:CAP|LIB|SHOP|READ|SYS|DEC)-\d{2})\b", re.M)
SPEC_TEST = re.compile(r"\*\*(TEST-\d{2})\*\*")
WP_HEADING = re.compile(r"^###\s+(WP-\d+\.\d+[a-z]?)\b", re.M)
TEST_HEADING = re.compile(r"^###\s+(TEST-\d{2})\b", re.M)
ANY_HEADING = re.compile(r"^#{1,3}\s", re.M)
WP_ID = re.compile(r"\bWP-\d+\.\d+[a-z]?\b")
EVIDENCE = re.compile(
    r"`((?:pgtap|scenario|pytest|vitest|e2e|xctest|deno|ci|checklist|spike|doc):[^`\s]+)`"
)
ID_GROUP = re.compile(
    rf"\b({PREFIXES})-(\d{{2}})((?:\s*/\s*\d{{2}})*)"
    rf"(?:\s*(?:–|—|\.\.)\s*(?:(?:{PREFIXES})-)?(\d{{2}}))?"
)


def wp_sort_key(wp_id: str) -> tuple[int, int, str]:
    major, minor = wp_id[3:].split(".")
    digits = re.match(r"\d+", minor).group(0)
    return int(major), int(digits), minor[len(digits) :]


def sections(text: str, heading: re.Pattern) -> list[tuple[str, str]]:
    """(id, body) per heading match; a body runs to the next heading of level 1-3."""
    bounds = [m.start() for m in ANY_HEADING.finditer(text)] + [len(text)]
    out = []
    for m in heading.finditer(text):
        end = min(b for b in bounds if b > m.start())
        out.append((m.group(1), text[m.end() : end]))
    return out


def field_blocks(body: str, labels: list[str]) -> dict[str, str]:
    """Split a section body on '**Label:**' markers at line start."""
    alternatives = "|".join(re.escape(label) for label in labels)
    marker = re.compile(r"^\*\*(" + alternatives + r"):\*\*", re.M)
    found = list(marker.finditer(body))
    blocks = {}
    for i, m in enumerate(found):
        end = found[i + 1].start() if i + 1 < len(found) else len(body)
        blocks.setdefault(m.group(1), body[m.end() : end])
    return blocks


def expand_ids(text: str) -> set[str]:
    """Spec ids in text, expanding 'CAP-04/06' and 'CAP-01–03' forms."""
    ids = set()
    for m in ID_GROUP.finditer(text):
        prefix, first, slashes, last = m.group(1), m.group(2), m.group(3) or "", m.group(4)
        nums = [int(first)] + [int(n) for n in re.findall(r"\d{2}", slashes)]
        if last:
            nums += list(range(nums[-1], int(last) + 1))
        ids.update(f"{prefix}-{n:02d}" for n in nums)
    return ids


def owners_of(token: str, wps: dict) -> tuple[set[str], set[str]]:
    """(exact owners, wildcard owners) of an evidence token."""
    exact, wild = set(), set()
    for wp_id, wp in wps.items():
        for owned in wp["evidence"]:
            if owned == token:
                exact.add(wp_id)
            elif owned.endswith("*") and token.startswith(owned[:-1]):
                wild.add(wp_id)
    return exact, wild


def main() -> int:
    parser = argparse.ArgumentParser(description="Check dev-plan coverage of the spec.")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument("--map", action="store_true", help="print which WPs cover each spec id")
    args = parser.parse_args()
    root: Path = args.root
    errors: list[str] = []

    spec = (root / SPEC).read_text(encoding="utf-8")
    defined = sorted(set(SPEC_HEADING.findall(spec)))
    reqs = [i for i in defined if not i.startswith("DEC")]
    decs = [i for i in defined if i.startswith("DEC")]
    tests = sorted(set(SPEC_TEST.findall(spec)))
    spec_ids = set(reqs) | set(decs) | set(tests)

    # Work packages
    wps: dict[str, dict] = {}
    phase_files = sorted(root.glob(PHASE_GLOB))
    if not phase_files:
        errors.append(f"no phase docs match {PHASE_GLOB}")
    for path in phase_files:
        for wp_id, body in sections(path.read_text(encoding="utf-8"), WP_HEADING):
            if wp_id in wps:
                errors.append(f"{wp_id}: defined in {wps[wp_id]['file']} and {path.name}")
                continue
            blocks = field_blocks(body, WP_FIELDS)
            missing = [f for f in WP_FIELDS if f not in blocks]
            if missing:
                errors.append(f"{wp_id} ({path.name}): missing {', '.join(missing)}")
            refs = expand_ids(blocks.get("Spec refs", ""))
            acceptance = blocks.get("Acceptance", "")
            wps[wp_id] = {
                "file": path.name,
                "refs": refs | {i for i in expand_ids(acceptance) if i.startswith("TEST")},
                "evidence": set(EVIDENCE.findall(acceptance)),
                "depends": set(WP_ID.findall(blocks.get("Depends on", ""))),
            }
            if not wps[wp_id]["evidence"]:
                errors.append(f"{wp_id}: Acceptance names no evidence id")

    for wp_id, wp in wps.items():
        for dep in sorted(wp["depends"] - set(wps), key=wp_sort_key):
            errors.append(f"{wp_id}: depends on unknown {dep}")
        if wp_id in wp["depends"]:
            errors.append(f"{wp_id}: depends on itself")

    # Spec ids → WPs
    covered: dict[str, set[str]] = defaultdict(set)
    for wp_id, wp in wps.items():
        for i in wp["refs"]:
            covered[i].add(wp_id)
    for i in reqs + decs + tests:
        if not covered.get(i):
            errors.append(f"{i}: no WP references it")
    for i in sorted(set(covered) - spec_ids):
        errors.append(
            f"{i}: referenced by {', '.join(sorted(covered[i], key=wp_sort_key))} "
            f"but not defined in the spec"
        )

    # Acceptance matrix
    matrix_sections = sections((root / MATRIX).read_text(encoding="utf-8"), TEST_HEADING)
    seen_tests: set[str] = set()
    evidence_count = 0
    for test_id, body in matrix_sections:
        where = f"matrix {test_id}"
        if test_id in seen_tests:
            errors.append(f"{where}: section appears twice")
        seen_tests.add(test_id)
        blocks = field_blocks(body, MATRIX_FIELDS)
        missing = [f for f in MATRIX_FIELDS if f not in blocks]
        if missing:
            errors.append(f"{where}: missing {', '.join(missing)}")
        evidence = EVIDENCE.findall(blocks.get("Evidence", ""))
        listed = set(WP_ID.findall(blocks.get("WPs", "")))
        evidence_count += len(evidence)
        if not evidence:
            errors.append(f"{where}: no evidence")
        if not listed:
            errors.append(f"{where}: no WPs listed")
        for wp_id in sorted(listed - set(wps), key=wp_sort_key):
            errors.append(f"{where}: unknown {wp_id}")
        producing: set[str] = set()
        for token in evidence:
            exact, wild = owners_of(token, wps)
            if not exact and not wild:
                errors.append(f"{where}: evidence {token} is not owned by any WP")
            producing |= exact | wild
            for wp_id in sorted(exact - listed, key=wp_sort_key):
                errors.append(f"{where}: {wp_id} owns {token} but is not listed under WPs")
        for wp_id in sorted((listed & set(wps)) - producing, key=wp_sort_key):
            errors.append(f"{where}: {wp_id} is listed but owns none of the cited evidence")
    for t in tests:
        if t not in seen_tests:
            errors.append(f"matrix: no section for {t}")
    for t in sorted(seen_tests - set(tests)):
        errors.append(f"matrix: {t} is not in the spec")

    # progress.md
    rows = re.findall(
        r"^\|\s*(WP-\d+\.\d+[a-z]?)\s*\|", (root / PROGRESS).read_text(encoding="utf-8"), re.M
    )
    listed_rows: set[str] = set()
    for r in rows:
        if r in listed_rows:
            errors.append(f"progress.md: {r} listed twice")
        listed_rows.add(r)
    for wp_id in sorted(set(wps) - listed_rows, key=wp_sort_key):
        errors.append(f"progress.md: missing {wp_id}")
    for wp_id in sorted(listed_rows - set(wps), key=wp_sort_key):
        errors.append(f"progress.md: {wp_id} is not defined in any phase doc")

    if args.map:
        for i in reqs + decs + tests:
            print(f"{i}: {', '.join(sorted(covered.get(i, ()), key=wp_sort_key)) or '-'}")
        print()

    if errors:
        for e in errors:
            print(f"ERROR {e}", file=sys.stderr)
        print(f"FAILED: {len(errors)} problem(s)", file=sys.stderr)
        return 1
    print(
        f"OK: {len(reqs)} requirements, {len(decs)} decisions and {len(tests)} behavior checks "
        f"covered by {len(wps)} WPs; {len(seen_tests)} matrix sections cite "
        f"{evidence_count} evidence ids."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
