"""scenario:* in the Python driver (WP-0.5e). Each scenario creates its own users on the local
stack. A scenario whose `drivers` (schema.json) leaves out python is not run here."""

import json

import pytest

from syncsim.scenario import SCENARIOS, Runner, load, scenario_ids

ALL_DRIVERS = ["python", "swift", "typescript"]


def drivers(scenario_id: str) -> list[str]:
    """The drivers that run a scenario: its `drivers`, else all of them."""
    return json.loads((SCENARIOS / f"{scenario_id}.json").read_text()).get("drivers", ALL_DRIVERS)


def test_drivers_default_to_all_and_the_page_scenario_leaves_out_swift():
    assert drivers("clock_skew") == ALL_DRIVERS
    assert drivers("collection_page_two_browsers") == ["python", "typescript"]


@pytest.mark.parametrize("scenario_id", [s for s in scenario_ids() if "python" in drivers(s)])
def test_scenario(stack, scenario_id):
    Runner(stack, load(scenario_id)).run()
