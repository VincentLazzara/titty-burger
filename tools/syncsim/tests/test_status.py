"""02 §12 status derivation against tools/fixtures/status-cases.json."""

import json

import pytest

from syncsim.stack import REPO
from syncsim.status import derive

CASES = json.loads((REPO / "tools/fixtures/status-cases.json").read_text())["cases"]
TYPES = {
    "image",
    "snip",
    "bookmark",
    "link",
    "note",
    "text",
    "file",
    "product",
    "auction",
    "article",
    "video",
}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_case(case):
    assert derive(case["input"]) == case["expect"]


def test_cases_cover_every_branch_and_type():
    assert {c["input"]["type"] for c in CASES} == TYPES
    assert {c["expect"]["sync"] for c in CASES} == {
        "needs_attention",
        "waiting",
        "syncing",
        "saved_here",
        "synced",
    }
    assert {c["expect"]["content"] for c in CASES} == {
        "missing",
        "arriving",
        "not_downloaded",
        "complete_here",
    }
    assert {c["expect"]["available_offline"] for c in CASES} == {True, False}
