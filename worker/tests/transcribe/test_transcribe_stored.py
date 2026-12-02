"""pytest:worker/transcribe: a stored video (WP-10.60, ADR-0020, migration 0044).

The job's input asset is the video file. The handler streams it from Storage (sha256 checked),
checks its duration with ffprobe (at most 3 h) and runs the speech path on it: no captions and no
yt-dlp, and the page URL is never fetched or checked."""

import numpy as np
import pytest
from saver_worker.handlers import transcribe as tr
from saver_worker.jobs import JobError
from tests.transcribe.fakes import (
    URL,
    FakeFfmpeg,
    FakeMedia,
    FakeRecognizer,
    context,
    info,
    original,
    tools,
)

pytestmark = pytest.mark.anyio

SPEECH = np.sin(np.linspace(0, 440, 16000 * 3)).astype(np.float32)
DATA = b"\x00\x00\x00\x20ftypisom stored video bytes"


async def run(asset, *, objects=None, url=URL, ffmpeg=None, recognizer=None):
    media = FakeMedia(info("info-translated-only.json"))
    ffmpeg = ffmpeg or FakeFfmpeg(SPEECH)
    recognizer = recognizer or FakeRecognizer()
    if objects is None:
        objects = {(asset["bucket"], asset["path"]): DATA}
    ctx, storage = context(url, assets=[asset], objects=objects)
    handler = tr.make_handler(tools=tools(media, recognizer, ffmpeg))
    try:
        outputs = await handler(ctx)
    except JobError as e:
        return e, media, ffmpeg, recognizer, storage
    return outputs, media, ffmpeg, recognizer, storage


async def test_a_stored_video_is_transcribed_from_its_file():
    asset = original(DATA)
    outputs, media, ffmpeg, recognizer, storage = await run(asset)

    assert media.calls == []  # no yt-dlp: no probe, no captions, no audio download
    [(bucket, path, dest)] = storage.downloads
    assert (bucket, path) == ("originals", asset["path"])
    assert [c[0] for c in ffmpeg.calls] == ["ffprobe", "ffmpeg"]
    assert ffmpeg.calls[0][-1] == str(dest) and str(dest) in ffmpeg.calls[1]
    assert ffmpeg.calls[1][ffmpeg.calls[1].index("-ar") + 1] == "16000"
    assert recognizer.audio is not None and recognizer.audio.size == SPEECH.size
    assert not dest.exists() and not dest.parent.exists()  # the job's directory is removed

    transcript, row = outputs
    assert transcript["fields"]["role"] == "transcript"
    assert row["fields"]["state"] == "available"
    assert (row["fields"]["source"], row["fields"]["language"]) == ("asr", "en")
    assert row["fields"]["segments_asset_id"] == transcript["id"]


async def test_a_dropped_file_with_no_web_address_is_transcribed():
    outputs, media, *_ = await run(original(DATA), url=None)
    assert outputs[1]["fields"]["state"] == "available"
    assert media.calls == []


async def test_audio_originals_take_the_same_path():
    outputs, media, *_ = await run(original(DATA, mime="audio/mpeg"))
    assert outputs[1]["fields"]["source"] == "asr" and media.calls == []


async def test_a_file_longer_than_3_hours_is_unsupported_before_decoding():
    ffmpeg = FakeFfmpeg(SPEECH, duration=str(tr.MAX_AUDIO_SECONDS + 1.5))
    err, _, ffmpeg, recognizer, _ = await run(original(DATA), ffmpeg=ffmpeg)
    assert isinstance(err, JobError)
    assert (err.code, err.outcome, err.retryable) == ("too_long", "unsupported", False)
    assert [c[0] for c in ffmpeg.calls] == ["ffprobe"]
    assert recognizer.audio is None


async def test_a_file_with_no_duration_still_decodes():
    # A MediaRecorder WebM has no duration in its header: the decode cap still holds.
    ffmpeg = FakeFfmpeg(SPEECH, duration="N/A")
    outputs, _, ffmpeg, *_ = await run(original(DATA, mime="video/webm"), ffmpeg=ffmpeg)
    assert outputs[1]["fields"]["state"] == "available"
    assert [c[0] for c in ffmpeg.calls] == ["ffprobe", "ffmpeg"]


async def test_a_file_ffprobe_cannot_open_has_no_usable_sound():
    err, *_ = await run(original(DATA), ffmpeg=FakeFfmpeg(SPEECH, probe_returncode=1))
    assert isinstance(err, JobError)
    assert (err.code, err.retryable) == ("bad_audio", False)


async def test_a_corrupt_download_is_retried():
    asset = original(DATA, sha256="0" * 64)
    err, _, ffmpeg, _, _ = await run(asset, objects={(asset["bucket"], asset["path"]): DATA})
    assert isinstance(err, JobError)
    assert (err.code, err.retryable, err.outcome) == ("original_unreadable", True, None)
    assert ffmpeg.calls == []


async def test_a_missing_object_is_retried():
    err, *_ = await run(original(DATA), objects={})
    assert isinstance(err, JobError)
    assert (err.code, err.retryable) == ("original_unreadable", True)


async def test_a_silent_file_has_no_speech():
    err, *_ = await run(original(DATA), recognizer=FakeRecognizer(segments=[]))
    assert isinstance(err, JobError) and err.code == "no_speech"


async def test_an_image_input_keeps_the_url_path():
    # Only a video/* or audio/* original is a stored file; anything else leaves the URL path.
    outputs, media, *_ = await run(original(DATA, mime="image/jpeg"))
    assert media.kinds[0] == "probe"
    assert outputs[1]["fields"]["state"] == "available"
