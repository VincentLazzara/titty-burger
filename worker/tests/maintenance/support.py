"""Helpers for pytest:worker/maintenance: maintenance jobs, objects, the local S3 endpoint and an
`rclone serve s3` stand-in for R2."""

from __future__ import annotations

import contextlib
import hashlib
import os
import random
import shutil
import socket
import subprocess
import time
import uuid
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from saver_worker.handlers.maintenance import MirrorSettings, S3Remote, probe_object
from saver_worker.jobs import Job, Timing
from saver_worker.storage import Storage
from tests.stack import REPO, OwnJobsApi, Stack, User

FAST = Timing(vt_seconds=60, heartbeat_seconds=0.3)


def rclone_binary() -> str | None:
    return os.environ.get("RCLONE_BINARY") or shutil.which("rclone")


def unique_day() -> date:
    """A far-future UTC date, so a scheduled maintenance job never collides with a real one."""
    return date(2400, 1, 1) + timedelta(days=random.randrange(200_000))


def schedule(stack: Stack, kind: str, day: date | None = None) -> str:
    """A queued storage_gc or mirror job (schedule_storage_gc or schedule_mirror) for `day`."""
    function = {"storage_gc": "schedule_storage_gc", "mirror": "schedule_mirror"}[kind]
    row = stack.one(
        f"select app_private.{function}(%s::timestamptz) as id", f"{day or unique_day()}T03:00:00Z"
    )
    assert row and row["id"], f"{kind} job already exists for that day"
    return str(row["id"])


def maintenance_api(api: OwnJobsApi, *users: str | None) -> OwnJobsApi:
    """An API that also takes jobs without a user (storage_gc, mirror)."""
    return OwnJobsApi(api, api.stack, {None, *users})


async def claim(api: OwnJobsApi, job_id: str, vt_seconds: int = 60) -> Job:
    """Claims this test's maintenance job the way job_claim does, without reading the queue.
    Other suites leave any number of jobs in the shared maintenance queue; a queue read would
    take theirs first (job_claim itself is covered by pytest:worker/jobs)."""
    row = api.stack.one(
        "update app_private.jobs j set state = 'running', claim_token = gen_random_uuid(),"
        " attempts = j.attempts + 1, claimed_at = now(), heartbeat_at = now(),"
        " next_attempt_at = null, updated_at = now()"
        " where j.id = %s and j.state in ('queued', 'running') and j.attempts < j.max_attempts"
        " returning j.id::text as job_id, j.claim_token::text as claim_token, j.kind,"
        " j.user_id::text as user_id, j.input_key, j.params, j.attempts, j.msg_id,"
        " app_private.job_inputs(j) as inputs",
        job_id,
    )
    assert row, f"job {job_id} was not claimable on maintenance"
    api.stack.sql("select pgmq.set_vt('maintenance', %s, %s)", row["msg_id"], vt_seconds)
    return Job.from_claim(row, "maintenance")


def job_row(stack: Stack, job_id: str) -> dict[str, Any]:
    row = stack.one("select * from app_private.jobs where id = %s", job_id)
    assert row is not None
    return row


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def put(storage: Storage, bucket: str, path: str, data: bytes) -> str:
    assert await storage.upload(bucket, path, data, "application/octet-stream")
    return path


async def present(storage: Storage, bucket: str, path: str) -> bool:
    _status, size = await probe_object(storage, bucket, path)
    return size is not None


def backdate(stack: Stack, bucket: str, path: str, hours: int = 25) -> None:
    """The object was created `hours` ago (storage_gc_candidates lists objects older than 24 h)."""
    stack.sql(
        "update storage.objects set created_at = now() - make_interval(hours => %s)"
        " where bucket_id = %s and name = %s",
        hours,
        bucket,
        path,
    )


def object_rows(stack: Stack, prefix: str) -> list[tuple[str, str]]:
    rows = stack.sql(
        "select bucket_id, name from storage.objects where name like %s order by 1, 2",
        prefix + "/%",
    )
    return [(r["bucket_id"], r["name"]) for r in rows]


async def uploaded_asset(user: User, storage: Storage, item_id: str, data: bytes) -> str:
    """An original asset of item_id with its object uploaded and the row marked uploaded."""
    asset_id, change = user.new_asset(item_id, data)
    user.push(change)
    await put(storage, "originals", f"{user.id}/{sha(data)}", data)
    assert user.mark_uploaded(asset_id)["status"] == "applied"
    return asset_id


def note_item(user: User) -> str:
    item_id = str(uuid.uuid4())
    user.push(user.change("items", item_id, {"type": "note", "captured_by": "mac"}))
    return item_id


def s3_env() -> dict[str, str]:
    """The local stack's Storage S3 endpoint and keys (`supabase status -o env`)."""
    names = ("STORAGE_S3_URL", "S3_PROTOCOL_ACCESS_KEY_ID", "S3_PROTOCOL_ACCESS_KEY_SECRET")
    names += ("S3_PROTOCOL_REGION",)
    binary = shutil.which("supabase") or str(Path.home() / ".local/bin/supabase")
    out = subprocess.run(
        [binary, "status", "-o", "env"], cwd=REPO, capture_output=True, text=True, check=True
    ).stdout
    values = {}
    for line in out.splitlines():
        key, sep, value = line.partition("=")
        if sep and key in names:
            values[key] = value.strip('"')
    return values


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextlib.contextmanager
def s3_stand_in(root: Path, rclone: str) -> Iterator[S3Remote]:
    """`rclone serve s3` over `root` as the R2 stand-in: each top-level folder is a bucket."""
    for bucket in ("saver-mirror", "saver-mirror-deleted"):
        (root / bucket).mkdir(parents=True, exist_ok=True)
    port = _free_port()
    proc = subprocess.Popen(
        [rclone, "serve", "s3", str(root), "--addr", f"127.0.0.1:{port}"]
        + ["--auth-key", "standin-key,standin-secret", "--config", "/dev/null"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 10
        while True:
            with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", port), 0.2):
                break
            if time.monotonic() > deadline:
                raise AssertionError("rclone serve s3 did not start")
            time.sleep(0.1)
        yield S3Remote(
            "r2", "Other", f"http://127.0.0.1:{port}", "auto", "standin-key", "standin-secret"
        )
    finally:
        proc.terminate()
        proc.wait(10)


def local_settings(r2: S3Remote, rclone: str, user_id: str) -> MirrorSettings:
    """Mirror settings for the local stack and the stand-in. The stack is shared, so only this
    test user's prefix is copied (the production argv has no filter)."""
    env = s3_env()
    storage = S3Remote(
        "storage",
        "Other",
        env["STORAGE_S3_URL"],
        env["S3_PROTOCOL_REGION"],
        env["S3_PROTOCOL_ACCESS_KEY_ID"],
        env["S3_PROTOCOL_ACCESS_KEY_SECRET"],
    )
    return MirrorSettings(
        storage=storage,
        r2=r2,
        extra_flags=("--include", f"/{user_id}/**", "--retries", "1"),
        timeout_seconds=300,
        rclone=rclone,
    )
