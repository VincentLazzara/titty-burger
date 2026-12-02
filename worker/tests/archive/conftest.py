"""Fixtures for pytest:worker/archive."""

import pytest
from tests.archive.support import Runner, Site


@pytest.fixture
def site() -> Site:
    return Site()


@pytest.fixture
def run(stack, user, api, storage, site) -> Runner:
    return Runner(stack, user, api, storage, site)
