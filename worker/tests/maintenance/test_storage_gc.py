"""pytest:worker/maintenance (storage_gc): GC removes only unreferenced objects older than 24 h.

The local stack is shared. The handler lists candidates of the whole stack, at most 1000 in bucket
and path order, so other tests' old orphans can fill a listing before this user's objects. The stack
tests therefore see only this test user's candidates (FilteredApi): the listing runs in a database
transaction that dates other users' objects now and rolls back, so nothing of the stack changes and
other objects are never removed by these tests.
"""

import json
import os
import uuid
from typing import Any

import pytest
from saver_worker.handlers.maintenance import make_storage_gc_handler
from saver_worker.jobs import JobContext, JobError, RpcError, run_job
from tests.maintenance.support import (
    FAST,
    backdate,
    claim,
    job_row,
    maintenance_api,
    note_item,
    present,
    put,
    schedule,
    sha,
    uploaded_asset,
)
from tests.stack import OwnJobsApi

pytestmark = pytest.mark.anyio


# Other users' old objects, dated now inside the listing's transaction (locked in path order, so two
# listings at once do not deadlock). The transaction rolls back.
HIDE_OTHERS = """
with o as (
  select o.id from storage.objects o
  where o.bucket_id in ('originals', 'derived') and o.created_at < now() - interval '24 hours'
    and not starts_with(o.name, %s)
  order by o.bucket_id, o.name
  for update)
update storage.objects s set created_at = now() from o where s.id = o.id
"""


class FilteredApi(OwnJobsApi):
    """storage_gc_candidates answers with this user's objects only, however many other old objects
    the stack holds. `after_list` runs between the listing and the removal (a save that races the
    GC)."""

    def __init__(self, api: OwnJobsApi, prefix: str, after_list=None) -> None:
        super().__init__(api, api.stack, api.users)
        self.prefix, self.after_list = prefix, after_list
        self.done: list[dict[str, Any]] = []

    def own_candidates(self, payload: dict[str, Any]) -> list[dict[str, Any]]:
        db = self.stack.db
        with db.transaction(force_rollback=True):
            db.execute(HIDE_OTHERS, [self.prefix])
            row = db.execute(
                "select public.storage_gc_candidates(%s::jsonb) as res", [json.dumps(payload)]
            ).fetchone()
        assert row is not None
        return [o for o in row["res"]["objects"] if o["path"].startswith(self.prefix)]

    async def rpc(self, name: str, payload: dict[str, Any]) -> dict[str, Any]:
        res = await super().rpc(name, payload)
        if name == "storage_gc_candidates":
            # The worker's own call went through (grants, shape); the answer is this user's part.
            res["objects"] = self.own_candidates(payload)
            if res["objects"] and self.after_list:
                await self.after_list(res["objects"])
                self.after_list = None
        if name == "storage_gc_done":
            self.done.append(res)
        return res


async def test_gc_removes_only_unreferenced_old_objects(stack, user, api, storage):
    item = note_item(user)
    kept = await uploaded_asset(user, storage, item, b"kept:" + os.urandom(16))
    kept_path = stack.one("select storage_path from public.assets where id = %s", kept)[
        "storage_path"
    ]
    trashed_item = note_item(user)
    trashed = await uploaded_asset(user, storage, trashed_item, b"trash:" + os.urandom(16))
    trashed_path = stack.one("select storage_path from public.assets where id = %s", trashed)[
        "storage_path"
    ]
    user.push(user.change("items", trashed_item, {}, op="delete"))
    pending_data = b"pending:" + os.urandom(16)
    pending_id, pending = user.new_asset(item, pending_data)
    user.push(pending)
    pending_path = await put(storage, "originals", f"{user.id}/{sha(pending_data)}", pending_data)
    old_orphans = [
        await put(storage, bucket, f"{user.id}/{sha(os.urandom(8))}", b"orphan")
        for bucket in ("originals", "derived", "derived")
    ]
    new_orphan = await put(storage, "originals", f"{user.id}/{sha(os.urandom(8))}", b"new")
    for bucket, path in [
        ("originals", kept_path),
        ("originals", trashed_path),
        ("originals", pending_path),
        ("originals", old_orphans[0]),
        ("derived", old_orphans[1]),
        ("derived", old_orphans[2]),
    ]:
        backdate(stack, bucket, path)

    gc_api = FilteredApi(maintenance_api(api, user.id), f"{user.id}/")
    job_id = schedule(stack, "storage_gc")
    job = await claim(gc_api, job_id)
    assert (job.kind, job.user_id, job.item_id) == ("storage_gc", None, None)
    outcome = await run_job(job, make_storage_gc_handler(), gc_api, storage, FAST)

    assert outcome == "done"
    assert job_row(stack, job_id)["state"] == "done"
    assert [d["removed"] for d in gc_api.done] == [3]
    for bucket, path in zip(("originals", "derived", "derived"), old_orphans, strict=True):
        assert not await present(storage, bucket, path)
    for path in (kept_path, trashed_path, pending_path, new_orphan):
        assert await present(storage, "originals", path), path
    states = stack.sql(
        "select state from public.assets where id = any(%s::uuid[]) order by state",
        [kept, trashed, pending_id],
    )
    assert [r["state"] for r in states] == ["pending_upload", "uploaded", "uploaded"]


