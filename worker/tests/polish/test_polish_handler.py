"""pytest:worker/polish (job part): polish jobs against the local stack with a stub mask.

A job claims the cover, writes one `polished` asset to `derived` and ends `done`; the original asset
and object stay as they were; a blank cover and a bad mask end `failed` with the guard message.
"""

import asyncio
import hashlib
import io
import time
import uuid

import numpy as np
import pytest
from PIL import Image
from saver_worker.handlers import Registry
from saver_worker.handlers.polish import Polisher, PolishSettings
from saver_worker.main import Worker
from tests.polish.support import config, eventually, expected_side
from tests.polish.synth import png_bytes, product_image, soft_alpha

pytestmark = pytest.mark.anyio

SETTINGS = PolishSettings()


def make_product(user, data: bytes) -> tuple[str, str]:
    """A product item whose cover is `data`, not uploaded yet."""
    item = str(uuid.uuid4())
    asset_id, asset = user.new_asset(item, data)
    user.push(
        user.change("items", item, {"type": "product", "captured_by": "extension"}),
        asset,
        user.change("product_details", item, {"price": 10}),
        user.change("items", item, {"cover_asset_id": asset_id}),
    )
    return item, asset_id


async def upload_cover(storage, user, asset_id: str, data: bytes) -> None:
    path = f"{user.id}/{hashlib.sha256(data).hexdigest()}"
    assert await storage.upload("originals", path, data, "image/png")
    assert user.mark_uploaded(asset_id)["status"] == "applied"


class Segmenter:
    """A stand-in for the model: the true mask, after an optional delay. Counts concurrent calls."""

    def __init__(self, truth: np.ndarray, delay: float = 0.0) -> None:
        self.alpha, self.delay = soft_alpha(truth), delay
        self.running = self.peak = self.calls = 0

    def __call__(self, image: Image.Image) -> np.ndarray:
        self.running += 1
        self.peak = max(self.peak, self.running)
        self.calls += 1
        time.sleep(self.delay)
        self.running -= 1
        return self.alpha


async def run_worker(stack, api, storage, segmenter, done, *, concurrency: int = 2, **kw):
    registry = Registry()
    registry.register("polish", Polisher(SETTINGS, segmenter))
    worker = Worker(config(stack, "polish", concurrency=concurrency, **kw), registry, api, storage)
    run = asyncio.create_task(worker.run())
    try:
        await eventually(done, 30)
    finally:
        worker.request_stop()
        await run


def asset_row(stack, asset_id: str):
    return stack.one("select * from public.assets where id = %s", asset_id)


def polished_rows(stack, item: str):
    return stack.sql(
        "select * from public.assets where item_id = %s and role = 'polished' order by created_at",
        item,
    )


@pytest.fixture(scope="module")
def photo():
    image, truth = product_image()
    return png_bytes(image), truth


async def test_polish_job_writes_a_polished_asset_and_keeps_the_original(
    stack, user, api, storage, photo
):
    data, truth = photo
    item, cover = make_product(user, data)
    await upload_cover(storage, user, cover, data)
    original_before = asset_row(stack, cover)
    segmenter = Segmenter(truth)

    await run_worker(
        stack, api, storage, segmenter, lambda: stack.job(item, "polish")["state"] == "done"
    )

    [polished] = polished_rows(stack, item)
    assert (polished["acquisition"], polished["state"], polished["bucket"]) == (
        "worker",
        "uploaded",
        "derived",
    )
    assert polished["mime"] == "image/png"
    assert str(polished["job_id"]) == str(stack.job(item, "polish")["id"])
    assert polished["storage_path"] == f"{user.id}/{polished['sha256']}"
    side = expected_side(truth, 12)
    assert (polished["width"], polished["height"]) == (side, side)

    result = await storage.download(
        "derived",
        polished["storage_path"],
        sha256=polished["sha256"],
        expected_bytes=polished["bytes"],
    )
    with Image.open(io.BytesIO(result)) as image:
        assert image.size == (side, side)
    assert stack.one("select polish_state from public.product_details where id = %s", item) == {
        "polish_state": "ready"
    }

    # The original asset row and object are untouched.
    assert asset_row(stack, cover) == original_before
    stored = await storage.download(
        original_before["bucket"], original_before["storage_path"], sha256=original_before["sha256"]
    )
    assert stored == data
    assert segmenter.calls == 1


