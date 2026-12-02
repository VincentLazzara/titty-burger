import httpx
import pytest
from saver_worker.jobs import WorkerApi
from saver_worker.storage import Storage
from tests.stack import OwnJobsApi, Stack, User


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(scope="session")
def stack() -> Stack:
    return Stack()


@pytest.fixture
def user(stack: Stack):
    u = User(stack)
    yield u
    u.cleanup()


@pytest.fixture
async def http():
    async with httpx.AsyncClient(timeout=60) as client:
        yield client


@pytest.fixture
def storage(stack: Stack, http: httpx.AsyncClient) -> Storage:
    return Storage(stack.url, stack.service_key, http)


@pytest.fixture
def api(stack: Stack, http: httpx.AsyncClient, user: User) -> OwnJobsApi:
    return OwnJobsApi(WorkerApi(stack.url, stack.service_key, http), stack, {user.id})
