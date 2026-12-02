"""pytest:worker/maintenance (mirror, restore, verify_assets) against the local stack's Storage S3
endpoint and an `rclone serve s3` stand-in for R2. Skipped when rclone is not installed.

The restore half reproduces the drill: a restored database has storage.objects rows but Storage has
no bytes for them. verify_assets finds every object missing, the R2 copy puts the bytes back, and
verify_assets then passes with every sha256 checked."""

import os
import random

import pytest
from psycopg.types.json import Jsonb
from saver_worker.handlers.maintenance import (
    MirrorSettings,
    make_mirror_handler,
    restore_argv,
    run_rclone,
    verify_assets,
)
from saver_worker.jobs import Job, JobContext, run_job
from tests.maintenance.support import (
    FAST,
    claim,
    job_row,
    local_settings,
    maintenance_api,
    note_item,
    present,
    put,
    rclone_binary,
    s3_stand_in,
    schedule,
    sha,
    unique_day,
    uploaded_asset,
)

ROW = "id, bucket_id, name, owner_id, version, metadata, created_at"

pytestmark = [
    pytest.mark.anyio,
    pytest.mark.skipif(rclone_binary() is None, reason="rclone is not installed"),
]


async def restore(settings: MirrorSettings, bucket: str, from_deleted: str | None = None) -> None:
    res = await run_rclone(
        restore_argv(settings, bucket, from_deleted=from_deleted), settings.env(), 120
    )
    assert res.exit_code == 0, res


async def test_mirror_then_restore_into_storage_without_bytes(stack, user, api, storage, tmp_path):
    rclone = rclone_binary()
    item = note_item(user)
    datas = [f"original-{i}:".encode() + os.urandom(2000) for i in range(3)]
    assets = [await uploaded_asset(user, storage, item, d) for d in datas]
    originals = [f"{user.id}/{sha(d)}" for d in datas]
    derived = await put(storage, "derived", f"{user.id}/{sha(b'thumb')}-t", b"thumb")
    dropped_data = b"dropped:" + os.urandom(64)
    dropped = await put(storage, "originals", f"{user.id}/{sha(dropped_data)}", dropped_data)
    r2_root = tmp_path / "r2"

    with s3_stand_in(r2_root, rclone) as r2:
        settings = local_settings(r2, rclone, user.id)
        mirror = make_mirror_handler(settings)

        # Night 1: a real mirror job from the maintenance queue.
        day1 = unique_day()
        job = await claim(maintenance_api(api), schedule(stack, "mirror", day1))
        assert job.input_key == f"mirror:{day1}"
        assert await run_job(job, mirror, api, storage, FAST) == "done", api.failed
        mirrored = r2_root / "saver-mirror"
        for path, data in zip(originals, datas, strict=True):
            assert (mirrored / "originals" / path).read_bytes() == data
        assert (mirrored / "derived" / derived).read_bytes() == b"thumb"
        assert (mirrored / "originals" / dropped).read_bytes() == dropped_data

        # Night 2: an object was deleted; the mirror moves it into the deleted bucket of that day.
        await storage.remove("originals", [dropped])
        await run_mirror(mirror, "mirror:2400-01-02")
        assert not (mirrored / "originals" / dropped).exists()
        moved = r2_root / "saver-mirror-deleted" / "2400-01-02" / "originals" / dropped
        assert moved.read_bytes() == dropped_data
        assert (mirrored / "originals" / originals[0]).exists()

        # Disaster: the database comes back from a backup, Storage has no bytes. The rows keep
        # their version, as in a backup (the local file backend stores bytes per version).
        for path in originals:
            [row] = stack.sql(
                f"select {ROW} from storage.objects where bucket_id = 'originals' and name = %s",
                path,
            )
            await storage.remove("originals", [path])
            stack.sql(
                f"insert into storage.objects ({ROW}) values ({', '.join(['%s'] * 7)})",
                *(Jsonb(v) if isinstance(v, dict) else v for v in row.values()),
            )
        before = await verify_assets(api, storage, user_id=user.id, sample=None)
        assert not before.ok
        assert sorted(m["asset_id"] for m in before.missing) == sorted(assets)
        assert before.sampled == 0

        for bucket in ("originals", "derived"):
            await restore(settings, bucket)
        await restore(settings, "originals", from_deleted="2400-01-02")

    after = await verify_assets(api, storage, user_id=user.id, sample=None)
    assert after.ok, after.as_dict()
    assert (after.assets, after.objects, after.sampled) == (3, 3, 3)
    assert await present(storage, "derived", derived)
    assert await storage.download("originals", dropped) == dropped_data
    assert job_row(stack, job.job_id)["state"] == "done"


async def run_mirror(handler, input_key: str) -> None:
    job = Job("j", "t", "mirror", None, None, input_key, {}, 1, {}, "maintenance")
    assert await handler(JobContext(job, None, None)) is None  # type: ignore[arg-type]


async def test_verify_reports_size_and_hash_mismatches(stack, user, api, storage):
    item = note_item(user)
    good = await uploaded_asset(user, storage, item, b"good:" + os.urandom(32))
    # Same length, other bytes: asset_mark_uploaded checks the size only.
    claimed = b"claimed:" + os.urandom(32)
    other = b"xxxxxxx:" + os.urandom(32)
    swapped_id, change = user.new_asset(item, claimed)
    user.push(change)
    await put(storage, "originals", f"{user.id}/{sha(claimed)}", other)
    assert user.mark_uploaded(swapped_id)["status"] == "applied"
    short = b"short:" + os.urandom(32)
    short_id, change = user.new_asset(item, short)
    user.push(change)
    await put(storage, "originals", f"{user.id}/{sha(short)}", short)
    assert user.mark_uploaded(short_id)["status"] == "applied"
    stack.sql("update public.assets set bytes = bytes + 1 where id = %s", short_id)

    report = await verify_assets(api, storage, user_id=user.id, sample=None, rng=random.Random(1))

    assert not report.ok
    assert report.missing == []
    assert [m["asset_id"] for m in report.size_mismatch] == [short_id]
    assert [m["asset_id"] for m in report.hash_mismatch] == [swapped_id]
    assert good not in str(report.as_dict())
    sampled = await verify_assets(api, storage, user_id=user.id, sample=1)
    assert sampled.sampled == 1


def test_cli_without_settings_exits_2(capsys):
    from saver_worker.handlers.maintenance import main

    assert main(["restore-media"], env={}) == 2
    assert main(["verify-assets"], env={}) == 2
    assert "config error" in capsys.readouterr().err