async def test_blank_cover_fails_without_retry_and_keeps_the_original(stack, user, api, storage):
    data = png_bytes(Image.new("RGB", (1200, 900), (255, 255, 255)))
    item, cover = make_product(user, data)
    await upload_cover(storage, user, cover, data)
    segmenter = Segmenter(np.ones((900, 1200), bool))

    await run_worker(
        stack, api, storage, segmenter, lambda: stack.job(item, "polish")["state"] == "failed"
    )

    job = stack.job(item, "polish")
    assert (job["attempts"], job["last_error"]) == (1, "Couldn't isolate the item")
    assert segmenter.calls == 0  # the source check runs before the model
    assert stack.one("select polish_state from public.product_details where id = %s", item) == {
        "polish_state": "failed"
    }
    assert polished_rows(stack, item) == []
    assert asset_row(stack, cover)["state"] == "uploaded"


@pytest.mark.parametrize("area", ["empty", "full"])
async def test_bad_mask_fails_with_the_guard_message(stack, user, api, storage, photo, area):
    data, truth = photo
    item, cover = make_product(user, data)
    await upload_cover(storage, user, cover, data)
    mask = np.zeros_like(truth) if area == "empty" else np.ones_like(truth)

    await run_worker(
        stack, api, storage, Segmenter(mask), lambda: stack.job(item, "polish")["state"] == "failed"
    )

    job = stack.job(item, "polish")
    assert (job["attempts"], job["last_error"]) == (1, "Couldn't isolate the item")
    assert polished_rows(stack, item) == []


async def test_per_item_params_reach_the_handler_and_a_rerun_replaces_them(
    stack, user, api, storage, photo
):
    data, truth = photo
    item, cover = make_product(user, data)
    await upload_cover(storage, user, cover, data)
    segmenter = Segmenter(truth)

    # The user sets padding and shadow: a new job with a new input key.
    user.push(
        user.change(
            "product_details", item, {"polish_params": {"padding_pct": 20, "shadow": "none"}}
        )
    )
    first = stack.job(item, "polish")
    assert first["params"] == {"padding_pct": 20, "shadow": "none"}
    await run_worker(
        stack, api, storage, segmenter, lambda: stack.job(item, "polish")["state"] == "done"
    )
    [polished] = polished_rows(stack, item)
    assert polished["width"] == expected_side(truth, 20)

    # Re-run with other values: the same job starts again with the new params.
    user.push(
        {
            "client_change_id": str(uuid.uuid4()),
            "entity": "jobs",
            "op": "rerun",
            "item_id": item,
            "kind": "polish",
            "params": {"padding_pct": 5, "shadow": "strong"},
        }
    )
    assert stack.job(item, "polish")["state"] == "queued"
    await run_worker(
        stack,
        api,
        storage,
        segmenter,
        lambda: (
            stack.job(item, "polish")["state"] == "done" and len(polished_rows(stack, item)) == 2
        ),
    )
    newest = polished_rows(stack, item)[-1]
    assert newest["width"] == expected_side(truth, 5)
    assert asset_row(stack, cover)["state"] == "uploaded"


async def test_only_one_inference_runs_at_a_time(stack, user, api, storage, photo):
    data, truth = photo
    covers = []
    for n in range(2):
        cover_data = (
            png_bytes(Image.open(io.BytesIO(data)).transpose(Image.Transpose.ROTATE_180))
            if n
            else data
        )
        item, cover = make_product(user, cover_data)
        await upload_cover(storage, user, cover, cover_data)
        covers.append(item)
    segmenter = Segmenter(truth, delay=0.6)

    await run_worker(
        stack,
        api,
        storage,
        segmenter,
        lambda: all(stack.job(i, "polish")["state"] == "done" for i in covers),
        concurrency=2,
    )

    assert segmenter.calls == 2
    assert segmenter.peak == 1


async def test_heartbeats_continue_while_the_model_runs(
    stack, user, api, storage, photo, monkeypatch
):
    data, truth = photo
    item, cover = make_product(user, data)
    await upload_cover(storage, user, cover, data)
    beats = []
    original = api.heartbeat

    async def counting(job, vt_seconds):
        beats.append(time.monotonic())
        return await original(job, vt_seconds)

    monkeypatch.setattr(api, "heartbeat", counting)
    segmenter = Segmenter(truth, delay=2.0)

    await run_worker(
        stack,
        api,
        storage,
        segmenter,
        lambda: stack.job(item, "polish")["state"] == "done",
        heartbeat_seconds=0.3,
    )

    assert len(beats) >= 3  # the event loop was free while the model ran in a thread
