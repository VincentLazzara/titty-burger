"""pytest:worker/transcribe: the transcribe job against the local stack.

yt-dlp, ffmpeg and speech recognition are faked; claim, storage, job_complete, job_fail and the item
rows are real. TEST-11: text is kept with its source, and when text is unavailable the saved video
stays and the item says why."""

import hashlib
import json
import uuid

import numpy as np
import pytest
from saver_worker.handlers import transcribe as tr
from saver_worker.jobs import Timing, run_job
from tests.transcribe.fakes import FakeFfmpeg, FakeMedia, FakeRecognizer, fixture, info, tools

pytestmark = pytest.mark.anyio

FAST = Timing(vt_seconds=60, heartbeat_seconds=5)
SPEECH = np.sin(np.linspace(0, 440, 16000 * 3)).astype(np.float32)


async def run_transcribe(stack, api, storage, item, media, **kw):
    job = await api.claim_job("transcribe", str(stack.job(item, "transcribe")["id"]))
    handler = tr.make_handler(tools=tools(media, **kw))
    return await run_job(job, handler, api, storage, FAST)


def row(stack, item):
    return stack.one(
        'select state, source, language, segments_asset_id, "text", error from public.transcripts'
        " where id = %s",
        item,
    )


async def test_captions_are_stored_with_the_text(stack, user, api, storage):
    item = user.video()
    media = FakeMedia(info("info-manual-en.json"), captions=fixture("manual.vtt"))
    assert await run_transcribe(stack, api, storage, item, media) == "done"

    transcript = row(stack, item)
    assert (transcript["state"], transcript["source"], transcript["language"]) == (
        "available",
        "captions",
        "en",
    )
    assert transcript["text"] == "Fish & chips, please. No. No. An hour later. Still here."
    assert transcript["error"] is None

    asset = stack.one("select * from public.assets where id = %s", transcript["segments_asset_id"])
    assert (asset["item_id"], asset["role"], asset["state"]) == (
        uuid.UUID(item),
        "transcript",
        "uploaded",
    )
    assert (asset["acquisition"], asset["bucket"], asset["mime"]) == (
        "worker",
        "derived",
        "application/json",
    )
    data = await storage.download(
        asset["bucket"],
        asset["storage_path"],
        sha256=asset["sha256"],
        expected_bytes=asset["bytes"],
    )
    assert hashlib.sha256(data).hexdigest() == asset["sha256"]
    body = json.loads(data)
    assert (body["version"], body["source"], body["language"]) == (1, "captions", "en")
    assert body["segments"][1] == {"start": 4.0, "end": 5.0, "text": "No."}
    # The saved video stays as it was.
    kept = stack.one("select type, source_url, deleted_at from public.items where id = %s", item)
    assert kept["type"] == "video" and kept["source_url"] and kept["deleted_at"] is None


async def test_speech_text_is_labeled_with_its_source_and_language(stack, user, api, storage):
    item = user.video()
    media = FakeMedia(info("info-translated-only.json"))
    outcome = await run_transcribe(
        stack,
        api,
        storage,
        item,
        media,
        recognizer=FakeRecognizer(language="ko"),
        ffmpeg=FakeFfmpeg(SPEECH),
    )
    assert outcome == "done"
    transcript = row(stack, item)
    assert (transcript["state"], transcript["source"], transcript["language"]) == (
        "available",
        "asr",
        "ko",
    )
    assert transcript["text"] == "Hello."
    assert stack.one(
        "select state from app_private.jobs where id = %s", stack.job(item, "transcribe")["id"]
    ) == {"state": "done"}


async def test_unsupported_video_keeps_the_link_and_records_the_reason(stack, user, api, storage):
    item = user.video()
    media = FakeMedia(info("info-manual-en.json") | {"live_status": "is_live"})
    assert await run_transcribe(stack, api, storage, item, media) == "failed"

    transcript = row(stack, item)
    assert transcript["state"] == "unsupported"
    assert transcript["error"] == tr.LIVE.message
    assert transcript["segments_asset_id"] is None
    kept = stack.one("select type, source_url, deleted_at from public.items where id = %s", item)
    assert kept["type"] == "video" and kept["source_url"] and kept["deleted_at"] is None
    assert stack.job(item, "transcribe")["state"] == "failed"
    assert stack.sql("select id from public.assets where item_id = %s", item) == []


async def test_a_refused_address_is_unsupported_with_the_reason(stack, user, api, storage):
    item = str(uuid.uuid4())
    user.push(
        user.change(
            "items",
            item,
            {
                "type": "video",
                "captured_by": "extension",
                "source_url": "https://www.proxibid.com/lot/1",
            },
        ),
        user.change("transcripts", item, {"state": "queued"}),
    )
    media = FakeMedia(info("info-manual-en.json"))
    assert await run_transcribe(stack, api, storage, item, media) == "failed"
    transcript = row(stack, item)
    assert (transcript["state"], transcript["error"]) == ("unsupported", tr.SITE_REFUSED.message)
    assert media.calls == []


async def test_a_busy_video_site_is_retried_with_backoff(stack, user, api, storage):
    item = user.video()
    media = FakeMedia({}, probe_error=tr.RATE_LIMITED.error())
    assert await run_transcribe(stack, api, storage, item, media) == "queued"
    job = stack.job(item, "transcribe")
    assert (job["state"], job["attempts"], job["last_error"]) == (
        "queued",
        1,
        tr.RATE_LIMITED.message,
    )
    assert row(stack, item)["state"] == "queued"  # not failed, not unsupported


async def test_unreadable_audio_fails_the_job_with_a_message(stack, user, api, storage):
    item = user.video()
    media = FakeMedia(info("info-translated-only.json"))
    outcome = await run_transcribe(
        stack,
        api,
        storage,
        item,
        media,
        ffmpeg=FakeFfmpeg(returncode=1),
    )
    assert outcome == "failed"
    transcript = row(stack, item)
    assert (transcript["state"], transcript["error"]) == ("failed", tr.BAD_AUDIO.message)


async def test_a_stored_video_is_transcribed_from_its_file(stack, user, api, storage):
    """WP-10.60 (0044): the job waits for the original, then the worker reads the stored file and
    never runs yt-dlp on the page."""
    item = user.video()
    data = b"\x00\x00\x00\x20ftypisom" + uuid.uuid4().bytes
    asset_id, asset = user.new_asset(item, data, "original", "video/mp4")
    user.push(asset)
    job = stack.job(item, "transcribe")
    assert (job["state"], job["input_key"]) == ("waiting_for_input", f"asset:{asset_id}")
    await storage.upload(
        "originals", f"{user.id}/{hashlib.sha256(data).hexdigest()}", data, "video/mp4"
    )
    assert user.mark_uploaded(asset_id)["status"] == "applied"

    media = FakeMedia(info("info-translated-only.json"))
    ffmpeg = FakeFfmpeg(SPEECH)
    outcome = await run_transcribe(stack, api, storage, item, media, ffmpeg=ffmpeg)
    assert outcome == "done"
    assert media.calls == []
    assert [c[0] for c in ffmpeg.calls] == ["ffprobe", "ffmpeg"]
    transcript = row(stack, item)
    assert (transcript["state"], transcript["source"]) == ("available", "asr")
    assert transcript["text"] == "Hello."