async def test_a_save_between_listing_and_removal_is_rearmed(stack, user, api, storage):
    item = note_item(user)
    data = b"race:" + os.urandom(16)
    path = await put(storage, "originals", f"{user.id}/{sha(data)}", data)
    backdate(stack, "originals", path)
    raced: dict[str, str] = {}

    async def save_same_bytes(_objects):
        asset_id, change = user.new_asset(item, data)
        user.push(change)
        assert user.mark_uploaded(asset_id)["status"] == "applied"
        raced["asset"] = asset_id

    gc_api = FilteredApi(maintenance_api(api, user.id), f"{user.id}/", save_same_bytes)
    job = await claim(gc_api, schedule(stack, "storage_gc"))
    assert await run_job(job, make_storage_gc_handler(), gc_api, storage, FAST) == "done"

    assert gc_api.done[0]["rearmed"] == [raced["asset"]]
    row = stack.one("select state from public.assets where id = %s", raced["asset"])
    assert row == {"state": "pending_upload"}  # its device uploads the bytes again


class FakeApi:
    def __init__(self, listings, done=None, error=None):
        self.listings, self.done_answer, self.error = list(listings), done, error
        self.calls: list[tuple[str, dict]] = []

    async def rpc(self, name, payload):
        self.calls.append((name, payload))
        if self.error and name == self.error.name:
            raise self.error
        if name == "storage_gc_candidates":
            return {"objects": self.listings.pop(0) if self.listings else []}
        objects = payload["objects"]
        return self.done_answer or {"removed": len(objects), "still_present": [], "rearmed": []}


class FakeStorage:
    def __init__(self):
        self.removed: list[tuple[str, list[str]]] = []

    async def remove(self, bucket, paths):
        self.removed.append((bucket, paths))
        return paths


def gc_ctx(api, storage):
    from saver_worker.jobs import Job

    job = Job("j", "t", "storage_gc", None, None, "storage_gc:2026-10-06", {}, 1, {}, "maintenance")
    return JobContext(job, api, storage)


async def test_objects_are_removed_per_bucket_and_reported_together():
    listing = [
        {"bucket": "derived", "path": "u/1"},
        {"bucket": "originals", "path": "u/2"},
        {"bucket": "derived", "path": "u/3"},
    ]
    api, storage = FakeApi([listing]), FakeStorage()
    await make_storage_gc_handler()(gc_ctx(api, storage))
    assert storage.removed == [("derived", ["u/1", "u/3"]), ("originals", ["u/2"])]
    done = [p for n, p in api.calls if n == "storage_gc_done"]
    assert done == [{"objects": [{"bucket": o["bucket"], "path": o["path"]} for o in listing]}]


async def test_rounds_repeat_until_the_listing_is_empty():
    rounds = [[{"bucket": "originals", "path": f"u/{i}-{j}"} for j in range(2)] for i in range(3)]
    api, storage = FakeApi(rounds), FakeStorage()
    await make_storage_gc_handler(batch=2)(gc_ctx(api, storage))
    assert [p for n, p in api.calls if n == "storage_gc_candidates"] == [{"limit": 2}] * 4
    assert len(storage.removed) == 3


async def test_objects_that_stay_present_stop_the_job():
    stuck = [{"bucket": "originals", "path": "u/1"}]
    api = FakeApi([stuck, stuck, stuck], done={"removed": 0, "still_present": stuck})
    with pytest.raises(JobError) as e:
        await make_storage_gc_handler()(gc_ctx(api, FakeStorage()))
    assert e.value.retryable and "1 unreferenced" in e.value.message
    assert [n for n, _ in api.calls] == ["storage_gc_candidates", "storage_gc_done"]


async def test_a_storage_error_is_retried():
    api = FakeApi([[{"bucket": "originals", "path": f"u/{uuid.uuid4()}"}]])

    class Broken(FakeStorage):
        async def remove(self, bucket, paths):
            raise RpcError("storage_remove", 503, None, "")

    with pytest.raises(JobError) as e:
        await make_storage_gc_handler()(gc_ctx(api, Broken()))
    assert e.value.retryable and "HTTP 503" in e.value.message
