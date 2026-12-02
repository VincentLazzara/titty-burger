"""pytest:worker/jobs: claim, run and complete jobs against the local stack with fake handlers.

docs/dev-plan/03 "Claim and completion": a job waits for its input; a cover change mid-run makes
job_complete answer superseded; delete mid-run cancels; a killed worker's job is reclaimed after the
visibility timeout; retries end in the dead letter.
"""

import asyncio
import hashlib
import time
from datetime import timedelta

import pytest
from saver_worker.handlers import Registry
from saver_worker.jobs import JobContext, JobError, Timing, run_job
from saver_worker.main import Config, Worker
from saver_worker.storage import output_asset

pytestmark = pytest.mark.anyio

FAST = Timing(vt_seconds=60, heartbeat_seconds=0.3)


def config(stack, *queues: str, **kw) -> Config:
    defaults = dict(
        supabase_url=stack.url,
        service_role_key=stack.service_key,
        queues=queues,
        concurrency=2,
        vt_seconds=60,
        heartbeat_seconds=1.0,
        poll_seconds=0.2,
        poll_max_seconds=0.5,
        metrics_seconds=60,
        shutdown_grace_seconds=5,
    )
    return Config(**{**defaults, **kw})


async def eventually(check, timeout: float = 20.0):
    deadline = time.monotonic() + timeout
    while True:
        value = check()
        if value:
            return value
        if time.monotonic() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.2)


async def polish(ctx: JobContext):
    """Fake polish: reads the cover and writes a 'polished' copy."""
    [cover] = ctx.job.inputs["assets"]
    original = await ctx.storage.download(
        cover["bucket"], cover["path"], sha256=cover["sha256"], expected_bytes=cover["bytes"]
    )
    obj = await ctx.storage.upload_derived(ctx.job.user_id, b"polished:" + original, "image/png")
    return [output_asset(obj, "polished", "image/png", width=4, height=3)]


async def upload_cover(storage, user, asset_id: str, data: bytes) -> None:
    path = f"{user.id}/{hashlib.sha256(data).hexdigest()}"
    assert await storage.upload("originals", path, data, "image/png")
    assert user.mark_uploaded(asset_id)["status"] == "applied"


async def test_job_waits_for_its_input(stack, user, api, storage):
    item, cover, data = user.product_with_cover()
    job = stack.job(item, "polish")
    assert (job["state"], job["attempts"]) == ("waiting_for_input", 0)

    seen = []

    async def handler(ctx):
        seen.append(ctx.job)
        return await polish(ctx)

    registry = Registry()
    registry.register("polish", handler)
    worker = Worker(config(stack, "polish"), registry, api, storage)
    run = asyncio.create_task(worker.run())
    try:
        await asyncio.sleep(1.5)  # several claim rounds
        assert seen == []
        job = stack.job(item, "polish")
        assert (job["state"], job["attempts"]) == ("waiting_for_input", 0)
        assert stack.one("select polish_state from public.product_details where id = %s", item) == {
            "polish_state": "waiting_for_input"
        }

        await upload_cover(storage, user, cover, data)
        await eventually(lambda: stack.job(item, "polish")["state"] == "done")
    finally:
        worker.request_stop()
        await run

    assert [j.attempts for j in seen] == [1]
    assert seen[0].inputs["assets"][0]["asset_id"] == cover
    polished = stack.one(
        "select * from public.assets where item_id = %s and role = 'polished'", item
    )
    assert polished["acquisition"] == "worker"
    assert polished["state"] == "uploaded"
    assert str(polished["job_id"]) == seen[0].job_id
    assert (polished["bucket"], polished["origin_device_id"]) == ("derived", None)
    details = stack.one("select polish_state from public.product_details where id = %s", item)
    assert details == {"polish_state": "ready"}


