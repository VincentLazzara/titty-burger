import pytest

from syncsim.stack import Stack


@pytest.fixture(scope="session")
def stack() -> Stack:
    """The local stack (`supabase start`). Tests that need it fail when it is not running."""
    return Stack.load()
