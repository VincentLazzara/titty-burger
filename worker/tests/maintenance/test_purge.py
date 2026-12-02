"""pytest:worker/maintenance (purge_account): the steps storage, rows and auth run in order against
the local stack, and a failed step resumes where it stopped."""

import os

import pytest
from saver_worker.handlers import maintenance
from saver_worker.handlers.maintenance import make_purge_handler
from saver_worker.jobs import Job, JobContext, RpcError, WorkerApi, run_job
from tests.maintenance.support import (
    FAST,
    claim,
    job_row,
    note_item,
    object_rows,
    put,
    uploaded_asset,
)
from tests.stack import Stack, User

pytestmark = pytest.mark.anyio


async def library_to_delete(stack: Stack, user: User, storage) -> str:
    """Items, assets and objects in both buckets (one nested), then delete_account. Returns the
    purge_account job id."""
    item = note_item(user)
    await uploaded_asset(user, storage, item, b"purge:" + os.urandom(16))
    await put(storage, "derived", f"{user.id}/thumb-{os.urandom(4).hex()}", b"thumb")
    await put(storage, "originals", f"{user.id}/nested/deeper/x", b"nested")
    email = stack.one("select email from auth.users where id = %s", user.id)["email"]
    assert user.rpc("delete_account", {"confirm_email": email})["status"] == "requested"
    row = stack.one(
        "select id from app_private.jobs where user_id = %s and kind = 'purge_account'", user.id
    )
    return str(row["id"])


def deletion(stack: Stack, user: User) -> dict:
    return stack.one(
        "select state, error from app_private.account_deletions where user_id = %s", user.id
    )


def assert_purged(stack: Stack, user: User) -> None:
    assert object_rows(stack, user.id) == []
    assert stack.sql("select 1 from public.items where user_id = %s", user.id) == []
    assert stack.sql("select 1 from public.assets where user_id = %s", user.id) == []
    assert stack.sql("select 1 from auth.users where id = %s", user.id) == []
    assert deletion(stack, user) == {"state": "done", "error": None}


async def test_purge_runs_every_step(stack, user, api, storage):
    job_id = await library_to_delete(stack, user, storage)
    assert len(object_rows(stack, user.id)) == 3
    job = await claim(api, job_id)
    assert job.inputs == {"user_id": user.id}

    outcome = await run_job(job, make_purge_handler(list_batch=2), api, storage, FAST)

    assert outcome == "done", api.failed
    assert job_row(stack, job_id)["state"] == "done"
    assert_purged(stack, user)


async def test_a_failed_step_resumes_where_it_stopped(stack, user, api, storage, monkeypatch):
    job_id = await library_to_delete(stack, user, storage)
    real_delete = maintenance.delete_auth_user

    async def auth_down(_api, _uid):
        raise RpcError("auth_delete_user", 503, None, "")

    monkeypatch.setattr(maintenance, "delete_auth_user", auth_down)
    job = await claim(api, job_id)
    assert await run_job(job, make_purge_handler(), api, storage, FAST) == "queued"
    assert deletion(stack, user) == {
        "state": "auth",
        "error": "Step auth: auth_delete_user failed (HTTP 503).",
    }
    assert object_rows(stack, user.id) == []
    assert stack.sql("select 1 from auth.users where id = %s", user.id) != []

    # The retry skips storage and rows: nothing lists objects or deletes rows again.
    calls: list[str] = []
    real_list = maintenance.list_objects

    async def counting_list(*args, **kw):
        calls.append("list_objects")
        return await real_list(*args, **kw)

    class Spy(type(api)):
        async def rpc(self, name, payload):
            calls.append(name)
            return await super().rpc(name, payload)

    spy = Spy(api, stack, api.users)
    monkeypatch.setattr(maintenance, "list_objects", counting_list)
    monkeypatch.setattr(maintenance, "delete_auth_user", real_delete)
    stack.make_visible("maintenance", job_row(stack, job_id)["msg_id"])
    retry = await claim(spy, job_id)
    assert retry.attempts == 2
    assert await run_job(retry, make_purge_handler(), spy, storage, FAST) == "done"

    assert "list_objects" not in calls and "purge_account_rows" not in calls
    assert calls.count("account_deletion_next") == 2
    assert_purged(stack, user)


async def test_a_deleted_auth_user_counts_as_deleted(stack, user, http):
    """A rerun of step auth after the user is gone (404) does not fail."""
    worker = WorkerApi(stack.url, stack.service_key, http)
    await maintenance.delete_auth_user(worker, user.id)
    await maintenance.delete_auth_user(worker, user.id)
    assert stack.sql("select 1 from auth.users where id = %s", user.id) == []
    with pytest.raises(RpcError):
        await maintenance.delete_auth_user(WorkerApi(stack.url, "bad-key", http), user.id)


async def test_a_superseded_token_stops_without_changes(stack, user, api, storage):
    await library_to_delete(stack, user, storage)
    zero = "00000000-0000-0000-0000-000000000000"
    job = Job(zero, zero, "purge_account", user.id, None, f"account:{user.id}", {}, 1, {}, "x")
    assert await make_purge_handler()(JobContext(job, api, storage)) is None
    assert len(object_rows(stack, user.id)) == 3
    assert deletion(stack, user)["state"] == "requested"
