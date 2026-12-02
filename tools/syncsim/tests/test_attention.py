"""Needs attention for asset rows against tools/fixtures/attention-asset-cases.json (phase 8)."""

import json

import pytest

from syncsim.client import asset_needs_attention
from syncsim.stack import REPO

CASES = json.loads((REPO / "tools/fixtures/attention-asset-cases.json").read_text())["cases"]


def test_cases_have_both_answers():
    assert {c["asset_failed"] for c in CASES} == {True, False}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_case(case):
    row = {"id": "a", "role": case["role"], "state": case["state"]}
    assert asset_needs_attention(row) is case["asset_failed"]
