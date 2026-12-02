"""tools/fixtures/sync-scenarios: every scenario of 02 exists, matches schema.json, and the schema
is strict."""

import json
import re

import pytest
from jsonschema import Draft202012Validator

from syncsim.scenario import SCENARIOS, scenario_ids, validator
from syncsim.stack import REPO


def required_ids() -> list[str]:
    """The ids in the 'Required scenarios' table of docs/dev-plan/02."""
    text = (REPO / "docs/dev-plan/02-data-model-and-sync.md").read_text()
    table = text.split("Required scenarios", 1)[1]
    return re.findall(r"^\| `([a-z0-9_]+)` \|", table, flags=re.M)


def test_schema_is_valid():
    Draft202012Validator.check_schema(json.loads((SCENARIOS / "schema.json").read_text()))


def test_every_required_scenario_exists():
    ids = required_ids()
    assert len(ids) >= 31
    assert sorted(ids) == scenario_ids()


@pytest.mark.parametrize("scenario_id", scenario_ids())
def test_scenario_matches_schema(scenario_id):
    scenario = json.loads((SCENARIOS / f"{scenario_id}.json").read_text())
    assert scenario["id"] == scenario_id
    errors = [e.message for e in validator().iter_errors(scenario)]
    assert errors == []


BASE = {
    "id": "x",
    "covers": [],
    "description": "",
    "users": ["A"],
    "devices": [{"name": "d", "user": "A"}],
}


@pytest.mark.parametrize(
    "steps, expect",
    [
        ([{"do": "teleport", "device": "d"}], []),
        ([{"do": "sync"}], []),
        ([{"do": "create", "device": "d", "entity": "items", "ref": "i"}], []),
        ([{"do": "resolve_conflict", "device": "d", "item": "n", "keep": "a", "combine": "b"}], []),
        ([{"do": "run_cron", "name": "sweep_trash", "at": "tomorrow"}], []),
        ([], [{"device": "d", "job": {"item": "i", "kind": "polish"}, "job_state": "done"}]),
        ([], [{"device": "d", "outbox_empy": True}]),
        ([], [{"server_row": True, "entity": "items"}]),
        ([], [{"entity": "items", "ref": "i", "visible_to": ["A"], "fields": {}}]),
    ],
)
def test_schema_rejects(steps, expect):
    assert list(validator().iter_errors({**BASE, "steps": steps, "expect": expect}))