async def test_cover_change_mid_run_supersedes(stack, user, api, storage):
    item, cover, data = user.product_with_cover()
    await upload_cover(storage, user, cover, data)
    first = stack.job(item, "polish")
    job = await api.claim_job("polish", str(first["id"]))
    new_cover = {}

    async def handler(ctx):
        outputs = await polish(ctx)
        # The user picks another cover while the job runs.
        asset_id, asset = user.new_asset(item, b"cover2:" + data)
        user.push(asset, user.change("items", item, {"cover_asset_id": asset_id}))
        new_cover["id"] = asset_id
        return outputs

    outcome = await run_job(job, handler, api, storage, Timing(vt_seconds=60))
    assert outcome == "superseded"
    assert [r["status"] for r in api.completed] == ["superseded"]
    assert stack.one("select state from app_private.jobs where id = %s", job.job_id) == {
        "state": "superseded"
    }
    # Nothing from the stale run reached the item.
    assert stack.sql("select id from public.assets where job_id = %s", job.job_id) == []
    current = stack.job(item, "polish")
    assert str(current["input_asset_id"]) == new_cover["id"]
    assert current["state"] == "waiting_for_input"


async def test_delete_mid_run_cancels(stack, user, api, storage):
    item = user.video()
    job = await api.claim_job("transcribe", str(stack.job(item, "transcribe")["id"]))
    stopped = asyncio.Event()

    async def handler(ctx):
        user.push(user.change("items", item, {}, op="delete"))
        try:
            await asyncio.Event().wait()  # long work; the heartbeat stops it
        finally:
            stopped.set()

    outcome = await asyncio.wait_for(run_job(job, handler, api, storage, FAST), 10)
    assert outcome == "cancelled"
    assert stopped.is_set()
    assert api.completed == [] and api.failed == []
    assert stack.one("select state from app_private.jobs where id = %s", job.job_id) == {
        "state": "cancelled"
    }
    assert (await api.complete(job, []))["status"] == "cancelled"


async def test_killed_worker_job_is_reclaimed_after_the_visibility_timeout(
    stack, user, api, storage
):
    item = user.video()
    job_id = str(stack.job(item, "transcribe")["id"])
    # A worker claims with a 10 s visibility timeout, then dies: no heartbeat, no job_complete.
    dead = await api.claim_job("transcribe", job_id, vt_seconds=10)
    died_at = time.monotonic()

    seen = []

    async def handler(ctx):
        seen.append((ctx.job, time.monotonic()))
        return []

    registry = Registry()
    registry.register("transcribe", handler)
    worker = Worker(config(stack, "transcribe"), registry, api, storage)
    run = asyncio.create_task(worker.run())
    try:
        await eventually(lambda: stack.job(item, "transcribe")["state"] == "done", 30)
    finally:
        worker.request_stop()
        await run

    [(job, claimed_at)] = seen
    assert job.job_id == job_id
    assert job.claim_token != dead.claim_token
    assert job.attempts == 2
    assert claimed_at - died_at >= 9  # not before the visibility timeout
    # The dead worker's late answer is refused.
    assert (await api.complete(dead, []))["status"] == "superseded"
    assert stack.one("select state from public.transcripts where id = %s", item) == {
        "state": "available"
    }


async def test_retries_end_in_dead_letter(stack, user, api, storage):
    item = user.video()
    job_id = str(stack.job(item, "transcribe")["id"])
    message = "Captions could not be read."

    async def handler(ctx):
        raise JobError(message, retryable=True, code="captions")

    backoff = [
        timedelta(minutes=1),
        timedelta(minutes=5),
        timedelta(minutes=30),
        timedelta(hours=2),
    ]
    for attempt in range(1, 6):
        job = await api.claim_job("transcribe", job_id)
        assert job.attempts == attempt
        outcome = await run_job(job, handler, api, storage, FAST)
        row = stack.job(item, "transcribe")
        if attempt < 5:
            assert outcome == "queued"
            wait = row["next_attempt_at"] - row["updated_at"]
            assert abs(wait - backoff[attempt - 1]) < timedelta(seconds=5)
            assert stack.one("select state from public.transcripts where id = %s", item) == {
                "state": "queued"
            }
            stack.make_visible("transcribe", row["msg_id"])  # the backoff passes
        else:
            assert outcome == "failed"

    assert (row["state"], row["attempts"], row["last_error"]) == ("failed", 5, message)
    archived = stack.one("select message from pgmq.a_transcribe where msg_id = %s", row["msg_id"])
    assert archived == {"message": {"job_id": job_id}}
    assert (
        stack.one("select msg_id from pgmq.q_transcribe where msg_id = %s", row["msg_id"]) is None
    )
    assert stack.one("select state, error from public.transcripts where id = %s", item) == {
        "state": "failed",
        "error": message,
    }
